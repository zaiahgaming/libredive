import {
  AGENT_EVENT_MAGIC,
  getRectCenter,
  type AccessibilityElement,
  type ActionResult,
  type BlackoutZone,
  type CapturedFrame,
  type CaptureFrameOptions,
  type DesktopDriver,
  type ForegroundWindowInfo,
  type KeepFocusMode,
  type MouseButton,
  type MouseSpeed,
  type PermissionsReport,
  type Point,
  type Rect,
  type TakeoverEvent,
} from '@libredive/shared';
import { generateBezierPath } from '../safety/bezier.js';
import { EmergencyKillSwitch } from '../safety/kill-switch.js';
import { PhysicalTakeoverDetector } from '../safety/takeover.js';
import { redactBlackoutZones } from '../vision/blackout.js';
import { diffFrames, FrameRingBuffer } from '../vision/diff.js';
import {
  createSolidRgba,
  cropRgba,
  drawFilledRect,
  drawRectOutline,
  encodePng,
  hexToRgba,
  resizeRgba,
  type RawRgbaImage,
} from '../vision/png.js';
import {
  logicalToPhysical,
  resolveDisplayForPoint,
  type DisplayInfo,
  type ResolveDisplayOptions,
} from './displays.js';

export interface SimulatedWindow extends ForegroundWindowInfo {
  bounds: Rect;
  bgHex: string;
  accentHex: string;
}

export interface SimulatedActionLogEntry {
  kind: string;
  timestampMs: number;
  detail: Record<string, unknown>;
}

export interface SimulatedDriverOptions {
  width?: number;
  height?: number;
  dpiScale?: number;
  /** Optional multi-monitor topology for virtual desktop simulation & testing. */
  displays?: DisplayInfo[];
  mouseSpeed?: MouseSpeed;
  keepFocusMode?: KeepFocusMode;
  blackoutZones?: BlackoutZone[];
  initialWindows?: SimulatedWindow[];
  initialElements?: AccessibilityElement[];
}

const DEFAULT_SIMULATED_WINDOWS: SimulatedWindow[] = [
  {
    pid: 1001,
    windowId: 'sim-browser-1',
    title: 'LibreDive Docs — Chromium',
    appName: 'Chromium',
    url: 'https://docs.libredive.dev/guide',
    isSensitive: false,
    bounds: { x: 40, y: 40, width: 820, height: 640 },
    bgHex: '#F4F7FB',
    accentHex: '#2563EB',
  },
  {
    pid: 1002,
    windowId: 'sim-mail-1',
    title: 'Inbox — Mail Composer',
    appName: 'Mail',
    isSensitive: false,
    bounds: { x: 420, y: 120, width: 760, height: 580 },
    bgHex: '#FFFFFF',
    accentHex: '#0EA5E9',
  },
];

const DEFAULT_SIMULATED_ELEMENTS: AccessibilityElement[] = [
  {
    id: 1,
    role: 'textfield',
    name: 'Search docs',
    value: '',
    bounds: { x: 180, y: 88, width: 320, height: 36 },
    enabled: true,
    focused: false,
    actions: ['focus', 'setValue'],
    pid: 1001,
    windowId: 'sim-browser-1',
    appName: 'Chromium',
    isSensitive: false,
  },
  {
    id: 2,
    role: 'button',
    name: 'Export PNG',
    bounds: { x: 540, y: 88, width: 120, height: 36 },
    enabled: true,
    focused: false,
    actions: ['press', 'focus'],
    pid: 1001,
    windowId: 'sim-browser-1',
    appName: 'Chromium',
    isSensitive: false,
  },
  {
    id: 3,
    role: 'button',
    name: 'Send Email',
    bounds: { x: 1020, y: 620, width: 120, height: 40 },
    enabled: true,
    focused: false,
    actions: ['press', 'focus'],
    pid: 1002,
    windowId: 'sim-mail-1',
    appName: 'Mail',
    isSensitive: false,
  },
  {
    id: 4,
    role: 'password',
    name: 'Master Password',
    bounds: { x: 180, y: 200, width: 260, height: 36 },
    enabled: true,
    focused: false,
    actions: ['focus'],
    pid: 1001,
    windowId: 'sim-browser-1',
    appName: 'Chromium',
    isSensitive: true,
  },
];

/**
 * Deterministic Virtual Desktop Driver (`platform: 'sandbox'`):
 * Renders real synthetic RGBA/PNG desktop frames, tracks windows/elements/cursor/typing,
 * enforces blackout redaction, perceptual diffs, takeover detection, and double-Esc kill switch
 * with zero display dependency (ideal for unit tests & web-sandbox mirror).
 */
export class SimulatedDesktopDriver implements DesktopDriver {
  readonly platform = 'sandbox' as const;

  readonly width: number;
  readonly height: number;
  readonly dpiScale: number;
  readonly takeoverDetector: PhysicalTakeoverDetector;
  readonly killSwitch: EmergencyKillSwitch;
  readonly ringBuffer: FrameRingBuffer;

  private mouseSpeed: MouseSpeed;
  private keepFocusMode: KeepFocusMode;
  private defaultBlackoutZones: BlackoutZone[];
  private displays: DisplayInfo[];
  private windows: SimulatedWindow[];
  private elements: AccessibilityElement[];
  private activeWindowId: string;
  private cursor: Point = { x: 640, y: 400 };
  private frameCounter = 0;
  private lastLumaGrid: Uint8Array | null = null;
  private lastDHash: string | undefined;
  private heldInputsReleasedCount = 0;
  private readonly actionLog: SimulatedActionLogEntry[] = [];
  private customCanvasOverlay: ((img: RawRgbaImage) => void) | null = null;

  constructor(opts: SimulatedDriverOptions = {}) {
    this.width = opts.width ?? 1280;
    this.height = opts.height ?? 800;
    this.dpiScale = opts.dpiScale ?? 1;
    this.mouseSpeed = opts.mouseSpeed ?? 'balanced';
    this.keepFocusMode = opts.keepFocusMode ?? 'automatic';
    this.defaultBlackoutZones = [...(opts.blackoutZones ?? [])];
    this.displays =
      opts.displays && opts.displays.length > 0
        ? opts.displays.map((d) => ({
            ...d,
            bounds: { ...d.bounds },
            workArea: { ...d.workArea },
            physicalBounds: { ...d.physicalBounds },
          }))
        : [
            {
              id: 'sim-primary',
              name: 'Simulated Primary Display',
              primary: true,
              bounds: { x: 0, y: 0, width: this.width, height: this.height },
              workArea: { x: 0, y: 28, width: this.width, height: Math.max(1, this.height - 28) },
              physicalBounds: {
                x: 0,
                y: 0,
                width: Math.round(this.width * this.dpiScale),
                height: Math.round(this.height * this.dpiScale),
              },
              dpiScale: this.dpiScale,
              refreshRateHz: 60,
              rotation: 0,
              connected: true,
            },
          ];
    this.windows = (opts.initialWindows ?? DEFAULT_SIMULATED_WINDOWS).map((w) => ({
      ...w,
      bounds: { ...w.bounds },
    }));
    this.elements = (opts.initialElements ?? DEFAULT_SIMULATED_ELEMENTS).map((e) => ({
      ...e,
      bounds: { ...e.bounds },
    }));
    this.activeWindowId = this.windows[0]?.windowId ?? 'sim-root';

    this.takeoverDetector = new PhysicalTakeoverDetector();
    this.takeoverDetector.seedCursorPosition(this.cursor);
    this.killSwitch = new EmergencyKillSwitch({
      onReleaseModifiers: () => {
        void this.releaseAllHeldInputs();
      },
    });
    this.killSwitch.onEmergencyStop((event) => {
      this.takeoverDetector.emitTakeover(event);
    });
    this.ringBuffer = new FrameRingBuffer(12);
  }

  getDisplays(): DisplayInfo[] {
    return this.displays.map((d) => ({
      ...d,
      bounds: { ...d.bounds },
      workArea: { ...d.workArea },
      physicalBounds: { ...d.physicalBounds },
    }));
  }

  setDisplays(displays: readonly DisplayInfo[]): void {
    this.displays = displays.map((d) => ({
      ...d,
      bounds: { ...d.bounds },
      workArea: { ...d.workArea },
      physicalBounds: { ...d.physicalBounds },
    }));
  }

  resolveDisplayAt(point: Point, opts?: ResolveDisplayOptions): DisplayInfo | null {
    return resolveDisplayForPoint(point.x, point.y, this.displays, opts);
  }

  toPhysicalPoint(point: Point): Point {
    const target = resolveDisplayForPoint(point.x, point.y, this.displays, {
      fallbackToNearest: true,
    });
    if (!target) {
      return {
        x: Math.round(point.x * this.dpiScale),
        y: Math.round(point.y * this.dpiScale),
      };
    }
    return logicalToPhysical(point, target);
  }

  setMouseSpeed(speed: MouseSpeed): void {
    this.mouseSpeed = speed;
  }

  setKeepFocusMode(mode: KeepFocusMode): void {
    this.keepFocusMode = mode;
  }

  getKeepFocusMode(): KeepFocusMode {
    return this.keepFocusMode;
  }

  getActionLog(): readonly SimulatedActionLogEntry[] {
    return this.actionLog;
  }

  getHeldInputsReleasedCount(): number {
    return this.heldInputsReleasedCount;
  }

  /** Replaces virtual windows (useful for testing blackout apps/domains or focus changes). */
  setWindows(windows: SimulatedWindow[], activeWindowId?: string): void {
    this.windows = windows.map((w) => ({ ...w, bounds: { ...w.bounds } }));
    this.activeWindowId = activeWindowId ?? this.windows[0]?.windowId ?? 'sim-root';
  }

  /** Replaces virtual accessibility elements (useful for SoM / stale-guard tests). */
  setElements(elements: AccessibilityElement[]): void {
    this.elements = elements.map((e) => ({ ...e, bounds: { ...e.bounds } }));
  }

  /** Registers an optional custom painter called on each virtual frame render. */
  setCustomPainter(painter: ((img: RawRgbaImage) => void) | null): void {
    this.customCanvasOverlay = painter;
  }

  /** Simulates a physical human mouse move/click (untagged) for takeover tests. */
  simulateHumanPointer(x: number, y: number, timestampMs?: number): TakeoverEvent | null {
    this.cursor = { x, y };
    return this.takeoverDetector.handlePointerSample({ x, y, timestampMs });
  }

  /** Simulates a physical keyboard event (also fed to double-Esc kill switch). */
  simulateHumanKey(key: string, timestampMs?: number): TakeoverEvent | null {
    const ks = this.killSwitch.handleKeyDown(key, timestampMs);
    if (ks.triggered && ks.event) {
      return ks.event;
    }
    return this.takeoverDetector.handleKeyboardSample({ key, timestampMs });
  }

  async checkPermissions(): Promise<PermissionsReport> {
    return {
      screen: true,
      accessibility: true,
      microphone: true,
      notes: ['Simulated sandbox desktop driver active (zero OS dependencies).'],
    };
  }

  /** Renders the deterministic virtual desktop framebuffer to RGBA. */
  renderRawCanvas(): RawRgbaImage {
    const img = createSolidRgba(this.width, this.height, hexToRgba('#1E293B', 255));

    // Draw top menu bar
    drawFilledRect(img, { x: 0, y: 0, width: this.width, height: 28 }, hexToRgba('#0F172A', 255));

    // Draw windows
    for (const win of this.windows) {
      drawFilledRect(img, win.bounds, hexToRgba(win.bgHex, 255));
      drawFilledRect(
        img,
        { x: win.bounds.x, y: win.bounds.y, width: win.bounds.width, height: 32 },
        hexToRgba(win.accentHex, 255),
      );
      drawRectOutline(img, win.bounds, hexToRgba('#334155', 255), 2);
    }

    // Draw interactive elements
    for (const el of this.elements) {
      const fill =
        el.role === 'button'
          ? '#3B82F6'
          : el.role === 'password'
            ? '#FDE68A'
            : '#E2E8F0';
      drawFilledRect(img, el.bounds, hexToRgba(fill, 255));
      drawRectOutline(img, el.bounds, hexToRgba('#475569', 255), 1);
    }

    if (this.customCanvasOverlay) {
      this.customCanvasOverlay(img);
    }

    return img;
  }

  async captureFrame(opts: CaptureFrameOptions = {}): Promise<CapturedFrame> {
    let raw = this.renderRawCanvas();
    const zones = [...this.defaultBlackoutZones, ...(opts.blackoutZones ?? [])];

    // 1. On-device privacy blackout redaction BEFORE crop/encode/return
    const redactedResult = redactBlackoutZones(raw, {
      zones,
      windows: this.windows,
      elements: this.elements,
      includeDefaultZones: true,
    });
    raw = redactedResult.image;

    // 2. Optional ROI crop
    if (opts.roi) {
      raw = cropRgba(raw, opts.roi);
    }

    // 3. Optional maxDim downscale
    if (opts.maxDim && Math.max(raw.width, raw.height) > opts.maxDim) {
      const scale = opts.maxDim / Math.max(raw.width, raw.height);
      raw = resizeRgba(raw, Math.round(raw.width * scale), Math.round(raw.height * scale));
    }

    // 4. Perceptual diff against previous frame
    const prevInput = this.lastLumaGrid
      ? {
          width: raw.width,
          height: raw.height,
          lumaGrid64x36: this.lastLumaGrid,
          dHash: this.lastDHash,
        }
      : null;

    const diff = diffFrames(prevInput, raw);
    this.lastLumaGrid = diff.lumaGrid64x36;
    this.lastDHash = diff.dHash;

    const png = encodePng(raw);
    this.frameCounter += 1;

    const frame: CapturedFrame = {
      id: `sim-frame-${this.frameCounter}`,
      timestampMs: Date.now(),
      base64: png.toString('base64'),
      mimeType: 'image/png',
      width: raw.width,
      height: raw.height,
      logicalWidth: this.width,
      logicalHeight: this.height,
      dpiScale: this.dpiScale,
      dHash: diff.dHash,
      diffRatio: diff.diffRatio,
      dirtyRects: diff.dirtyRects,
      redactedZones: redactedResult.redactedZones,
      lumaGrid64x36: diff.lumaGrid64x36,
    };

    this.ringBuffer.push(frame);
    return frame;
  }

  async getAccessibilityTree(opts?: {
    pid?: number;
    maxDepth?: number;
  }): Promise<AccessibilityElement[]> {
    const filtered =
      opts?.pid !== undefined
        ? this.elements.filter((e) => e.pid === opts.pid)
        : this.elements;

    return filtered.map((e) => ({
      ...e,
      bounds: { ...e.bounds },
      value: e.isSensitive ? undefined : e.value,
    }));
  }

  async getForegroundWindow(): Promise<ForegroundWindowInfo> {
    const found =
      this.windows.find((w) => w.windowId === this.activeWindowId) ?? this.windows[0];
    if (!found) {
      return {
        pid: 0,
        windowId: 'sim-root',
        title: 'Desktop',
        appName: 'Desktop',
        isSensitive: false,
        bounds: { x: 0, y: 0, width: this.width, height: this.height },
      };
    }
    return {
      pid: found.pid,
      windowId: found.windowId,
      title: found.title,
      appName: found.appName,
      isSensitive: found.isSensitive,
      url: found.url,
      bounds: { ...found.bounds },
    };
  }

  async getCursorPosition(): Promise<Point> {
    return { ...this.cursor };
  }

  async invokeElement(
    elementId: number,
    action: 'press' | 'focus' | 'setValue',
    value?: string,
  ): Promise<ActionResult> {
    const start = performance.now();
    const el = this.elements.find((e) => e.id === elementId);
    if (!el) {
      return {
        ok: false,
        actionKind: `invoke:${action}`,
        latencyMs: performance.now() - start,
        delivery: 'sandbox',
        error: `Element #${elementId} not found`,
      };
    }

    if (action === 'focus') {
      for (const item of this.elements) {
        item.focused = item.id === elementId;
      }
    } else if (action === 'setValue' && value !== undefined) {
      el.value = el.isSensitive ? undefined : value;
      el.focused = true;
    } else if (action === 'press') {
      const center = getRectCenter(el.bounds);
      this.recordSyntheticCursor(center);
    }

    this.actionLog.push({
      kind: `invoke:${action}`,
      timestampMs: Date.now(),
      detail: { elementId, value: el.isSensitive ? '[REDACTED]' : value },
    });

    return {
      ok: true,
      actionKind: `invoke:${action}`,
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'a11y',
      cursorPosition: { ...this.cursor },
    };
  }

  async click(
    x: number,
    y: number,
    opts?: {
      button?: MouseButton;
      clicks?: 1 | 2 | 3;
      delivery?: 'background' | 'foreground';
      targetPid?: number;
    },
  ): Promise<ActionResult> {
    const start = performance.now();
    const target: Point = { x: Math.round(x), y: Math.round(y) };
    const path = generateBezierPath(this.cursor, target, { speed: this.mouseSpeed });
    this.recordSyntheticCursor(target);

    this.actionLog.push({
      kind: 'click',
      timestampMs: Date.now(),
      detail: {
        x: target.x,
        y: target.y,
        button: opts?.button ?? 'left',
        clicks: opts?.clicks ?? 1,
        delivery: opts?.delivery ?? 'foreground',
        waypoints: path.waypoints.length,
        magic: AGENT_EVENT_MAGIC,
      },
    });

    return {
      ok: true,
      actionKind: 'click',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  async moveCursor(x: number, y: number): Promise<ActionResult> {
    const start = performance.now();
    const target: Point = { x: Math.round(x), y: Math.round(y) };
    generateBezierPath(this.cursor, target, { speed: this.mouseSpeed });
    this.recordSyntheticCursor(target);

    this.actionLog.push({
      kind: 'move',
      timestampMs: Date.now(),
      detail: { x: target.x, y: target.y, magic: AGENT_EVENT_MAGIC },
    });

    return {
      ok: true,
      actionKind: 'move',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  async drag(from: Point, to: Point, opts?: { durationMs?: number }): Promise<ActionResult> {
    const start = performance.now();
    const path = generateBezierPath(from, to, {
      speed: this.mouseSpeed,
      durationMsOverride: opts?.durationMs,
    });
    this.recordSyntheticCursor(from);
    this.recordSyntheticCursor(to);

    this.actionLog.push({
      kind: 'drag',
      timestampMs: Date.now(),
      detail: { from, to, durationMs: path.durationMs, magic: AGENT_EVENT_MAGIC },
    });

    return {
      ok: true,
      actionKind: 'drag',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  async scroll(
    x: number,
    y: number,
    dx: number,
    dy: number,
    opts?: { targetPid?: number },
  ): Promise<ActionResult> {
    const start = performance.now();
    this.recordSyntheticCursor({ x: Math.round(x), y: Math.round(y) });

    this.actionLog.push({
      kind: 'scroll',
      timestampMs: Date.now(),
      detail: { x, y, dx, dy, targetPid: opts?.targetPid, magic: AGENT_EVENT_MAGIC },
    });

    return {
      ok: true,
      actionKind: 'scroll',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'sandbox',
      cursorPosition: { ...this.cursor },
    };
  }

  async typeText(
    text: string,
    opts?: { targetPid?: number; useClipboardPaste?: boolean },
  ): Promise<ActionResult> {
    const start = performance.now();
    this.takeoverDetector.recordSyntheticKeyboard();

    const focused = this.elements.find((e) => e.focused && e.role === 'textfield');
    if (focused && !focused.isSensitive) {
      focused.value = `${focused.value ?? ''}${text}`;
    }

    this.actionLog.push({
      kind: 'type',
      timestampMs: Date.now(),
      detail: {
        text,
        targetPid: opts?.targetPid,
        useClipboardPaste: Boolean(opts?.useClipboardPaste),
        magic: AGENT_EVENT_MAGIC,
      },
    });

    return {
      ok: true,
      actionKind: 'type',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'sandbox',
    };
  }

  async hotkey(keys: string[], opts?: { targetPid?: number }): Promise<ActionResult> {
    const start = performance.now();
    this.takeoverDetector.recordSyntheticKeyboard();

    this.actionLog.push({
      kind: 'hotkey',
      timestampMs: Date.now(),
      detail: { keys, targetPid: opts?.targetPid, magic: AGENT_EVENT_MAGIC },
    });

    return {
      ok: true,
      actionKind: 'hotkey',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'sandbox',
    };
  }

  async launchApp(appOrUrl: string): Promise<ActionResult> {
    const start = performance.now();
    const isUrl = /^https?:\/\//i.test(appOrUrl);
    if (isUrl && this.windows[0]) {
      this.windows[0].url = appOrUrl;
      this.activeWindowId = this.windows[0].windowId;
    } else {
      const existing = this.windows.find(
        (w) =>
          w.appName.toLowerCase().includes(appOrUrl.toLowerCase()) ||
          w.title.toLowerCase().includes(appOrUrl.toLowerCase()),
      );
      if (existing) {
        this.activeWindowId = existing.windowId;
      } else {
        const winId = `sim-app-${this.windows.length + 1}`;
        this.windows.push({
          pid: 2000 + this.windows.length,
          windowId: winId,
          title: appOrUrl,
          appName: appOrUrl,
          isSensitive: false,
          bounds: { x: 160, y: 120, width: 700, height: 480 },
          bgHex: '#F8FAFC',
          accentHex: '#6366F1',
        });
        this.activeWindowId = winId;
      }
    }

    this.actionLog.push({
      kind: 'launchApp',
      timestampMs: Date.now(),
      detail: { appOrUrl },
    });

    return {
      ok: true,
      actionKind: 'launchApp',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'sandbox',
    };
  }

  async focusWindow(windowId: string | number): Promise<void> {
    const key = String(windowId);
    const match = this.windows.find(
      (w) =>
        w.windowId === key ||
        String(w.pid) === key ||
        w.appName.toLowerCase() === key.toLowerCase(),
    );
    if (match) {
      this.activeWindowId = match.windowId;
    }
    this.actionLog.push({
      kind: 'focusWindow',
      timestampMs: Date.now(),
      detail: { windowId: key },
    });
  }

  setTakeoverWhitelistRects(rects: Rect[]): void {
    this.takeoverDetector.setWhitelistRects(rects);
  }

  onPhysicalTakeover(handler: (event: TakeoverEvent) => void): () => void {
    return this.takeoverDetector.onTakeover(handler);
  }

  async releaseAllHeldInputs(): Promise<void> {
    this.heldInputsReleasedCount += 1;
    this.actionLog.push({
      kind: 'releaseAllHeldInputs',
      timestampMs: Date.now(),
      detail: { modifiers: ['Control', 'Shift', 'Alt', 'Meta'] },
    });
  }

  private recordSyntheticCursor(target: Point): void {
    this.takeoverDetector.recordSyntheticMove(target);
    this.cursor = { x: Math.round(target.x), y: Math.round(target.y) };
    // Simulate tagged synthetic OS echo to confirm zero false takeover
    this.takeoverDetector.handlePointerSample({
      x: this.cursor.x,
      y: this.cursor.y,
      eventTag: AGENT_EVENT_MAGIC,
    });
  }
}
