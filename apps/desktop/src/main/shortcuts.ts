import { DEFAULT_HOTKEYS, SKYDIVE_SVG, type ControlMode } from '@libredive/shared';
import type { MenuItemConstructorOptions, Tray } from 'electron';

export interface PlatformShortcutSet {
  open: string;
  toggleVoice: string;
  emergencyStop: string;
  emergencyStopAlt: string;
}

/**
 * Returns canonical cross-platform global shortcuts:
 * - macOS: Control+Space (matching official Skydive), CommandOrControl+D, CommandOrControl+Shift+.
 * - Windows/Linux: Control+Shift+Space (avoids IME/input-source conflicts), CommandOrControl+D, CommandOrControl+Shift+.
 */
export function getDefaultShortcutsForPlatform(
  platform: NodeJS.Platform | 'sandbox' = process.platform,
): PlatformShortcutSet {
  return {
    open: platform === 'darwin' ? DEFAULT_HOTKEYS.openMac : DEFAULT_HOTKEYS.openWinLinux,
    toggleVoice: DEFAULT_HOTKEYS.toggleVoice,
    emergencyStop: DEFAULT_HOTKEYS.emergencyStopFallback,
    emergencyStopAlt: 'CommandOrControl+Shift+Escape',
  };
}

/**
 * Normalizes human-friendly macOS/Windows shortcut symbols (`⌃Space`, `⌘D`, `Ctrl+Shift+Space`)
 * into valid Electron globalShortcut accelerators.
 */
export function normalizeAccelerator(
  input: string,
  platform: NodeJS.Platform = process.platform,
): string {
  let normalized = input.trim();
  if (!normalized) {
    return getDefaultShortcutsForPlatform(platform).open;
  }

  // Convert symbolic macOS glyphs into Electron modifier tokens.
  normalized = normalized
    .replace(/⌘/g, 'CommandOrControl+')
    .replace(/⌃/g, 'Control+')
    .replace(/⌥/g, 'Alt+')
    .replace(/⇧/g, 'Shift+');

  // Split by + and normalize each token cleanly.
  const rawParts = normalized
    .split('+')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const mapped = rawParts.map((part) => {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') return 'Control';
    if (lower === 'cmd' || lower === 'command' || lower === 'meta' || lower === 'super') {
      return platform === 'darwin' ? 'Command' : 'Super';
    }
    if (lower === 'cmdorctrl' || lower === 'commandorcontrol') return 'CommandOrControl';
    if (lower === 'opt' || lower === 'option' || lower === 'alt') return 'Alt';
    if (lower === 'shift') return 'Shift';
    if (lower === 'esc' || lower === 'escape') return 'Escape';
    if (lower === 'space' || lower === 'spacebar') return 'Space';
    if (part.length === 1) return part.toUpperCase();
    return part;
  });

  // Deduplicate adjacent identical modifiers while keeping order.
  const deduped: string[] = [];
  for (const token of mapped) {
    if (!deduped.includes(token)) {
      deduped.push(token);
    }
  }

  return deduped.join('+');
}

/**
 * Detects double-Escape within 1000ms (matching official Skydive hard emergency stop).
 */
export class DoubleEscDetector {
  private lastPressMs: number | null = null;
  private readonly windowMs: number;

  constructor(windowMs: number = DEFAULT_HOTKEYS.emergencyDoubleEscWindowMs) {
    this.windowMs = windowMs;
  }

  recordEscape(nowMs: number = Date.now()): boolean {
    if (this.lastPressMs !== null && nowMs - this.lastPressMs <= this.windowMs) {
      this.lastPressMs = null;
      return true;
    }
    this.lastPressMs = nowMs;
    return false;
  }

  reset(): void {
    this.lastPressMs = null;
  }
}

export interface ShortcutCallbacks {
  onToggleHud: (accelerator: string) => void;
  onToggleVoice: (accelerator: string) => void;
  onEmergencyStop: (accelerator: string) => void;
  onSetControlMode: (mode: ControlMode) => void;
  onOpenSettings: () => void;
  onOpenOnboarding?: () => void;
  onOpenTimeline?: () => void;
  onOpenShortcuts?: () => void;
  onQuit: () => void;
}

export interface TrayMenuState {
  hudVisible: boolean;
  controlMode: ControlMode;
  daemonConnected: boolean;
  openShortcut: string;
}

/**
 * Generates the exact LibreDive System Tray context menu template.
 */
export function buildTrayMenuTemplate(
  state: TrayMenuState,
  callbacks: ShortcutCallbacks,
): MenuItemConstructorOptions[] {
  return [
    {
      label: state.hudVisible ? 'Hide Skydive' : 'Show Skydive',
      accelerator: state.openShortcut,
      click: () => callbacks.onToggleHud(state.openShortcut),
    },
    { type: 'separator' },
    {
      label: 'Auto Mode',
      type: 'radio',
      checked: state.controlMode === 'auto',
      click: () => callbacks.onSetControlMode('auto'),
    },
    {
      label: 'Guide Mode (Read-Only)',
      type: 'radio',
      checked: state.controlMode === 'guide',
      click: () => callbacks.onSetControlMode('guide'),
    },
    {
      label: 'Act Mode',
      type: 'radio',
      checked: state.controlMode === 'act',
      click: () => callbacks.onSetControlMode('act'),
    },
    { type: 'separator' },
    {
      label: 'Setup Wizard',
      click: () => callbacks.onOpenOnboarding?.(),
    },
    {
      label: 'Timeline & Routines',
      click: () => callbacks.onOpenTimeline?.(),
    },
    {
      label: 'Keyboard Shortcuts',
      accelerator: 'CommandOrControl+/',
      click: () => callbacks.onOpenShortcuts?.(),
    },
    {
      label: 'Settings…',
      click: () => callbacks.onOpenSettings(),
    },
    {
      label: 'Emergency Stop',
      click: () => callbacks.onEmergencyStop('tray-menu'),
    },
    { type: 'separator' },
    {
      label: state.daemonConnected ? 'Daemon: Connected (127.0.0.1:43120)' : 'Daemon: Standalone / Connecting',
      enabled: false,
    },
    {
      label: 'Quit LibreDive',
      click: () => callbacks.onQuit(),
    },
  ];
}

/**
 * Creates a clean SVG data URL of the 6-lobed Skydive Cloud icon for the system tray.
 */
export function createTrayIconSvgDataUrl(templateDark = false): string {
  const fill = templateDark ? '#111820' : '#FFFFFF';
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="${SKYDIVE_SVG.cloudCursorMonochrome.viewBox}">`,
    `<path fill="${fill}" fill-rule="evenodd" d="${SKYDIVE_SVG.cloudCursorMonochrome.path}"/>`,
    `</svg>`,
  ].join('');
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export interface GlobalShortcutApiLike {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
  isRegistered?(accelerator: string): boolean;
}

export interface ShortcutRebindResult {
  ok: boolean;
  requestedShortcut: string;
  activeShortcut: string;
  fellBack: boolean;
}

export class ShortcutAndTrayManager {
  private tray: Tray | null = null;
  private registeredAccelerators: string[] = [];
  private currentOpenShortcut: string;
  private currentVoiceShortcut: string;
  private currentEmergencyShortcut: string;
  private currentEmergencyAltShortcut: string;
  private trayState: TrayMenuState;
  private readonly callbacks: ShortcutCallbacks;
  private readonly platform: NodeJS.Platform;
  private readonly customGlobalShortcut?: GlobalShortcutApiLike;

  constructor(
    callbacks: ShortcutCallbacks,
    options?: {
      platform?: NodeJS.Platform;
      openShortcut?: string;
      voiceShortcut?: string;
      globalShortcut?: GlobalShortcutApiLike;
    },
  ) {
    this.callbacks = callbacks;
    this.platform = options?.platform ?? process.platform;
    this.customGlobalShortcut = options?.globalShortcut;
    const defaults = getDefaultShortcutsForPlatform(this.platform);
    this.currentOpenShortcut = normalizeAccelerator(
      options?.openShortcut ?? defaults.open,
      this.platform,
    );
    this.currentVoiceShortcut = normalizeAccelerator(
      options?.voiceShortcut ?? defaults.toggleVoice,
      this.platform,
    );
    this.currentEmergencyShortcut = defaults.emergencyStop;
    this.currentEmergencyAltShortcut = defaults.emergencyStopAlt;
    this.trayState = {
      hudVisible: true,
      controlMode: 'auto',
      daemonConnected: false,
      openShortcut: this.currentOpenShortcut,
    };
  }

  getOpenShortcut(): string {
    return this.currentOpenShortcut;
  }

  private async getGlobalShortcutApi(): Promise<GlobalShortcutApiLike> {
    if (this.customGlobalShortcut) {
      return this.customGlobalShortcut;
    }
    const electron = await import('electron');
    return electron.globalShortcut;
  }

  async registerShortcuts(overrides?: { openShortcut?: string; voiceShortcut?: string }): Promise<string[]> {
    const globalShortcut = await this.getGlobalShortcutApi();

    this.unregisterShortcutsSync(globalShortcut);

    if (overrides?.openShortcut) {
      this.currentOpenShortcut = normalizeAccelerator(overrides.openShortcut, this.platform);
      this.trayState.openShortcut = this.currentOpenShortcut;
    }
    if (overrides?.voiceShortcut) {
      this.currentVoiceShortcut = normalizeAccelerator(overrides.voiceShortcut, this.platform);
    }

    const entries: Array<{ accel: string; handler: () => void }> = [
      {
        accel: this.currentOpenShortcut,
        handler: () => this.callbacks.onToggleHud(this.currentOpenShortcut),
      },
      {
        accel: this.currentVoiceShortcut,
        handler: () => this.callbacks.onToggleVoice(this.currentVoiceShortcut),
      },
      {
        accel: this.currentEmergencyShortcut,
        handler: () => this.callbacks.onEmergencyStop(this.currentEmergencyShortcut),
      },
      {
        accel: this.currentEmergencyAltShortcut,
        handler: () => this.callbacks.onEmergencyStop(this.currentEmergencyAltShortcut),
      },
    ];

    for (const entry of entries) {
      try {
        const ok = globalShortcut.register(entry.accel, entry.handler);
        if (ok) {
          this.registeredAccelerators.push(entry.accel);
        } else {
          console.warn(`[desktop/shortcuts] Global shortcut unavailable: ${entry.accel}`);
        }
      } catch (error) {
        console.warn(`[desktop/shortcuts] Failed to register ${entry.accel}:`, error);
      }
    }

    return [...this.registeredAccelerators];
  }

  /**
   * Dynamically re-registers the Open Skydive global shortcut when updated from Settings Row 1.
   * If the OS rejects the new chord (returns false or throws), gracefully falls back to the
   * previously active shortcut (or platform default) so the user never loses their hotkey.
   */
  async rebindOpenShortcut(nextShortcut: string): Promise<ShortcutRebindResult> {
    const requested = normalizeAccelerator(nextShortcut, this.platform);
    const previous = this.currentOpenShortcut;

    if (requested === previous && this.registeredAccelerators.includes(previous)) {
      return {
        ok: true,
        requestedShortcut: requested,
        activeShortcut: previous,
        fellBack: false,
      };
    }

    const globalShortcut = await this.getGlobalShortcutApi();
    const hadPreviousRegistered = this.registeredAccelerators.includes(previous);

    if (hadPreviousRegistered) {
      try {
        globalShortcut.unregister(previous);
      } catch {
        // Best-effort unregister before attempting new chord.
      }
      this.registeredAccelerators = this.registeredAccelerators.filter((a) => a !== previous);
    }

    let registeredNew = false;
    try {
      registeredNew = globalShortcut.register(requested, () =>
        this.callbacks.onToggleHud(this.currentOpenShortcut),
      );
    } catch (error) {
      console.warn(`[desktop/shortcuts] OS rejected shortcut "${requested}":`, error);
      registeredNew = false;
    }

    if (registeredNew) {
      this.currentOpenShortcut = requested;
      this.registeredAccelerators.push(requested);
      await this.updateTrayState({ openShortcut: requested });
      return {
        ok: true,
        requestedShortcut: requested,
        activeShortcut: requested,
        fellBack: false,
      };
    }

    console.warn(
      `[desktop/shortcuts] Global shortcut "${requested}" rejected by OS; falling back to "${previous}".`,
    );

    // Graceful fallback: restore previous working shortcut, or platform default if needed.
    const fallbackCandidates = [previous, getDefaultShortcutsForPlatform(this.platform).open];
    let restored = previous;
    for (const candidate of fallbackCandidates) {
      if (!candidate) continue;
      try {
        const ok = globalShortcut.register(candidate, () =>
          this.callbacks.onToggleHud(this.currentOpenShortcut),
        );
        if (ok) {
          restored = candidate;
          if (!this.registeredAccelerators.includes(candidate)) {
            this.registeredAccelerators.push(candidate);
          }
          break;
        }
      } catch {
        // Try next fallback candidate.
      }
    }

    this.currentOpenShortcut = restored;
    await this.updateTrayState({ openShortcut: restored });
    return {
      ok: false,
      requestedShortcut: requested,
      activeShortcut: restored,
      fellBack: true,
    };
  }

  async initTray(skipOnHeadless = false): Promise<boolean> {
    if (skipOnHeadless) {
      return false;
    }
    try {
      const electron = await import('electron');
      const { Menu, nativeImage, Tray: ElectronTray } = electron;

      const icon = nativeImage.createFromDataURL(
        createTrayIconSvgDataUrl(this.platform === 'darwin'),
      );
      if (this.platform === 'darwin') {
        icon.setTemplateImage(true);
      }

      this.tray = new ElectronTray(icon.resize({ width: 18, height: 18 }));
      this.tray.setToolTip('LibreDive — Voice & Vision Computer Companion');
      this.tray.on('click', () => {
        this.callbacks.onToggleHud('tray-click');
      });

      const menu = Menu.buildFromTemplate(buildTrayMenuTemplate(this.trayState, this.callbacks));
      this.tray.setContextMenu(menu);
      return true;
    } catch (error) {
      console.warn('[desktop/tray] Tray unavailable in current desktop environment:', error);
      this.tray = null;
      return false;
    }
  }

  private trayBuildCount = 0;

  getTrayBuildCount(): number {
    return this.trayBuildCount;
  }

  async updateTrayState(patch: Partial<TrayMenuState>): Promise<void> {
    const next: TrayMenuState = { ...this.trayState, ...patch };
    const unchanged =
      next.hudVisible === this.trayState.hudVisible &&
      next.controlMode === this.trayState.controlMode &&
      next.daemonConnected === this.trayState.daemonConnected &&
      next.openShortcut === this.trayState.openShortcut;
    if (unchanged) return;

    this.trayState = next;
    this.trayBuildCount += 1;
    if (!this.tray) return;

    try {
      const electron = await import('electron');
      const menu = electron.Menu.buildFromTemplate(
        buildTrayMenuTemplate(this.trayState, this.callbacks),
      );
      this.tray.setContextMenu(menu);
    } catch (error) {
      console.warn('[desktop/tray] Failed updating tray menu:', error);
    }
  }

  async dispose(): Promise<void> {
    try {
      const globalShortcut = await this.getGlobalShortcutApi();
      this.unregisterShortcutsSync(globalShortcut);
    } catch {
      // Ignore outside Electron lifecycle.
    }
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  private unregisterShortcutsSync(globalShortcut: { unregister(accel: string): void }): void {
    for (const accel of this.registeredAccelerators) {
      try {
        globalShortcut.unregister(accel);
      } catch {
        // Best-effort cleanup.
      }
    }
    this.registeredAccelerators = [];
  }
}
