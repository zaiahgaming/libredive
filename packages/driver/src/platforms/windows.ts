import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DEFAULT_BLACKOUT_APPS,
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
import { parseWindowsDisplays, type DisplayInfo } from './displays.js';
import { parseNativeAccessibilityJson } from './macos.js';

const execFileAsync = promisify(execFile);

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * Win32 SetWindowDisplayAffinity constant (0x11) applied by Electron setContentProtection(true)
 * so DWM cleanly omits OverlayWindow, PillWindow, and ConfirmWindow from WGC/DXGI/GDI capture.
 */
export const WDA_EXCLUDEFROMCAPTURE = 0x11 as const;

export interface WindowsNativeHelperPaths {
  readonly uiaHelperPs1: string;
  readonly sendInputPs1: string;
}

/** Resolves absolute paths to the standalone Windows PowerShell + C# P/Invoke helpers. */
export function resolveWindowsNativeHelperPaths(): WindowsNativeHelperPaths {
  return {
    uiaHelperPs1: resolve(MODULE_DIR, 'native', 'windows_uia_helper.ps1'),
    sendInputPs1: resolve(MODULE_DIR, 'native', 'windows_sendinput.ps1'),
  };
}

export interface WindowsDriverOptions {
  mouseSpeed?: MouseSpeed;
  keepFocusMode?: KeepFocusMode;
  blackoutZones?: BlackoutZone[];
  commandTimeoutMs?: number;
}

export const WINDOWS_VK_MAP: Readonly<Record<string, number>> = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  shift: 0x10,
  ctrl: 0x11,
  control: 0x11,
  commandorcontrol: 0x11,
  alt: 0x12,
  option: 0x12,
  escape: 0x1b,
  esc: 0x1b,
  space: 0x20,
  pageup: 0x21,
  pagedown: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  delete: 0x2e,
  del: 0x2e,
  meta: 0x5b,
  super: 0x5b,
  cmd: 0x5b,
  win: 0x5b,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b,
};

function safeInt(value: number, fallback = 0): number {
  return Number.isFinite(value) ? Math.round(value) : fallback;
}

/** Converts normalized key names into Windows Win32 Virtual-Key (VK_*) integer codes. */
export function mapKeysToWindowsVkCodes(keys: readonly string[]): number[] {
  const out: number[] = [];
  for (const raw of keys) {
    const clean = raw.trim().toLowerCase();
    const mapped = WINDOWS_VK_MAP[clean];
    if (mapped !== undefined) {
      out.push(mapped);
    } else if (clean.length === 1) {
      const code = clean.toUpperCase().charCodeAt(0);
      if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a)) {
        out.push(code);
      } else if (clean === '.') {
        out.push(0xbe); // VK_OEM_PERIOD
      }
    }
  }
  return out;
}

/**
 * Builds injection-proof `powershell.exe -File` argv array for `native/windows_uia_helper.ps1`.
 */
export function buildWindowsUiaHelperArgs(params: {
  mode: 'tree' | 'foreground' | 'displays' | 'capture';
  targetPid?: number;
  maxElements?: number;
  outPath?: string;
  scriptPath?: string;
}): string[] {
  const script = params.scriptPath ?? resolveWindowsNativeHelperPaths().uiaHelperPs1;
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    '-Mode',
    params.mode,
  ];
  if (params.targetPid !== undefined && Number.isFinite(params.targetPid) && params.targetPid > 0) {
    args.push('-TargetPid', String(Math.trunc(params.targetPid)));
  }
  if (
    params.maxElements !== undefined &&
    Number.isFinite(params.maxElements) &&
    params.maxElements > 0
  ) {
    args.push('-MaxElements', String(Math.trunc(params.maxElements)));
  }
  if (params.outPath) {
    args.push('-OutPath', params.outPath);
  }
  return args;
}

/**
 * Builds injection-proof `powershell.exe -File` argv array for `native/windows_sendinput.ps1`.
 * Text is strictly encoded as UTF-8 Base64 (`-TextBase64`), preventing any PowerShell command
 * or quote injection regardless of arbitrary input characters.
 */
export function buildWindowsSendInputArgs(params: {
  op:
    | 'cursor'
    | 'move'
    | 'click'
    | 'drag'
    | 'scroll'
    | 'type'
    | 'hotkey'
    | 'focus'
    | 'launch'
    | 'exclude-capture'
    | 'release';
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  dx?: number;
  dy?: number;
  button?: MouseButton;
  clicks?: number;
  delivery?: 'foreground' | 'background';
  hwnd?: number;
  text?: string;
  /** When true, instructs windows_sendinput.ps1 to read UTF-8 payload from stdin (-TextStdin). */
  useStdin?: boolean;
  keys?: readonly string[];
  scriptPath?: string;
}): string[] {
  const script = params.scriptPath ?? resolveWindowsNativeHelperPaths().sendInputPs1;
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    '-Op',
    params.op,
  ];
  if (params.x !== undefined) args.push('-X', String(safeInt(params.x)));
  if (params.y !== undefined) args.push('-Y', String(safeInt(params.y)));
  if (params.toX !== undefined) args.push('-ToX', String(safeInt(params.toX)));
  if (params.toY !== undefined) args.push('-ToY', String(safeInt(params.toY)));
  if (params.dx !== undefined) args.push('-Dx', String(safeInt(params.dx)));
  if (params.dy !== undefined) args.push('-Dy', String(safeInt(params.dy)));
  if (params.button) args.push('-Button', params.button);
  if (params.clicks !== undefined) {
    args.push('-Clicks', String(Math.max(1, Math.min(3, safeInt(params.clicks, 1)))));
  }
  if (params.delivery) args.push('-Delivery', params.delivery);
  if (params.hwnd !== undefined && Number.isFinite(params.hwnd) && params.hwnd > 0) {
    args.push('-Hwnd', String(Math.trunc(params.hwnd)));
  }
  if (params.useStdin) {
    args.push('-TextStdin');
  } else if (params.text !== undefined) {
    const cleanText = params.text.replace(/\0/g, '');
    args.push('-TextBase64', Buffer.from(cleanText, 'utf8').toString('base64'));
  }
  if (params.keys && params.keys.length > 0) {
    const vks = mapKeysToWindowsVkCodes(params.keys);
    if (vks.length > 0) {
      args.push('-Keys', vks.join(','));
    }
  }
  return args;
}

const DISALLOWED_WINDOWS_SCHEMES = /^(?:javascript|data|file|vbscript|ms-msdt|search-ms|ms-officecmd):/i;

/**
 * Validates and builds injection-proof standalone `-File windows_sendinput.ps1 -Op launch` argv
 * (zero inline `-Command` interpolation!).
 */
export function buildWindowsLaunchArgs(
  appOrUrl: string,
  scriptPath?: string,
): { args: string[]; actionKind: 'open_url' | 'launchApp' } {
  const trimmed = appOrUrl.trim();
  if (!trimmed) {
    throw new Error('Launch target must not be empty');
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new Error('Launch target contains forbidden control characters');
  }
  if (DISALLOWED_WINDOWS_SCHEMES.test(trimmed)) {
    throw new Error(`Launch target uses disallowed URI scheme: ${trimmed.split(':')[0]}`);
  }
  const actionKind = /^https?:\/\//i.test(trimmed) ? 'open_url' : 'launchApp';
  return {
    args: buildWindowsSendInputArgs({
      op: 'launch',
      text: trimmed,
      scriptPath,
    }),
    actionKind,
  };
}

/** Formats actionable Windows permission/UIPI diagnostics. */
export function formatWindowsPermissionDiagnostics(status: {
  helpersReady: boolean;
  hostPlatform?: string;
  uipiElevatedTarget?: boolean;
}): string[] {
  const notes: string[] = [];
  if (status.hostPlatform && status.hostPlatform !== 'win32') {
    notes.push(`WindowsDesktopDriver requires Windows (win32); current host is ${status.hostPlatform}.`);
    return notes;
  }
  if (!status.helpersReady) {
    notes.push('Windows native PowerShell helper files missing from platforms/native/.');
  } else {
    notes.push(
      'Windows UIAutomation + SendInput standalone PowerShell helpers ready (WDA_EXCLUDEFROMCAPTURE 0x11).',
    );
  }
  if (status.uipiElevatedTarget) {
    notes.push(
      'Permission denied (UIPI): Target window runs as Administrator; run LibreDive elevated or switch to an unelevated target.',
    );
  }
  return notes;
}

/**
 * Legacy inline UIA script builder retained for backwards compatibility with unit tests.
 * Runtime execution uses standalone `native/windows_uia_helper.ps1`.
 */
export function buildWindowsUiaDumpScript(maxElements = 120): string {
  return `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($null -eq $root) { $root = [System.Windows.Automation.AutomationElement]::RootElement }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$win = $root
while ($null -ne $win -and $win.Current.ControlType -ne [System.Windows.Automation.ControlType]::Window) {
  $parent = $walker.GetParent($win)
  if ($null -eq $parent -or $parent -eq [System.Windows.Automation.AutomationElement]::RootElement) { break }
  $win = $parent
}
$cond = [System.Windows.Automation.Condition]::TrueCondition
$nodes = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
$list = New-Object System.Collections.ArrayList
$id = 1
foreach ($n in $nodes) {
  if ($list.Count -ge ${safeInt(maxElements, 120)}) { break }
  try {
    $c = $n.Current
    $r = $c.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { continue }
    $role = $c.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLower()
    if ($role -notin @('button','edit','hyperlink','menuitem','checkbox','radiobutton','tabitem','combobox','listitem','slider')) { continue }
    $isSensitive = [bool]$c.IsPassword
    $obj = [PSCustomObject]@{
      id = $id++
      role = if ($isSensitive) { 'password' } elseif ($role -eq 'edit') { 'textfield' } else { $role }
      name = if ($c.Name) { $c.Name } else { $role }
      bounds = @{ x = [int]$r.X; y = [int]$r.Y; width = [int]$r.Width; height = [int]$r.Height }
      enabled = [bool]$c.IsEnabled
      focused = [bool]$c.HasKeyboardFocus
      actions = @('press','focus')
      pid = [int]$c.ProcessId
      isSensitive = $isSensitive
    }
    [void]$list.Add($obj)
  } catch {}
}
$list | ConvertTo-Json -Depth 4 -Compress
`;
}

/**
 * Native Windows DesktopDriver:
 * - Standalone hardened PowerShell + C# P/Invoke helpers (`native/windows_uia_helper.ps1`, `native/windows_sendinput.ps1`)
 * - Screen capture via .NET Graphics.CopyFromScreen / DXGI WGC (honoring WDA_EXCLUDEFROMCAPTURE = 0x11)
 * - Accessibility Tree via System.Windows.Automation (UIAutomationClient) with IsPassword redaction
 * - Input injection via Win32 SendInput / PostMessage stamped with dwExtraInfo = 0x534B5944
 * - Multi-monitor per-DPI enumeration via Screen.AllScreens + GetDpiForMonitor
 * - On-device #0A0B0E blackout redaction + 64x36 perceptual frame diff
 */
export class WindowsDesktopDriver implements DesktopDriver {
  readonly platform = 'win32' as const;

  readonly takeoverDetector: PhysicalTakeoverDetector;
  readonly killSwitch: EmergencyKillSwitch;
  readonly ringBuffer: FrameRingBuffer;
  readonly nativeHelperPaths: WindowsNativeHelperPaths;

  private mouseSpeed: MouseSpeed;
  private keepFocusMode: KeepFocusMode;
  private readonly defaultBlackoutZones: BlackoutZone[];
  private readonly commandTimeoutMs: number;
  private frameCounter = 0;
  private lastLumaGrid: Uint8Array | null = null;
  private lastDHash: string | undefined;
  private cachedElements: Map<number, AccessibilityElement> = new Map();

  constructor(opts: WindowsDriverOptions = {}) {
    this.mouseSpeed = opts.mouseSpeed ?? 'balanced';
    this.keepFocusMode = opts.keepFocusMode ?? 'automatic';
    this.defaultBlackoutZones = [...(opts.blackoutZones ?? [])];
    this.commandTimeoutMs = opts.commandTimeoutMs ?? 5000;
    this.nativeHelperPaths = resolveWindowsNativeHelperPaths();

    this.takeoverDetector = new PhysicalTakeoverDetector();
    this.killSwitch = new EmergencyKillSwitch({
      onReleaseModifiers: () => this.releaseAllHeldInputs(),
    });
    this.killSwitch.onEmergencyStop((event) => {
      this.takeoverDetector.emitTakeover(event);
    });
    this.ringBuffer = new FrameRingBuffer(12);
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

  async checkPermissions(): Promise<PermissionsReport> {
    if (process.platform !== 'win32') {
      return {
        screen: false,
        accessibility: false,
        microphone: false,
        notes: formatWindowsPermissionDiagnostics({
          helpersReady: false,
          hostPlatform: process.platform,
        }),
      };
    }
    const helpersReady =
      existsSync(this.nativeHelperPaths.uiaHelperPs1) &&
      existsSync(this.nativeHelperPaths.sendInputPs1);
    return {
      screen: helpersReady,
      accessibility: helpersReady,
      microphone: true,
      notes: formatWindowsPermissionDiagnostics({ helpersReady }),
    };
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    this.assertWin32();
    const out = await this.execPowerShellFile(
      buildWindowsUiaHelperArgs({
        mode: 'displays',
        scriptPath: this.nativeHelperPaths.uiaHelperPs1,
      }),
    );
    return parseWindowsDisplays(out);
  }

  /** Applies Win32 SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE = 0x11) to a window handle. */
  async setWindowExcludeFromCapture(hwnd: number): Promise<boolean> {
    this.assertWin32();
    const out = await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'exclude-capture',
        hwnd,
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );
    try {
      const parsed = JSON.parse(out) as { ok?: boolean };
      return Boolean(parsed.ok);
    } catch {
      return false;
    }
  }

  async captureFrame(opts: CaptureFrameOptions = {}): Promise<CapturedFrame> {
    this.assertWin32();
    const tmpPath = join(
      tmpdir(),
      `libredive-win-${Date.now()}-${Math.random().toString(36).slice(2)}.png`,
    );

    let pngBuf: Buffer;
    try {
      await this.execPowerShellFile(
        buildWindowsUiaHelperArgs({
          mode: 'capture',
          outPath: tmpPath,
          scriptPath: this.nativeHelperPaths.uiaHelperPs1,
        }),
      );
      pngBuf = await readFile(tmpPath);
    } finally {
      await unlink(tmpPath).catch(() => {});
    }

    let rgba = decodePng(pngBuf);
    const fgWindow = await this.getForegroundWindow().catch(() => null);
    const zones = [...this.defaultBlackoutZones, ...(opts.blackoutZones ?? [])];

    const redacted = redactBlackoutZones(rgba, {
      zones,
      windows: fgWindow ? [fgWindow] : [],
      elements: Array.from(this.cachedElements.values()),
      includeDefaultZones: true,
    });
    rgba = redacted.image;

    if (opts.roi) {
      rgba = cropRgba(rgba, opts.roi);
    }
    if (opts.maxDim && Math.max(rgba.width, rgba.height) > opts.maxDim) {
      const scale = opts.maxDim / Math.max(rgba.width, rgba.height);
      rgba = resizeRgba(rgba, Math.round(rgba.width * scale), Math.round(rgba.height * scale));
    }

    const prevInput = this.lastLumaGrid
      ? {
          width: rgba.width,
          height: rgba.height,
          lumaGrid64x36: this.lastLumaGrid,
          dHash: this.lastDHash,
        }
      : null;

    const diff = diffFrames(prevInput, rgba);
    this.lastLumaGrid = diff.lumaGrid64x36;
    this.lastDHash = diff.dHash;

    const finalPng =
      redacted.redactedZones.length > 0 || opts.roi || opts.maxDim ? encodePng(rgba) : pngBuf;

    const displays = await this.getDisplays().catch(() => []);
    const primaryDisplay = displays.find((d) => d.primary) ?? displays[0];
    const dpiScale = primaryDisplay && primaryDisplay.dpiScale > 0 ? primaryDisplay.dpiScale : 1;

    this.frameCounter += 1;
    const frame: CapturedFrame = {
      id: `win-frame-${this.frameCounter}`,
      timestampMs: Date.now(),
      base64: finalPng.toString('base64'),
      mimeType: 'image/png',
      width: rgba.width,
      height: rgba.height,
      logicalWidth: Math.round(rgba.width / dpiScale),
      logicalHeight: Math.round(rgba.height / dpiScale),
      dpiScale,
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
    this.assertWin32();
    const out = await this.execPowerShellFile(
      buildWindowsUiaHelperArgs({
        mode: 'tree',
        targetPid: opts?.pid,
        maxElements: 120,
        scriptPath: this.nativeHelperPaths.uiaHelperPs1,
      }),
    );
    const parsed = parseNativeAccessibilityJson(out);
    this.cachedElements.clear();
    for (const el of parsed) {
      this.cachedElements.set(el.id, el);
    }
    return parsed;
  }

  async getForegroundWindow(): Promise<ForegroundWindowInfo> {
    this.assertWin32();
    const out = await this.execPowerShellFile(
      buildWindowsUiaHelperArgs({
        mode: 'foreground',
        scriptPath: this.nativeHelperPaths.uiaHelperPs1,
      }),
    );
    const info = JSON.parse(out) as {
      pid: number;
      windowId: string;
      title: string;
      appName: string;
      bounds?: Rect;
    };
    const isSensitive =
      isIncognitoWindow(info.title) ||
      DEFAULT_BLACKOUT_APPS.some((app) =>
        `${info.appName} ${info.title}`.toLowerCase().includes(app.toLowerCase()),
      );
    return { ...info, isSensitive };
  }

  async getCursorPosition(): Promise<Point> {
    this.assertWin32();
    const out = await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'cursor',
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );
    return JSON.parse(out) as Point;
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
        error: `Element #${elementId} not found`,
      };
    }
    const center = getRectCenter(el.bounds);
    if (action === 'press' || action === 'focus') {
      return this.click(center.x, center.y, { targetPid: el.pid });
    }
    await this.click(center.x, center.y, { targetPid: el.pid });
    return this.typeText(value ?? '', { targetPid: el.pid });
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
    this.assertWin32();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticMove({ x, y });

    await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'click',
        x,
        y,
        button: opts?.button ?? 'left',
        clicks: opts?.clicks ?? 1,
        delivery: opts?.delivery ?? 'foreground',
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );

    return {
      ok: true,
      actionKind: 'click',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: opts?.delivery ?? 'foreground',
      cursorPosition: { x: safeInt(x), y: safeInt(y) },
    };
  }

  async moveCursor(x: number, y: number): Promise<ActionResult> {
    this.assertWin32();
    const start = performance.now();
    const current = await this.getCursorPosition().catch(() => ({ x, y }));
    const path = generateBezierPath(current, { x, y }, { speed: this.mouseSpeed });
    const finalWp = path.waypoints[path.waypoints.length - 1] ?? { x, y };
    this.takeoverDetector.recordSyntheticMove({ x: finalWp.x, y: finalWp.y });

    await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'move',
        x: finalWp.x,
        y: finalWp.y,
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );

    return {
      ok: true,
      actionKind: 'move',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
      cursorPosition: { x: finalWp.x, y: finalWp.y },
    };
  }

  async drag(from: Point, to: Point, _opts?: { durationMs?: number }): Promise<ActionResult> {
    this.assertWin32();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticMove(from);
    this.takeoverDetector.recordSyntheticMove(to);

    await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'drag',
        x: from.x,
        y: from.y,
        toX: to.x,
        toY: to.y,
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );

    return {
      ok: true,
      actionKind: 'drag',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
      cursorPosition: { x: safeInt(to.x), y: safeInt(to.y) },
    };
  }

  async scroll(
    x: number,
    y: number,
    dx: number,
    dy: number,
    _opts?: { targetPid?: number },
  ): Promise<ActionResult> {
    this.assertWin32();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticMove({ x, y });

    await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'scroll',
        x,
        y,
        dx,
        dy,
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );

    return {
      ok: true,
      actionKind: 'scroll',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
      cursorPosition: { x: safeInt(x), y: safeInt(y) },
    };
  }

  async typeText(
    text: string,
    _opts?: { targetPid?: number; useClipboardPaste?: boolean },
  ): Promise<ActionResult> {
    this.assertWin32();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticKeyboard();

    await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'type',
        text,
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );

    return {
      ok: true,
      actionKind: 'type',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
    };
  }

  async hotkey(keys: string[], _opts?: { targetPid?: number }): Promise<ActionResult> {
    this.assertWin32();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticKeyboard();

    await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'hotkey',
        keys,
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    );

    return {
      ok: true,
      actionKind: 'hotkey',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
    };
  }

  async launchApp(appOrUrl: string): Promise<ActionResult> {
    this.assertWin32();
    const start = performance.now();
    const { args, actionKind } = buildWindowsLaunchArgs(
      appOrUrl,
      this.nativeHelperPaths.sendInputPs1,
    );
    await this.execPowerShellFile(args);
    return {
      ok: true,
      actionKind,
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
    };
  }

  async focusWindow(windowId: string | number): Promise<void> {
    this.assertWin32();
    const handle = Number.parseInt(String(windowId), 10);
    if (Number.isFinite(handle) && handle > 0) {
      await this.execPowerShellFile(
        buildWindowsSendInputArgs({
          op: 'focus',
          hwnd: handle,
          scriptPath: this.nativeHelperPaths.sendInputPs1,
        }),
      ).catch(() => {});
    }
  }

  setTakeoverWhitelistRects(rects: Rect[]): void {
    this.takeoverDetector.setWhitelistRects(rects);
  }

  onPhysicalTakeover(handler: (event: TakeoverEvent) => void): () => void {
    return this.takeoverDetector.onTakeover(handler);
  }

  async releaseAllHeldInputs(): Promise<void> {
    if (process.platform !== 'win32') return;
    await this.execPowerShellFile(
      buildWindowsSendInputArgs({
        op: 'release',
        scriptPath: this.nativeHelperPaths.sendInputPs1,
      }),
    ).catch(() => {});
  }

  private async execPowerShellFile(args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('powershell.exe', args, {
      timeout: this.commandTimeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout;
  }

  private assertWin32(): void {
    if (process.platform !== 'win32') {
      throw new Error('WindowsDesktopDriver can only execute native commands on win32');
    }
  }
}
