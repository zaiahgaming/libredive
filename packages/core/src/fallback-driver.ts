import { randomUUID } from 'node:crypto';
import type {
  AccessibilityElement,
  ActionResult,
  CapturedFrame,
  CaptureFrameOptions,
  DesktopDriver,
  ForegroundWindowInfo,
  MouseButton,
  PermissionsReport,
  Point,
  Rect,
  TakeoverEvent,
} from '@libredive/shared';

/**
 * Lightweight deterministic Sandbox / Virtual DesktopDriver.
 * Used as the default fallback when `@libredive/core` runs standalone or driven by
 * the Web Sandbox (`sandbox_state_sync`), keeping `@libredive/core` decoupled from
 * platform-native `@libredive/driver` during Wave 2 parallel builds.
 */
export class VirtualDesktopDriver implements DesktopDriver {
  public readonly platform = 'sandbox' as const;

  private activeApp = 'LibreDive Sandbox';
  private windowTitle = 'LibreDive Virtual Desktop';
  private logicalWidth = 1440;
  private logicalHeight = 900;
  private elements: AccessibilityElement[] = [];
  private cursor: Point = { x: 640, y: 400 };
  private latestScreenshotBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  private frameCounter = 0;
  private currentDHash = '0000000000000001';
  private dirtyPending = true;
  private whitelistRects: Rect[] = [];
  private readonly takeoverHandlers = new Set<(event: TakeoverEvent) => void>();

  public async checkPermissions(): Promise<PermissionsReport> {
    return {
      screen: true,
      accessibility: true,
      microphone: true,
      notes: ['Virtual sandbox driver active (no OS permissions required).'],
    };
  }

  /**
   * Synchronizes virtual desktop state from `sandbox_state_sync` messages or tests.
   */
  public syncSandboxState(state: {
    activeApp: string;
    windowTitle?: string;
    elements: AccessibilityElement[];
    screenshotBase64?: string;
    logicalWidth: number;
    logicalHeight: number;
  }): void {
    this.activeApp = state.activeApp;
    this.windowTitle = state.windowTitle ?? state.activeApp;
    this.elements = [...state.elements];
    this.logicalWidth = state.logicalWidth;
    this.logicalHeight = state.logicalHeight;
    if (state.screenshotBase64) {
      this.latestScreenshotBase64 = state.screenshotBase64;
    }
    this.markVisualChange();
  }

  public emitSimulatedTakeover(event: TakeoverEvent): void {
    for (const handler of this.takeoverHandlers) {
      handler(event);
    }
  }

  public getWhitelistRects(): Rect[] {
    return [...this.whitelistRects];
  }

  public async captureFrame(_opts?: CaptureFrameOptions): Promise<CapturedFrame> {
    const changed = this.dirtyPending;
    this.dirtyPending = false;
    this.frameCounter++;

    return {
      id: `vframe-${this.frameCounter}-${randomUUID().slice(0, 6)}`,
      timestampMs: Date.now(),
      base64: this.latestScreenshotBase64,
      mimeType: 'image/png',
      width: this.logicalWidth,
      height: this.logicalHeight,
      logicalWidth: this.logicalWidth,
      logicalHeight: this.logicalHeight,
      dpiScale: 1,
      dHash: this.currentDHash,
      diffRatio: changed ? 0.12 : 0,
      dirtyRects: changed
        ? [{ x: 0, y: 0, width: this.logicalWidth, height: this.logicalHeight, madScore: 24 }]
        : [],
      redactedZones: [],
    };
  }

  public async getAccessibilityTree(): Promise<AccessibilityElement[]> {
    return [...this.elements];
  }

  public async getForegroundWindow(): Promise<ForegroundWindowInfo> {
    return {
      pid: process.pid,
      windowId: 'sandbox-main',
      title: this.windowTitle,
      appName: this.activeApp,
      isSensitive: false,
      bounds: { x: 0, y: 0, width: this.logicalWidth, height: this.logicalHeight },
    };
  }

  public async getCursorPosition(): Promise<Point> {
    return { ...this.cursor };
  }

  public async invokeElement(
    elementId: number,
    action: 'press' | 'focus' | 'setValue',
    value?: string,
  ): Promise<ActionResult> {
    const el = this.elements.find((e) => e.id === elementId);
    if (!el) {
      return {
        ok: false,
        actionKind: `invoke:${action}`,
        latencyMs: 1,
        delivery: 'sandbox',
        error: `Element #${elementId} not found`,
      };
    }
    if (action === 'setValue' && value !== undefined) {
      el.value = value;
    }
    if (action === 'focus') {
      for (const item of this.elements) item.focused = item.id === elementId;
    }
    this.cursor = {
      x: Math.round(el.bounds.x + el.bounds.width / 2),
      y: Math.round(el.bounds.y + el.bounds.height / 2),
    };
    this.markVisualChange();
    return {
      ok: true,
      actionKind: `invoke:${action}`,
      latencyMs: 2,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async click(
    x: number,
    y: number,
    _opts?: {
      button?: MouseButton;
      clicks?: 1 | 2 | 3;
      delivery?: 'background' | 'foreground';
      targetPid?: number;
    },
  ): Promise<ActionResult> {
    this.cursor = { x, y };
    this.markVisualChange();
    return {
      ok: true,
      actionKind: 'click',
      latencyMs: 2,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async moveCursor(x: number, y: number): Promise<ActionResult> {
    this.cursor = { x, y };
    return {
      ok: true,
      actionKind: 'move',
      latencyMs: 1,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async drag(
    _from: Point,
    to: Point,
    _opts?: { durationMs?: number },
  ): Promise<ActionResult> {
    this.cursor = { ...to };
    this.markVisualChange();
    return {
      ok: true,
      actionKind: 'drag',
      latencyMs: 4,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async scroll(
    x: number,
    y: number,
    _dx: number,
    _dy: number,
  ): Promise<ActionResult> {
    this.cursor = { x, y };
    this.markVisualChange();
    return {
      ok: true,
      actionKind: 'scroll',
      latencyMs: 2,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async typeText(text: string): Promise<ActionResult> {
    const focused = this.elements.find((el) => el.focused);
    if (focused) {
      focused.value = `${focused.value ?? ''}${text}`;
    }
    this.markVisualChange();
    return {
      ok: true,
      actionKind: 'type',
      latencyMs: 2,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async hotkey(_keys: string[]): Promise<ActionResult> {
    this.markVisualChange();
    return {
      ok: true,
      actionKind: 'key',
      latencyMs: 2,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async launchApp(appOrUrl: string): Promise<ActionResult> {
    this.activeApp = appOrUrl;
    this.windowTitle = appOrUrl;
    this.markVisualChange();
    return {
      ok: true,
      actionKind: 'open_url',
      latencyMs: 3,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  public async focusWindow(windowId: string | number): Promise<void> {
    this.windowTitle = String(windowId);
    this.markVisualChange();
  }

  public setTakeoverWhitelistRects(rects: Rect[]): void {
    this.whitelistRects = [...rects];
  }

  public onPhysicalTakeover(handler: (event: TakeoverEvent) => void): () => void {
    this.takeoverHandlers.add(handler);
    return () => {
      this.takeoverHandlers.delete(handler);
    };
  }

  public async releaseAllHeldInputs(): Promise<void> {
    // No OS keys held in virtual driver
  }

  private markVisualChange(): void {
    this.dirtyPending = true;
    const nextNum = BigInt(`0x${this.currentDHash}`) + BigIntOffset();
    this.currentDHash = (nextNum & 0xffffffffffffffffn).toString(16).padStart(16, '0');
  }
}

function BigIntOffset(): bigint {
  return 0x101010101010101n;
}

export function createFallbackDriver(): VirtualDesktopDriver {
  return new VirtualDesktopDriver();
}
