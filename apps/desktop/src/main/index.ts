import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IPC_CHANNELS,
  parseClientMessage,
  SafetyConfirmDecisionSchema,
  type HudAnchorPosition,
  type Rect,
} from '@libredive/shared';
import { app, ipcMain, systemPreferences } from 'electron';
import {
  DESKTOP_EXTRA_IPC_CHANNELS,
  type DaemonApiFetchRequest,
  type DesktopActivePanel,
  type DesktopWindowKind,
  type PillDragPayload,
  type PillResizePayload,
} from '../shared-types.js';
import { DaemonBridge, redactDaemonLaunchSpec } from './daemon-bridge.js';
import {
  applyPlatformCommandLineFlags,
  buildDesktopPlatformInfo,
  parseDesktopCliFlags,
} from './platform-flags.js';
import { ShortcutAndTrayManager } from './shortcuts.js';
import { DesktopWindowManager } from './windows.js';

function resolveDesktopDistPaths(): {
  distDir: string;
  preloadPath: string;
  rendererDir: string;
  workspaceRoot: string;
} {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  // Bundled main runs from apps/desktop/dist/main.js; unbundled dev runs from apps/desktop/src/main/index.ts.
  const isBundledDist = path.basename(currentDir) === 'dist';
  const distDir = isBundledDist ? currentDir : path.resolve(currentDir, '../../dist');
  const workspaceRoot = path.resolve(distDir, '../../..');

  return {
    distDir,
    preloadPath: path.join(distDir, 'preload.cjs'),
    rendererDir: path.join(distDir, 'renderer'),
    workspaceRoot,
  };
}

export async function startDesktopApp(argv: string[] = process.argv): Promise<void> {
  const cli = parseDesktopCliFlags(argv, process.env);

  // MUST run before app.whenReady() so Linux X11 transparent visuals & SwiftShader flags take effect.
  applyPlatformCommandLineFlags(app.commandLine, cli, process.platform, process.env);

  // Enforce single-instance lock in normal desktop runs; allow parallel runs in automated Xvfb tests.
  const allowMultiInstance = cli.xvfbTest || process.env.LIBREDIVE_ALLOW_MULTI_INSTANCE === '1';
  if (!allowMultiInstance) {
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
      app.quit();
      return;
    }
  }

  // Optional macOS menu-bar-only polish: keep dock clean when running as floating companion.
  if (process.platform === 'darwin' && !cli.devMode) {
    app.dock?.hide();
  }

  const paths = resolveDesktopDistPaths();
  const daemon = new DaemonBridge({
    wsUrl: cli.daemonWsUrl,
    httpUrl: cli.daemonHttpUrl,
    autoSpawn: !cli.noSpawnDaemon && !cli.demo && !cli.xvfbTest,
    demoMode: cli.demo,
    workspaceRoot: paths.workspaceRoot,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    authToken: cli.authToken,
    tokenFilePath: cli.tokenFilePath,
  });

  const windows = new DesktopWindowManager({
    preloadPath: paths.preloadPath,
    rendererDir: paths.rendererDir,
    devServerUrl: process.env.VITE_DEV_SERVER_URL,
    platform: process.platform,
    onWhitelistRectsChanged: (rects) => {
      void daemon.syncTakeoverWhitelistRects(rects);
    },
    onAnchorSnapped: (anchor) => {
      daemon.sendCommand({ type: 'set_hud_anchor', anchor });
    },
  });

  const shortcuts = new ShortcutAndTrayManager(
    {
      onToggleHud: (accelerator) => {
        const visible = windows.toggleHud();
        daemon.sendCommand({
          type: 'set_hud_state',
          hudState: visible ? 'expanded-idle' : 'hidden',
        });
        windows.broadcastHotkey({
          action: 'toggle-hud',
          accelerator,
          timestampMs: Date.now(),
        });
        void shortcuts.updateTrayState({ hudVisible: visible });
      },
      onToggleVoice: (accelerator) => {
        windows.showHud(true);
        daemon.sendCommand({ type: 'toggle_voice' });
        windows.broadcastHotkey({
          action: 'toggle-voice',
          accelerator,
          timestampMs: Date.now(),
        });
      },
      onEmergencyStop: (accelerator) => {
        daemon.sendCommand({ type: 'emergency_stop', reason: 'hotkey' });
        windows.broadcastHotkey({
          action: 'emergency-stop',
          accelerator,
          timestampMs: Date.now(),
        });
      },
      onSetControlMode: (mode) => {
        daemon.sendCommand({ type: 'set_control_mode', mode });
        void shortcuts.updateTrayState({ controlMode: mode });
      },
      onOpenSettings: () => {
        windows.setActivePanel('settings', daemon.getState());
        daemon.setSettingsOpen(true);
        windows.broadcastHotkey({
          action: 'open-settings',
          accelerator: 'tray-menu',
          timestampMs: Date.now(),
        });
      },
      onOpenOnboarding: () => {
        daemon.setSettingsOpen(false);
        windows.setActivePanel('onboarding', daemon.getState());
        windows.broadcastHotkey({
          action: 'open-onboarding',
          accelerator: 'tray-menu',
          timestampMs: Date.now(),
        });
      },
      onOpenTimeline: () => {
        daemon.setSettingsOpen(false);
        windows.setActivePanel('timeline', daemon.getState());
        windows.broadcastHotkey({
          action: 'open-timeline',
          accelerator: 'tray-menu',
          timestampMs: Date.now(),
        });
      },
      onOpenShortcuts: () => {
        daemon.setSettingsOpen(false);
        windows.setActivePanel('shortcuts', daemon.getState());
        windows.broadcastHotkey({
          action: 'open-shortcuts',
          accelerator: 'CommandOrControl+/',
          timestampMs: Date.now(),
        });
      },
      onQuit: () => {
        app.quit();
      },
    },
    { platform: process.platform },
  );

  app.on('second-instance', () => {
    windows.showHud(true);
  });

  const registerIpcHandlers = () => {
    ipcMain.handle(IPC_CHANNELS.GET_INITIAL_STATE, () => daemon.getState());

    ipcMain.handle(IPC_CHANNELS.SEND_TO_DAEMON, (_event, rawMessage: unknown) => {
      const parsed = parseClientMessage(rawMessage);
      daemon.sendCommand(parsed);
    });

    ipcMain.handle(IPC_CHANNELS.RESIZE_PILL_WINDOW, (_event, payload: PillResizePayload) => {
      return windows.resizePill(payload);
    });

    ipcMain.handle(DESKTOP_EXTRA_IPC_CHANNELS.DRAG_PILL, (_event, payload: PillDragPayload) => {
      return windows.handlePillDrag(payload);
    });

    ipcMain.handle(IPC_CHANNELS.MOVE_PILL_ANCHOR, (_event, anchor: HudAnchorPosition) => {
      daemon.sendCommand({ type: 'set_hud_anchor', anchor });
      return windows.movePillAnchor(anchor);
    });

    ipcMain.handle(IPC_CHANNELS.MINIMIZE_HUD, () => {
      windows.hideHud();
      daemon.sendCommand({ type: 'set_hud_state', hudState: 'hidden' });
      void shortcuts.updateTrayState({ hudVisible: false });
    });

    ipcMain.handle(IPC_CHANNELS.SHOW_HUD, () => {
      windows.showHud(true);
      daemon.sendCommand({ type: 'set_hud_state', hudState: 'expanded-idle' });
      void shortcuts.updateTrayState({ hudVisible: true });
    });

    ipcMain.handle(IPC_CHANNELS.OPEN_SETTINGS, () => {
      windows.setActivePanel('settings', daemon.getState());
      daemon.setSettingsOpen(true);
    });

    ipcMain.handle(IPC_CHANNELS.CLOSE_SETTINGS, () => {
      daemon.setSettingsOpen(false);
      windows.setActivePanel('pill', daemon.getState());
    });

    ipcMain.handle(
      DESKTOP_EXTRA_IPC_CHANNELS.SET_ACTIVE_PANEL,
      (_event, panel: DesktopActivePanel) => {
        if (panel !== 'settings') {
          daemon.setSettingsOpen(false);
        } else {
          daemon.setSettingsOpen(true);
        }
        return windows.setActivePanel(panel, daemon.getState());
      },
    );

    ipcMain.handle(IPC_CHANNELS.SUBMIT_SAFETY_DECISION, (_event, rawDecision: unknown) => {
      const decision = SafetyConfirmDecisionSchema.parse(rawDecision);
      daemon.sendCommand({ type: 'safety_decision', decision });
    });

    ipcMain.handle(IPC_CHANNELS.GET_PLATFORM_INFO, () =>
      buildDesktopPlatformInfo({
        cli,
        electronVersion: process.versions.electron,
        platform: process.platform,
        arch: process.arch,
        env: process.env,
        systemPreferences:
          process.platform === 'darwin'
            ? {
                isTrustedAccessibilityClient: (prompt) =>
                  systemPreferences.isTrustedAccessibilityClient(prompt),
                getMediaAccessStatus: (media) => systemPreferences.getMediaAccessStatus(media),
              }
            : undefined,
      }),
    );

    ipcMain.handle(DESKTOP_EXTRA_IPC_CHANNELS.GET_AUTH_TOKEN, () => {
      return daemon.getAuthToken();
    });

    ipcMain.handle(
      DESKTOP_EXTRA_IPC_CHANNELS.DAEMON_FETCH,
      (_event, request: DaemonApiFetchRequest) => {
        return daemon.fetchApi(request);
      },
    );

    let defaultCalloutColor: string | null = null;

    ipcMain.handle(DESKTOP_EXTRA_IPC_CHANNELS.GET_CALLOUT_COLOR, () => {
      return defaultCalloutColor;
    });

    ipcMain.handle(
      DESKTOP_EXTRA_IPC_CHANNELS.SET_CALLOUT_COLOR,
      (_event, color: unknown) => {
        defaultCalloutColor = typeof color === 'string' && color.trim() ? color.trim() : null;
        windows.broadcastCalloutColor(defaultCalloutColor);
        return defaultCalloutColor;
      },
    );

    ipcMain.handle(
      DESKTOP_EXTRA_IPC_CHANNELS.REPORT_BOUNDS,
      (_event, payload: { windowKind: DesktopWindowKind; rect: Rect }) => {
        windows.reportRendererBounds(payload.windowKind, payload.rect);
      },
    );

    ipcMain.handle(IPC_CHANNELS.QUIT_APP, () => {
      app.quit();
    });
  };

  await app.whenReady();

  registerIpcHandlers();
  await windows.createAllWindows();

  let lastAppliedOpenShortcut = shortcuts.getOpenShortcut();

  // Relay daemon state & events into all 3 windows + keep tray menu and global shortcut synced.
  daemon.onState((nextState) => {
    windows.syncState(nextState);
    if (
      nextState.settings.openShortcut &&
      nextState.settings.openShortcut !== lastAppliedOpenShortcut
    ) {
      lastAppliedOpenShortcut = nextState.settings.openShortcut;
      void shortcuts.rebindOpenShortcut(nextState.settings.openShortcut);
    }
    void shortcuts.updateTrayState({
      hudVisible: nextState.hudState !== 'hidden',
      controlMode: nextState.controlMode,
      daemonConnected: nextState.daemonConnected,
    });
  });

  daemon.onEvent((event) => {
    windows.broadcastDaemonEvent(event);
  });

  await daemon.start();
  windows.syncState(daemon.getState());

  await shortcuts.registerShortcuts();
  await shortcuts.initTray(cli.xvfbTest);

  // Structured readiness signal for automated Xvfb / Playwright desktop verification harnesses.
  // Never log raw bearer auth tokens to stdout.
  const readyInfo = {
    event: 'LIBREDIVE_DESKTOP_READY',
    platform: process.platform,
    isPackaged: app.isPackaged,
    daemonLaunchSpec: redactDaemonLaunchSpec(daemon.getDaemonLaunchSpec()),
    hasAuthToken: Boolean(daemon.getAuthToken()),
    demo: cli.demo,
    xvfbTest: cli.xvfbTest,
    pillBounds: windows.getPillWindow()?.getBounds() ?? null,
    overlayBounds: windows.getOverlayWindow()?.getBounds() ?? null,
    whitelistRects: windows.getActiveWhitelistRects(),
  };
  console.log(JSON.stringify(readyInfo));

  if (cli.smokeScreenshotPath) {
    await new Promise((resolve) => setTimeout(resolve, cli.smokeDelayMs));
    try {
      const savedPath = await windows.captureSmokeScreenshot(cli.smokeScreenshotPath);
      console.log(JSON.stringify({ event: 'LIBREDIVE_SMOKE_SCREENSHOT', path: savedPath }));
    } catch (error) {
      console.error('[desktop] Failed capturing smoke screenshot:', error);
      process.exitCode = 1;
    } finally {
      app.quit();
    }
  }

  let shuttingDown = false;
  app.on('before-quit', () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void shortcuts.dispose();
    void daemon.stop();
    windows.destroyAll();
  });

  // Stay alive in background even if PillWindow is hidden/closed until explicit Quit.
  app.on('window-all-closed', () => {
    if (cli.smokeScreenshotPath || cli.xvfbTest) {
      app.quit();
    }
  });
}
