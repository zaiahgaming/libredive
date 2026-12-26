import { createHash } from 'node:crypto';
import {
  TAKEOVER_THRESHOLDS,
  type AccessibilityElement,
  type Point,
  type Rect,
} from '@libredive/shared';
import {
  cloneRgba,
  cropRgba,
  drawFilledRect,
  drawRectOutline,
  drawText5x7,
  encodePng,
  ensureRgbaImage,
  hexToRgba,
  measureText5x7,
  type RawRgbaImage,
  type RgbaColor,
} from './png.js';
import {
  mergeA11yWithCvProposals,
  type UiDetectorOptions,
} from './ui-detector.js';

export interface SomBadgeRecord {
  readonly elementId: number;
  readonly label: string;
  readonly elementBounds: Rect;
  readonly badgeRect: Rect;
}

export interface SomOverlayOptions {
  /** Optional scale multiplier if frame resolution differs from logical AX coordinates (e.g. Retina 2.0). */
  coordinateScale?: number;
  /** Draw bounding box outlines around each element. Default: true. */
  drawOutlines?: boolean;
  /** Outline stroke thickness in px. Default: 2. */
  outlineThickness?: number;
  /** Badge background hex color (high-contrast dark obsidian). Default: '#0F172A'. */
  badgeBgHex?: string;
  /** Badge border / outline accent hex color. Default: '#38BDF8'. */
  accentHex?: string;
  /** Badge text hex color. Default: '#FFFFFF'. */
  badgeTextHex?: string;
  /** Pixel scale for 5x7 badge font. Default: 1 (or 2 on HiDPI). */
  fontScale?: number;
  /** Also return an encoded PNG buffer. Default: false. */
  encodeOutputPng?: boolean;
}

export interface SomOverlayResult {
  readonly image: RawRgbaImage;
  readonly pngBuffer?: Buffer;
  readonly badges: SomBadgeRecord[];
}

export interface RoiZoomCropOptions {
  /** Native ROI crop size in pixels (width & height). Default: 768 (768x768). */
  size?: number;
  /** Also return PNG buffer of the cropped patch. Default: false. */
  encodeOutputPng?: boolean;
}

export interface RoiZoomCropResult {
  readonly image: RawRgbaImage;
  readonly pngBuffer?: Buffer;
  /** Actual crop rectangle in source image pixel coordinates. */
  readonly cropRect: Rect;
  /** Center point in source image pixel coordinates. */
  readonly targetPoint: Point;
  /** Position of the original target point relative to the cropped image origin. */
  readonly targetInCrop: Point;
}

export interface StalePatchSnapshot {
  readonly center: Point;
  readonly patchRect: Rect;
  readonly size: number;
  /** Grayscale luminance patch bytes (width * height). */
  readonly luma: Uint8Array;
  /** SHA-256 hex digest of the patch luminance bytes. */
  readonly hash: string;
}

export interface StalePixelGuardResult {
  /** True when the live 48x48 patch around the click target shifted beyond threshold. */
  readonly stale: boolean;
  /** Mean Absolute Difference (0..255) between observed and live 48x48 patch. */
  readonly mad: number;
  /** Threshold used to decide staleness (default 18). */
  readonly threshold: number;
  readonly observedHash: string;
  readonly liveHash: string;
  readonly patchRect: Rect;
}

const ROLE_ACCENTS: Record<string, string> = {
  button: '#2563EB',
  link: '#0284C7',
  textfield: '#059669',
  textbox: '#059669',
  searchbox: '#059669',
  menuitem: '#7C3AED',
  tab: '#D97706',
  checkbox: '#DB2777',
  slider: '#0891B2',
  icon: '#EA580C',
  toolbar: '#4F46E5',
  control: '#0EA5E9',
};

function getAccentColorForElement(role: string, fallbackHex: string): RgbaColor {
  const key = role.trim().toLowerCase();
  return hexToRgba(ROLE_ACCENTS[key] ?? fallbackHex, 255);
}

export interface RenderSetOfMarkOptions extends SomOverlayOptions {
  /**
   * Automatically run classical CV UI-element detection when OS A11y elements
   * are sparse (< minA11yCount). Default: true.
   */
  autoDetectCanvasFallback?: boolean;
  /** Minimum OS A11y elements before CV canvas fallback triggers. Default: 3. */
  minA11yCount?: number;
  /** Always merge CV canvas proposals even when A11y elements are present. Default: false. */
  alwaysDetectCanvas?: boolean;
  /** Optional classical CV detector tuning options. */
  cvOptions?: UiDetectorOptions;
}

export interface RenderSetOfMarkResult extends SomOverlayResult {
  /** Final merged & sequentially indexed elements stamped on the image. */
  readonly elements: AccessibilityElement[];
  /** True when classical CV detector supplemented sparse/empty OS A11y elements. */
  readonly usedCvFallback: boolean;
  /** CV detection latency in milliseconds when fallback ran. */
  readonly cvLatencyMs?: number;
}

/**
 * Stamps crisp high-contrast Set-of-Mark (SoM) numbered badges ([1], [2], ...)
 * and optional bounding outlines onto a cloned off-screen frame for VLM grounding.
 */
export function renderSomOverlay(
  input: RawRgbaImage | Uint8Array | Buffer,
  elements: readonly AccessibilityElement[],
  opts: SomOverlayOptions = {},
): SomOverlayResult {
  const source = ensureRgbaImage(input);
  const annotated = cloneRgba(source);

  const scale = opts.coordinateScale ?? 1;
  const drawOutlines = opts.drawOutlines ?? true;
  const outlineThickness = Math.max(1, opts.outlineThickness ?? 2);
  const badgeBg = hexToRgba(opts.badgeBgHex ?? '#0F172A', 255);
  const badgeText = hexToRgba(opts.badgeTextHex ?? '#FFFFFF', 255);
  const defaultAccentHex = opts.accentHex ?? '#38BDF8';
  const fontScale = opts.fontScale ?? (scale >= 1.75 ? 2 : 1);
  const padX = 3 * fontScale;
  const padY = 2 * fontScale;

  const badges: SomBadgeRecord[] = [];

  for (const el of elements) {
    const bounds: Rect = {
      x: Math.round(el.bounds.x * scale),
      y: Math.round(el.bounds.y * scale),
      width: Math.max(1, Math.round(el.bounds.width * scale)),
      height: Math.max(1, Math.round(el.bounds.height * scale)),
    };

    // Skip elements completely outside the image
    if (
      bounds.x >= annotated.width ||
      bounds.y >= annotated.height ||
      bounds.x + bounds.width <= 0 ||
      bounds.y + bounds.height <= 0
    ) {
      continue;
    }

    const accent = getAccentColorForElement(el.role, defaultAccentHex);
    if (drawOutlines) {
      drawRectOutline(annotated, bounds, accent, outlineThickness);
    }

    const label = `[${el.id}]`;
    const textMetrics = measureText5x7(label, fontScale);
    const badgeW = textMetrics.width + padX * 2;
    const badgeH = textMetrics.height + padY * 2;

    // Place badge at top-left of element (or above if space allows), clamped inside frame
    const desiredX = bounds.x;
    const desiredY = bounds.y >= badgeH + 2 ? bounds.y - badgeH : bounds.y;
    const bx = Math.max(0, Math.min(annotated.width - badgeW, desiredX));
    const by = Math.max(0, Math.min(annotated.height - badgeH, desiredY));

    const badgeRect: Rect = { x: bx, y: by, width: badgeW, height: badgeH };
    drawFilledRect(annotated, badgeRect, badgeBg);
    drawRectOutline(annotated, badgeRect, accent, 1);
    drawText5x7(annotated, label, bx + padX, by + padY, badgeText, fontScale);

    badges.push({
      elementId: el.id,
      label,
      elementBounds: bounds,
      badgeRect,
    });
  }

  return {
    image: annotated,
    pngBuffer: opts.encodeOutputPng ? encodePng(annotated) : undefined,
    badges,
  };
}

/**
 * Unified Set-of-Mark (SoM) renderer with automatic classical CV canvas fallback:
 * When OS A11y elements are sparse (e.g., Photoshop, Premiere, Blender, VNC, games),
 * automatically runs `detectUiElements()` and stamps `[1]`, `[2]`, ... tags onto
 * detected canvas widgets alongside any available OS A11y elements.
 */
export function renderSetOfMark(
  input: RawRgbaImage | Uint8Array | Buffer,
  elements: readonly AccessibilityElement[] = [],
  opts: RenderSetOfMarkOptions = {},
): RenderSetOfMarkResult {
  const source = ensureRgbaImage(input);
  const autoFallback = opts.autoDetectCanvasFallback ?? true;

  if (!autoFallback && !opts.alwaysDetectCanvas) {
    const normalized = elements.map((e, idx) => ({ ...e, id: idx + 1, bounds: { ...e.bounds } }));
    const overlay = renderSomOverlay(source, normalized, opts);
    return {
      ...overlay,
      elements: normalized,
      usedCvFallback: false,
    };
  }

  const merged = mergeA11yWithCvProposals(elements, source, {
    ...(opts.cvOptions ?? {}),
    minA11yCount: opts.minA11yCount ?? 3,
    alwaysDetect: opts.alwaysDetectCanvas ?? false,
  });

  const overlay = renderSomOverlay(source, merged.elements, opts);
  return {
    ...overlay,
    elements: merged.elements,
    usedCvFallback: merged.usedCvFallback,
    cvLatencyMs: merged.cvResult?.latencyMs,
  };
}

/**
 * Extracts a 2-stage native-resolution ROI zoom crop (default 768x768) centered
 * around target coordinates, clamping cleanly to source frame boundaries.
 */
export function extractRoiZoomCrop(
  input: RawRgbaImage | Uint8Array | Buffer,
  target: Point,
  opts: RoiZoomCropOptions = {},
): RoiZoomCropResult {
  const source = ensureRgbaImage(input);
  const desiredSize = Math.max(16, Math.round(opts.size ?? 768));

  const cropW = Math.min(source.width, desiredSize);
  const cropH = Math.min(source.height, desiredSize);

  const clampedTargetX = Math.max(0, Math.min(source.width - 1, Math.round(target.x)));
  const clampedTargetY = Math.max(0, Math.min(source.height - 1, Math.round(target.y)));

  let x0 = Math.round(clampedTargetX - cropW / 2);
  let y0 = Math.round(clampedTargetY - cropH / 2);

  x0 = Math.max(0, Math.min(source.width - cropW, x0));
  y0 = Math.max(0, Math.min(source.height - cropH, y0));

  const cropRect: Rect = { x: x0, y: y0, width: cropW, height: cropH };
  const cropped = cropRgba(source, cropRect);

  return {
    image: cropped,
    pngBuffer: opts.encodeOutputPng ? encodePng(cropped) : undefined,
    cropRect,
    targetPoint: { x: clampedTargetX, y: clampedTargetY },
    targetInCrop: {
      x: clampedTargetX - x0,
      y: clampedTargetY - y0,
    },
  };
}

/** Maps a refined Stage-2 coordinate inside an ROI crop back to full source pixel space. */
export function mapRoiPointToSource(pointInCrop: Point, cropRect: Rect): Point {
  return {
    x: Math.round(cropRect.x + pointInCrop.x),
    y: Math.round(cropRect.y + pointInCrop.y),
  };
}

/**
 * Extracts a 48x48 (default) grayscale luminance patch centered on a target click coordinate
 * and computes its deterministic SHA-256 patch hash for the pre-dispatch stale-pixel guard.
 */
export function extractStaleGuardPatch(
  input: RawRgbaImage | Uint8Array | Buffer,
  center: Point,
  patchSize = 48,
): StalePatchSnapshot {
  const image = ensureRgbaImage(input);
  const size = Math.max(4, Math.round(patchSize));
  const patchW = Math.min(image.width, size);
  const patchH = Math.min(image.height, size);

  const cx = Math.max(0, Math.min(image.width - 1, Math.round(center.x)));
  const cy = Math.max(0, Math.min(image.height - 1, Math.round(center.y)));

  const x0 = Math.max(0, Math.min(image.width - patchW, Math.round(cx - patchW / 2)));
  const y0 = Math.max(0, Math.min(image.height - patchH, Math.round(cy - patchH / 2)));

  const luma = new Uint8Array(patchW * patchH);
  for (let y = 0; y < patchH; y += 1) {
    const srcRow = (y0 + y) * image.width;
    const dstRow = y * patchW;
    for (let x = 0; x < patchW; x += 1) {
      const idx = (srcRow + x0 + x) * 4;
      const r = image.data[idx] ?? 0;
      const g = image.data[idx + 1] ?? 0;
      const b = image.data[idx + 2] ?? 0;
      luma[dstRow + x] = (77 * r + 150 * g + 29 * b) >>> 8;
    }
  }

  const hash = createHash('sha256').update(luma).digest('hex').slice(0, 16);
  return {
    center: { x: cx, y: cy },
    patchRect: { x: x0, y: y0, width: patchW, height: patchH },
    size: patchW,
    luma,
    hash,
  };
}

/**
 * 48x48 Pre-Dispatch Stale-Pixel Guard:
 * Compares the local 48x48 grayscale patch around (x, y) between the observed frame
 * (used for planning/grounding) and the live frame right before click dispatch.
 * Aborts when L1 MAD exceeds threshold (default TAKEOVER_THRESHOLDS.stalePatchMadThreshold = 18).
 */
export function checkStalePixelGuard(
  observedFrame: RawRgbaImage | Uint8Array | Buffer | StalePatchSnapshot,
  liveFrame: RawRgbaImage | Uint8Array | Buffer | StalePatchSnapshot,
  target: Point,
  opts: { threshold?: number; patchSize?: number } = {},
): StalePixelGuardResult {
  const threshold = opts.threshold ?? TAKEOVER_THRESHOLDS.stalePatchMadThreshold;
  const patchSize = opts.patchSize ?? 48;

  const observedPatch = isStalePatchSnapshot(observedFrame)
    ? observedFrame
    : extractStaleGuardPatch(observedFrame, target, patchSize);
  const livePatch = isStalePatchSnapshot(liveFrame)
    ? liveFrame
    : extractStaleGuardPatch(liveFrame, target, patchSize);

  const len = Math.min(observedPatch.luma.length, livePatch.luma.length);
  let sumAbs = 0;
  for (let i = 0; i < len; i += 1) {
    sumAbs += Math.abs((observedPatch.luma[i] ?? 0) - (livePatch.luma[i] ?? 0));
  }
  const mad = len > 0 ? sumAbs / len : 0;

  return {
    stale: mad > threshold,
    mad: Math.round(mad * 100) / 100,
    threshold,
    observedHash: observedPatch.hash,
    liveHash: livePatch.hash,
    patchRect: livePatch.patchRect,
  };
}

function isStalePatchSnapshot(
  value: RawRgbaImage | Uint8Array | Buffer | StalePatchSnapshot,
): value is StalePatchSnapshot {
  return (
    !(value instanceof Uint8Array) &&
    'luma' in value &&
    'hash' in value &&
    value.luma instanceof Uint8Array
  );
}
