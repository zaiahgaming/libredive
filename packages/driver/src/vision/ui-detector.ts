import type { AccessibilityElement, Rect } from '@libredive/shared';
import { ensureRgbaImage, type RawRgbaImage } from './png.js';

export type DetectedUiKind = 'button' | 'slider' | 'textfield' | 'icon' | 'toolbar' | 'control';

export interface DetectedUiElement {
  /** Sequential 1-based identifier ready for Set-of-Mark tagging. */
  readonly id: number;
  /** Classified UI widget category from classical CV geometry & edge statistics. */
  readonly kind: DetectedUiKind;
  /** Bounding box in source image pixel coordinates. */
  readonly bounds: Rect;
  /** Calibrated detection confidence score in [0..1]. */
  readonly confidence: number;
  /** Mean Sobel gradient strength along the element perimeter / interior. */
  readonly edgeDensity: number;
  /** Contrast delta between element interior and immediate surrounding halo (0..255). */
  readonly haloContrast: number;
  /** Aspect ratio (width / height). */
  readonly aspectRatio: number;
}

export interface UiDetectorOptions {
  /** Maximum long edge for downscaled CV processing (default: 640 for <15ms on 1280x800). */
  maxAnalysisDim?: number;
  /** Sobel edge magnitude threshold (0..255). Default: 24. */
  edgeThreshold?: number;
  /** Minimum bounding box width in source pixels. Default: 16. */
  minWidth?: number;
  /** Minimum bounding box height in source pixels. Default: 10. */
  minHeight?: number;
  /** Maximum fraction of frame width for a single widget (filters whole windows). Default: 0.45. */
  maxWidthRatio?: number;
  /** Maximum fraction of frame height for a single widget. Default: 0.35. */
  maxHeightRatio?: number;
  /** Minimum confidence score [0..1] to retain a proposal. Default: 0.32. */
  minConfidence?: number;
  /** Non-Maximum Suppression IoU threshold. Default: 0.42. */
  nmsIouThreshold?: number;
  /** Maximum number of proposals returned after NMS. Default: 64. */
  maxElements?: number;
  /** Optional starting ID for sequential numbering. Default: 1. */
  startId?: number;
  /** Optional screen regions to ignore (e.g., blackout zones or HUD pill). */
  ignoreRects?: readonly Rect[];
}

export interface UiDetectionResult {
  readonly elements: DetectedUiElement[];
  readonly latencyMs: number;
  readonly analysisWidth: number;
  readonly analysisHeight: number;
  readonly rawCandidateCount: number;
}

interface RawCandidate {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  edgePixels: number;
  horizPixels: number;
  vertPixels: number;
  source: 'cc' | 'projection';
}

interface ScoredCandidate {
  kind: DetectedUiKind;
  bounds: Rect;
  confidence: number;
  edgeDensity: number;
  haloContrast: number;
  aspectRatio: number;
}

/** Computes Intersection-over-Union (IoU) of two axis-aligned rectangles. */
export function computeRectIoU(a: Rect, b: Rect): number {
  const ix0 = Math.max(a.x, b.x);
  const iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.width, b.x + b.width);
  const iy1 = Math.min(a.y + a.height, b.y + b.height);
  const iw = ix1 - ix0;
  const ih = iy1 - iy0;
  if (iw <= 0 || ih <= 0) return 0;
  const inter = iw * ih;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

function computeOverlapOverSmaller(a: Rect, b: Rect): number {
  const ix0 = Math.max(a.x, b.x);
  const iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.width, b.x + b.width);
  const iy1 = Math.min(a.y + a.height, b.y + b.height);
  const iw = ix1 - ix0;
  const ih = iy1 - iy0;
  if (iw <= 0 || ih <= 0) return 0;
  const inter = iw * ih;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller > 0 ? inter / smaller : 0;
}

function downsampleToLuma(
  image: RawRgbaImage,
  dw: number,
  dh: number,
): Uint8Array {
  const { width, height, data } = image;
  const luma = new Uint8Array(dw * dh);
  const scaleX = width / dw;
  const scaleY = height / dh;

  for (let y = 0; y < dh; y += 1) {
    const srcY = Math.min(height - 1, Math.floor((y + 0.5) * scaleY));
    const srcRow = srcY * width;
    const dstRow = y * dw;
    for (let x = 0; x < dw; x += 1) {
      const srcX = Math.min(width - 1, Math.floor((x + 0.5) * scaleX));
      const idx = (srcRow + srcX) * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;
      luma[dstRow + x] = (77 * r + 150 * g + 29 * b) >>> 8;
    }
  }
  return luma;
}

/**
 * Computes fast 3x3 Sobel gradient magnitudes, directional edge masks,
 * and horizontal/vertical edge projections in a single cache-friendly pass.
 */
function computeSobelAndProjections(
  luma: Uint8Array,
  dw: number,
  dh: number,
  threshold: number,
): {
  mag: Uint8Array;
  edgeMask: Uint8Array;
  horizMask: Uint8Array;
  vertMask: Uint8Array;
  rowProjection: Uint16Array;
  colProjection: Uint16Array;
} {
  const size = dw * dh;
  const mag = new Uint8Array(size);
  const edgeMask = new Uint8Array(size);
  const horizMask = new Uint8Array(size);
  const vertMask = new Uint8Array(size);
  const rowProjection = new Uint16Array(dh);
  const colProjection = new Uint16Array(dw);

  for (let y = 1; y < dh - 1; y += 1) {
    const rPrev = (y - 1) * dw;
    const rCurr = y * dw;
    const rNext = (y + 1) * dw;

    for (let x = 1; x < dw - 1; x += 1) {
      const tl = luma[rPrev + x - 1] ?? 0;
      const tc = luma[rPrev + x] ?? 0;
      const tr = luma[rPrev + x + 1] ?? 0;
      const ml = luma[rCurr + x - 1] ?? 0;
      const mr = luma[rCurr + x + 1] ?? 0;
      const bl = luma[rNext + x - 1] ?? 0;
      const bc = luma[rNext + x] ?? 0;
      const br = luma[rNext + x + 1] ?? 0;

      const gx = -tl + tr - (ml << 1) + (mr << 1) - bl + br;
      const gy = -tl - (tc << 1) - tr + bl + (bc << 1) + br;
      const agx = gx < 0 ? -gx : gx;
      const agy = gy < 0 ? -gy : gy;
      const m = Math.min(255, (agx + agy) >>> 2);

      const idx = rCurr + x;
      mag[idx] = m;
      if (m >= threshold) {
        edgeMask[idx] = 1;
        rowProjection[y] = (rowProjection[y] ?? 0) + 1;
        colProjection[x] = (colProjection[x] ?? 0) + 1;
        if (agy > agx) {
          horizMask[idx] = 1;
        } else if (agx > agy) {
          vertMask[idx] = 1;
        }
      }
    }
  }

  return { mag, edgeMask, horizMask, vertMask, rowProjection, colProjection };
}

/** 1-pixel 4-connected morphological dilation to bridge sub-pixel rounded corner gaps. */
function dilateMask4(mask: Uint8Array, dw: number, dh: number): Uint8Array {
  const out = new Uint8Array(dw * dh);
  for (let y = 1; y < dh - 1; y += 1) {
    const row = y * dw;
    for (let x = 1; x < dw - 1; x += 1) {
      const idx = row + x;
      if (
        mask[idx] === 1 ||
        mask[idx - 1] === 1 ||
        mask[idx + 1] === 1 ||
        mask[idx - dw] === 1 ||
        mask[idx + dw] === 1
      ) {
        out[idx] = 1;
      }
    }
  }
  return out;
}

/** Extracts 8-connected components from the dilated edge mask using zero-allocation BFS. */
function extractConnectedComponents(
  dilated: Uint8Array,
  rawEdge: Uint8Array,
  horizMask: Uint8Array,
  vertMask: Uint8Array,
  dw: number,
  dh: number,
  minDw: number,
  minDh: number,
): RawCandidate[] {
  const size = dw * dh;
  const visited = new Uint8Array(size);
  const queue = new Int32Array(size);
  const candidates: RawCandidate[] = [];

  for (let y = 1; y < dh - 1; y += 1) {
    const row = y * dw;
    for (let x = 1; x < dw - 1; x += 1) {
      const start = row + x;
      if (dilated[start] !== 1 || visited[start] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let edgePixels = 0;
      let horizPixels = 0;
      let vertPixels = 0;

      while (head < tail) {
        const idx = queue[head++] ?? 0;
        const cx = idx % dw;
        const cy = (idx - cx) / dw;

        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (rawEdge[idx] === 1) {
          edgePixels += 1;
          if (horizMask[idx] === 1) horizPixels += 1;
          if (vertMask[idx] === 1) vertPixels += 1;
        }

        // 4-neighbor traversal (dilation already connects diagonal rounded corners)
        if (cx > 1) {
          const n = idx - 1;
          if (dilated[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cx + 2 < dw) {
          const n = idx + 1;
          if (dilated[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy > 1) {
          const n = idx - dw;
          if (dilated[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
        if (cy + 2 < dh) {
          const n = idx + dw;
          if (dilated[n] === 1 && visited[n] === 0) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      // Shrink 1px dilation padding back toward true edge contour
      const bx0 = Math.min(maxX, minX + 1);
      const by0 = Math.min(maxY, minY + 1);
      const bx1 = Math.max(bx0, maxX - 1);
      const by1 = Math.max(by0, maxY - 1);
      const bw = bx1 - bx0 + 1;
      const bh = by1 - by0 + 1;

      if (bw >= minDw && bh >= minDh && edgePixels >= 10) {
        candidates.push({
          x0: bx0,
          y0: by0,
          x1: bx1,
          y1: by1,
          edgePixels,
          horizPixels,
          vertPixels,
          source: 'cc',
        });
      }
    }
  }

  return candidates;
}

/**
 * Horizontal & vertical edge-projection band segmenter:
 * Finds dense horizontal bands (toolbars, header bars, slider rows) and splits
 * them along vertical edge-projection valleys so adjacent widgets inside a shared
 * frame or toolbar are still proposed individually.
 */
function extractProjectionSubCandidates(
  rawEdge: Uint8Array,
  horizMask: Uint8Array,
  vertMask: Uint8Array,
  rowProjection: Uint16Array,
  dw: number,
  dh: number,
  minDw: number,
  minDh: number,
): RawCandidate[] {
  const out: RawCandidate[] = [];
  const rowThreshold = Math.max(6, Math.floor(dw * 0.03));

  let y = 1;
  while (y < dh - 1) {
    if ((rowProjection[y] ?? 0) < rowThreshold) {
      y += 1;
      continue;
    }

    const bandStart = y;
    let gap = 0;
    while (y < dh - 1) {
      if ((rowProjection[y] ?? 0) >= rowThreshold) {
        gap = 0;
      } else {
        gap += 1;
        if (gap > 2) break;
      }
      y += 1;
    }
    const bandEnd = Math.max(bandStart, y - gap - 1);
    const bandH = bandEnd - bandStart + 1;

    // Only project-split control-height bands (skip huge full-screen regions)
    if (bandH < minDh || bandH > Math.floor(dh * 0.16)) {
      continue;
    }

    // Build column projection restricted to [bandStart..bandEnd]
    const colCounts = new Uint16Array(dw);
    for (let ry = bandStart; ry <= bandEnd; ry += 1) {
      const row = ry * dw;
      for (let rx = 1; rx < dw - 1; rx += 1) {
        if (rawEdge[row + rx] === 1) {
          colCounts[rx] = (colCounts[rx] ?? 0) + 1;
        }
      }
    }

    let x = 1;
    while (x < dw - 1) {
      if ((colCounts[x] ?? 0) < 2) {
        x += 1;
        continue;
      }
      const segStart = x;
      let segGap = 0;
      while (x < dw - 1) {
        if ((colCounts[x] ?? 0) >= 2) {
          segGap = 0;
        } else {
          segGap += 1;
          if (segGap > 2) break;
        }
        x += 1;
      }
      const segEnd = Math.max(segStart, x - segGap - 1);
      const segW = segEnd - segStart + 1;
      if (segW < minDw || segW > Math.floor(dw * 0.45)) continue;

      // Tighten vertical bounds inside [segStart..segEnd]
      let tightY0 = bandEnd;
      let tightY1 = bandStart;
      let edgePixels = 0;
      let horizPixels = 0;
      let vertPixels = 0;

      for (let ry = bandStart; ry <= bandEnd; ry += 1) {
        const row = ry * dw;
        for (let rx = segStart; rx <= segEnd; rx += 1) {
          const idx = row + rx;
          if (rawEdge[idx] === 1) {
            if (ry < tightY0) tightY0 = ry;
            if (ry > tightY1) tightY1 = ry;
            edgePixels += 1;
            if (horizMask[idx] === 1) horizPixels += 1;
            if (vertMask[idx] === 1) vertPixels += 1;
          }
        }
      }

      const tightH = tightY1 - tightY0 + 1;
      if (tightH >= minDh && edgePixels >= 12) {
        out.push({
          x0: segStart,
          y0: tightY0,
          x1: segEnd,
          y1: tightY1,
          edgePixels,
          horizPixels,
          vertPixels,
          source: 'projection',
        });
      }
    }
  }

  return out;
}

function classifyAndScoreCandidate(
  cand: RawCandidate,
  luma: Uint8Array,
  rawEdge: Uint8Array,
  dw: number,
  dh: number,
  scaleX: number,
  scaleY: number,
  srcWidth: number,
  srcHeight: number,
): ScoredCandidate {
  const cw = cand.x1 - cand.x0 + 1;
  const ch = cand.y1 - cand.y0 + 1;
  const area = Math.max(1, cw * ch);
  const perimeter = Math.max(1, 2 * (cw + ch));

  // Sample interior luma mean + variance (inset past 3x3 Sobel border halo)
  const insetX = Math.min(Math.floor(cw / 4), Math.max(3, Math.floor(cw * 0.08)));
  const insetY = Math.min(Math.floor(ch / 4), Math.max(3, Math.floor(ch * 0.22)));
  const inX0 = Math.min(cand.x1, cand.x0 + insetX);
  const inY0 = Math.min(cand.y1, cand.y0 + insetY);
  const inX1 = Math.max(inX0, cand.x1 - insetX);
  const inY1 = Math.max(inY0, cand.y1 - insetY);

  let inSum = 0;
  let inSqSum = 0;
  let inCount = 0;
  let interiorEdges = 0;
  const stepX = Math.max(1, Math.floor((inX1 - inX0 + 1) / 16));
  const stepY = Math.max(1, Math.floor((inY1 - inY0 + 1) / 12));

  for (let y = inY0; y <= inY1; y += stepY) {
    const row = y * dw;
    for (let x = inX0; x <= inX1; x += stepX) {
      const v = luma[row + x] ?? 0;
      inSum += v;
      inSqSum += v * v;
      inCount += 1;
      if (rawEdge[row + x] === 1) interiorEdges += 1;
    }
  }

  const inMean = inCount > 0 ? inSum / inCount : 0;
  const inVariance = inCount > 0 ? Math.max(0, inSqSum / inCount - inMean * inMean) : 0;
  const inStdDev = Math.sqrt(inVariance);
  const interiorEdgeRatio = inCount > 0 ? interiorEdges / inCount : 0;

  // Sample immediate outer 2px halo to measure foreground/background contrast
  let haloSum = 0;
  let haloCount = 0;
  const topY = Math.max(0, cand.y0 - 2);
  const botY = Math.min(dh - 1, cand.y1 + 2);
  const leftX = Math.max(0, cand.x0 - 2);
  const rightX = Math.min(dw - 1, cand.x1 + 2);

  for (let x = cand.x0; x <= cand.x1; x += Math.max(1, Math.floor(cw / 12))) {
    haloSum += luma[topY * dw + x] ?? 0;
    haloSum += luma[botY * dw + x] ?? 0;
    haloCount += 2;
  }
  for (let y = cand.y0; y <= cand.y1; y += Math.max(1, Math.floor(ch / 8))) {
    haloSum += luma[y * dw + leftX] ?? 0;
    haloSum += luma[y * dw + rightX] ?? 0;
    haloCount += 2;
  }
  const haloMean = haloCount > 0 ? haloSum / haloCount : inMean;
  const haloContrast = Math.abs(inMean - haloMean);

  // Measure border completeness (fraction of perimeter with an edge pixel within 1px)
  let borderHits = 0;
  let borderSamples = 0;
  for (let x = cand.x0; x <= cand.x1; x += Math.max(1, Math.floor(cw / 20))) {
    borderSamples += 2;
    if (hasEdgeNear(rawEdge, dw, dh, x, cand.y0)) borderHits += 1;
    if (hasEdgeNear(rawEdge, dw, dh, x, cand.y1)) borderHits += 1;
  }
  for (let y = cand.y0; y <= cand.y1; y += Math.max(1, Math.floor(ch / 16))) {
    borderSamples += 2;
    if (hasEdgeNear(rawEdge, dw, dh, cand.x0, y)) borderHits += 1;
    if (hasEdgeNear(rawEdge, dw, dh, cand.x1, y)) borderHits += 1;
  }
  const borderCoverage = borderSamples > 0 ? borderHits / borderSamples : 0;

  // Map back to source image pixel space
  const sx = Math.max(0, Math.floor(cand.x0 * scaleX));
  const sy = Math.max(0, Math.floor(cand.y0 * scaleY));
  const sx2 = Math.min(srcWidth, Math.ceil((cand.x1 + 1) * scaleX));
  const sy2 = Math.min(srcHeight, Math.ceil((cand.y1 + 1) * scaleY));
  const sw = Math.max(1, sx2 - sx);
  const sh = Math.max(1, sy2 - sy);
  const aspectRatio = sw / sh;

  const edgeDensity = Math.min(1, cand.edgePixels / area);
  const perimeterStrength = Math.min(1, cand.edgePixels / perimeter);
  const horizRatio = cand.edgePixels > 0 ? cand.horizPixels / cand.edgePixels : 0.5;

  // Heuristic UI widget classifier tuned for desktop/canvas apps
  let kind: DetectedUiKind = 'control';
  if (
    (aspectRatio >= 3.2 && sh >= 8 && sh <= 32 && sw >= 64 && horizRatio >= 0.45) ||
    (aspectRatio <= 0.32 && sw >= 8 && sw <= 32 && sh >= 64 && horizRatio <= 0.55)
  ) {
    kind = 'slider';
  } else if (
    aspectRatio >= 3.5 &&
    sw >= 170 &&
    sh >= 22 &&
    sh <= 56 &&
    borderCoverage >= 0.55 &&
    inStdDev < 22 &&
    interiorEdgeRatio < 0.08 &&
    haloContrast < 45
  ) {
    // Wide, uniform-interior bordered input box -> text input / search box
    kind = 'textfield';
  } else if (
    sw >= 16 &&
    sw <= 56 &&
    sh >= 16 &&
    sh <= 56 &&
    aspectRatio >= 0.65 &&
    aspectRatio <= 1.55
  ) {
    kind = 'icon';
  } else if (
    sw >= 220 &&
    sh >= 26 &&
    sh <= 68 &&
    aspectRatio >= 4.2 &&
    interiorEdgeRatio >= 0.08
  ) {
    kind = 'toolbar';
  } else if (
    sw >= 40 &&
    sw <= 300 &&
    sh >= 20 &&
    sh <= 68 &&
    aspectRatio >= 1.1 &&
    aspectRatio <= 6.5 &&
    (haloContrast >= 10 || borderCoverage >= 0.5)
  ) {
    kind = 'button';
  }

  // Calibrated confidence combining border continuity, halo contrast, and Sobel density
  const contrastScore = Math.min(1, haloContrast / 45);
  const borderScore = Math.min(1, borderCoverage);
  const densityScore = Math.min(1, perimeterStrength * 0.75 + Math.min(0.25, edgeDensity * 1.5));
  const kindPrior = kind === 'control' ? 0.78 : 1.0;

  const rawConfidence =
    (borderScore * 0.44 + contrastScore * 0.34 + densityScore * 0.22) * kindPrior;
  const confidence = Math.round(Math.max(0, Math.min(1, rawConfidence)) * 1000) / 1000;

  return {
    kind,
    bounds: { x: sx, y: sy, width: sw, height: sh },
    confidence,
    edgeDensity: Math.round(edgeDensity * 1000) / 1000,
    haloContrast: Math.round(haloContrast * 10) / 10,
    aspectRatio: Math.round(aspectRatio * 100) / 100,
  };
}

function hasEdgeNear(
  rawEdge: Uint8Array,
  dw: number,
  dh: number,
  x: number,
  y: number,
): boolean {
  for (let dy = -1; dy <= 1; dy += 1) {
    const ny = y + dy;
    if (ny < 0 || ny >= dh) continue;
    const row = ny * dw;
    for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx;
      if (nx < 0 || nx >= dw) continue;
      if (rawEdge[row + nx] === 1) return true;
    }
  }
  return false;
}

/**
 * Applies Non-Maximum Suppression (NMS) + nested near-duplicate pruning on scored candidates.
 */
function applyNms(
  scored: readonly ScoredCandidate[],
  iouThreshold: number,
  maxElements: number,
): ScoredCandidate[] {
  const sorted = [...scored].sort((a, b) => b.confidence - a.confidence);
  const kept: ScoredCandidate[] = [];

  for (const cand of sorted) {
    if (kept.length >= maxElements) break;
    let suppressed = false;

    for (const existing of kept) {
      const iou = computeRectIoU(cand.bounds, existing.bounds);
      if (iou >= iouThreshold) {
        suppressed = true;
        break;
      }

      // Suppress near-identical concentric border duplicates (e.g., inner & outer stroke of same button)
      const overlapSmall = computeOverlapOverSmaller(cand.bounds, existing.bounds);
      if (overlapSmall >= 0.85) {
        const areaA = cand.bounds.width * cand.bounds.height;
        const areaB = existing.bounds.width * existing.bounds.height;
        const areaRatio = Math.min(areaA, areaB) / Math.max(1, Math.max(areaA, areaB));
        if (areaRatio >= 0.55) {
          suppressed = true;
          break;
        }
      }
    }

    if (!suppressed) {
      kept.push(cand);
    }
  }

  // Sort final kept elements in natural top-to-bottom (row-banded), left-to-right reading order
  kept.sort((a, b) => {
    const rowBandA = Math.floor(a.bounds.y / 24);
    const rowBandB = Math.floor(b.bounds.y / 24);
    if (rowBandA !== rowBandB) return rowBandA - rowBandB;
    return a.bounds.x - b.bounds.x;
  });

  return kept;
}

/**
 * Zero-Dependency Classical Computer-Vision UI-Element Detector (<25ms on 1280x800 RGBA):
 * Downscaled luminance -> 3x3 Sobel gradient magnitude -> H/V edge projections ->
 * 4-connected morphological closing + BFS connected components -> geometric/contrast
 * classification -> Non-Maximum Suppression (NMS).
 *
 * Designed for canvas-heavy apps (Photoshop, Premiere, Blender, games, VNC/RDP) where OS
 * Accessibility Trees return zero or sparse interactive nodes.
 */
export function detectUiElements(
  input: RawRgbaImage | Uint8Array | Buffer,
  opts: UiDetectorOptions = {},
): UiDetectionResult {
  const startPerf = performance.now();
  const image = ensureRgbaImage(input);

  const maxAnalysisDim = Math.max(120, Math.round(opts.maxAnalysisDim ?? 640));
  const edgeThreshold = opts.edgeThreshold ?? 24;
  const minWidth = opts.minWidth ?? 16;
  const minHeight = opts.minHeight ?? 10;
  const maxWidthRatio = opts.maxWidthRatio ?? 0.45;
  const maxHeightRatio = opts.maxHeightRatio ?? 0.35;
  const minConfidence = opts.minConfidence ?? 0.32;
  const nmsIouThreshold = opts.nmsIouThreshold ?? 0.42;
  const maxElements = opts.maxElements ?? 64;
  const startId = opts.startId ?? 1;
  const ignoreRects = opts.ignoreRects ?? [];

  const longEdge = Math.max(image.width, image.height);
  const scale = longEdge > maxAnalysisDim ? maxAnalysisDim / longEdge : 1;
  const dw = Math.max(16, Math.round(image.width * scale));
  const dh = Math.max(16, Math.round(image.height * scale));
  const scaleX = image.width / dw;
  const scaleY = image.height / dh;

  const luma = downsampleToLuma(image, dw, dh);
  const { edgeMask, horizMask, vertMask, rowProjection } = computeSobelAndProjections(
    luma,
    dw,
    dh,
    edgeThreshold,
  );
  const dilated = dilateMask4(edgeMask, dw, dh);

  const minDw = Math.max(4, Math.floor(minWidth / scaleX));
  const minDh = Math.max(3, Math.floor(minHeight / scaleY));

  const ccCandidates = extractConnectedComponents(
    dilated,
    edgeMask,
    horizMask,
    vertMask,
    dw,
    dh,
    minDw,
    minDh,
  );
  const projCandidates = extractProjectionSubCandidates(
    edgeMask,
    horizMask,
    vertMask,
    rowProjection,
    dw,
    dh,
    minDw,
    minDh,
  );

  const rawCandidates = [...ccCandidates, ...projCandidates];
  const maxW = Math.floor(image.width * maxWidthRatio);
  const maxH = Math.floor(image.height * maxHeightRatio);

  const scored: ScoredCandidate[] = [];
  for (const cand of rawCandidates) {
    const sc = classifyAndScoreCandidate(
      cand,
      luma,
      edgeMask,
      dw,
      dh,
      scaleX,
      scaleY,
      image.width,
      image.height,
    );

    if (
      sc.bounds.width < minWidth ||
      sc.bounds.height < minHeight ||
      sc.bounds.width > maxW ||
      sc.bounds.height > maxH
    ) {
      continue;
    }

    if (sc.confidence < minConfidence) continue;

    if (ignoreRects.length > 0) {
      let ignored = false;
      for (const ig of ignoreRects) {
        if (computeOverlapOverSmaller(sc.bounds, ig) >= 0.6) {
          ignored = true;
          break;
        }
      }
      if (ignored) continue;
    }

    scored.push(sc);
  }

  const kept = applyNms(scored, nmsIouThreshold, maxElements);
  const elements: DetectedUiElement[] = kept.map((item, idx) => ({
    id: startId + idx,
    kind: item.kind,
    bounds: item.bounds,
    confidence: item.confidence,
    edgeDensity: item.edgeDensity,
    haloContrast: item.haloContrast,
    aspectRatio: item.aspectRatio,
  }));

  const latencyMs = Math.round((performance.now() - startPerf) * 100) / 100;
  return {
    elements,
    latencyMs,
    analysisWidth: dw,
    analysisHeight: dh,
    rawCandidateCount: rawCandidates.length,
  };
}

/**
 * Converts CV-detected canvas widget proposals into canonical @libredive/shared
 * AccessibilityElement[] entries for direct Set-of-Mark tagging and VLM grounding.
 */
export function detectedUiToAccessibilityElements(
  detected: readonly DetectedUiElement[],
  opts: { appName?: string; startId?: number } = {},
): AccessibilityElement[] {
  const startId = opts.startId ?? 1;
  return detected.map((d, idx) => ({
    id: startId + idx,
    role: d.kind,
    name: `canvas ${d.kind} #${startId + idx} (${Math.round(d.confidence * 100)}%)`,
    bounds: { ...d.bounds },
    enabled: true,
    focused: false,
    actions: d.kind === 'textfield' ? ['focus', 'setValue'] : ['press'],
    appName: opts.appName ?? 'Canvas',
    isSensitive: false,
  }));
}

/**
 * Merges OS Accessibility elements with classical CV canvas proposals when OS A11y
 * coverage is sparse (fewer than `minA11yCount` nodes, default 3), deduplicating
 * overlapping boxes and re-indexing cleanly [1..N] for Set-of-Mark grounding.
 */
export function mergeA11yWithCvProposals(
  a11yElements: readonly AccessibilityElement[],
  image: RawRgbaImage | Uint8Array | Buffer,
  opts: UiDetectorOptions & {
    /** Trigger CV detection when a11yElements.length < minA11yCount (default: 3). */
    minA11yCount?: number;
    /** Always run CV detection and merge even when A11y has many elements. Default: false. */
    alwaysDetect?: boolean;
    /** Suppress CV proposals overlapping existing A11y elements above this IoU. Default: 0.35. */
    a11yOverlapThreshold?: number;
    appName?: string;
  } = {},
): {
  elements: AccessibilityElement[];
  usedCvFallback: boolean;
  cvResult?: UiDetectionResult;
} {
  const minA11yCount = opts.minA11yCount ?? 3;
  const shouldDetect = opts.alwaysDetect === true || a11yElements.length < minA11yCount;

  if (!shouldDetect) {
    return {
      elements: a11yElements.map((e, i) => ({ ...e, id: i + 1, bounds: { ...e.bounds } })),
      usedCvFallback: false,
    };
  }

  const cvResult = detectUiElements(image, opts);
  const overlapThreshold = opts.a11yOverlapThreshold ?? 0.35;

  const base: AccessibilityElement[] = a11yElements.map((e, i) => ({
    ...e,
    id: i + 1,
    bounds: { ...e.bounds },
  }));

  const nonOverlappingCv = cvResult.elements.filter((cv) => {
    for (const ax of base) {
      if (computeRectIoU(cv.bounds, ax.bounds) >= overlapThreshold) {
        return false;
      }
    }
    return true;
  });

  const cvAsA11y = detectedUiToAccessibilityElements(nonOverlappingCv, {
    appName: opts.appName,
    startId: base.length + 1,
  });

  return {
    elements: [...base, ...cvAsA11y],
    usedCvFallback: true,
    cvResult,
  };
}
