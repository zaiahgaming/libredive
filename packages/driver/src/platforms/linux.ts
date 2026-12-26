import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DEFAULT_BLACKOUT_APPS,
  LOCAL_PROVIDER_PORTS,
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
import { isIncognitoWindow, redactBlackoutZones } from '../vision/blackout.js';
import { diffFrames, FrameRingBuffer } from '../vision/diff.js';
import { cropRgba, decodePng, encodePng, resizeRgba } from '../vision/png.js';
import { ChromeCdpA11yBridge } from './cdp-a11y.js';
import { queryLinuxDisplays, type DisplayInfo } from './displays.js';

const execFileAsync = promisify(execFile);

export interface LinuxDriverOptions {
  /** X11 DISPLAY string (defaults to process.env.DISPLAY ?? ':0'). */
  display?: string;
  /** Logical display DPI scale factor (default: 1). */
  dpiScale?: number;
  /** Cursor glide speed setting (default: 'balanced'). */
  mouseSpeed?: MouseSpeed;
  /** Keep Focus in Skydive focus restoration policy (default: 'automatic'). */
  keepFocusMode?: KeepFocusMode;
  /** Optional X11 window ID of LibreDive's PillWindow for focus restoration. */
  pillWindowId?: string;
  /** Optional Chrome CDP remote debugging port (default: 9222). */
  cdpPort?: number;
  /** Enable Chrome CDP A11y bridge when browser is focused (default: true). */
  enableCdpBridge?: boolean;
  /** Default blackout zones always applied during capture. */
  blackoutZones?: BlackoutZone[];
  /** Screen rects excluded from perceptual diffing (e.g., PillWindow on X11). */
  selfExcludeRects?: Rect[];
  /** Command execution timeout in ms (default: 4000). */
  commandTimeoutMs?: number;
}

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const ATSPI_SCRIPT_PATH = resolve(MODULE_DIR, 'atspi_dump.py');

const XDOTOOL_KEY_MAP: Record<string, string> = {
  ctrl: 'Control_L',
  control: 'Control_L',
  shift: 'Shift_L',
  alt: 'Alt_L',
  option: 'Alt_L',
  meta: 'Super_L',
  super: 'Super_L',
  cmd: 'Super_L',
  command: 'Super_L',
  commandorcontrol: 'Control_L',
  enter: 'Return',
  return: 'Return',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  space: 'space',
  backspace: 'BackSpace',
  delete: 'Delete',
  del: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'Page_Up',
  pagedown: 'Page_Down',
};

function mapMouseButtonToX11(button: MouseButton = 'left'): string {
  switch (button) {
    case 'left':
      return '1';
    case 'middle':
      return '2';
    case 'right':
      return '3';
  }
}

export function mapKeysToXdotoolCombo(keys: readonly string[]): string {
  return keys
    .map((k) => {
      const clean = k.trim();
      const mapped = XDOTOOL_KEY_MAP[clean.toLowerCase()];
      return mapped ?? clean;
    })
    .join('+');
}

/** Normalizes CRLF -> LF and strips NUL bytes that crash Node execFile / X11 xdotool. */
export function sanitizeLinuxTypeText(text: string): string {
  return text.replace(/\0/g, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/**
 * Returns true when Linux text entry should route through `xclip` + `Ctrl+V` instead of
 * raw `xdotool type` (e.g., explicit paste, non-ASCII/emoji, newlines, or long blocks).
 */
export function shouldUseLinuxClipboardPaste(text: string, explicit?: boolean): boolean {
  if (explicit) return true;
  if (text.length > 80) return true;
  // Non-ASCII (accented Unicode, CJK, emoji) or multiline strings paste far more reliably via xclip
  return /[^\x20-\x7e]/.test(text);
}

/**
 * Builds injection-proof `xdotool type` argv with `--` terminator so text starting with `-`
 * (e.g. `--clearmodifiers` or `-evil`) is never interpreted as an xdotool flag.
 */
export function buildLinuxTypeArgs(text: string): string[] {
  const safeText = sanitizeLinuxTypeText(text);
  return ['type', '--clearmodifiers', '--delay', '4', '--', safeText];
}

function escapeXdotoolRegex(name: string): string {
  return name.replace(/[.+?^${}()|[\]\\*]/g, '\\$&');
}

/**
 * Builds injection-proof `xdotool search` argv with `--` terminator and escaped regex
 * so window names starting with `-` or containing regex metacharacters cannot inject flags.
 */
export function buildLinuxWindowSearchArgs(name: string): string[] {
  const clean = name.replace(/[\0\r\n]/g, '').trim();
  return ['search', '--onlyvisible', '--name', '--', escapeXdotoolRegex(clean)];
}

const DISALLOWED_LINUX_SCHEMES = /^(?:javascript|data|file|vbscript):/i;

/** Validates Linux launchApp / open_url targets against control chars, unsafe schemes, and dash flags. */
export function buildLinuxLaunchCommand(appOrUrl: string): {
  kind: 'open_url' | 'launchApp';
  command: string;
  args: string[];
  target: string;
} {
  const trimmed = appOrUrl.trim();
  if (!trimmed) {
    throw new Error('Launch target must not be empty');
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new Error('Launch target contains forbidden control characters');
  }
  if (DISALLOWED_LINUX_SCHEMES.test(trimmed)) {
    throw new Error(`Launch target uses disallowed URI scheme: ${trimmed.split(':')[0]}`);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return { kind: 'open_url', command: 'xdg-open', args: [trimmed], target: trimmed };
  }
  if (trimmed.startsWith('-')) {
    throw new Error('Application executable name must not start with "-"');
  }
  return { kind: 'launchApp', command: trimmed, args: [], target: trimmed };
}

/** Formats actionable Linux X11/Wayland permission and dependency diagnostics. */
export function formatLinuxPermissionDiagnostics(status: {
  display: string;
  waylandDisplay?: string;
  hasFfmpeg: boolean;
  hasXdotool: boolean;
  hasPython: boolean;
  hasXclip?: boolean;
  displayReachable: boolean;
  displayError?: string;
}): string[] {
  const notes: string[] = [];
  if (!status.display && status.waylandDisplay) {
    notes.push(
      `Wayland session detected (WAYLAND_DISPLAY=${status.waylandDisplay}) without XWayland DISPLAY: launch with XWayland (--ozone-platform=x11) or grant XDG RemoteDesktop/ScreenCast portal access.`,
    );
  } else if (!status.display) {
    notes.push('No DISPLAY environment variable detected. Set DISPLAY (e.g. :0 or Xvfb :100 -noreset).');
  }
  if (!status.hasFfmpeg) notes.push('ffmpeg not found (required for x11grab screen capture).');
  if (!status.hasXdotool) notes.push('xdotool not found (required for X11 input dispatch).');
  if (!status.hasPython) notes.push('python3 not found (required for AT-SPI2 helper).');
  if (status.hasXclip === false) {
    notes.push('xclip not found (optional; install xclip for reliable Unicode/emoji clipboard paste).');
  }
  if (status.display && status.hasXdotool && !status.displayReachable) {
    notes.push(
      `Permission denied or unreachable X11 display ${status.display}${status.displayError ? `: ${status.displayError}` : ''} (check xhost/XAUTHORITY).`,
    );
  }
  if (status.displayReachable && status.hasFfmpeg) {
    notes.push(`Linux X11 driver ready on DISPLAY=${status.display}.`);
  }
  return notes;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolveTimer) => setTimeout(resolveTimer, ms));
}

function resolvePythonBin(): string {
  // Prefer system /usr/bin/python3 where Ubuntu's python3-gi / Atspi bindings live
  if (existsSync('/usr/bin/python3')) {
    return '/usr/bin/python3';
  }
  return 'python3';
}

/**
 * Full-featured Linux X11/XWayland DesktopDriver:
 * - Zero-disk-I/O screen capture via `ffmpeg -f x11grab` -> PNG pipe
 * - On-device `#0A0B0E` blackout redaction + 64x36 perceptual diffing before frames leave driver
 * - Hybrid AT-SPI2 (`atspi_dump.py`) + Chrome CDP (`Accessibility.getFullAXTree`) A11y tree
 * - `xdotool` actuation with smooth Bézier cursor glide, `KeepFocusMode`, and 80ms takeover deadband
 * - `<15ms` EmergencyKillSwitch + full modifier/button key-up release
 */
export class LinuxDesktopDriver implements DesktopDriver {
  readonly platform = 'linux' as const;

  readonly display: string;
  readonly dpiScale: number;
  readonly takeoverDetector: PhysicalTakeoverDetector;
  readonly killSwitch: EmergencyKillSwitch;
  readonly ringBuffer: FrameRingBuffer;
  readonly cdpBridge: ChromeCdpA11yBridge;

  private mouseSpeed: MouseSpeed;
  private keepFocusMode: KeepFocusMode;
  private pillWindowId?: string;
  private lastPillKeystrokeMs = 0;
  private readonly enableCdpBridge: boolean;
  private readonly defaultBlackoutZones: BlackoutZone[];
  private selfExcludeRects: Rect[];
  private readonly commandTimeoutMs: number;

  private frameCounter = 0;
  private lastLumaGrid: Uint8Array | null = null;
  private lastDHash: string | undefined;
  private cachedElements: Map<number, AccessibilityElement> = new Map();
  private takeoverPollTimer: ReturnType<typeof setInterval> | null = null;
  private atspiCooldownUntilMs = 0;

  constructor(opts: LinuxDriverOptions = {}) {
    this.display = opts.display ?? process.env.DISPLAY ?? ':0';
    this.dpiScale = opts.dpiScale ?? 1;
    this.mouseSpeed = opts.mouseSpeed ?? 'balanced';
    this.keepFocusMode = opts.keepFocusMode ?? 'automatic';
    this.pillWindowId = opts.pillWindowId;
    this.enableCdpBridge = opts.enableCdpBridge ?? true;
    this.defaultBlackoutZones = [...(opts.blackoutZones ?? [])];
    this.selfExcludeRects = [...(opts.selfExcludeRects ?? [])];
    this.commandTimeoutMs = opts.commandTimeoutMs ?? 4000;

    this.takeoverDetector = new PhysicalTakeoverDetector();
    this.killSwitch = new EmergencyKillSwitch({
      onReleaseModifiers: () => this.releaseAllHeldInputs(),
    });
    this.killSwitch.onEmergencyStop((event) => {
      this.takeoverDetector.emitTakeover(event);
    });
    this.ringBuffer = new FrameRingBuffer(12);
    this.cdpBridge = new ChromeCdpA11yBridge({
      port: opts.cdpPort ?? LOCAL_PROVIDER_PORTS.chromeCdp,
    });
  }

  setMouseSpeed(speed: MouseSpeed): void {
    this.mouseSpeed = speed;
  }

  setKeepFocusMode(mode: KeepFocusMode): void {
    this.keepFocusMode = mode;
  }

  setPillWindowId(windowId: string | undefined): void {
    this.pillWindowId = windowId;
  }

  /** Called by PillWindow whenever user types in the capsule (enables KeepFocus 'automatic'). */
  notePillKeystroke(timestampMs = Date.now()): void {
    this.lastPillKeystrokeMs = timestampMs;
  }

  setSelfExcludeRects(rects: readonly Rect[]): void {
    this.selfExcludeRects = rects.map((r) => ({ ...r }));
  }

  /** Starts background X11 cursor polling for physical human takeover detection. */
  startTakeoverMonitor(intervalMs = 40): void {
    this.stopTakeoverMonitor();
    this.takeoverPollTimer = setInterval(() => {
      void this.getCursorPosition()
        .then((pos) => {
          this.takeoverDetector.handlePointerSample({ x: pos.x, y: pos.y });
        })
        .catch(() => {
          // Ignore transient X11 poll errors
        });
    }, Math.max(16, intervalMs));
  }

  stopTakeoverMonitor(): void {
    if (this.takeoverPollTimer) {
      clearInterval(this.takeoverPollTimer);
      this.takeoverPollTimer = null;
    }
  }

  async checkPermissions(): Promise<PermissionsReport> {
    const hasDisplay = Boolean(this.display);
    const [hasFfmpeg, hasXdotool, hasPython, hasXclip] = await Promise.all([
      this.commandExists('ffmpeg'),
      this.commandExists('xdotool'),
      this.commandExists(resolvePythonBin()),
      this.commandExists('xclip'),
    ]);

    let displayReachable = false;
    let displayError: string | undefined;
    if (hasDisplay && hasXdotool) {
      try {
        await this.execText('xdotool', ['getdisplaygeometry']);
        displayReachable = true;
      } catch (err) {
        displayError = err instanceof Error ? err.message : String(err);
      }
    }

    const notes = formatLinuxPermissionDiagnostics({
      display: this.display,
      waylandDisplay: process.env.WAYLAND_DISPLAY,
      hasFfmpeg,
      hasXdotool,
      hasPython,
      hasXclip,
      displayReachable,
      displayError,
    });

    return {
      screen: displayReachable && hasFfmpeg,
      accessibility: hasPython && existsSync(ATSPI_SCRIPT_PATH),
      microphone: existsSync('/dev/snd'),
      notes,
    };
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    const parsed = await queryLinuxDisplays(this.display, this.commandTimeoutMs);
    if (parsed.length > 0) {
      return parsed;
    }
    const dims = await this.getScreenDimensions();
    const logicalW = Math.round(dims.width / this.dpiScale);
    const logicalH = Math.round(dims.height / this.dpiScale);
    return [
      {
        id: this.display,
        name: `X11 ${this.display}`,
        primary: true,
        bounds: { x: 0, y: 0, width: logicalW, height: logicalH },
        workArea: { x: 0, y: 0, width: logicalW, height: logicalH },
        physicalBounds: { x: 0, y: 0, width: dims.width, height: dims.height },
        dpiScale: this.dpiScale,
        rotation: 0,
        connected: true,
      },
    ];
  }

  async getScreenDimensions(): Promise<{ width: number; height: number }> {
    try {
      const out = await this.execText('xdotool', ['getdisplaygeometry']);
      const parts = out.trim().split(/\s+/);
      const w = Number.parseInt(parts[0] ?? '', 10);
      const h = Number.parseInt(parts[1] ?? '', 10);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        return { width: w, height: h };
      }
    } catch {
      // Fallback to xrandr
    }

    try {
      const out = await this.execText('xrandr', ['--current']);
      const match = out.match(/current\s+(\d+)\s+x\s+(\d+)/i);
      if (match?.[1] && match[2]) {
        return {
          width: Number.parseInt(match[1], 10),
          height: Number.parseInt(match[2], 10),
        };
      }
    } catch {
      // Fallback default
    }

    return { width: 1280, height: 800 };
  }

  async captureFrame(opts: CaptureFrameOptions = {}): Promise<CapturedFrame> {
    const dims = await this.getScreenDimensions();
    const physicalWidth = dims.width;
    const physicalHeight = dims.height;

    // On high-DPI / multi-monitor X11 desktops (e.g. 6144x3456), grabbing an unscaled 21MP PNG
    // and decoding it in JS stalls the event loop and times out. Downscale natively inside ffmpeg
    // to 768px max when no explicit ROI crop is requested for 3x faster capture & vision prefill.
    const targetMaxDim = opts.maxDim ?? (physicalWidth > 1920 || physicalHeight > 1200 ? 768 : 0);
    const shouldPreScale =
      !opts.roi && targetMaxDim > 0 && Math.max(physicalWidth, physicalHeight) > targetMaxDim;
    const preScaleRatio = shouldPreScale
      ? targetMaxDim / Math.max(physicalWidth, physicalHeight)
      : 1;

    const ffmpegArgs = [
      '-loglevel',
      'error',
      '-f',
      'x11grab',
      '-video_size',
      `${physicalWidth}x${physicalHeight}`,
      '-i',
      `${this.display}+0,0`,
      '-frames:v',
      '1',
    ];
    if (shouldPreScale) {
      const scaledW = Math.max(2, Math.round(physicalWidth * preScaleRatio) & ~1);
      const scaledH = Math.max(2, Math.round(physicalHeight * preScaleRatio) & ~1);
      ffmpegArgs.push('-vf', `scale=${scaledW}:${scaledH}`);
    }
    ffmpegArgs.push('-f', 'image2pipe', '-vcodec', 'png', '-compression_level', '1', 'pipe:1');

    const pngBuf = await this.execBuffer('ffmpeg', ffmpegArgs);

    let rgba = decodePng(pngBuf);
    const fgWindow = await this.getForegroundWindow().catch(() => null);
    const rawZones = [...this.defaultBlackoutZones, ...(opts.blackoutZones ?? [])];
    const scaleRect = (r: Rect): Rect =>
      preScaleRatio === 1
        ? r
        : {
            x: Math.round(r.x * preScaleRatio),
            y: Math.round(r.y * preScaleRatio),
            width: Math.max(1, Math.round(r.width * preScaleRatio)),
            height: Math.max(1, Math.round(r.height * preScaleRatio)),
          };
    const zones =
      preScaleRatio === 1
        ? rawZones
        : rawZones.map((z) => (z.rect ? { ...z, rect: scaleRect(z.rect) } : z));
    const scaledFgWindow =
      fgWindow && preScaleRatio !== 1 && fgWindow.bounds
        ? { ...fgWindow, bounds: scaleRect(fgWindow.bounds) }
        : fgWindow;
    const scaledElements =
      preScaleRatio === 1
        ? Array.from(this.cachedElements.values())
        : Array.from(this.cachedElements.values()).map((el) => ({
            ...el,
            bounds: scaleRect(el.bounds),
          }));

    // 1. On-device privacy blackout redaction BEFORE frame leaves capture memory
    const redacted = redactBlackoutZones(rgba, {
      zones,
      windows: scaledFgWindow ? [scaledFgWindow] : [],
      elements: scaledElements,
      includeDefaultZones: true,
    });
    rgba = redacted.image;

    // 2. Optional ROI crop
    if (opts.roi) {
      rgba = cropRgba(rgba, opts.roi);
    }

    // 3. Optional maxDim resize (if not already downscaled by ffmpeg)
    if (opts.maxDim && Math.max(rgba.width, rgba.height) > opts.maxDim) {
      const scale = opts.maxDim / Math.max(rgba.width, rgba.height);
      rgba = resizeRgba(rgba, Math.round(rgba.width * scale), Math.round(rgba.height * scale));
    }

    // 4. Perceptual diff excluding self PillWindow rects on X11
    const prevInput = this.lastLumaGrid
      ? {
          width: rgba.width,
          height: rgba.height,
          lumaGrid64x36: this.lastLumaGrid,
          dHash: this.lastDHash,
        }
      : null;

    const diff = diffFrames(prevInput, rgba, {
      excludeRects: this.selfExcludeRects,
    });
    this.lastLumaGrid = diff.lumaGrid64x36;
    this.lastDHash = diff.dHash;

    // Re-encode PNG only if blackout, crop, or resize altered the original buffer
    const finalPng =
      redacted.redactedZones.length > 0 || opts.roi || opts.maxDim
        ? encodePng(rgba)
        : pngBuf;

    this.frameCounter += 1;
    const frame: CapturedFrame = {
      id: `linux-frame-${this.frameCounter}`,
      timestampMs: Date.now(),
      base64: finalPng.toString('base64'),
      mimeType: 'image/png',
      width: rgba.width,
      height: rgba.height,
      logicalWidth: Math.round(physicalWidth / this.dpiScale),
      logicalHeight: Math.round(physicalHeight / this.dpiScale),
      dpiScale: this.dpiScale,
      dHash: diff.dHash,
      diffRatio: diff.diffRatio,
      dirtyRects: diff.dirtyRects,
      redactedZones: redacted.redactedZones,
      lumaGrid64x36: diff.lumaGrid64x36,
    };

    this.ringBuffer.push(frame);
    return frame;
  }

  async getAccessibilityTree(opts?: {
    pid?: number;
    maxDepth?: number;
  }): Promise<AccessibilityElement[]> {
    // 1. Prefer Chrome CDP bridge when available and browser is active (99% web precision)
    if (this.enableCdpBridge) {
      try {
        const fg = await this.getForegroundWindow().catch(() => null);
        const isBrowser =
          !fg ||
          /chrome|chromium|brave|edge|arc|electron/i.test(`${fg.appName} ${fg.title}`);
        if (isBrowser && (await this.cdpBridge.isAvailable())) {
          const cdpElements = await this.cdpBridge.getAccessibilityTree({
            viewportOrigin: fg?.bounds ? { x: fg.bounds.x, y: fg.bounds.y } : undefined,
          });
          if (cdpElements.length > 0) {
            this.updateElementCache(cdpElements);
            return cdpElements;
          }
        }
      } catch {
        // Fall through cleanly to AT-SPI2 / xdotool
      }
    }

    // 2. Linux AT-SPI2 Python helper with xdotool/xprop window fallback
    // If AT-SPI2 recently timed out or has no live bus socket, skip for 60s instead of burning 4s per turn.
    if (Date.now() < this.atspiCooldownUntilMs) {
      return [];
    }

    const args = [ATSPI_SCRIPT_PATH];
    if (opts?.pid !== undefined) {
      args.push('--pid', String(opts.pid));
    }
    if (opts?.maxDepth !== undefined) {
      args.push('--max-depth', String(opts.maxDepth));
    }

    try {
      const { stdout } = await execFileAsync(resolvePythonBin(), args, {
        env: this.buildEnv(),
        timeout: Math.min(this.commandTimeoutMs, 800),
        maxBuffer: 10 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout || '[]') as AccessibilityElement[];
      if (Array.isArray(parsed)) {
        this.updateElementCache(parsed);
        return parsed;
      }
    } catch {
      // Back off 60s when AT-SPI2 bus is unreachable or hangs so turns stay snappy.
      this.atspiCooldownUntilMs = Date.now() + 60_000;
    }

    return [];
  }

  async getForegroundWindow(): Promise<ForegroundWindowInfo> {
    try {
      const wid = (await this.execText('xdotool', ['getactivewindow'])).trim();
      if (!wid) {
        return this.emptyForegroundWindow();
      }
      const [titleRaw, pidRaw, geomRaw] = await Promise.all([
        this.execText('xdotool', ['getwindowname', wid]).catch(() => ''),
        this.execText('xdotool', ['getwindowpid', wid]).catch(() => '0'),
        this.execText('xdotool', ['getwindowgeometry', '--shell', wid]).catch(() => ''),
      ]);

      const title = titleRaw.trim() || `Window ${wid}`;
      const pid = Number.parseInt(pidRaw.trim(), 10) || 0;
      const bounds = this.parseXdotoolGeometry(geomRaw);
      const appName = await this.resolveWindowAppName(wid, title);
      const isSensitive =
        isIncognitoWindow(title) ||
        DEFAULT_BLACKOUT_APPS.some((app) =>
          `${appName} ${title}`.toLowerCase().includes(app.toLowerCase()),
        );

      return {
        pid,
        windowId: wid,
        title,
        appName,
        isSensitive,
        bounds,
      };
    } catch {
      return this.emptyForegroundWindow();
    }
  }

  async getCursorPosition(): Promise<Point> {
    const out = await this.execText('xdotool', ['getmouselocation', '--shell']);
    const kv = this.parseShellKv(out);
    const x = Number.parseInt(kv.X ?? '0', 10) || 0;
    const y = Number.parseInt(kv.Y ?? '0', 10) || 0;
    return {
      x: Math.round(x / this.dpiScale),
      y: Math.round(y / this.dpiScale),
    };
  }

  async invokeElement(
    elementId: number,
    action: 'press' | 'focus' | 'setValue',
    value?: string,
  ): Promise<ActionResult> {
    const start = performance.now();
    const el = this.cachedElements.get(elementId);
    if (!el) {
      return {
        ok: false,
        actionKind: `invoke:${action}`,
        latencyMs: performance.now() - start,
        error: `Element #${elementId} not found in A11y cache`,
      };
    }

    const center = getRectCenter(el.bounds);
    if (action === 'press') {
      return this.click(center.x, center.y, { delivery: 'foreground', targetPid: el.pid });
    }
    if (action === 'focus') {
      if (el.windowId && /^\d+$/.test(el.windowId)) {
        await this.focusWindow(el.windowId);
      } else {
        await this.click(center.x, center.y, { delivery: 'foreground', targetPid: el.pid });
      }
      return {
        ok: true,
        actionKind: 'invoke:focus',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'a11y',
      };
    }

    // setValue: click to focus, clear, type text
    await this.click(center.x, center.y, { delivery: 'foreground', targetPid: el.pid });
    await this.hotkey(['ctrl', 'a'], { targetPid: el.pid });
    if (value !== undefined) {
      return this.typeText(value, { targetPid: el.pid });
    }
    return {
      ok: true,
      actionKind: 'invoke:setValue',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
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
    const button = opts?.button ?? 'left';
    const clicks = opts?.clicks ?? 1;

    // Optional background CDP delivery when requested and Chrome CDP is open
    if (opts?.delivery === 'background' && this.enableCdpBridge) {
      try {
        const sent = await this.cdpBridge.dispatchClick(x, y, button, clicks);
        if (sent) {
          return {
            ok: true,
            actionKind: 'click',
            latencyMs: Math.round((performance.now() - start) * 100) / 100,
            delivery: 'cdp',
            cursorPosition: { x: Math.round(x), y: Math.round(y) },
          };
        }
      } catch {
        // Fallback to X11 xdotool
      }
    }

    const restoreFocusWid = await this.captureFocusToRestore();
    try {
      await this.glideCursorTo({ x, y });
      const btn = mapMouseButtonToX11(button);
      const args =
        clicks > 1 ? ['click', '--repeat', String(clicks), '--delay', '50', btn] : ['click', btn];
      this.takeoverDetector.recordSyntheticMove({ x: Math.round(x), y: Math.round(y) });
      await this.execText('xdotool', args);

      return {
        ok: true,
        actionKind: 'click',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'foreground',
        cursorPosition: { x: Math.round(x), y: Math.round(y) },
      };
    } catch (err) {
      return {
        ok: false,
        actionKind: 'click',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await this.restoreFocusIfNeeded(restoreFocusWid);
    }
  }

  async moveCursor(x: number, y: number): Promise<ActionResult> {
    const start = performance.now();
    try {
      await this.glideCursorTo({ x, y });
      return {
        ok: true,
        actionKind: 'move',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'foreground',
        cursorPosition: { x: Math.round(x), y: Math.round(y) },
      };
    } catch (err) {
      return {
        ok: false,
        actionKind: 'move',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async drag(from: Point, to: Point, opts?: { durationMs?: number }): Promise<ActionResult> {
    const start = performance.now();
    const restoreFocusWid = await this.captureFocusToRestore();
    try {
      await this.glideCursorTo(from);
      this.takeoverDetector.recordSyntheticMove(from);
      await this.execText('xdotool', ['mousedown', '1']);

      const path = generateBezierPath(from, to, {
        speed: this.mouseSpeed,
        durationMsOverride: opts?.durationMs,
      });
      for (const wp of path.waypoints) {
        if (wp.delayMs > 0) await sleep(wp.delayMs);
        const px = Math.round(wp.x * this.dpiScale);
        const py = Math.round(wp.y * this.dpiScale);
        this.takeoverDetector.recordSyntheticMove({ x: wp.x, y: wp.y });
        await this.execText('xdotool', ['mousemove', String(px), String(py)]);
      }

      this.takeoverDetector.recordSyntheticMove(to);
      await this.execText('xdotool', ['mouseup', '1']);

      return {
        ok: true,
        actionKind: 'drag',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'foreground',
        cursorPosition: { x: Math.round(to.x), y: Math.round(to.y) },
      };
    } catch (err) {
      await this.execText('xdotool', ['mouseup', '1']).catch(() => {});
      return {
        ok: false,
        actionKind: 'drag',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await this.restoreFocusIfNeeded(restoreFocusWid);
    }
  }

  async scroll(
    x: number,
    y: number,
    dx: number,
    dy: number,
    _opts?: { targetPid?: number },
  ): Promise<ActionResult> {
    const start = performance.now();
    const restoreFocusWid = await this.captureFocusToRestore();
    try {
      await this.glideCursorTo({ x, y });
      if (dy !== 0) {
        const button = dy > 0 ? '5' : '4'; // X11 button 5 = scroll down, 4 = scroll up
        const ticks = Math.max(1, Math.min(20, Math.round(Math.abs(dy))));
        this.takeoverDetector.recordSyntheticMove({ x: Math.round(x), y: Math.round(y) });
        await this.execText('xdotool', ['click', '--repeat', String(ticks), button]);
      }
      if (dx !== 0) {
        const button = dx > 0 ? '7' : '6'; // X11 button 7 = right, 6 = left
        const ticks = Math.max(1, Math.min(20, Math.round(Math.abs(dx))));
        this.takeoverDetector.recordSyntheticMove({ x: Math.round(x), y: Math.round(y) });
        await this.execText('xdotool', ['click', '--repeat', String(ticks), button]);
      }
      return {
        ok: true,
        actionKind: 'scroll',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'foreground',
        cursorPosition: { x: Math.round(x), y: Math.round(y) },
      };
    } catch (err) {
      return {
        ok: false,
        actionKind: 'scroll',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await this.restoreFocusIfNeeded(restoreFocusWid);
    }
  }

  async typeText(
    text: string,
    opts?: { targetPid?: number; useClipboardPaste?: boolean },
  ): Promise<ActionResult> {
    const start = performance.now();
    const restoreFocusWid = await this.captureFocusToRestore();
    try {
      const safeText = sanitizeLinuxTypeText(text);
      this.takeoverDetector.recordSyntheticKeyboard(
        Date.now(),
        Math.max(120, safeText.length * 8),
      );

      if (
        shouldUseLinuxClipboardPaste(safeText, opts?.useClipboardPaste) &&
        (await this.commandExists('xclip'))
      ) {
        await this.copyToClipboard(safeText);
        await this.execText('xdotool', ['key', '--clearmodifiers', 'ctrl+v']);
      } else {
        await this.execText('xdotool', buildLinuxTypeArgs(safeText));
      }

      return {
        ok: true,
        actionKind: 'type',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'foreground',
      };
    } catch (err) {
      return {
        ok: false,
        actionKind: 'type',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await this.restoreFocusIfNeeded(restoreFocusWid);
    }
  }

  async hotkey(keys: string[], _opts?: { targetPid?: number }): Promise<ActionResult> {
    const start = performance.now();
    const restoreFocusWid = await this.captureFocusToRestore();
    try {
      const combo = mapKeysToXdotoolCombo(keys);
      this.takeoverDetector.recordSyntheticKeyboard();
      await this.execText('xdotool', ['key', '--clearmodifiers', '--', combo]);
      return {
        ok: true,
        actionKind: 'hotkey',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'foreground',
      };
    } catch (err) {
      return {
        ok: false,
        actionKind: 'hotkey',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await this.restoreFocusIfNeeded(restoreFocusWid);
    }
  }

  async launchApp(appOrUrl: string): Promise<ActionResult> {
    const start = performance.now();
    try {
      const spec = buildLinuxLaunchCommand(appOrUrl);
      if (spec.kind === 'open_url') {
        const child = spawn(spec.command, spec.args, {
          detached: true,
          stdio: 'ignore',
          env: this.buildEnv(),
        });
        child.unref();
        return {
          ok: true,
          actionKind: 'open_url',
          latencyMs: Math.round((performance.now() - start) * 100) / 100,
          delivery: 'foreground',
        };
      }

      // First try focusing an already running window matching the app name
      const foundWid = await this.findWindowByName(spec.target);
      if (foundWid) {
        await this.focusWindow(foundWid);
        return {
          ok: true,
          actionKind: 'focus_app',
          latencyMs: Math.round((performance.now() - start) * 100) / 100,
          delivery: 'foreground',
        };
      }

      // Otherwise spawn detached process cleanly (zero shell interpretation)
      const child = spawn(spec.command, spec.args, {
        detached: true,
        stdio: 'ignore',
        env: this.buildEnv(),
      });
      child.unref();

      return {
        ok: true,
        actionKind: 'launchApp',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        delivery: 'foreground',
      };
    } catch (err) {
      return {
        ok: false,
        actionKind: 'launchApp',
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async focusWindow(windowId: string | number): Promise<void> {
    const key = String(windowId).trim();
    if (!key) return;

    if (/^\d+$/.test(key)) {
      await this.execText('xdotool', ['windowactivate', '--sync', key]).catch(async () => {
        await this.execText('xdotool', ['windowfocus', '--sync', key]);
      });
      return;
    }

    const foundWid = await this.findWindowByName(key);
    if (foundWid) {
      await this.execText('xdotool', ['windowactivate', '--sync', foundWid]).catch(async () => {
        await this.execText('xdotool', ['windowfocus', '--sync', foundWid]);
      });
    }
  }

  setTakeoverWhitelistRects(rects: Rect[]): void {
    this.takeoverDetector.setWhitelistRects(rects);
  }

  onPhysicalTakeover(handler: (event: TakeoverEvent) => void): () => void {
    return this.takeoverDetector.onTakeover(handler);
  }

  async releaseAllHeldInputs(): Promise<void> {
    const keys = [
      'Control_L',
      'Control_R',
      'Shift_L',
      'Shift_R',
      'Alt_L',
      'Alt_R',
      'Super_L',
      'Super_R',
    ];
    this.takeoverDetector.recordSyntheticKeyboard();
    await this.execText('xdotool', ['keyup', ...keys]).catch(() => {});
    for (const btn of ['1', '2', '3']) {
      await this.execText('xdotool', ['mouseup', btn]).catch(() => {});
    }
  }

  private async glideCursorTo(target: Point): Promise<void> {
    const clampedTarget: Point = { x: Math.round(target.x), y: Math.round(target.y) };
    if (this.mouseSpeed === 'instant') {
      this.takeoverDetector.recordSyntheticMove(clampedTarget);
      await this.execText('xdotool', [
        'mousemove',
        String(Math.round(clampedTarget.x * this.dpiScale)),
        String(Math.round(clampedTarget.y * this.dpiScale)),
      ]);
      return;
    }

    const current = await this.getCursorPosition().catch(() => clampedTarget);
    const path = generateBezierPath(current, clampedTarget, { speed: this.mouseSpeed });

    for (const wp of path.waypoints) {
      if (wp.delayMs > 0) {
        await sleep(wp.delayMs);
      }
      this.takeoverDetector.recordSyntheticMove({ x: wp.x, y: wp.y });
      await this.execText('xdotool', [
        'mousemove',
        String(Math.round(wp.x * this.dpiScale)),
        String(Math.round(wp.y * this.dpiScale)),
      ]);
    }
  }

  private async captureFocusToRestore(): Promise<string | null> {
    if (this.keepFocusMode === 'never') return null;
    if (this.keepFocusMode === 'always') {
      if (this.pillWindowId) return this.pillWindowId;
      return (await this.execText('xdotool', ['getwindowfocus']).catch(() => '')).trim() || null;
    }

    // automatic: restore PillWindow focus if user was actively typing in the Pill within 4s
    const recentlyTypedInPill = Date.now() - this.lastPillKeystrokeMs < 4000;
    if (this.pillWindowId && recentlyTypedInPill) {
      return this.pillWindowId;
    }
    return null;
  }

  private async restoreFocusIfNeeded(wid: string | null): Promise<void> {
    if (!wid) return;
    await this.execText('xdotool', ['windowfocus', '--sync', wid]).catch(() => {});
  }

  private async findWindowByName(name: string): Promise<string | null> {
    try {
      const out = await this.execText('xdotool', buildLinuxWindowSearchArgs(name));
      const first = out
        .split('\n')
        .map((l) => l.trim())
        .find((l) => /^\d+$/.test(l));
      return first ?? null;
    } catch {
      return null;
    }
  }

  private async resolveWindowAppName(wid: string, fallbackTitle: string): Promise<string> {
    try {
      const xprop = await this.execText('xprop', ['-id', wid, 'WM_CLASS']);
      const eq = xprop.indexOf('=');
      if (eq >= 0) {
        const parts = xprop
          .slice(eq + 1)
          .split(',')
          .map((p) => p.trim().replace(/^"|"$/g, ''))
          .filter(Boolean);
        const app = parts[parts.length - 1];
        if (app) return app;
      }
    } catch {
      // xprop optional
    }
    return fallbackTitle;
  }

  private parseShellKv(output: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const line of output.split('\n')) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        result[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    }
    return result;
  }

  private parseXdotoolGeometry(output: string): Rect | undefined {
    if (!output.trim()) return undefined;
    const kv = this.parseShellKv(output);
    const x = Number.parseInt(kv.X ?? '', 10);
    const y = Number.parseInt(kv.Y ?? '', 10);
    const width = Number.parseInt(kv.WIDTH ?? '', 10);
    const height = Number.parseInt(kv.HEIGHT ?? '', 10);
    if (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
    ) {
      return { x, y, width, height };
    }
    return undefined;
  }

  private emptyForegroundWindow(): ForegroundWindowInfo {
    return {
      pid: 0,
      windowId: 'root',
      title: 'X11 Root Desktop',
      appName: 'X11',
      isSensitive: false,
    };
  }

  private updateElementCache(elements: readonly AccessibilityElement[]): void {
    this.cachedElements.clear();
    for (const el of elements) {
      this.cachedElements.set(el.id, el);
    }
  }

  private buildEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      DISPLAY: this.display,
    };
  }

  private async copyToClipboard(text: string): Promise<void> {
    return new Promise((resolveClip, rejectClip) => {
      const child = spawn('xclip', ['-selection', 'clipboard'], {
        env: this.buildEnv(),
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      child.on('error', rejectClip);
      child.on('close', (code) => {
        if (code === 0) resolveClip();
        else rejectClip(new Error(`xclip exited with code ${String(code)}`));
      });
      child.stdin.write(text);
      child.stdin.end();
    });
  }

  private async commandExists(cmd: string): Promise<boolean> {
    if (cmd.includes('/')) {
      return existsSync(cmd);
    }
    try {
      await execFileAsync('which', [cmd], { timeout: 1000 });
      return true;
    } catch {
      return false;
    }
  }

  private async execText(cmd: string, args: string[]): Promise<string> {
    const { stdout } = await execFileAsync(cmd, args, {
      env: this.buildEnv(),
      timeout: this.commandTimeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout;
  }

  private async execBuffer(cmd: string, args: string[]): Promise<Buffer> {
    const { stdout } = await execFileAsync(cmd, args, {
      env: this.buildEnv(),
      timeout: this.commandTimeoutMs,
      encoding: 'buffer',
      maxBuffer: 48 * 1024 * 1024,
    });
    return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  }
}
