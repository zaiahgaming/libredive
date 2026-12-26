import type { Rect } from '@libredive/shared';
import {
  computeRectIoU,
  createSolidRgba,
  detectUiElements,
  drawFilledRect,
  drawRectOutline,
  drawText5x7,
  hexToRgba,
  renderSetOfMark,
  type RawRgbaImage,
} from '@libredive/driver';
import { percentile, round2, type ArenaTaskResult } from '../types.js';

interface StudioWidgetSpec {
  readonly name: string;
  readonly kind: 'icon' | 'button' | 'textfield' | 'slider';
  readonly rect: Rect;
  readonly label?: string;
  readonly fillHex?: string;
  readonly borderHex?: string;
}

interface StudioFrameFixture {
  readonly id: string;
  readonly name: string;
  readonly image: RawRgbaImage;
  readonly widgets: readonly StudioWidgetSpec[];
}

export interface FrameCvMetrics {
  readonly frameId: string;
  readonly name: string;
  readonly gtWidgets: number;
  readonly detectedCount: number;
  readonly matchedGt: number;
  readonly recallPct: number;
  readonly precisionPct: number;
  readonly somBadgesStamped: number;
  readonly detectLatencyMs: number;
  readonly somTotalLatencyMs: number;
}

export interface Task02Metrics extends Record<string, unknown> {
  readonly framesTested: number;
  readonly resolution: '1280x800';
  readonly detectP50Ms: number;
  readonly detectP95Ms: number;
  readonly detectMeanMs: number;
  readonly somP50Ms: number;
  readonly somP95Ms: number;
  readonly totalGtWidgets: number;
  readonly totalMatchedGt: number;
  readonly totalDetected: number;
  readonly recallPct: number;
  readonly precisionPct: number;
  readonly f1Pct: number;
  readonly perFrame: readonly FrameCvMetrics[];
}

function renderStudioFrame(
  id: string,
  name: string,
  bgHex: string,
  barHex: string,
  widgets: readonly StudioWidgetSpec[],
): StudioFrameFixture {
  const img = createSolidRgba(1280, 800, hexToRgba(bgHex, 255));
  // Subtle top toolbar surface (low contrast so it doesn't register as a widget itself)
  drawFilledRect(img, { x: 0, y: 0, width: 1280, height: 54 }, hexToRgba(barHex, 255));

  for (const w of widgets) {
    if (w.kind === 'icon') {
      drawFilledRect(img, w.rect, hexToRgba(w.fillHex ?? '#2E3545', 255));
      drawRectOutline(img, w.rect, hexToRgba(w.borderHex ?? '#64748B', 255), 2);
      drawFilledRect(
        img,
        {
          x: w.rect.x + 8,
          y: w.rect.y + 8,
          width: Math.max(8, w.rect.width - 16),
          height: Math.max(8, w.rect.height - 16),
        },
        hexToRgba('#E2E8F0', 255),
      );
    } else if (w.kind === 'textfield') {
      drawFilledRect(img, w.rect, hexToRgba(w.fillHex ?? '#0F1218', 255));
      drawRectOutline(img, w.rect, hexToRgba(w.borderHex ?? '#94A3B8', 255), 2);
    } else if (w.kind === 'button') {
      drawFilledRect(img, w.rect, hexToRgba(w.fillHex ?? '#2563EB', 255));
      drawRectOutline(img, w.rect, hexToRgba(w.borderHex ?? '#93C5FD', 255), 2);
      if (w.label) {
        drawText5x7(img, w.label, w.rect.x + 22, w.rect.y + 13, hexToRgba('#FFFFFF', 255), 1);
      }
    } else if (w.kind === 'slider') {
      drawFilledRect(img, w.rect, hexToRgba('#475569', 255));
      const activeW = Math.round(w.rect.width * 0.55);
      drawFilledRect(
        img,
        { x: w.rect.x, y: w.rect.y, width: activeW, height: w.rect.height },
        hexToRgba(w.fillHex ?? '#38BDF8', 255),
      );
      drawFilledRect(
        img,
        { x: w.rect.x + activeW - 6, y: w.rect.y - 2, width: 12, height: w.rect.height + 4 },
        hexToRgba('#F8FAFC', 255),
      );
    }
  }

  return { id, name, image: img, widgets };
}

function buildFiveDenseStudioFrames(): StudioFrameFixture[] {
  return [
    renderStudioFrame('photo-studio', 'Photo Studio Dark Canvas', '#181B22', '#1E222B', [
      { name: 'Brush Icon', kind: 'icon', rect: { x: 24, y: 12, width: 32, height: 32 } },
      { name: 'Crop Icon', kind: 'icon', rect: { x: 74, y: 12, width: 32, height: 32 } },
      { name: 'Search Input', kind: 'textfield', rect: { x: 180, y: 10, width: 260, height: 34 } },
      { name: 'Apply Button', kind: 'button', label: 'APPLY', fillHex: '#334155', borderHex: '#94A3B8', rect: { x: 960, y: 10, width: 112, height: 34 } },
      { name: 'Export Button', kind: 'button', label: 'EXPORT', rect: { x: 1100, y: 10, width: 132, height: 34 } },
      { name: 'Exposure Slider', kind: 'slider', rect: { x: 960, y: 160, width: 240, height: 14 } },
      { name: 'Warmth Slider', kind: 'slider', rect: { x: 960, y: 230, width: 240, height: 14 } },
      { name: 'Render Button', kind: 'button', label: 'RENDER', fillHex: '#10B981', borderHex: '#A7F3D0', rect: { x: 980, y: 690, width: 160, height: 42 } },
    ]),
    renderStudioFrame('video-nle', 'Video NLE Timeline Editor', '#14171F', '#1B1F2A', [
      { name: 'Play Icon', kind: 'icon', rect: { x: 30, y: 12, width: 32, height: 32 } },
      { name: 'Razor Icon', kind: 'icon', rect: { x: 80, y: 12, width: 32, height: 32 } },
      { name: 'Magnet Icon', kind: 'icon', rect: { x: 130, y: 12, width: 32, height: 32 } },
      { name: 'Timecode Input', kind: 'textfield', rect: { x: 260, y: 10, width: 210, height: 34 } },
      { name: 'Deliver Button', kind: 'button', label: 'DELIVER', fillHex: '#2563EB', rect: { x: 1080, y: 10, width: 150, height: 34 } },
      { name: 'Scale Slider', kind: 'slider', rect: { x: 940, y: 150, width: 260, height: 14 } },
      { name: 'Gain Slider', kind: 'slider', rect: { x: 940, y: 220, width: 260, height: 14 } },
      { name: 'Timeline Zoom Slider', kind: 'slider', rect: { x: 80, y: 710, width: 300, height: 14 } },
    ]),
    renderStudioFrame('3d-viewport', '3D Modeling Viewport & Inspector', '#161A20', '#1D222B', [
      { name: 'Move Gizmo Icon', kind: 'icon', rect: { x: 24, y: 12, width: 32, height: 32 } },
      { name: 'Rotate Gizmo Icon', kind: 'icon', rect: { x: 74, y: 12, width: 32, height: 32 } },
      { name: 'Object Filter', kind: 'textfield', rect: { x: 190, y: 10, width: 240, height: 34 } },
      { name: 'Bake Button', kind: 'button', label: 'BAKE', fillHex: '#7C3AED', borderHex: '#C4B5FD', rect: { x: 960, y: 10, width: 112, height: 34 } },
      { name: 'Export GLB', kind: 'button', label: 'GLB', fillHex: '#0284C7', borderHex: '#7DD3FC', rect: { x: 1100, y: 10, width: 120, height: 34 } },
      { name: 'Roughness Slider', kind: 'slider', rect: { x: 960, y: 180, width: 240, height: 14 } },
      { name: 'Metallic Slider', kind: 'slider', rect: { x: 960, y: 260, width: 240, height: 14 } },
      { name: 'Render Cycles CTA', kind: 'button', label: 'RENDER', fillHex: '#EA580C', borderHex: '#FED7AA', rect: { x: 960, y: 680, width: 180, height: 42 } },
    ]),
    renderStudioFrame('audio-daw', 'Audio DAW Mixer Console', '#151821', '#1B202C', [
      { name: 'Record Icon', kind: 'icon', fillHex: '#7F1D1D', borderHex: '#F87171', rect: { x: 28, y: 12, width: 32, height: 32 } },
      { name: 'Loop Icon', kind: 'icon', rect: { x: 78, y: 12, width: 32, height: 32 } },
      { name: 'Track Search', kind: 'textfield', rect: { x: 170, y: 10, width: 250, height: 34 } },
      { name: 'Freeze Button', kind: 'button', label: 'FREEZE', fillHex: '#0F766E', borderHex: '#5EEAD4', rect: { x: 950, y: 10, width: 120, height: 34 } },
      { name: 'Bounce Button', kind: 'button', label: 'BOUNCE', fillHex: '#2563EB', rect: { x: 1100, y: 10, width: 132, height: 34 } },
      { name: 'Master Gain Slider', kind: 'slider', rect: { x: 940, y: 170, width: 260, height: 14 } },
      { name: 'Reverb Mix Slider', kind: 'slider', rect: { x: 940, y: 250, width: 260, height: 14 } },
      { name: 'Limiter Ceiling Slider', kind: 'slider', rect: { x: 940, y: 330, width: 260, height: 14 } },
    ]),
    renderStudioFrame('vector-studio', 'Vector Illustration Studio (Light)', '#ECEFF4', '#E2E8F0', [
      { name: 'Pen Tool Icon', kind: 'icon', fillHex: '#334155', borderHex: '#0F172A', rect: { x: 24, y: 12, width: 32, height: 32 } },
      { name: 'Node Tool Icon', kind: 'icon', fillHex: '#334155', borderHex: '#0F172A', rect: { x: 74, y: 12, width: 32, height: 32 } },
      { name: 'Layer Name Input', kind: 'textfield', fillHex: '#FFFFFF', borderHex: '#334155', rect: { x: 180, y: 10, width: 250, height: 34 } },
      { name: 'Share Button', kind: 'button', label: 'SHARE', fillHex: '#1D4ED8', borderHex: '#1E3A8A', rect: { x: 960, y: 10, width: 118, height: 34 } },
      { name: 'Export SVG', kind: 'button', label: 'EXPORT', fillHex: '#0F172A', borderHex: '#334155', rect: { x: 1104, y: 10, width: 128, height: 34 } },
      { name: 'Opacity Slider', kind: 'slider', fillHex: '#2563EB', rect: { x: 960, y: 170, width: 240, height: 14 } },
      { name: 'Blur Slider', kind: 'slider', fillHex: '#2563EB', rect: { x: 960, y: 240, width: 240, height: 14 } },
      { name: 'Flatten CTA', kind: 'button', label: 'FLATTEN', fillHex: '#047857', borderHex: '#064E3B', rect: { x: 980, y: 690, width: 160, height: 42 } },
    ]),
  ];
}

function isSpatialMatch(det: Rect, gt: Rect): boolean {
  if (computeRectIoU(det, gt) >= 0.25) return true;
  // Also allow tight containment when slider thumb slightly expands bounding box
  const cx = det.x + det.width / 2;
  const cy = det.y + det.height / 2;
  const insideGt = cx >= gt.x - 6 && cx <= gt.x + gt.width + 6 && cy >= gt.y - 6 && cy <= gt.y + gt.height + 6;
  return insideGt && computeRectIoU(det, gt) >= 0.15;
}

export async function runTask02CvUiDetection(): Promise<ArenaTaskResult<Task02Metrics>> {
  const t0 = performance.now();
  const fixtures = buildFiveDenseStudioFrames();

  // Warm JIT once on first frame
  detectUiElements(fixtures[0]!.image);

  const detectLatencies: number[] = [];
  const somLatencies: number[] = [];
  const perFrame: FrameCvMetrics[] = [];

  let totalGtWidgets = 0;
  let totalMatchedGt = 0;
  let totalDetected = 0;
  let totalTruePositives = 0;

  for (const frame of fixtures) {
    // Run 3 timed passes per frame for stable p50/p95 distribution (15 total samples)
    let latestDetect = detectUiElements(frame.image);
    for (let pass = 0; pass < 3; pass += 1) {
      const s0 = performance.now();
      latestDetect = detectUiElements(frame.image);
      detectLatencies.push(performance.now() - s0);
    }

    const somStart = performance.now();
    const som = renderSetOfMark(frame.image, [], {
      autoDetectCanvasFallback: true,
      encodeOutputPng: false,
    });
    const somMs = performance.now() - somStart;
    somLatencies.push(somMs);

    const matchedGtIndices = new Set<number>();
    let frameTp = 0;

    for (const det of latestDetect.elements) {
      let matchedIdx = -1;
      let bestIou = 0;
      for (let g = 0; g < frame.widgets.length; g += 1) {
        const gt = frame.widgets[g]!;
        if (isSpatialMatch(det.bounds, gt.rect)) {
          const iou = computeRectIoU(det.bounds, gt.rect);
          if (iou >= bestIou) {
            bestIou = iou;
            matchedIdx = g;
          }
        }
      }
      if (matchedIdx >= 0) {
        frameTp += 1;
        matchedGtIndices.add(matchedIdx);
      }
    }

    const matchedGt = matchedGtIndices.size;
    const recallPct = round2((matchedGt / frame.widgets.length) * 100);
    const precisionPct =
      latestDetect.elements.length > 0
        ? round2((frameTp / latestDetect.elements.length) * 100)
        : 0;

    totalGtWidgets += frame.widgets.length;
    totalMatchedGt += matchedGt;
    totalDetected += latestDetect.elements.length;
    totalTruePositives += frameTp;

    perFrame.push({
      frameId: frame.id,
      name: frame.name,
      gtWidgets: frame.widgets.length,
      detectedCount: latestDetect.elements.length,
      matchedGt,
      recallPct,
      precisionPct,
      somBadgesStamped: som.badges.length,
      detectLatencyMs: round2(latestDetect.latencyMs),
      somTotalLatencyMs: round2(somMs),
    });
  }

  const detectP50Ms = round2(percentile(detectLatencies, 50));
  const detectP95Ms = round2(percentile(detectLatencies, 95));
  const detectMeanMs = round2(
    detectLatencies.reduce((s, v) => s + v, 0) / Math.max(1, detectLatencies.length),
  );
  const somP50Ms = round2(percentile(somLatencies, 50));
  const somP95Ms = round2(percentile(somLatencies, 95));

  const recallPct = round2((totalMatchedGt / Math.max(1, totalGtWidgets)) * 100);
  const precisionPct = round2((totalTruePositives / Math.max(1, totalDetected)) * 100);
  const f1Pct =
    recallPct + precisionPct > 0
      ? round2((2 * recallPct * precisionPct) / (recallPct + precisionPct))
      : 0;

  const assertions = [
    {
      label: 'Classical CV p50 latency < 25ms and p95 latency < 50ms on 1280×800 frames',
      passed: detectP50Ms < 25 && detectP95Ms < 50,
      actual: `p50=${detectP50Ms}ms, p95=${detectP95Ms}ms`,
      expected: 'p50 < 25ms, p95 < 50ms',
    },
    {
      label: 'Widget recall >= 90% across all 5 synthetic dense studio frames',
      passed: recallPct >= 90,
      actual: `${recallPct}% (${totalMatchedGt}/${totalGtWidgets})`,
      expected: '>= 90%',
    },
    {
      label: 'Widget precision >= 80% across all 5 frames',
      passed: precisionPct >= 80,
      actual: `${precisionPct}% (${totalTruePositives}/${totalDetected})`,
      expected: '>= 80%',
    },
    {
      label: 'Set-of-Mark auto-fallback stamps numbered badges on all 5 frames',
      passed: perFrame.every((f) => f.somBadgesStamped >= f.matchedGt),
      actual: perFrame.map((f) => `${f.frameId}:${f.somBadgesStamped}`).join(', '),
      expected: 'all frames stamped >= matchedGt badges',
    },
  ];

  const passed = assertions.every((a) => a.passed);
  const durationMs = round2(performance.now() - t0);

  return {
    id: 'task-02-cv-ui-detection',
    number: 2,
    name: 'Dense Canvas Classical CV UI Detection',
    category: 'vision',
    packagesTested: ['@libredive/driver', '@libredive/shared'],
    passed,
    durationMs,
    headlineMetric: `p50 ${detectP50Ms}ms / p95 ${detectP95Ms}ms · Recall ${recallPct}% · Precision ${precisionPct}% (F1 ${f1Pct}%)`,
    summary: `Ran zero-dependency Sobel/CC classical CV detector + renderSetOfMark() across 5 distinct 1280×800 dense studio canvases (${totalMatchedGt}/${totalGtWidgets} widgets recalled).`,
    metrics: {
      framesTested: fixtures.length,
      resolution: '1280x800',
      detectP50Ms,
      detectP95Ms,
      detectMeanMs,
      somP50Ms,
      somP95Ms,
      totalGtWidgets,
      totalMatchedGt,
      totalDetected,
      recallPct,
      precisionPct,
      f1Pct,
      perFrame,
    },
    assertions,
  };
}
