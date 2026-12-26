import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Point, Rect } from '@libredive/shared';

const execFileAsync = promisify(execFile);

export type DisplayRotation = 0 | 90 | 180 | 270;

export interface DisplayInfo {
  /** Platform display identifier (e.g., "DP-1", "HDMI-1", "display-1", "\\\\.\\DISPLAY1"). */
  readonly id: string;
  /** Human-friendly display name. */
  readonly name: string;
  /** True for the OS primary display. */
  readonly primary: boolean;
  /** Logical virtual-desktop bounds (can have negative x/y for left/above monitors). */
  readonly bounds: Rect;
  /** Usable logical work area (excluding taskbar/dock/menubar when available). */
  readonly workArea: Rect;
  /** Physical pixel bounds on this monitor (width = bounds.width * dpiScale). */
  readonly physicalBounds: Rect;
  /** DPI / Retina scale factor (1.0, 1.25, 1.5, 2.0, etc.). */
  readonly dpiScale: number;
  /** Active refresh rate in Hz, if reported. */
  readonly refreshRateHz?: number;
  /** Display clockwise rotation in degrees. */
  readonly rotation: DisplayRotation;
  /** True when the display is connected and active. */
  readonly connected: boolean;
}

export interface ResolveDisplayOptions {
  /** When point lies outside all displays (e.g. L-shaped dead corner), snap to nearest display. Default: false. */
  fallbackToNearest?: boolean;
}

function normalizeScale(scale: number | undefined): number {
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0) return 1;
  return Math.round(scale * 1000) / 1000;
}

function parseRotationToken(token: string | undefined): DisplayRotation {
  switch (token?.trim().toLowerCase()) {
    case 'right':
    case '90':
      return 90;
    case 'inverted':
    case '180':
      return 180;
    case 'left':
    case '270':
      return 270;
    default:
      return 0;
  }
}

// ============================================================================
// 1. Linux `xrandr --query` Multi-Monitor Parser
// ============================================================================

/**
 * Parses real Linux `xrandr --query` output into canonical DisplayInfo[] descriptors.
 * Handles primary flags, negative offsets, rotated displays, physical mm DPI inference,
 * and active `*` refresh rates while skipping disconnected or inactive outputs.
 */
export function parseXrandrDisplays(
  xrandrOutput: string,
  opts: {
    /** Explicit global DPI scale override (e.g., GDK_SCALE=2 or Xft.dpi/96). */
    dpiScaleOverride?: number;
    /** Optional per-output DPI scale map (e.g., { 'eDP-1': 2, 'HDMI-1': 1 }). */
    perOutputScale?: Readonly<Record<string, number>>;
  } = {},
): DisplayInfo[] {
  const lines = xrandrOutput.split(/\r?\n/);
  const displays: DisplayInfo[] = [];

  // Match lines like:
  // DP-1 connected primary 2560x1440+0+0 (normal left inverted right x axis y axis) 597mm x 336mm
  // HDMI-1 connected 1920x1080+2560+180 left (normal left inverted right x axis y axis) 527mm x 296mm
  const outputHeaderRe =
    /^([^\s]+)\s+connected\s+(primary\s+)?(\d+)x(\d+)([+-]\d+)([+-]\d+)(?:\s+(left|right|inverted|normal))?/;
  const mmRe = /(\d+)mm\s+x\s+(\d+)mm/;
  const activeModeRateRe = /^\s+\d+x\d+.*?\b(\d+(?:\.\d+)?)\*/;

  let currentIdx = -1;

  for (const line of lines) {
    const header = line.match(outputHeaderRe);
    if (header) {
      const id = header[1] ?? 'unknown';
      const primary = Boolean(header[2]);
      const physW = Number.parseInt(header[3] ?? '0', 10);
      const physH = Number.parseInt(header[4] ?? '0', 10);
      const physX = Number.parseInt(header[5] ?? '0', 10);
      const physY = Number.parseInt(header[6] ?? '0', 10);
      const rotation = parseRotationToken(header[7]);

      if (physW <= 0 || physH <= 0) {
        currentIdx = -1;
        continue;
      }

      let dpiScale = normalizeScale(opts.perOutputScale?.[id] ?? opts.dpiScaleOverride);
      if (opts.perOutputScale?.[id] === undefined && opts.dpiScaleOverride === undefined) {
        const mmMatch = line.match(mmRe);
        if (mmMatch?.[1] && mmMatch[2]) {
          const widthMm = Number.parseInt(mmMatch[1], 10);
          if (widthMm > 0) {
            const ppi = physW / (widthMm / 25.4);
            // Snap HiDPI screens cleanly (>= 175 PPI -> 2x, 135..174 PPI -> 1.5x, else 1x)
            if (ppi >= 175) dpiScale = 2;
            else if (ppi >= 135) dpiScale = 1.5;
            else dpiScale = 1;
          }
        }
      }

      const logicalBounds: Rect = {
        x: Math.round(physX / dpiScale),
        y: Math.round(physY / dpiScale),
        width: Math.round(physW / dpiScale),
        height: Math.round(physH / dpiScale),
      };

      const physicalBounds: Rect = {
        x: physX,
        y: physY,
        width: physW,
        height: physH,
      };

      displays.push({
        id,
        name: id,
        primary,
        bounds: logicalBounds,
        workArea: { ...logicalBounds },
        physicalBounds,
        dpiScale,
        rotation,
        connected: true,
      });
      currentIdx = displays.length - 1;
      continue;
    }

    // Disconnect / new output resets current mode attachment
    if (/^\S+\s+(disconnected|connected)/.test(line)) {
      currentIdx = -1;
      continue;
    }

    if (currentIdx >= 0) {
      const rateMatch = line.match(activeModeRateRe);
      if (rateMatch?.[1]) {
        const rate = Number.parseFloat(rateMatch[1]);
        const target = displays[currentIdx];
        if (target && Number.isFinite(rate) && rate > 0) {
          displays[currentIdx] = {
            ...target,
            refreshRateHz: Math.round(rate * 100) / 100,
          };
        }
      }
    }
  }

  // Ensure at least one display is marked primary when outputs exist
  if (displays.length > 0 && !displays.some((d) => d.primary)) {
    const first = displays[0]!;
    displays[0] = { ...first, primary: true };
  }

  return displays;
}

/** Queries live Linux displays via `xrandr --query` on the specified X11 DISPLAY. */
export async function queryLinuxDisplays(
  display = process.env.DISPLAY ?? ':0',
  timeoutMs = 2000,
): Promise<DisplayInfo[]> {
  try {
    const { stdout } = await execFileAsync('xrandr', ['--query'], {
      env: { ...process.env, DISPLAY: display },
      timeout: timeoutMs,
    });
    return parseXrandrDisplays(stdout);
  } catch {
    return [];
  }
}

// ============================================================================
// 2. macOS Display Descriptor Parser (SPDisplaysDataType JSON & NSScreen JSON)
// ============================================================================

export interface MacOsNsScreenDescriptor {
  id?: string | number;
  name?: string;
  primary?: boolean;
  frame: Rect;
  visibleFrame?: Rect;
  backingScaleFactor?: number;
  refreshRateHz?: number;
  rotation?: DisplayRotation;
}

interface SystemProfilerDisplayItem {
  _name?: string;
  _spdisplays_displayID?: string;
  _spdisplays_pixels?: string;
  _spdisplays_resolution?: string;
  spdisplays_resolution?: string;
  spdisplays_main?: string;
  spdisplays_retina?: string;
}

interface SystemProfilerGpuEntry {
  spdisplays_ndrvs?: SystemProfilerDisplayItem[];
}

interface SystemProfilerRoot {
  SPDisplaysDataType?: SystemProfilerGpuEntry[];
}

function parseDimPair(text: string | undefined): { width: number; height: number; hz?: number } | null {
  if (!text) return null;
  const match = text.match(/(\d+)\s*x\s*(\d+)(?:\s*@\s*(\d+(?:\.\d+)?)\s*Hz)?/i);
  if (!match?.[1] || !match[2]) return null;
  return {
    width: Number.parseInt(match[1], 10),
    height: Number.parseInt(match[2], 10),
    hz: match[3] ? Number.parseFloat(match[3]) : undefined,
  };
}

/**
 * Parses macOS display descriptors from either:
 * (a) `system_profiler SPDisplaysDataType -json` output, OR
 * (b) JXA `NSScreen.screens` descriptor array (preferred when multi-monitor offsets are needed).
 */
export function parseMacOsDisplays(
  input: string | SystemProfilerRoot | readonly MacOsNsScreenDescriptor[],
): DisplayInfo[] {
  const parsed: unknown = typeof input === 'string' ? JSON.parse(input) : input;

  // Format A: NSScreen array
  if (Array.isArray(parsed)) {
    const screens = parsed as MacOsNsScreenDescriptor[];
    const displays: DisplayInfo[] = screens.map((s, idx) => {
      const dpiScale = normalizeScale(s.backingScaleFactor ?? 1);
      const bounds: Rect = {
        x: Math.round(s.frame.x),
        y: Math.round(s.frame.y),
        width: Math.round(s.frame.width),
        height: Math.round(s.frame.height),
      };
      const workArea: Rect = s.visibleFrame
        ? {
            x: Math.round(s.visibleFrame.x),
            y: Math.round(s.visibleFrame.y),
            width: Math.round(s.visibleFrame.width),
            height: Math.round(s.visibleFrame.height),
          }
        : { ...bounds };

      return {
        id: String(s.id ?? `macos-display-${idx + 1}`),
        name: s.name ?? `Display ${idx + 1}`,
        primary: s.primary ?? (bounds.x === 0 && bounds.y === 0),
        bounds,
        workArea,
        physicalBounds: {
          x: Math.round(bounds.x * dpiScale),
          y: Math.round(bounds.y * dpiScale),
          width: Math.round(bounds.width * dpiScale),
          height: Math.round(bounds.height * dpiScale),
        },
        dpiScale,
        refreshRateHz: s.refreshRateHz,
        rotation: s.rotation ?? 0,
        connected: true,
      };
    });

    if (displays.length > 0 && !displays.some((d) => d.primary)) {
      displays[0] = { ...displays[0]!, primary: true };
    }
    return displays;
  }

  // Format B: system_profiler SPDisplaysDataType -json
  const root = parsed as SystemProfilerRoot;
  const gpus = root?.SPDisplaysDataType ?? [];
  const displays: DisplayInfo[] = [];
  let cursorLogicalX = 0;

  for (const gpu of gpus) {
    for (const item of gpu.spdisplays_ndrvs ?? []) {
      const pixels = parseDimPair(item._spdisplays_pixels);
      const logical =
        parseDimPair(item._spdisplays_resolution) ?? parseDimPair(item.spdisplays_resolution);
      const isRetina = item.spdisplays_retina === 'spdisplays_yes';

      const physW = pixels?.width ?? (logical ? logical.width * (isRetina ? 2 : 1) : 0);
      const physH = pixels?.height ?? (logical ? logical.height * (isRetina ? 2 : 1) : 0);
      if (physW <= 0 || physH <= 0) continue;

      const logW = logical?.width ?? (isRetina ? Math.round(physW / 2) : physW);
      const logH = logical?.height ?? (isRetina ? Math.round(physH / 2) : physH);
      const dpiScale = normalizeScale(logW > 0 ? physW / logW : isRetina ? 2 : 1);

      const primary = item.spdisplays_main === 'spdisplays_yes';
      const bounds: Rect = { x: cursorLogicalX, y: 0, width: logW, height: logH };
      const physicalBounds: Rect = {
        x: Math.round(cursorLogicalX * dpiScale),
        y: 0,
        width: physW,
        height: physH,
      };

      displays.push({
        id: item._spdisplays_displayID ?? `macos-display-${displays.length + 1}`,
        name: item._name ?? `Display ${displays.length + 1}`,
        primary,
        bounds,
        workArea: { ...bounds },
        physicalBounds,
        dpiScale,
        refreshRateHz: logical?.hz ?? pixels?.hz,
        rotation: 0,
        connected: true,
      });

      cursorLogicalX += logW;
    }
  }

  if (displays.length > 0 && !displays.some((d) => d.primary)) {
    displays[0] = { ...displays[0]!, primary: true };
  }
  return displays;
}

// ============================================================================
// 3. Windows Multi-Monitor Descriptor Parser (.NET Screen.AllScreens JSON)
// ============================================================================

export interface WindowsRawRect {
  X: number;
  Y: number;
  Width: number;
  Height: number;
}

export interface WindowsRawScreenDescriptor {
  DeviceName: string;
  FriendlyName?: string;
  Primary: boolean;
  Bounds: WindowsRawRect;
  WorkingArea?: WindowsRawRect;
  /** Optional physical bounds if queried via DEVMODE / Win32 EnumDisplaySettings. */
  PhysicalBounds?: WindowsRawRect;
  /** Scale factor (1.0, 1.25, 1.5, 2.0) or inferred from DpiX / 96. */
  DpiScale?: number;
  ScaleFactor?: number;
  DpiX?: number;
  RefreshRateHz?: number;
  Rotation?: DisplayRotation;
}

/**
 * Parses Windows PowerShell / .NET `System.Windows.Forms.Screen.AllScreens` JSON
 * (accepting both single-screen objects and multi-screen arrays) into DisplayInfo[].
 */
export function parseWindowsDisplays(
  input: string | WindowsRawScreenDescriptor | readonly WindowsRawScreenDescriptor[],
): DisplayInfo[] {
  const parsed: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  const rawList: WindowsRawScreenDescriptor[] = Array.isArray(parsed)
    ? (parsed as WindowsRawScreenDescriptor[])
    : parsed && typeof parsed === 'object'
      ? [parsed as WindowsRawScreenDescriptor]
      : [];

  const displays: DisplayInfo[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const s = rawList[i]!;
    if (!s.Bounds || s.Bounds.Width <= 0 || s.Bounds.Height <= 0) continue;

    const inferredScale =
      s.DpiScale ??
      s.ScaleFactor ??
      (s.DpiX && s.DpiX > 0 ? s.DpiX / 96 : undefined) ??
      (s.PhysicalBounds && s.Bounds.Width > 0
        ? s.PhysicalBounds.Width / s.Bounds.Width
        : 1);
    const dpiScale = normalizeScale(inferredScale);

    const bounds: Rect = {
      x: Math.round(s.Bounds.X),
      y: Math.round(s.Bounds.Y),
      width: Math.round(s.Bounds.Width),
      height: Math.round(s.Bounds.Height),
    };
    const workArea: Rect = s.WorkingArea
      ? {
          x: Math.round(s.WorkingArea.X),
          y: Math.round(s.WorkingArea.Y),
          width: Math.round(s.WorkingArea.Width),
          height: Math.round(s.WorkingArea.Height),
        }
      : { ...bounds };

    const physicalBounds: Rect = s.PhysicalBounds
      ? {
          x: Math.round(s.PhysicalBounds.X),
          y: Math.round(s.PhysicalBounds.Y),
          width: Math.round(s.PhysicalBounds.Width),
          height: Math.round(s.PhysicalBounds.Height),
        }
      : {
          x: Math.round(bounds.x * dpiScale),
          y: Math.round(bounds.y * dpiScale),
          width: Math.round(bounds.width * dpiScale),
          height: Math.round(bounds.height * dpiScale),
        };

    displays.push({
      id: s.DeviceName || `\\\\.\\DISPLAY${i + 1}`,
      name: s.FriendlyName ?? s.DeviceName ?? `Display ${i + 1}`,
      primary: Boolean(s.Primary),
      bounds,
      workArea,
      physicalBounds,
      dpiScale,
      refreshRateHz: s.RefreshRateHz,
      rotation: s.Rotation ?? 0,
      connected: true,
    });
  }

  if (displays.length > 0 && !displays.some((d) => d.primary)) {
    displays[0] = { ...displays[0]!, primary: true };
  }
  return displays;
}

// ============================================================================
// 4. Multi-Monitor Coordinate Resolution & High-DPI Conversion Math
// ============================================================================

function distanceToRect(x: number, y: number, rect: Rect): number {
  const dx = x < rect.x ? rect.x - x : x > rect.x + rect.width ? x - (rect.x + rect.width) : 0;
  const dy = y < rect.y ? rect.y - y : y > rect.y + rect.height ? y - (rect.y + rect.height) : 0;
  return Math.hypot(dx, dy);
}

/**
 * Resolves which DisplayInfo owns a logical virtual-desktop coordinate (x, y).
 * Uses half-open intervals [x, x+width) x [y, y+height) so shared monitor edges
 * cleanly resolve to the adjacent monitor without ambiguity.
 */
export function resolveDisplayForPoint(
  x: number,
  y: number,
  displays: readonly DisplayInfo[],
  opts: ResolveDisplayOptions = {},
): DisplayInfo | null {
  if (displays.length === 0 || !Number.isFinite(x) || !Number.isFinite(y)) return null;

  // Primary pass: exact half-open membership [x, x+w) x [y, y+h)
  for (const d of displays) {
    if (!d.connected) continue;
    if (
      x >= d.bounds.x &&
      x < d.bounds.x + d.bounds.width &&
      y >= d.bounds.y &&
      y < d.bounds.y + d.bounds.height
    ) {
      return d;
    }
  }

  // Secondary pass: inclusive far right/bottom edge (e.g., cursor clamped to width/height)
  for (const d of displays) {
    if (!d.connected) continue;
    if (
      x >= d.bounds.x &&
      x <= d.bounds.x + d.bounds.width &&
      y >= d.bounds.y &&
      y <= d.bounds.y + d.bounds.height
    ) {
      return d;
    }
  }

  if (!opts.fallbackToNearest) {
    return null;
  }

  let best: DisplayInfo | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const d of displays) {
    if (!d.connected) continue;
    const dist = distanceToRect(x, y, d.bounds);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

/** Clamps a logical coordinate strictly within a display's logical bounds [x..x+w-1, y..y+h-1]. */
export function clampPointToDisplay(point: Point, display: DisplayInfo): Point {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new RangeError(`Non-finite logical coordinate: (${point.x}, ${point.y})`);
  }
  const maxX = display.bounds.x + Math.max(0, display.bounds.width - 1);
  const maxY = display.bounds.y + Math.max(0, display.bounds.height - 1);
  return {
    x: Math.max(display.bounds.x, Math.min(maxX, Math.round(point.x))),
    y: Math.max(display.bounds.y, Math.min(maxY, Math.round(point.y))),
  };
}

/**
 * Converts a logical virtual-desktop point into physical pixel coordinates
 * for the given High-DPI display.
 */
export function logicalToPhysical(point: Point, display: DisplayInfo): Point {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new RangeError(`Non-finite logical coordinate: (${point.x}, ${point.y})`);
  }
  const scale = display.dpiScale > 0 && Number.isFinite(display.dpiScale) ? display.dpiScale : 1;
  const relX = point.x - display.bounds.x;
  const relY = point.y - display.bounds.y;
  return {
    x: Math.round(display.physicalBounds.x + relX * scale),
    y: Math.round(display.physicalBounds.y + relY * scale),
  };
}

/**
 * Converts a physical pixel coordinate on a High-DPI display back into
 * logical virtual-desktop coordinates.
 */
export function physicalToLogical(point: Point, display: DisplayInfo): Point {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new RangeError(`Non-finite physical coordinate: (${point.x}, ${point.y})`);
  }
  const scale = display.dpiScale > 0 && Number.isFinite(display.dpiScale) ? display.dpiScale : 1;
  const relX = point.x - display.physicalBounds.x;
  const relY = point.y - display.physicalBounds.y;
  return {
    x: Math.round(display.bounds.x + relX / scale),
    y: Math.round(display.bounds.y + relY / scale),
  };
}

/** Converts a logical rectangle into physical pixel coordinates on the target display. */
export function logicalRectToPhysical(rect: Rect, display: DisplayInfo): Rect {
  const origin = logicalToPhysical({ x: rect.x, y: rect.y }, display);
  const scale = display.dpiScale > 0 && Number.isFinite(display.dpiScale) ? display.dpiScale : 1;
  return {
    x: origin.x,
    y: origin.y,
    width: Math.max(0, Math.round(rect.width * scale)),
    height: Math.max(0, Math.round(rect.height * scale)),
  };
}

/** Computes the minimal logical bounding rectangle spanning all connected displays. */
export function computeVirtualDesktopBounds(displays: readonly DisplayInfo[]): Rect {
  const active = displays.filter((d) => d.connected);
  if (active.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const d of active) {
    if (d.bounds.x < minX) minX = d.bounds.x;
    if (d.bounds.y < minY) minY = d.bounds.y;
    if (d.bounds.x + d.bounds.width > maxX) maxX = d.bounds.x + d.bounds.width;
    if (d.bounds.y + d.bounds.height > maxY) maxY = d.bounds.y + d.bounds.height;
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}
