import {
  getRectCenter,
  mapToLogicalScreen,
  type AccessibilityElement,
  type CoordinateSpace,
  type GrounderAdapter,
  type GroundingRequest,
  type GroundingResult,
  type ModelAdapter,
  type Point,
  type Rect,
} from '@libredive/shared';
import { buildSomMap, extractSomBadgeId } from './som.js';

export type VisualGrounderModelFamily =
  | 'lfm3-vl-2b'
  | 'holo2-4b'
  | 'holo2-8b'
  | 'ui-tars'
  | 'omniparser-v2';

export interface RoiCropFunction {
  (
    screenshot: { base64: string; width: number; height: number },
    cropRect: Rect,
  ): Promise<{ base64: string; width: number; height: number }>;
}

export interface VisualGrounderOptions {
  adapter: ModelAdapter;
  model: string;
  family?: VisualGrounderModelFamily;
  coordinateSpace?: CoordinateSpace;
  /** Enable 2-stage 768x768 ROI zoom refinement (used by Holo2-4B/8B & LFM3-VL-2B on 4K/dense UIs). */
  enableRoiZoomRefinement?: boolean;
  roiSizePx?: number;
  /** Optional image cropper for stage-2 ROI zoom; defaults to coordinate-windowed prompt crop metadata. */
  cropScreenshot?: RoiCropFunction;
}

/**
 * Computes a clamped 768×768 Region-of-Interest (ROI) bounding box centered on a coarse
 * Stage-1 visual prediction for Stage-2 pixel-exact refinement.
 */
export function computeRoiCropBox(
  center: Point,
  screenWidth: number,
  screenHeight: number,
  roiSizePx = 768,
): Rect {
  const width = Math.min(roiSizePx, screenWidth);
  const height = Math.min(roiSizePx, screenHeight);
  const x = Math.max(0, Math.min(screenWidth - width, Math.round(center.x - width / 2)));
  const y = Math.max(0, Math.min(screenHeight - height, Math.round(center.y - height / 2)));
  return { x, y, width, height };
}

/**
 * Tier 3 Visual Grounder Adapter supporting `LFM3-VL-2B`, `Holo2-4B`/`8B`, `UI-TARS-1.5-7B`,
 * and `OmniParser v2`, with optional 2-stage 768×768 ROI zoom refinement!
 */
export class VisualGrounderAdapter implements GrounderAdapter {
  private readonly adapter: ModelAdapter;
  private readonly model: string;
  private readonly family: VisualGrounderModelFamily;
  private readonly coordinateSpace: CoordinateSpace;
  private readonly enableRoiZoomRefinement: boolean;
  private readonly roiSizePx: number;
  private readonly cropScreenshot?: RoiCropFunction;

  constructor(opts: VisualGrounderOptions) {
    this.adapter = opts.adapter;
    this.model = opts.model;
    this.family = opts.family ?? inferVisualGrounderFamily(opts.model);
    this.coordinateSpace =
      opts.coordinateSpace ??
      (this.family === 'ui-tars'
        ? 'screenshot-pixels'
        : this.family === 'omniparser-v2'
          ? 'normalized-1'
          : 'normalized-1000');
    this.enableRoiZoomRefinement = opts.enableRoiZoomRefinement ?? true;
    this.roiSizePx = opts.roiSizePx ?? 768;
    this.cropScreenshot = opts.cropScreenshot;
  }

  async ground(req: GroundingRequest, signal?: AbortSignal): Promise<GroundingResult> {
    const start = Date.now();

    // Stage 1: Full-screen coarse localization
    const stage1 = await this.queryModelForPoint(
      req.targetDescription,
      req.screenshot,
      req.logicalScreen.width,
      req.logicalScreen.height,
      'Stage 1 full-screen localization',
      signal,
    );

    // Stage 2: 768x768 ROI Zoom Refinement when enabled and screen is larger than ROI
    const shouldZoom =
      this.enableRoiZoomRefinement &&
      (req.logicalScreen.width > this.roiSizePx || req.logicalScreen.height > this.roiSizePx);

    if (shouldZoom) {
      const roiLogical = computeRoiCropBox(
        stage1.point,
        req.logicalScreen.width,
        req.logicalScreen.height,
        this.roiSizePx,
      );

      // Map logical ROI box into screenshot space for optional cropper
      const scaleX = req.screenshot.width / req.logicalScreen.width;
      const scaleY = req.screenshot.height / req.logicalScreen.height;
      const roiScreenshotRect: Rect = {
        x: Math.round(roiLogical.x * scaleX),
        y: Math.round(roiLogical.y * scaleY),
        width: Math.max(1, Math.round(roiLogical.width * scaleX)),
        height: Math.max(1, Math.round(roiLogical.height * scaleY)),
      };

      const croppedImage = this.cropScreenshot
        ? await this.cropScreenshot(req.screenshot, roiScreenshotRect)
        : {
            base64: req.screenshot.base64,
            width: roiLogical.width,
            height: roiLogical.height,
          };

      try {
        const stage2 = await this.queryModelForPoint(
          req.targetDescription,
          croppedImage,
          roiLogical.width,
          roiLogical.height,
          `Stage 2 zoomed ${roiLogical.width}x${roiLogical.height} ROI crop at (${roiLogical.x},${roiLogical.y})`,
          signal,
        );

        const refinedX = Math.max(
          0,
          Math.min(req.logicalScreen.width - 1, roiLogical.x + stage2.point.x),
        );
        const refinedY = Math.max(
          0,
          Math.min(req.logicalScreen.height - 1, roiLogical.y + stage2.point.y),
        );

        return {
          x: refinedX,
          y: refinedY,
          bounds: stage2.bounds
            ? {
                x: roiLogical.x + stage2.bounds.x,
                y: roiLogical.y + stage2.bounds.y,
                width: stage2.bounds.width,
                height: stage2.bounds.height,
              }
            : undefined,
          confidence: Math.min(0.96, Math.max(stage1.confidence, stage2.confidence) + 0.05),
          method: 'visual-grounder',
          latencyMs: Date.now() - start,
        };
      } catch {
        // Fall back gracefully to Stage 1 coordinate if Stage 2 fails
      }
    }

    return {
      x: stage1.point.x,
      y: stage1.point.y,
      bounds: stage1.bounds,
      confidence: stage1.confidence,
      method: 'visual-grounder',
      latencyMs: Date.now() - start,
    };
  }

  private async queryModelForPoint(
    targetDescription: string,
    image: { base64: string; width: number; height: number },
    targetWidth: number,
    targetHeight: number,
    stageNote: string,
    signal?: AbortSignal,
  ): Promise<{ point: Point; bounds?: Rect; confidence: number }> {
    const coordHint =
      this.coordinateSpace === 'normalized-1000'
        ? 'normalized [0..1000] coordinates'
        : this.coordinateSpace === 'normalized-1'
          ? 'normalized [0..1] coordinates'
          : `pixel coordinates within ${image.width}x${image.height}`;

    let rawText = '';
    for await (const chunk of this.adapter.streamTurn({
      model: this.model,
      temperature: 0,
      maxTokens: 128,
      signal,
      messages: [
        {
          role: 'system',
          content: [
            {
              type: 'text',
              text: `You are a precision GUI visual grounder (${this.family}). Locate the requested UI element and reply ONLY with JSON: {"x": number, "y": number, "confidence": 0.0-1.0} using ${coordHint}.`,
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'image',
              base64: image.base64,
              mimeType: 'image/jpeg',
              width: image.width,
              height: image.height,
            },
            {
              type: 'text',
              text: `${stageNote}. Locate UI target: "${targetDescription}"`,
            },
          ],
        },
      ],
    })) {
      if (chunk.type === 'text_delta' && chunk.text) {
        rawText += chunk.text;
      } else if (chunk.type === 'computer_action' && chunk.action?.kind === 'click') {
        if (chunk.action.x !== undefined && chunk.action.y !== undefined) {
          const point = mapToLogicalScreen(
            chunk.action.x,
            chunk.action.y,
            this.coordinateSpace,
            image.width,
            image.height,
            targetWidth,
            targetHeight,
          );
          return { point, confidence: 0.88 };
        }
      } else if (chunk.type === 'error' && chunk.error) {
        throw new Error(chunk.error.message);
      }
    }

    const parsed = parseVisualCoordinates(rawText);
    if (!parsed) {
      throw new Error(`Visual grounder (${this.model}) returned unparseable coordinates: ${rawText}`);
    }

    const clampedRaw = clampRawCoordForSpace(
      parsed.x,
      parsed.y,
      this.coordinateSpace,
      image.width,
      image.height,
    );
    if (!clampedRaw) {
      throw new Error(`Visual grounder (${this.model}) returned non-finite coordinates: ${rawText}`);
    }

    const point = mapToLogicalScreen(
      clampedRaw.x,
      clampedRaw.y,
      this.coordinateSpace,
      image.width,
      image.height,
      targetWidth,
      targetHeight,
    );

    let bounds: Rect | undefined;
    if (parsed.box) {
      const b0 = clampRawCoordForSpace(
        parsed.box[0],
        parsed.box[1],
        this.coordinateSpace,
        image.width,
        image.height,
      );
      const b1 = clampRawCoordForSpace(
        parsed.box[2],
        parsed.box[3],
        this.coordinateSpace,
        image.width,
        image.height,
      );
      if (b0 && b1) {
        const p0 = mapToLogicalScreen(
          b0.x,
          b0.y,
          this.coordinateSpace,
          image.width,
          image.height,
          targetWidth,
          targetHeight,
        );
        const p1 = mapToLogicalScreen(
          b1.x,
          b1.y,
          this.coordinateSpace,
          image.width,
          image.height,
          targetWidth,
          targetHeight,
        );
        bounds = {
          x: Math.min(p0.x, p1.x),
          y: Math.min(p0.y, p1.y),
          width: Math.max(1, Math.abs(p1.x - p0.x)),
          height: Math.max(1, Math.abs(p1.y - p0.y)),
        };
      }
    }

    return { point, bounds, confidence: parsed.confidence };
  }
}

export interface GrounderCascadeOptions {
  /** Minimum fuzzy score [0..1] required for Tier 0 A11y semantic match (default 0.65). */
  fuzzyMatchThreshold?: number;
  /** Optional Tier 3 visual grounder (LFM3-VL-2B / Holo2-4B / Holo2-8B / UI-TARS / OmniParser). */
  visualGrounder?: GrounderAdapter;
}

/**
 * 4-Tier Role C Precision Grounding Cascade:
 * - **Tier 0 (OS AX Tree / CDP):** Exact `elementId` (`a11y-id`, 0 ms GPU) or semantic fuzzy match (`a11y-fuzzy`).
 * - **Tier 1 (Set-of-Mark Badge):** Parses `[#id]` / `[N]` badge tags from `targetDescription` against SoM map (`som-tag`).
 * - **Tier 2 (Native CUA Coordinates):** Maps `rawCoords` (`screenshot-pixels`, `normalized-1000`, `normalized-1`) directly to logical screen (`native-cua`).
 * - **Tier 3 (Visual Grounder):** Delegates to specialist visual grounder (`LFM3-VL-2B`, `Holo2-4B/8B`, `UI-TARS`, `OmniParser v2`) with 2-stage 768×768 ROI zoom refinement (`visual-grounder`).
 */
function clampToScreen(
  point: Point,
  logicalScreen: { width: number; height: number },
): Point {
  const maxX = Math.max(0, Math.floor(logicalScreen.width) - 1);
  const maxY = Math.max(0, Math.floor(logicalScreen.height) - 1);
  const x = Number.isFinite(point.x) ? Math.max(0, Math.min(maxX, Math.round(point.x))) : 0;
  const y = Number.isFinite(point.y) ? Math.max(0, Math.min(maxY, Math.round(point.y))) : 0;
  return { x, y };
}

function clampRawCoordForSpace(
  rawX: number,
  rawY: number,
  space: CoordinateSpace,
  screenshotW: number,
  screenshotH: number,
): Point | null {
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
    return null;
  }
  switch (space) {
    case 'normalized-1000':
      return {
        x: Math.max(0, Math.min(1000, rawX)),
        y: Math.max(0, Math.min(1000, rawY)),
      };
    case 'normalized-1':
      return {
        x: Math.max(0, Math.min(1, rawX)),
        y: Math.max(0, Math.min(1, rawY)),
      };
    case 'screenshot-pixels':
      return {
        x: Math.max(0, Math.min(Math.max(1, screenshotW), rawX)),
        y: Math.max(0, Math.min(Math.max(1, screenshotH), rawY)),
      };
    default:
      return null;
  }
}

export class GrounderCascade implements GrounderAdapter {
  private readonly fuzzyThreshold: number;
  private visualGrounder?: GrounderAdapter;

  constructor(opts: GrounderCascadeOptions = {}) {
    this.fuzzyThreshold = opts.fuzzyMatchThreshold ?? 0.65;
    this.visualGrounder = opts.visualGrounder;
  }

  setVisualGrounder(grounder?: GrounderAdapter): void {
    this.visualGrounder = grounder;
  }

  async ground(req: GroundingRequest, signal?: AbortSignal): Promise<GroundingResult> {
    const start = Date.now();
    if (
      !Number.isFinite(req.logicalScreen.width) ||
      !Number.isFinite(req.logicalScreen.height) ||
      req.logicalScreen.width <= 0 ||
      req.logicalScreen.height <= 0
    ) {
      throw new Error(
        `Invalid logicalScreen dimensions: ${req.logicalScreen.width}x${req.logicalScreen.height}`,
      );
    }

    const somMap = buildSomMap(req.a11yElements);

    // ------------------------------------------------------------------------
    // Tier 0A: Exact OS Accessibility / CDP Element ID (0 ms GPU, 100% DPI-safe)
    // ------------------------------------------------------------------------
    if (req.elementId !== undefined) {
      const exact = somMap.get(req.elementId);
      if (exact && Number.isFinite(exact.center.x) && Number.isFinite(exact.center.y)) {
        const clamped = clampToScreen(exact.center, req.logicalScreen);
        return {
          x: clamped.x,
          y: clamped.y,
          bounds: exact.bounds,
          confidence: 1.0,
          method: 'a11y-id',
          latencyMs: Date.now() - start,
        };
      }
    }

    // ------------------------------------------------------------------------
    // Tier 1: Set-of-Mark Badge Reference inside Target Description (e.g. "[14]")
    // ------------------------------------------------------------------------
    const somBadgeId = extractSomBadgeId(req.targetDescription);
    if (somBadgeId !== undefined) {
      const badge = somMap.get(somBadgeId);
      if (badge && Number.isFinite(badge.center.x) && Number.isFinite(badge.center.y)) {
        const clamped = clampToScreen(badge.center, req.logicalScreen);
        return {
          x: clamped.x,
          y: clamped.y,
          bounds: badge.bounds,
          confidence: 0.97,
          method: 'som-tag',
          latencyMs: Date.now() - start,
        };
      }
    }

    // ------------------------------------------------------------------------
    // Tier 0B: Semantic OS Accessibility Tree Fuzzy Match
    // ------------------------------------------------------------------------
    if (req.targetDescription.trim().length > 0 && req.a11yElements.length > 0) {
      const best = findBestA11yMatch(req.targetDescription, req.a11yElements);
      if (best && best.score >= this.fuzzyThreshold) {
        const center = getRectCenter(best.element.bounds);
        if (Number.isFinite(center.x) && Number.isFinite(center.y)) {
          const clamped = clampToScreen(center, req.logicalScreen);
          return {
            x: clamped.x,
            y: clamped.y,
            bounds: best.element.bounds,
            confidence: Number(Math.min(0.98, best.score).toFixed(3)),
            method: 'a11y-fuzzy',
            latencyMs: Date.now() - start,
          };
        }
      }
    }

    // ------------------------------------------------------------------------
    // Tier 2: Native Computer-Use Coordinate Mapping (Claude / Gemini / OpenAI)
    // Rejects NaN/Infinity and clamps out-of-range coords cleanly to screen bounds!
    // ------------------------------------------------------------------------
    if (
      req.rawCoords &&
      req.rawCoords.space !== 'som-element-id' &&
      req.rawCoords.space !== 'none'
    ) {
      const safeRaw = clampRawCoordForSpace(
        req.rawCoords.x,
        req.rawCoords.y,
        req.rawCoords.space,
        req.screenshot.width,
        req.screenshot.height,
      );
      if (safeRaw) {
        const mapped = mapToLogicalScreen(
          safeRaw.x,
          safeRaw.y,
          req.rawCoords.space,
          req.screenshot.width,
          req.screenshot.height,
          req.logicalScreen.width,
          req.logicalScreen.height,
        );
        const clamped = clampToScreen(mapped, req.logicalScreen);
        return {
          x: clamped.x,
          y: clamped.y,
          confidence: 0.92,
          method: 'native-cua',
          latencyMs: Date.now() - start,
        };
      }
    }

    // ------------------------------------------------------------------------
    // Tier 3: Specialist Visual Grounder (LFM3-VL-2B / Holo2 / UI-TARS / OmniParser)
    // ------------------------------------------------------------------------
    if (this.visualGrounder) {
      const visual = await this.visualGrounder.ground(req, signal);
      if (!Number.isFinite(visual.x) || !Number.isFinite(visual.y)) {
        throw new Error(
          `Visual grounder returned non-finite coordinates (${visual.x}, ${visual.y}) for "${req.targetDescription}"`,
        );
      }
      const clamped = clampToScreen({ x: visual.x, y: visual.y }, req.logicalScreen);
      return {
        ...visual,
        x: clamped.x,
        y: clamped.y,
      };
    }

    throw new Error(
      `Unable to ground target "${req.targetDescription}" across Tiers 0–3 (no A11y match, no finite rawCoords, and no Tier 3 visualGrounder configured).`,
    );
  }
}

// ============================================================================
// Internal Helpers
// ============================================================================

function findBestA11yMatch(
  query: string,
  elements: readonly AccessibilityElement[],
): { element: AccessibilityElement; score: number } | null {
  const normQuery = normalizeText(query);
  if (!normQuery) return null;
  const queryTokens = normQuery.split(' ').filter(Boolean);

  let bestEl: AccessibilityElement | null = null;
  let bestScore = 0;

  for (const el of elements) {
    const normName = normalizeText(el.name);
    const normRole = normalizeText(el.role);
    const combined = `${normName} ${normRole}`.trim();
    if (!combined) continue;

    let score = 0;
    if (normName === normQuery) {
      score = 0.98;
    } else if (normName && (normName.includes(normQuery) || normQuery.includes(normName))) {
      const lenRatio =
        Math.min(normName.length, normQuery.length) /
        Math.max(normName.length, normQuery.length);
      score = 0.72 + lenRatio * 0.22;
    } else {
      const elTokens = new Set(combined.split(' ').filter(Boolean));
      let hits = 0;
      for (const qt of queryTokens) {
        if (elTokens.has(qt)) hits++;
      }
      if (hits > 0) {
        const recall = hits / queryTokens.length;
        const precision = hits / Math.max(1, elTokens.size);
        score = (2 * precision * recall) / (precision + recall);
      }
    }

    if (!el.enabled) score *= 0.75;
    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  return bestEl ? { element: bestEl, score: bestScore } : null;
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferVisualGrounderFamily(model: string): VisualGrounderModelFamily {
  const lower = model.toLowerCase();
  if (lower.includes('holo2-8b')) return 'holo2-8b';
  if (lower.includes('holo2')) return 'holo2-4b';
  if (lower.includes('ui-tars')) return 'ui-tars';
  if (lower.includes('omniparser')) return 'omniparser-v2';
  return 'lfm3-vl-2b';
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.length > 0) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function toNumericArray(val: unknown): number[] | null {
  const scalar = toFiniteNumber(val);
  if (scalar !== null) return [scalar];
  if (Array.isArray(val) && val.length >= 1 && val.length <= 2) {
    const nums: number[] = [];
    for (const item of val) {
      const parsed = toFiniteNumber(item);
      if (parsed === null) return null;
      nums.push(parsed);
    }
    return nums;
  }
  return null;
}

function resolveCoordPairFromJson(
  obj: Record<string, unknown>,
): { x: number; y: number; box?: [number, number, number, number] } | null {
  const xs = toNumericArray(obj.x);
  const ys = toNumericArray(obj.y);

  if (xs && ys) {
    let x: number;
    let y: number;
    let box: [number, number, number, number] | undefined;

    if (xs.length === 2 && ys.length === 2) {
      // Explicit x/y span ranges: {"x": [x1, x2], "y": [y1, y2]}
      const x1 = xs[0] as number;
      const x2 = xs[1] as number;
      const y1 = ys[0] as number;
      const y2 = ys[1] as number;
      x = (x1 + x2) / 2;
      y = (y1 + y2) / 2;
      box = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
    } else if (xs.length === 2 && ys.length === 1) {
      const x0 = xs[0] as number;
      const x1 = xs[1] as number;
      const y0 = ys[0] as number;
      // LFM3-VL-2B sometimes emits {"x":[315,163],"y":[165]} where x[1] echoes y; otherwise treat as [x1,x2] span center
      x = Math.abs(x1 - y0) <= 25 ? x0 : (x0 + x1) / 2;
      y = y0;
    } else if (xs.length === 1 && ys.length === 2) {
      const x0 = xs[0] as number;
      const y0 = ys[0] as number;
      const y1 = ys[1] as number;
      x = x0;
      y = Math.abs(y1 - x0) <= 25 ? y0 : (y0 + y1) / 2;
    } else {
      x = xs[0] as number;
      y = ys[0] as number;
    }
    return { x, y, box };
  }

  // Fallback JSON array forms: {"point":[x,y]} or {"coordinate":[x,y]}
  const pair = toNumericArray(obj.point ?? obj.coordinate);
  if (pair && pair.length === 2) {
    return { x: pair[0] as number, y: pair[1] as number };
  }

  return null;
}

export function parseVisualCoordinates(
  rawText: string,
): { x: number; y: number; box?: [number, number, number, number]; confidence: number } | null {
  // 1. Try JSON object extraction (supports scalar/string x/y AND 1-2 element arrays like LFM3-VL-2B's {"x":"801","y":"851"} or {"x":[315,163],"y":[165]})
  const jsonMatch = /\{[\s\S]*?\}/.exec(rawText);
  if (jsonMatch) {
    try {
      const obj = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      const resolved = resolveCoordPairFromJson(obj);
      if (resolved) {
        let box = resolved.box;
        if (Array.isArray(obj.box) && obj.box.length === 4) {
          const parsedBox = obj.box.map((n) => toFiniteNumber(n));
          if (parsedBox.every((n): n is number => n !== null)) {
            box = parsedBox as [number, number, number, number];
          }
        }
        const parsedConf = toFiniteNumber(obj.confidence);
        const conf =
          parsedConf !== null && parsedConf >= 0 && parsedConf <= 1 ? parsedConf : 0.85;
        return { x: resolved.x, y: resolved.y, box, confidence: conf };
      }
    } catch {
      // Fall through to regex parsing
    }
  }

  // 2. Holo2 / UI-TARS `Click(x, y)` or `click(x=..., y=...)` syntax
  const clickMatch = /(?:click|point)\s*\(\s*(?:x\s*=\s*)?(\d+(?:\.\d+)?)\s*,\s*(?:y\s*=\s*)?(\d+(?:\.\d+)?)\s*\)/i.exec(
    rawText,
  );
  if (clickMatch?.[1] && clickMatch[2]) {
    return {
      x: Number.parseFloat(clickMatch[1]),
      y: Number.parseFloat(clickMatch[2]),
      confidence: 0.84,
    };
  }

  // 3. Bounding box `[x1, y1, x2, y2]`
  const boxMatch = /\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\]/.exec(
    rawText,
  );
  if (boxMatch?.[1] && boxMatch[2] && boxMatch[3] && boxMatch[4]) {
    const x1 = Number.parseFloat(boxMatch[1]);
    const y1 = Number.parseFloat(boxMatch[2]);
    const x2 = Number.parseFloat(boxMatch[3]);
    const y2 = Number.parseFloat(boxMatch[4]);
    return {
      x: (x1 + x2) / 2,
      y: (y1 + y2) / 2,
      box: [x1, y1, x2, y2],
      confidence: 0.82,
    };
  }

  return null;
}
