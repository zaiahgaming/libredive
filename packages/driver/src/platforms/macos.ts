import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  AGENT_EVENT_MAGIC,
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
import { decodePng, encodePng, resizeRgba } from '../vision/png.js';
import {
  parseMacOsDisplays,
  type DisplayInfo,
  type MacOsNsScreenDescriptor,
} from './displays.js';

const execFileAsync = promisify(execFile);

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));

export interface MacOsNativeHelperPaths {
  readonly axHelperSwift: string;
  readonly cgEventSwift: string;
}

/** Resolves absolute paths to the standalone macOS Swift native helper source files. */
export function resolveMacOsNativeHelperPaths(): MacOsNativeHelperPaths {
  return {
    axHelperSwift: resolve(MODULE_DIR, 'native', 'macos_ax_helper.swift'),
    cgEventSwift: resolve(MODULE_DIR, 'native', 'macos_cgevent.swift'),
  };
}

export interface MacOSDriverOptions {
  mouseSpeed?: MouseSpeed;
  keepFocusMode?: KeepFocusMode;
  blackoutZones?: BlackoutZone[];
  commandTimeoutMs?: number;
  /** Prefer compiled/interpreted Swift native helpers over JXA when available. Default: true. */
  preferSwiftHelpers?: boolean;
  /** Directory used to cache compiled Swift native binaries. */
  swiftCacheDir?: string;
}

export const MACOS_KEYCODE_MAP: Readonly<Record<string, number>> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '6': 22,
  '5': 23,
  '=': 24,
  '9': 25,
  '7': 26,
  '-': 27,
  '8': 28,
  '0': 29,
  ']': 30,
  o: 31,
  u: 32,
  '[': 33,
  i: 34,
  p: 35,
  return: 36,
  enter: 36,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
  tab: 48,
  space: 49,
  backspace: 51,
  delete: 51,
  escape: 53,
  esc: 53,
  command: 55,
  cmd: 55,
  meta: 55,
  super: 55,
  commandorcontrol: 55,
  shift: 56,
  alt: 58,
  option: 58,
  ctrl: 59,
  control: 59,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};

/** macOS CGEventFlags bitmasks for modifier chords. */
const MACOS_CG_EVENT_FLAGS: Readonly<Record<string, number>> = {
  shift: 0x20000,
  ctrl: 0x40000,
  control: 0x40000,
  alt: 0x80000,
  option: 0x80000,
  cmd: 0x100000,
  command: 0x100000,
  meta: 0x100000,
  super: 0x100000,
  commandorcontrol: 0x100000,
};

function safeInt(value: number, fallback = 0): number {
  return Number.isFinite(value) ? Math.round(value) : fallback;
}

/** Computes CGEventFlags bitmask + keycodes from normalized key chord names. */
export function mapMacOsHotkeyArgs(keys: readonly string[]): {
  keyCodes: number[];
  flagsMask: number;
} {
  let flagsMask = 0;
  const keyCodes: number[] = [];
  for (const raw of keys) {
    const clean = raw.trim().toLowerCase();
    const flag = MACOS_CG_EVENT_FLAGS[clean];
    if (flag !== undefined) {
      flagsMask |= flag;
    }
    const code = MACOS_KEYCODE_MAP[clean];
    if (code !== undefined) {
      keyCodes.push(code);
    }
  }
  return { keyCodes: keyCodes.length > 0 ? keyCodes : [49], flagsMask };
}

/**
 * Builds injection-proof argv array for `native/macos_ax_helper.swift`.
 * Never interpolates user strings into shell commands.
 */
export function buildMacOsAxHelperArgs(params: {
  mode: 'tree' | 'foreground' | 'displays' | 'permissions';
  pid?: number;
  maxDepth?: number;
  maxElements?: number;
}): string[] {
  const args = ['--mode', params.mode];
  if (params.pid !== undefined && Number.isFinite(params.pid) && params.pid > 0) {
    args.push('--pid', String(Math.trunc(params.pid)));
  }
  if (params.maxDepth !== undefined && Number.isFinite(params.maxDepth) && params.maxDepth > 0) {
    args.push('--max-depth', String(Math.trunc(params.maxDepth)));
  }
  if (
    params.maxElements !== undefined &&
    Number.isFinite(params.maxElements) &&
    params.maxElements > 0
  ) {
    args.push('--max-elements', String(Math.trunc(params.maxElements)));
  }
  return args;
}

/**
 * Builds injection-proof argv array for `native/macos_cgevent.swift`.
 * Text payloads are strictly UTF-8 Base64-encoded so quotes, newlines, shell
 * metacharacters, and Unicode can never break argument parsing or inject code.
 */
export function buildMacOsCgEventArgs(params: {
  op: 'cursor' | 'move' | 'click' | 'down' | 'up' | 'scroll' | 'type' | 'hotkey' | 'release';
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  button?: MouseButton;
  clicks?: number;
  targetPid?: number;
  text?: string;
  /** When true, signals helper to read UTF-8 text from stdin (--text-stdin) instead of argv. */
  useStdin?: boolean;
  keys?: readonly string[];
}): string[] {
  const args = ['--op', params.op];
  if (params.x !== undefined) args.push('--x', String(safeInt(params.x)));
  if (params.y !== undefined) args.push('--y', String(safeInt(params.y)));
  if (params.dx !== undefined) args.push('--dx', String(safeInt(params.dx)));
  if (params.dy !== undefined) args.push('--dy', String(safeInt(params.dy)));
  if (params.button) args.push('--button', params.button);
  if (params.clicks !== undefined) {
    args.push('--clicks', String(Math.max(1, Math.min(3, safeInt(params.clicks, 1)))));
  }
  if (params.targetPid !== undefined && Number.isFinite(params.targetPid) && params.targetPid > 0) {
    args.push('--target-pid', String(Math.trunc(params.targetPid)));
  }
  if (params.useStdin) {
    args.push('--text-stdin');
  } else if (params.text !== undefined) {
    const cleanText = params.text.replace(/\0/g, '');
    args.push('--text-base64', Buffer.from(cleanText, 'utf8').toString('base64'));
  }
  if (params.keys && params.keys.length > 0) {
    const mapped = mapMacOsHotkeyArgs(params.keys);
    args.push('--keys', mapped.keyCodes.join(','), '--flags', String(mapped.flagsMask));
  }
  return args;
}

const DISALLOWED_LAUNCH_SCHEMES = /^(?:javascript|data|file|vbscript|applescript):/i;

/**
 * Validates and builds injection-proof `open` argv for macOS app/URL launching.
 * Rejects control characters, NUL bytes, leading-dash flag injection, and unsafe URI schemes.
 */
export function buildMacOsLaunchArgs(appOrUrl: string): {
  args: string[];
  actionKind: 'open_url' | 'launchApp';
} {
  const trimmed = appOrUrl.trim();
  if (!trimmed) {
    throw new Error('Launch target must not be empty');
  }
  if (/[\0\r\n]/.test(trimmed)) {
    throw new Error('Launch target contains forbidden control characters');
  }
  if (DISALLOWED_LAUNCH_SCHEMES.test(trimmed)) {
    throw new Error(`Launch target uses disallowed URI scheme: ${trimmed.split(':')[0]}`);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return { args: ['--', trimmed], actionKind: 'open_url' };
  }
  if (trimmed.startsWith('-')) {
    throw new Error('Application name must not start with "-"');
  }
  return { args: ['-a', trimmed], actionKind: 'launchApp' };
}

/**
 * Generates a hardened JXA fallback script for `typeText` using Base64 UTF-8 transport
 * + `CGEventKeyboardSetUnicodeString` stamped with `kCGEventSourceUserData = 0x534B5944`
 * (never interpolating raw text into AppleScript/JS or dropping the magic takeover tag!).
 */
export function buildMacOsJxaTypeTextScript(text: string, targetPid?: number): string {
  const cleanText = text.replace(/\0/g, '');
  const b64 = Buffer.from(cleanText, 'utf8').toString('base64');
  const pid = targetPid && Number.isFinite(targetPid) && targetPid > 0 ? Math.trunc(targetPid) : 0;
  return `
ObjC.import('Foundation');
ObjC.import('ApplicationServices');
const MAGIC = ${AGENT_EVENT_MAGIC};
const data = $.NSData.alloc.initWithBase64EncodedStringOptions(${JSON.stringify(b64)}, 0);
const nsStr = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
const str = ObjC.unwrap(nsStr).replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n');
const post = (ev) => {
  $.CGEventSetIntegerValueField(ev, $.kCGEventSourceUserData, MAGIC);
  ${pid > 0 ? `$.CGEventPostToPid(${pid}, ev);` : '$.CGEventPost($.kCGHIDEventTap, ev);'}
};
const sendVk = (code) => {
  post($.CGEventCreateKeyboardEvent(null, code, true));
  post($.CGEventCreateKeyboardEvent(null, code, false));
};
for (let i = 0; i < str.length; i++) {
  const ch = str.charCodeAt(i);
  if (ch === 10) { sendVk(36); continue; }
  if (ch === 9) { sendVk(48); continue; }
  const units = (ch >= 0xD800 && ch <= 0xDBFF && i + 1 < str.length) ? [ch, str.charCodeAt(++i)] : [ch];
  const down = $.CGEventCreateKeyboardEvent(null, 0, true);
  const up = $.CGEventCreateKeyboardEvent(null, 0, false);
  $.CGEventKeyboardSetUnicodeString(down, units.length, units);
  $.CGEventKeyboardSetUnicodeString(up, units.length, units);
  post(down);
  post(up);
}
`;
}

/**
 * Generates a hardened JXA fallback script for `hotkey` preserving full `CGEventFlags`
 * modifier bitmasks AND stamping `kCGEventSourceUserData = 0x534B5944`.
 */
export function buildMacOsJxaHotkeyScript(keys: readonly string[], targetPid?: number): string {
  const { keyCodes, flagsMask } = mapMacOsHotkeyArgs(keys);
  const primary = keyCodes[keyCodes.length - 1] ?? 49;
  const pid = targetPid && Number.isFinite(targetPid) && targetPid > 0 ? Math.trunc(targetPid) : 0;
  return `
ObjC.import('ApplicationServices');
const down = $.CGEventCreateKeyboardEvent(null, ${primary}, true);
const up = $.CGEventCreateKeyboardEvent(null, ${primary}, false);
${flagsMask !== 0 ? `$.CGEventSetFlags(down, ${flagsMask});\n$.CGEventSetFlags(up, ${flagsMask});` : ''}
$.CGEventSetIntegerValueField(down, $.kCGEventSourceUserData, ${AGENT_EVENT_MAGIC});
$.CGEventSetIntegerValueField(up, $.kCGEventSourceUserData, ${AGENT_EVENT_MAGIC});
${pid > 0 ? `$.CGEventPostToPid(${pid}, down); $.CGEventPostToPid(${pid}, up);` : '$.CGEventPost($.kCGHIDEventTap, down); $.CGEventPost($.kCGHIDEventTap, up);'}
`;
}

/** Formats actionable macOS TCC permission-denied diagnostics. */
export function formatMacOsPermissionDiagnostics(status: {
  screen: boolean;
  accessibility: boolean;
  hostPlatform?: string;
}): string[] {
  const notes: string[] = [];
  if (status.hostPlatform && status.hostPlatform !== 'darwin') {
    notes.push(`MacOSDesktopDriver requires macOS (darwin); current host is ${status.hostPlatform}.`);
    return notes;
  }
  if (!status.accessibility) {
    notes.push(
      'Permission denied (Accessibility): Enable LibreDive in System Settings -> Privacy & Security -> Accessibility (or reset stale TCC entry via `tccutil reset Accessibility`).',
    );
  }
  if (!status.screen) {
    notes.push(
      'Permission denied (Screen Recording): Enable LibreDive in System Settings -> Privacy & Security -> Screen & System Audio Recording, then restart the app.',
    );
  }
  if (status.screen && status.accessibility) {
    notes.push('macOS Accessibility & Screen Recording permissions granted.');
  }
  return notes;
}

/**
 * Defense-in-depth parser for native macOS/Windows A11y JSON outputs.
 * Guarantees sensitive/password fields NEVER expose `value` even if a helper slipped.
 */
export function parseNativeAccessibilityJson(rawJson: string): AccessibilityElement[] {
  const trimmed = rawJson.trim();
  if (!trimmed) return [];
  const parsed: unknown = JSON.parse(trimmed);
  const items = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  const out: AccessibilityElement[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const raw = items[i] as Record<string, unknown>;
    const bounds = raw.bounds as Rect | undefined;
    if (!bounds || typeof bounds.width !== 'number' || typeof bounds.height !== 'number') continue;
    if (bounds.width <= 0 || bounds.height <= 0) continue;

    const rawRole = String(raw.role ?? 'control');
    const name = String(raw.name ?? rawRole);
    const isSensitive =
      Boolean(raw.isSensitive) ||
      rawRole.toLowerCase().includes('password') ||
      rawRole.toLowerCase().includes('secure') ||
      /\b(password|passcode)\b/i.test(name);

    out.push({
      id: typeof raw.id === 'number' && raw.id > 0 ? Math.trunc(raw.id) : i + 1,
      role: isSensitive ? 'password' : rawRole,
      name,
      value: isSensitive ? undefined : typeof raw.value === 'string' ? raw.value : undefined,
      bounds: {
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
      },
      enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
      focused: raw.focused === undefined ? false : Boolean(raw.focused),
      actions: Array.isArray(raw.actions) ? raw.actions.map(String) : ['press', 'focus'],
      pid: typeof raw.pid === 'number' ? Math.trunc(raw.pid) : undefined,
      windowId: typeof raw.windowId === 'string' ? raw.windowId : undefined,
      appName: typeof raw.appName === 'string' ? raw.appName : undefined,
      isSensitive,
    });
  }
  return out;
}

/**
 * Generates JXA (JavaScript for Automation) fallback script that posts a CGEvent stamped with
 * kCGEventSourceUserData = AGENT_EVENT_MAGIC (0x534B5944), supporting both global HID
 * posting and CGEventPostToPid for non-activating background delivery ("Keep Focus").
 */
export function buildMacOsCgEventMouseScript(params: {
  x: number;
  y: number;
  action: 'move' | 'click' | 'down' | 'up';
  button?: MouseButton;
  clicks?: number;
  targetPid?: number;
}): string {
  const button = params.button ?? 'left';
  const clicks = params.clicks ?? 1;
  const targetPid = params.targetPid ?? 0;
  return `
ObjC.import('ApplicationServices');
const MAGIC = ${AGENT_EVENT_MAGIC};
const pt = { x: ${safeInt(params.x)}, y: ${safeInt(params.y)} };
const btn = ${button === 'right' ? 1 : button === 'middle' ? 2 : 0};
const downType = ${button === 'right' ? 3 : button === 'middle' ? 25 : 1};
const upType = ${button === 'right' ? 4 : button === 'middle' ? 26 : 2};
const moveType = 5;
const post = (ev) => {
  $.CGEventSetIntegerValueField(ev, $.kCGEventSourceUserData, MAGIC);
  ${
    targetPid > 0
      ? `$.CGEventPostToPid(${safeInt(targetPid)}, ev);`
      : '$.CGEventPost($.kCGHIDEventTap, ev);'
  }
};
if (${JSON.stringify(params.action)} === 'move') {
  post($.CGEventCreateMouseEvent(null, moveType, pt, btn));
} else if (${JSON.stringify(params.action)} === 'down') {
  post($.CGEventCreateMouseEvent(null, downType, pt, btn));
} else if (${JSON.stringify(params.action)} === 'up') {
  post($.CGEventCreateMouseEvent(null, upType, pt, btn));
} else {
  for (let c = 1; c <= ${Math.max(1, safeInt(clicks, 1))}; c++) {
    const d = $.CGEventCreateMouseEvent(null, downType, pt, btn);
    $.CGEventSetIntegerValueField(d, $.kCGMouseEventClickState, c);
    post(d);
    const u = $.CGEventCreateMouseEvent(null, upType, pt, btn);
    $.CGEventSetIntegerValueField(u, $.kCGMouseEventClickState, c);
    post(u);
  }
}
`;
}

/**
 * Generates JXA AXUIElement accessibility tree fallback script for the frontmost macOS app.
 * Automatically marks AXSecureTextField elements as isSensitive=true and redacts their value.
 */
export function buildMacOsAxDumpScript(maxElements = 120): string {
  return `
const se = Application('System Events');
const front = se.processes.whose({ frontmost: true })[0];
const out = [];
if (front) {
  const appName = front.name();
  const pid = front.unixId();
  let nextId = 1;
  const allowed = new Set(['AXButton','AXTextField','AXTextArea','AXSecureTextField','AXCheckBox','AXRadioButton','AXMenuItem','AXLink','AXTabGroup','AXPopUpButton','AXComboBox']);
  const walk = (el, depth) => {
    if (depth > 7 || out.length >= ${safeInt(maxElements, 120)}) return;
    try {
      const role = String(el.role() || '');
      if (allowed.has(role)) {
        const pos = el.position();
        const sz = el.size();
        if (pos && sz && sz[0] > 0 && sz[1] > 0) {
          const isSensitive = role === 'AXSecureTextField';
          const name = String(el.title() || el.description() || el.name() || role);
          out.push({
            id: nextId++,
            role: isSensitive ? 'password' : role.replace(/^AX/, '').toLowerCase(),
            name,
            value: isSensitive ? undefined : (el.value() != null ? String(el.value()).slice(0, 160) : undefined),
            bounds: { x: pos[0], y: pos[1], width: sz[0], height: sz[1] },
            enabled: Boolean(el.enabled()),
            focused: Boolean(el.focused()),
            actions: ['press', 'focus'],
            pid,
            appName,
            isSensitive
          });
        }
      }
      const children = el.uiElements();
      for (let i = 0; i < Math.min(children.length, 60); i++) {
        walk(children[i], depth + 1);
      }
    } catch (e) {}
  };
  const wins = front.windows();
  if (wins.length > 0) walk(wins[0], 0);
}
JSON.stringify(out);
`;
}

/**
 * Native macOS DesktopDriver:
 * - Production standalone Swift helpers (`native/macos_ax_helper.swift`, `native/macos_cgevent.swift`)
 *   with automatic `swiftc -O` binary compile-caching and graceful JXA fallback when Swift is unavailable
 * - Screen capture via `screencapture -x -t png` (respecting Retina backingScaleFactor & NSWindowSharingNone)
 * - Input injection via `CGEvent` tagged with `kCGEventSourceUserData = 0x534B5944` + `CGEventPostToPid`
 * - Multi-monitor Retina display readout via `NSScreen.screens` / `system_profiler`
 */
export class MacOSDesktopDriver implements DesktopDriver {
  readonly platform = 'darwin' as const;

  readonly takeoverDetector: PhysicalTakeoverDetector;
  readonly killSwitch: EmergencyKillSwitch;
  readonly ringBuffer: FrameRingBuffer;
  readonly nativeHelperPaths: MacOsNativeHelperPaths;

  private mouseSpeed: MouseSpeed;
  private keepFocusMode: KeepFocusMode;
  private readonly defaultBlackoutZones: BlackoutZone[];
  private readonly commandTimeoutMs: number;
  private readonly preferSwiftHelpers: boolean;
  private readonly swiftCacheDir: string;
  private readonly compiledBinaryCache = new Map<string, string>();
  private swiftAvailable: boolean | null = null;

  private frameCounter = 0;
  private lastLumaGrid: Uint8Array | null = null;
  private lastDHash: string | undefined;
  private cachedElements: Map<number, AccessibilityElement> = new Map();

  constructor(opts: MacOSDriverOptions = {}) {
    this.mouseSpeed = opts.mouseSpeed ?? 'balanced';
    this.keepFocusMode = opts.keepFocusMode ?? 'automatic';
    this.defaultBlackoutZones = [...(opts.blackoutZones ?? [])];
    this.commandTimeoutMs = opts.commandTimeoutMs ?? 5000;
    this.preferSwiftHelpers = opts.preferSwiftHelpers ?? true;
    this.swiftCacheDir = opts.swiftCacheDir ?? join(tmpdir(), 'libredive-swift-cache');
    this.nativeHelperPaths = resolveMacOsNativeHelperPaths();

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
    if (process.platform !== 'darwin') {
      return {
        screen: false,
        accessibility: false,
        microphone: false,
        notes: formatMacOsPermissionDiagnostics({
          screen: false,
          accessibility: false,
          hostPlatform: process.platform,
        }),
      };
    }

    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.axHelperSwift,
      buildMacOsAxHelperArgs({ mode: 'permissions' }),
    );
    if (swiftOut) {
      try {
        const perms = JSON.parse(swiftOut) as { screen: boolean; accessibility: boolean };
        const screen = Boolean(perms.screen);
        const accessibility = Boolean(perms.accessibility);
        return {
          screen,
          accessibility,
          microphone: true,
          notes: formatMacOsPermissionDiagnostics({ screen, accessibility }),
        };
      } catch {
        // Fall through to JXA
      }
    }

    let accessibility = false;
    const extraNotes: string[] = [];
    try {
      const trusted = await this.runJxa(
        "ObjC.import('ApplicationServices'); String($.AXIsProcessTrusted());",
      );
      accessibility = trusted.trim() === 'true' || trusted.trim() === '1';
    } catch (err) {
      extraNotes.push(`AXIsProcessTrusted check failed: ${String(err)}`);
    }

    let screen = false;
    try {
      const allowed = await this.runJxa(
        "ObjC.import('CoreGraphics'); String($.CGPreflightScreenCaptureAccess());",
      );
      screen = allowed.trim() === 'true' || allowed.trim() === '1';
    } catch {
      screen = true;
    }

    return {
      screen,
      accessibility,
      microphone: true,
      notes: [...formatMacOsPermissionDiagnostics({ screen, accessibility }), ...extraNotes],
    };
  }

  async getDisplays(): Promise<DisplayInfo[]> {
    this.assertDarwin();
    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.axHelperSwift,
      buildMacOsAxHelperArgs({ mode: 'displays' }),
    );
    if (swiftOut) {
      try {
        const screens = JSON.parse(swiftOut) as MacOsNsScreenDescriptor[];
        const parsed = parseMacOsDisplays(screens);
        if (parsed.length > 0) return parsed;
      } catch {
        // Fall through to system_profiler
      }
    }

    const { stdout } = await execFileAsync('system_profiler', ['SPDisplaysDataType', '-json'], {
      timeout: this.commandTimeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    return parseMacOsDisplays(stdout);
  }

  async captureFrame(opts: CaptureFrameOptions = {}): Promise<CapturedFrame> {
    this.assertDarwin();
    const tmpPath = join(
      tmpdir(),
      `libredive-mac-${Date.now()}-${Math.random().toString(36).slice(2)}.png`,
    );
    const args = ['-x', '-t', 'png'];
    if (opts.roi) {
      args.push(
        '-R',
        `${safeInt(opts.roi.x)},${safeInt(opts.roi.y)},${safeInt(opts.roi.width)},${safeInt(opts.roi.height)}`,
      );
    }
    args.push(tmpPath);

    let pngBuf: Buffer;
    try {
      await execFileAsync('screencapture', args, { timeout: this.commandTimeoutMs });
      pngBuf = await readFile(tmpPath);
    } finally {
      await unlink(tmpPath).catch(() => {});
    }

    const dpiScale = await this.detectBackingScaleFactor();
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
      redacted.redactedZones.length > 0 || opts.maxDim ? encodePng(rgba) : pngBuf;

    this.frameCounter += 1;
    const frame: CapturedFrame = {
      id: `macos-frame-${this.frameCounter}`,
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
    this.assertDarwin();
    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.axHelperSwift,
      buildMacOsAxHelperArgs({
        mode: 'tree',
        pid: opts?.pid,
        maxDepth: opts?.maxDepth,
        maxElements: 120,
      }),
    );

    const raw = swiftOut ?? (await this.runJxa(buildMacOsAxDumpScript(120)));
    const parsed = parseNativeAccessibilityJson(raw);
    this.cachedElements.clear();
    for (const el of parsed) {
      this.cachedElements.set(el.id, el);
    }
    return parsed;
  }

  async getForegroundWindow(): Promise<ForegroundWindowInfo> {
    this.assertDarwin();
    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.axHelperSwift,
      buildMacOsAxHelperArgs({ mode: 'foreground' }),
    );
    const out =
      swiftOut ??
      (await this.runJxa(`
const se = Application('System Events');
const p = se.processes.whose({ frontmost: true })[0];
if (!p) { JSON.stringify({ pid: 0, windowId: '0', title: '', appName: 'Finder' }); }
else {
  const wins = p.windows();
  const w = wins.length > 0 ? wins[0] : null;
  const pos = w ? w.position() : [0, 0];
  const sz = w ? w.size() : [0, 0];
  JSON.stringify({
    pid: p.unixId(),
    windowId: String(p.unixId()),
    title: w ? String(w.name() || '') : String(p.name()),
    appName: String(p.name()),
    bounds: sz[0] > 0 ? { x: pos[0], y: pos[1], width: sz[0], height: sz[1] } : undefined
  });
}
`));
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
    this.assertDarwin();
    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({ op: 'cursor' }),
    );
    if (swiftOut) {
      return JSON.parse(swiftOut) as Point;
    }
    const out = await this.runJxa(`
ObjC.import('ApplicationServices');
const ev = $.CGEventCreate(null);
const pt = $.CGEventGetLocation(ev);
JSON.stringify({ x: Math.round(pt.x), y: Math.round(pt.y) });
`);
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
    const delivery = this.keepFocusMode === 'never' ? 'foreground' : 'background';
    if (action === 'press' || action === 'focus') {
      return this.click(center.x, center.y, { delivery, targetPid: el.pid });
    }
    await this.click(center.x, center.y, { delivery, targetPid: el.pid });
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
    this.assertDarwin();
    const start = performance.now();
    const targetPid = opts?.delivery === 'background' ? opts.targetPid : undefined;
    this.takeoverDetector.recordSyntheticMove({ x, y });

    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({
        op: 'click',
        x,
        y,
        button: opts?.button,
        clicks: opts?.clicks,
        targetPid,
      }),
    );

    if (swiftOut === null) {
      await this.runJxa(
        buildMacOsCgEventMouseScript({
          x,
          y,
          action: 'click',
          button: opts?.button,
          clicks: opts?.clicks,
          targetPid,
        }),
      );
    }

    return {
      ok: true,
      actionKind: 'click',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: targetPid ? 'background' : 'foreground',
      cursorPosition: { x: safeInt(x), y: safeInt(y) },
    };
  }

  async moveCursor(x: number, y: number): Promise<ActionResult> {
    this.assertDarwin();
    const start = performance.now();
    const current = await this.getCursorPosition().catch(() => ({ x, y }));
    const path = generateBezierPath(current, { x, y }, { speed: this.mouseSpeed });
    const finalWp = path.waypoints[path.waypoints.length - 1] ?? { x, y };
    this.takeoverDetector.recordSyntheticMove({ x: finalWp.x, y: finalWp.y });

    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({ op: 'move', x: finalWp.x, y: finalWp.y }),
    );
    if (swiftOut === null) {
      await this.runJxa(
        buildMacOsCgEventMouseScript({ x: finalWp.x, y: finalWp.y, action: 'move' }),
      );
    }
    return {
      ok: true,
      actionKind: 'move',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
      cursorPosition: { x: finalWp.x, y: finalWp.y },
    };
  }

  async drag(from: Point, to: Point, _opts?: { durationMs?: number }): Promise<ActionResult> {
    this.assertDarwin();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticMove(from);
    const downOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({ op: 'down', x: from.x, y: from.y }),
    );
    if (downOut !== null) {
      this.takeoverDetector.recordSyntheticMove(to);
      await this.tryRunSwiftHelper(
        this.nativeHelperPaths.cgEventSwift,
        buildMacOsCgEventArgs({ op: 'move', x: to.x, y: to.y }),
      );
      await this.tryRunSwiftHelper(
        this.nativeHelperPaths.cgEventSwift,
        buildMacOsCgEventArgs({ op: 'up', x: to.x, y: to.y }),
      );
    } else {
      await this.runJxa(buildMacOsCgEventMouseScript({ x: from.x, y: from.y, action: 'down' }));
      this.takeoverDetector.recordSyntheticMove(to);
      await this.runJxa(buildMacOsCgEventMouseScript({ x: to.x, y: to.y, action: 'move' }));
      await this.runJxa(buildMacOsCgEventMouseScript({ x: to.x, y: to.y, action: 'up' }));
    }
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
    opts?: { targetPid?: number },
  ): Promise<ActionResult> {
    this.assertDarwin();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticMove({ x, y });
    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({ op: 'scroll', x, y, dx, dy, targetPid: opts?.targetPid }),
    );
    if (swiftOut === null) {
      await this.runJxa(`
ObjC.import('ApplicationServices');
const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 2, ${safeInt(-dy)}, ${safeInt(dx)});
$.CGEventSetIntegerValueField(ev, $.kCGEventSourceUserData, ${AGENT_EVENT_MAGIC});
${opts?.targetPid ? `$.CGEventPostToPid(${safeInt(opts.targetPid)}, ev);` : '$.CGEventPost($.kCGHIDEventTap, ev);'}
`);
    }
    return {
      ok: true,
      actionKind: 'scroll',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: opts?.targetPid ? 'background' : 'foreground',
      cursorPosition: { x: safeInt(x), y: safeInt(y) },
    };
  }

  async typeText(
    text: string,
    opts?: { targetPid?: number; useClipboardPaste?: boolean },
  ): Promise<ActionResult> {
    this.assertDarwin();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticKeyboard();

    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({ op: 'type', text, targetPid: opts?.targetPid }),
    );
    if (swiftOut === null) {
      await this.runJxa(buildMacOsJxaTypeTextScript(text, opts?.targetPid));
    }
    return {
      ok: true,
      actionKind: 'type',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: opts?.targetPid ? 'background' : 'foreground',
    };
  }

  async hotkey(keys: string[], opts?: { targetPid?: number }): Promise<ActionResult> {
    this.assertDarwin();
    const start = performance.now();
    this.takeoverDetector.recordSyntheticKeyboard();

    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({ op: 'hotkey', keys, targetPid: opts?.targetPid }),
    );
    if (swiftOut === null) {
      await this.runJxa(buildMacOsJxaHotkeyScript(keys, opts?.targetPid));
    }
    return {
      ok: true,
      actionKind: 'hotkey',
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: opts?.targetPid ? 'background' : 'foreground',
    };
  }

  async launchApp(appOrUrl: string): Promise<ActionResult> {
    this.assertDarwin();
    const start = performance.now();
    const { args, actionKind } = buildMacOsLaunchArgs(appOrUrl);
    await execFileAsync('open', args, {
      timeout: this.commandTimeoutMs,
    });
    return {
      ok: true,
      actionKind,
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      delivery: 'foreground',
    };
  }

  async focusWindow(windowId: string | number): Promise<void> {
    this.assertDarwin();
    const appName = String(windowId).replace(/[\0\r\n]/g, '').trim();
    if (!appName) return;
    await this.runJxa(`Application(${JSON.stringify(appName)}).activate();`).catch(() => {});
  }

  setTakeoverWhitelistRects(rects: Rect[]): void {
    this.takeoverDetector.setWhitelistRects(rects);
  }

  onPhysicalTakeover(handler: (event: TakeoverEvent) => void): () => void {
    return this.takeoverDetector.onTakeover(handler);
  }

  async releaseAllHeldInputs(): Promise<void> {
    if (process.platform !== 'darwin') return;
    const swiftOut = await this.tryRunSwiftHelper(
      this.nativeHelperPaths.cgEventSwift,
      buildMacOsCgEventArgs({ op: 'release' }),
    );
    if (swiftOut !== null) return;

    const modKeyCodes = [55, 56, 58, 59]; // Cmd, Shift, Option, Control
    await this.runJxa(`
ObjC.import('ApplicationServices');
for (const code of ${JSON.stringify(modKeyCodes)}) {
  const ev = $.CGEventCreateKeyboardEvent(null, code, false);
  $.CGEventSetIntegerValueField(ev, $.kCGEventSourceUserData, ${AGENT_EVENT_MAGIC});
  $.CGEventPost($.kCGHIDEventTap, ev);
}
`).catch(() => {});
  }

  /**
   * Compiles a standalone Swift helper once into an optimized native binary cache
   * (or runs it via `swift <file>`), returning `null` if Swift isn't installed so
   * callers can gracefully fall back to JXA `osascript`.
   */
  private async tryRunSwiftHelper(swiftPath: string, args: string[]): Promise<string | null> {
    if (!this.preferSwiftHelpers || !existsSync(swiftPath)) return null;
    if (this.swiftAvailable === false) return null;

    try {
      const binPath = await this.ensureCompiledSwiftBinary(swiftPath);
      if (binPath) {
        const { stdout } = await execFileAsync(binPath, args, {
          timeout: this.commandTimeoutMs,
          maxBuffer: 10 * 1024 * 1024,
        });
        this.swiftAvailable = true;
        return stdout;
      }

      const { stdout } = await execFileAsync('swift', [swiftPath, ...args], {
        timeout: Math.max(this.commandTimeoutMs, 10_000),
        maxBuffer: 10 * 1024 * 1024,
      });
      this.swiftAvailable = true;
      return stdout;
    } catch {
      this.swiftAvailable = false;
      return null;
    }
  }

  private async ensureCompiledSwiftBinary(swiftPath: string): Promise<string | null> {
    const cached = this.compiledBinaryCache.get(swiftPath);
    if (cached && existsSync(cached)) return cached;

    try {
      const src = await readFile(swiftPath, 'utf8');
      const digest = createHash('sha256').update(src).digest('hex').slice(0, 12);
      await mkdir(this.swiftCacheDir, { recursive: true });
      const base = swiftPath.split(/[\\/]/).pop()?.replace(/\.swift$/, '') ?? 'helper';
      const outBin = join(this.swiftCacheDir, `${base}-${digest}`);
      if (existsSync(outBin)) {
        this.compiledBinaryCache.set(swiftPath, outBin);
        return outBin;
      }

      await execFileAsync('swiftc', ['-O', swiftPath, '-o', outBin], {
        timeout: 20_000,
      });
      this.compiledBinaryCache.set(swiftPath, outBin);
      return outBin;
    } catch {
      return null;
    }
  }

  private async detectBackingScaleFactor(): Promise<number> {
    try {
      const displays = await this.getDisplays();
      const primary = displays.find((d) => d.primary) ?? displays[0];
      if (primary && primary.dpiScale > 0) return primary.dpiScale;
    } catch {
      // Fallback to JXA AppKit query
    }
    try {
      const out = await this.runJxa(
        "ObjC.import('AppKit'); String($.NSScreen.mainScreen.backingScaleFactor);",
      );
      const parsed = Number.parseFloat(out.trim());
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    } catch {
      return 1;
    }
  }

  private async runJxa(script: string): Promise<string> {
    const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
      timeout: this.commandTimeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    return stdout;
  }

  private assertDarwin(): void {
    if (process.platform !== 'darwin') {
      throw new Error('MacOSDesktopDriver can only execute native commands on darwin');
    }
  }
}
