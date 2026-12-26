import fs from 'node:fs';
import path from 'node:path';
import {
  IPC_CHANNELS,
  type DaemonToClientMessage,
  type HudAnchorPosition,
  type OverlayState,
  type Rect,
  type SafetyConfirmRequest,
} from '@libredive/shared';
import { BrowserWindow, screen, type BrowserWindowConstructorOptions } from 'electron';
import {
  DESKTOP_EXTRA_IPC_CHANNELS,
  type DesktopActivePanel,
  type DesktopWindowKind,
  type HotkeyEventPayload,
  type PillDragPayload,
  type PillResizePayload,
  type WindowBoundsPayload,
} from '../shared-types.js';
import {
  clampPillSize,
  computeConfirmWindowBounds,
  computeDraggedPillBounds,
  computeOverlayBounds,
  computePillBounds,
  computeTakeoverWhitelistRects,
  getPillPresetSizeForState,
  PILL_WINDOW_PRESETS,
  shouldShowOverlayWindow,
  snapPillAnchorFromX,
  type WindowSize,
} from './geometry.js';
import { applyWindowContentProtection } from './platform-flags.js';

export interface DesktopWindowManagerOptions {
  preloadPath: string;
  rendererDir: string;
  devServerUrl?: string;
  platform?: NodeJS.Platform;
  onWhitelistRectsChanged?: (rects: Rect[]) => void;
  onAnchorSnapped?: (anchor: HudAnchorPosition) => void;
}

interface ActiveDragState {
  startPointerX: number;
  startPointerY: number;
  startBounds: Rect;
}

/**
 * Manages the 3-Window Electron Architecture:
 * 1. OverlayWindow: Full-screen display-spanning transparent click-through window
 *    (`focusable: false`, `setIgnoreMouseEvents(true)` ALWAYS, `alwaysOnTop: 'screen-saver'`,
 *    `setContentProtection(true)`). Auto-hides while idle so non-composited Linux X11 stays clear.
 * 2. PillWindow: Top-center floating interactive capsule (`macOS type: 'panel'` for non-activating
 *    Keep Focus, `alwaysOnTop: 'floating'`, dynamic `setBounds()`, drag-to-top-corner snap,
 *    `setContentProtection(true)`).
 * 3. ConfirmWindow: On-demand centered frosted safety modal (`alwaysOnTop: 'screen-saver'`,
 *    shown only when `SafetyConfirmRequest` is active, automatically broadcasts its screen `Rect`
 *    to the daemon's takeover whitelist so clicking Approve NEVER triggers takeover).
 */
export class DesktopWindowManager {
  private overlayWin: BrowserWindow | null = null;
  private pillWin: BrowserWindow | null = null;
  private confirmWin: BrowserWindow | null = null;

  private readonly preloadPath: string;
  private readonly rendererDir: string;
  private readonly devServerUrl?: string;
  private readonly platform: NodeJS.Platform;
  private readonly onWhitelistRectsChanged?: (rects: Rect[]) => void;
  private readonly onAnchorSnapped?: (anchor: HudAnchorPosition) => void;

  private anchor: HudAnchorPosition = 'top-center';
  private pillSize: WindowSize = { ...PILL_WINDOW_PRESETS.idle };
  private activePanel: DesktopActivePanel = 'pill';
  private hudVisible = true;
  private overlayVisualsActive = false;
  private confirmActive = false;
  private dragState: ActiveDragState | null = null;
  private reportedCustomRects: Partial<Record<DesktopWindowKind, Rect>> = {};
  private stateFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSyncState: OverlayState | null = null;
  private lastCriticalKey = '';
  private lastWhitelistSignature = '';

  constructor(options: DesktopWindowManagerOptions) {
    this.preloadPath = options.preloadPath;
    this.rendererDir = options.rendererDir;
    this.devServerUrl = options.devServerUrl;
    this.platform = options.platform ?? process.platform;
    this.onWhitelistRectsChanged = options.onWhitelistRectsChanged;
    this.onAnchorSnapped = options.onAnchorSnapped;
  }

  async createAllWindows(): Promise<void> {
    this.overlayWin = this.createOverlayWindow();
    this.pillWin = this.createPillWindow();
    this.confirmWin = this.createConfirmWindow();

    this.attachDisplayListeners();

    await Promise.all([
      this.loadWindowEntry(this.overlayWin, 'overlay'),
      this.loadWindowEntry(this.pillWin, 'pill'),
      this.loadWindowEntry(this.confirmWin, 'confirm'),
    ]);

    // Keep OverlayWindow hidden while idle (P2-E2E-9); syncState() reveals it when visuals are active.
    this.pillWin.showInactive();
    this.broadcastWhitelistRects('pill');
  }

  getOverlayWindow(): BrowserWindow | null {
    return this.overlayWin;
  }

  getPillWindow(): BrowserWindow | null {
    return this.pillWin;
  }

  getConfirmWindow(): BrowserWindow | null {
    return this.confirmWin;
  }

  isHudVisible(): boolean {
    return this.hudVisible;
  }

  getCurrentAnchor(): HudAnchorPosition {
    return this.anchor;
  }

  /**
   * Window 1: Full-screen pure click-through visual overlay (cursor, ripples, guide callouts).
   */
  private createOverlayWindow(): BrowserWindow {
    const primary = screen.getPrimaryDisplay();
    const bounds = computeOverlayBounds(primary.bounds);

    const opts: BrowserWindowConstructorOptions = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      ...(this.platform === 'darwin'
        ? { type: 'panel', hiddenInMissionControl: true }
        : {}),
      ...(this.platform === 'linux' ? { type: 'dock' } : {}),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        additionalArguments: ['--libredive-window=overlay'],
      },
    };

    const win = new BrowserWindow(opts);
    // Permanent click-through on ALL 3 OSes (never pass `{ forward: true }` which breaks Linux!).
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    applyWindowContentProtection(win, this.platform);
    win.setBounds(bounds, false);

    return win;
  }

  /**
   * Window 2: Top-center floating interactive capsule (idle / typing / voice / compact orb / settings).
   */
  private createPillWindow(): BrowserWindow {
    const primary = screen.getPrimaryDisplay();
    const bounds = computePillBounds(primary.workArea, this.pillSize, this.anchor, {
      platform: this.platform,
    });

    const opts: BrowserWindowConstructorOptions = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      ...(this.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        additionalArguments: ['--libredive-window=pill'],
      },
    };

    const win = new BrowserWindow(opts);
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    applyWindowContentProtection(win, this.platform);
    win.setBounds(bounds, false);

    win.on('moved', () => this.broadcastWhitelistRects('pill'));
    win.on('resized', () => this.broadcastWhitelistRects('pill'));
    win.on('show', () => this.broadcastWhitelistRects('pill'));
    win.on('hide', () => this.broadcastWhitelistRects('pill'));

    return win;
  }

  /**
   * Window 3: On-demand centered frosted Safety Confirmation popover.
   */
  private createConfirmWindow(): BrowserWindow {
    const primary = screen.getPrimaryDisplay();
    const bounds = computeConfirmWindowBounds(primary.workArea);

    const opts: BrowserWindowConstructorOptions = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      ...(this.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false,
        additionalArguments: ['--libredive-window=confirm'],
      },
    };

    const win = new BrowserWindow(opts);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    applyWindowContentProtection(win, this.platform);
    win.setBounds(bounds, false);

    win.on('show', () => this.broadcastWhitelistRects('confirm'));
    win.on('hide', () => this.broadcastWhitelistRects('confirm'));
    win.on('moved', () => this.broadcastWhitelistRects('confirm'));

    return win;
  }

  private async loadWindowEntry(win: BrowserWindow, kind: DesktopWindowKind): Promise<void> {
    if (this.devServerUrl) {
      const url = `${this.devServerUrl.replace(/\/$/, '')}/${kind}.html`;
      await win.loadURL(url);
      return;
    }

    const htmlPath = path.join(this.rendererDir, `${kind}.html`);
    if (fs.existsSync(htmlPath)) {
      await win.loadFile(htmlPath);
    } else {
      await win.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(
          `<!doctype html><html><body style="margin:0;background:transparent"></body></html>`,
        )}`,
      );
    }
  }

  /**
   * Synchronizes all 3 windows with the latest OverlayState (pill size, confirm modal visibility,
   * and IPC state push).
   */
  syncState(state: OverlayState): void {
    this.anchor = state.anchor;

    const effectivePanel: DesktopActivePanel = state.settingsOpen ? 'settings' : this.activePanel;
    const targetPreset =
      effectivePanel === 'onboarding'
        ? PILL_WINDOW_PRESETS.onboarding
        : effectivePanel === 'timeline'
          ? PILL_WINDOW_PRESETS.timeline
          : effectivePanel === 'shortcuts'
            ? PILL_WINDOW_PRESETS.shortcuts
            : getPillPresetSizeForState(
                state.hudState,
                effectivePanel === 'settings',
                Boolean(state.lastReplyText || state.usageNotice),
              );

    if (
      Math.abs(targetPreset.width - this.pillSize.width) > 4 ||
      Math.abs(targetPreset.height - this.pillSize.height) > 4
    ) {
      this.resizePill({
        width: targetPreset.width,
        height: targetPreset.height,
        animate: effectivePanel !== 'pill',
      });
    }

    if (state.hudState === 'hidden') {
      this.hideHud();
    } else if (!this.hudVisible) {
      this.showHud(false);
    }

    const overlayWasVisible = this.overlayVisualsActive;
    const confirmWasVisible = this.confirmActive;
    this.syncOverlayWindow(shouldShowOverlayWindow(state));
    this.syncConfirmWindow(state.pendingConfirm);

    const criticalKey = [
      state.hudState,
      state.settingsOpen ? 1 : 0,
      state.controlMode,
      state.anchor,
      state.daemonConnected ? 1 : 0,
      state.pendingConfirm?.id ?? '',
      state.lastReplyText ?? '',
      state.usageNotice?.id ?? '',
      this.overlayVisualsActive !== overlayWasVisible ? 1 : 0,
      this.confirmActive !== confirmWasVisible ? 1 : 0,
      state.annotations.length,
    ].join('|');

    const flush = (target: OverlayState) => {
      // PillWindow always receives updates; hidden Overlay/Confirm windows stay quiet until revealed.
      this.sendStateToActiveWindows(target);
    };

    if (criticalKey !== this.lastCriticalKey) {
      this.lastCriticalKey = criticalKey;
      if (this.stateFlushTimer) {
        clearTimeout(this.stateFlushTimer);
        this.stateFlushTimer = null;
      }
      this.pendingSyncState = null;
      flush(state);
      return;
    }

    this.pendingSyncState = state;
    if (!this.stateFlushTimer) {
      this.stateFlushTimer = setTimeout(() => {
        this.stateFlushTimer = null;
        const latest = this.pendingSyncState;
        this.pendingSyncState = null;
        if (latest) flush(latest);
      }, 16);
    }
  }

  private sendStateToActiveWindows(state: OverlayState): void {
    const targets = [
      this.pillWin,
      this.overlayVisualsActive ? this.overlayWin : null,
      this.confirmActive ? this.confirmWin : null,
    ];
    for (const win of targets) {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(DESKTOP_EXTRA_IPC_CHANNELS.STATE_UPDATED, state);
      }
    }
  }

  setActivePanel(panel: DesktopActivePanel, state?: OverlayState): Rect {
    this.activePanel = panel;
    if (panel !== 'pill') {
      this.showHud(true);
    }
    const target =
      panel === 'onboarding'
        ? PILL_WINDOW_PRESETS.onboarding
        : panel === 'timeline'
          ? PILL_WINDOW_PRESETS.timeline
          : panel === 'shortcuts'
            ? PILL_WINDOW_PRESETS.shortcuts
            : panel === 'settings'
              ? PILL_WINDOW_PRESETS.settings
              : state
                ? getPillPresetSizeForState(
                    state.hudState,
                    false,
                    Boolean(state.lastReplyText || state.usageNotice),
                  )
                : PILL_WINDOW_PRESETS.idle;

    return this.resizePill({ width: target.width, height: target.height, animate: true });
  }

  broadcastDaemonEvent(event: DaemonToClientMessage): void {
    this.broadcastToAll(IPC_CHANNELS.DAEMON_EVENT, event);
  }

  broadcastHotkey(payload: HotkeyEventPayload): void {
    this.broadcastToAll(IPC_CHANNELS.HOTKEY_TRIGGERED, payload);
  }

  broadcastCalloutColor(color: string | null): void {
    this.broadcastToAll(DESKTOP_EXTRA_IPC_CHANNELS.CALLOUT_COLOR_UPDATED, color);
  }

  /**
   * Smoothly resizes PillWindow while preserving its top-edge anchor (`top-left`/`top-center`/`top-right`).
   * Skips redundant native `setBounds` calls when size changed by <= 4px to prevent jitter/thrashing.
   */
  resizePill(payload: PillResizePayload): Rect {
    const workArea = screen.getPrimaryDisplay().workArea;
    const clamped = clampPillSize({ width: payload.width, height: payload.height }, workArea);
    const unchanged =
      Math.abs(clamped.width - this.pillSize.width) <= 4 &&
      Math.abs(clamped.height - this.pillSize.height) <= 4;
    this.pillSize = clamped;
    const nextBounds = computePillBounds(workArea, this.pillSize, this.anchor, {
      platform: this.platform,
    });

    if (!unchanged && this.pillWin && !this.pillWin.isDestroyed()) {
      this.pillWin.setBounds(nextBounds, Boolean(payload.animate) && this.platform === 'darwin');
      this.broadcastWhitelistRects('pill');
    }

    return nextBounds;
  }

  /**
   * Moves PillWindow to a canonical top-edge anchor (`top-left`, `top-center`, `top-right`).
   */
  movePillAnchor(anchor: HudAnchorPosition): Rect {
    this.anchor = anchor;
    const workArea = screen.getPrimaryDisplay().workArea;
    const nextBounds = computePillBounds(workArea, this.pillSize, anchor, {
      platform: this.platform,
    });

    if (this.pillWin && !this.pillWin.isDestroyed()) {
      this.pillWin.setBounds(nextBounds, this.platform === 'darwin');
      this.broadcastWhitelistRects('pill');
    }

    return nextBounds;
  }

  /**
   * Handles pointer-drag-to-top-corner IPC from the PillWindow renderer.
   */
  handlePillDrag(payload: PillDragPayload): { bounds: Rect; anchor: HudAnchorPosition } {
    const workArea = screen.getPrimaryDisplay().workArea;
    const currentBounds: Rect =
      this.pillWin && !this.pillWin.isDestroyed()
        ? this.pillWin.getBounds()
        : computePillBounds(workArea, this.pillSize, this.anchor, { platform: this.platform });

    if (payload.phase === 'start') {
      this.dragState = {
        startPointerX: payload.screenX,
        startPointerY: payload.screenY,
        startBounds: currentBounds,
      };
      return { bounds: currentBounds, anchor: this.anchor };
    }

    if (payload.phase === 'move') {
      if (!this.dragState) {
        this.dragState = {
          startPointerX: payload.screenX,
          startPointerY: payload.screenY,
          startBounds: currentBounds,
        };
      }
      const nextBounds = computeDraggedPillBounds(
        this.dragState.startBounds,
        payload.screenX - this.dragState.startPointerX,
        payload.screenY - this.dragState.startPointerY,
        workArea,
      );
      if (this.pillWin && !this.pillWin.isDestroyed()) {
        this.pillWin.setBounds(nextBounds, false);
        this.broadcastWhitelistRects('pill');
      }
      return { bounds: nextBounds, anchor: this.anchor };
    }

    // phase === 'end': snap smoothly to nearest top-edge anchor
    const draggedBounds = this.dragState
      ? computeDraggedPillBounds(
          this.dragState.startBounds,
          payload.screenX - this.dragState.startPointerX,
          payload.screenY - this.dragState.startPointerY,
          workArea,
        )
      : currentBounds;
    this.dragState = null;

    const snappedAnchor = snapPillAnchorFromX(
      draggedBounds.x + draggedBounds.width / 2,
      workArea,
    );
    const snappedBounds = this.movePillAnchor(snappedAnchor);
    this.onAnchorSnapped?.(snappedAnchor);

    return { bounds: snappedBounds, anchor: snappedAnchor };
  }

  showHud(focusPill = true): void {
    this.hudVisible = true;
    if (this.overlayVisualsActive && this.overlayWin && !this.overlayWin.isDestroyed()) {
      this.overlayWin.showInactive();
    }
    if (this.pillWin && !this.pillWin.isDestroyed()) {
      if (focusPill) {
        this.pillWin.show();
        this.pillWin.focus();
      } else {
        this.pillWin.showInactive();
      }
      this.broadcastWhitelistRects('pill');
    }
  }

  hideHud(): void {
    this.hudVisible = false;
    if (this.pillWin && !this.pillWin.isDestroyed()) {
      this.pillWin.hide();
      this.broadcastWhitelistRects('pill');
    }
  }

  toggleHud(): boolean {
    if (this.hudVisible) {
      this.hideHud();
    } else {
      this.showHud(true);
    }
    return this.hudVisible;
  }

  syncOverlayWindow(shouldShow: boolean): void {
    this.overlayVisualsActive = shouldShow;
    if (!this.overlayWin || this.overlayWin.isDestroyed()) {
      return;
    }

    if (shouldShow) {
      if (!this.overlayWin.isVisible()) {
        this.overlayWin.showInactive();
      }
    } else if (this.overlayWin.isVisible()) {
      this.overlayWin.hide();
    }
  }

  syncConfirmWindow(request: SafetyConfirmRequest | null): void {
    const shouldShow = request !== null;
    if (shouldShow === this.confirmActive) {
      return;
    }

    this.confirmActive = shouldShow;
    if (!this.confirmWin || this.confirmWin.isDestroyed()) {
      return;
    }

    if (shouldShow) {
      const workArea = screen.getPrimaryDisplay().workArea;
      const bounds = computeConfirmWindowBounds(workArea);
      this.confirmWin.setBounds(bounds, false);
      this.confirmWin.show();
      this.confirmWin.focus();
      this.broadcastWhitelistRects('confirm');
    } else {
      this.confirmWin.hide();
      this.broadcastWhitelistRects('confirm');
    }
  }

  reportRendererBounds(windowKind: DesktopWindowKind, rect: Rect): void {
    this.reportedCustomRects[windowKind] = rect;
    this.broadcastWhitelistRects(windowKind);
  }

  getActiveWhitelistRects(): Rect[] {
    const pillBounds =
      this.pillWin && !this.pillWin.isDestroyed() ? this.pillWin.getBounds() : null;
    const confirmBounds =
      this.confirmWin && !this.confirmWin.isDestroyed() ? this.confirmWin.getBounds() : null;

    return computeTakeoverWhitelistRects({
      pillBounds: this.reportedCustomRects.pill ?? pillBounds,
      pillVisible: Boolean(this.pillWin && !this.pillWin.isDestroyed() && this.pillWin.isVisible()),
      confirmBounds: this.reportedCustomRects.confirm ?? confirmBounds,
      confirmVisible: Boolean(
        this.confirmWin && !this.confirmWin.isDestroyed() && this.confirmWin.isVisible(),
      ),
    });
  }

  /**
   * Captures a PNG verification screenshot of the PillWindow (or OverlayWindow) for `--smoke-screenshot`.
   */
  async captureSmokeScreenshot(outputPath: string): Promise<string> {
    const resolved = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });

    const targetWin =
      (this.pillWin && !this.pillWin.isDestroyed() && this.pillWin) ||
      (this.overlayWin && !this.overlayWin.isDestroyed() && this.overlayWin);

    if (!targetWin) {
      throw new Error('No active BrowserWindow available for smoke screenshot.');
    }

    const image = await targetWin.webContents.capturePage();
    fs.writeFileSync(resolved, image.toPNG());
    return resolved;
  }

  destroyAll(): void {
    if (this.stateFlushTimer) {
      clearTimeout(this.stateFlushTimer);
      this.stateFlushTimer = null;
    }
    this.pendingSyncState = null;
    for (const win of [this.confirmWin, this.pillWin, this.overlayWin]) {
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
    }
    this.confirmWin = null;
    this.pillWin = null;
    this.overlayWin = null;
  }

  private attachDisplayListeners(): void {
    const repositionAll = () => {
      const primary = screen.getPrimaryDisplay();
      if (this.overlayWin && !this.overlayWin.isDestroyed()) {
        this.overlayWin.setBounds(computeOverlayBounds(primary.bounds), false);
      }
      if (this.pillWin && !this.pillWin.isDestroyed()) {
        const pillBounds = computePillBounds(primary.workArea, this.pillSize, this.anchor, {
          platform: this.platform,
        });
        this.pillWin.setBounds(pillBounds, false);
      }
      if (this.confirmWin && !this.confirmWin.isDestroyed()) {
        this.confirmWin.setBounds(computeConfirmWindowBounds(primary.workArea), false);
      }
      this.broadcastWhitelistRects('pill');
    };

    screen.on('display-metrics-changed', repositionAll);
    screen.on('display-added', repositionAll);
    screen.on('display-removed', repositionAll);
  }

  private broadcastWhitelistRects(changedWindow: DesktopWindowKind): void {
    const whitelistRects = this.getActiveWhitelistRects();
    const signature = `${changedWindow}|${JSON.stringify(whitelistRects)}`;
    if (signature === this.lastWhitelistSignature) {
      return;
    }
    this.lastWhitelistSignature = signature;

    this.onWhitelistRectsChanged?.(whitelistRects);

    const win =
      changedWindow === 'overlay'
        ? this.overlayWin
        : changedWindow === 'confirm'
          ? this.confirmWin
          : this.pillWin;

    const bounds: Rect =
      win && !win.isDestroyed() ? win.getBounds() : { x: 0, y: 0, width: 0, height: 0 };

    const payload: WindowBoundsPayload = {
      window: changedWindow,
      bounds,
      visible: Boolean(win && !win.isDestroyed() && win.isVisible()),
      whitelistRects,
    };

    this.broadcastToAll(IPC_CHANNELS.WINDOW_BOUNDS_UPDATED, payload);
  }

  private broadcastToAll(channel: string, payload: unknown): void {
    for (const win of [this.overlayWin, this.pillWin, this.confirmWin]) {
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  }
}
