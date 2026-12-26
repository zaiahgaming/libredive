import { describe, expect, it } from 'vitest';
import type { AccessibilityElement, Rect } from '@libredive/shared';
import {
  computeRectIoU,
  createSolidRgba,
  detectUiElements,
  drawFilledRect,
  drawRectOutline,
  drawText5x7,
  encodePng,
  getPixelRgba,
  hexToRgba,
  mergeA11yWithCvProposals,
  renderSetOfMark,
  type RawRgbaImage,
} from '../index.js';

interface CanvasWidgetGroundTruth {
  name: string;
  expectedKinds: readonly string[];
  rect: Rect;
}

/**
 * Generates a realistic 1280x800 canvas-heavy photo/video editor UI screenshot
 * (dark studio backdrop, toolbar icons, search input, sliders with thumbs, and CTA buttons)
 * with zero OS Accessibility Tree nodes.
 */
function buildRealisticCanvasUiScreenshot(): {
  image: RawRgbaImage;
  widgets: CanvasWidgetGroundTruth[];
} {
  const img = createSolidRgba(1280, 800, hexToRgba('#181B22', 255));

  // Top studio bar background (low-contrast subtle divider)
  drawFilledRect(img, { x: 0, y: 0, width: 1280, height: 54 }, hexToRgba('#1E222B', 255));

  const widgets: CanvasWidgetGroundTruth[] = [
    // Square toolbar icon buttons
    { name: 'Brush Icon', expectedKinds: ['icon', 'button'], rect: { x: 24, y: 12, width: 32, height: 32 } },
    { name: 'Crop Icon', expectedKinds: ['icon', 'button'], rect: { x: 74, y: 12, width: 32, height: 32 } },
    // Search text input box
    { name: 'Search Input', expectedKinds: ['textfield', 'button'], rect: { x: 180, y: 10, width: 260, height: 34 } },
    // Primary action buttons
    { name: 'Apply Button', expectedKinds: ['button'], rect: { x: 960, y: 10, width: 112, height: 34 } },
    { name: 'Export Button', expectedKinds: ['button'], rect: { x: 1100, y: 10, width: 132, height: 34 } },
    // Horizontal color grading sliders on right inspector panel
    { name: 'Exposure Slider', expectedKinds: ['slider'], rect: { x: 960, y: 160, width: 240, height: 14 } },
    { name: 'Warmth Slider', expectedKinds: ['slider'], rect: { x: 960, y: 230, width: 240, height: 14 } },
    // Bottom timeline action button
    { name: 'Render Button', expectedKinds: ['button'], rect: { x: 980, y: 690, width: 160, height: 42 } },
  ];

  // Draw toolbar icons
  for (const w of widgets.slice(0, 2)) {
    drawFilledRect(img, w.rect, hexToRgba('#2E3545', 255));
    drawRectOutline(img, w.rect, hexToRgba('#64748B', 255), 2);
    drawFilledRect(
      img,
      { x: w.rect.x + 9, y: w.rect.y + 9, width: 14, height: 14 },
      hexToRgba('#E2E8F0', 255),
    );
  }

  // Draw search text input (light interior + crisp border)
  const search = widgets[2]!.rect;
  drawFilledRect(img, search, hexToRgba('#0F1218', 255));
  drawRectOutline(img, search, hexToRgba('#94A3B8', 255), 2);

  // Draw Apply & Export buttons
  const apply = widgets[3]!.rect;
  drawFilledRect(img, apply, hexToRgba('#334155', 255));
  drawRectOutline(img, apply, hexToRgba('#94A3B8', 255), 2);
  drawText5x7(img, 'APPLY', apply.x + 28, apply.y + 13, hexToRgba('#F8FAFC', 255), 1);

  const exp = widgets[4]!.rect;
  drawFilledRect(img, exp, hexToRgba('#2563EB', 255));
  drawRectOutline(img, exp, hexToRgba('#93C5FD', 255), 2);
  drawText5x7(img, 'EXPORT', exp.x + 34, exp.y + 13, hexToRgba('#FFFFFF', 255), 1);

  // Draw sliders (track + active fill + bright thumb)
  for (const s of widgets.slice(5, 7)) {
    drawFilledRect(img, s.rect, hexToRgba('#475569', 255));
    drawFilledRect(
      img,
      { x: s.rect.x, y: s.rect.y, width: 130, height: s.rect.height },
      hexToRgba('#38BDF8', 255),
    );
    drawFilledRect(
      img,
      { x: s.rect.x + 124, y: s.rect.y - 2, width: 12, height: s.rect.height + 4 },
      hexToRgba('#F8FAFC', 255),
    );
  }

  // Draw Render CTA button
  const renderBtn = widgets[7]!.rect;
  drawFilledRect(img, renderBtn, hexToRgba('#10B981', 255));
  drawRectOutline(img, renderBtn, hexToRgba('#A7F3D0', 255), 2);
  drawText5x7(img, 'RENDER', renderBtn.x + 48, renderBtn.y + 17, hexToRgba('#06281E', 255), 1);

  return { image: img, widgets };
}

describe('vision/ui-detector zero-dependency classical CV UI-element detector', () => {
  it('detects buttons, sliders, text inputs, and icons on a 1280x800 canvas screenshot in <50ms', () => {
    const { image, widgets } = buildRealisticCanvasUiScreenshot();

    // Warm JIT once, then measure representative runtime
    detectUiElements(image);
    const result = detectUiElements(image);

    expect(result.latencyMs).toBeLessThan(50);
    expect(result.elements.length).toBeGreaterThanOrEqual(widgets.length);

    // Every ground-truth widget must match a detected proposal with strong spatial overlap
    for (const gt of widgets) {
      const bestMatch = result.elements.reduce(
        (best, el) => {
          const iou = computeRectIoU(el.bounds, gt.rect);
          return iou > best.iou ? { el, iou } : best;
        },
        { el: result.elements[0]!, iou: 0 },
      );

      expect(bestMatch.iou, `Expected match for ${gt.name}`).toBeGreaterThanOrEqual(0.5);
      expect(
        gt.expectedKinds,
        `Expected ${gt.name} kind "${bestMatch.el.kind}" to be in [${gt.expectedKinds.join(', ')}]`,
      ).toContain(bestMatch.el.kind);
      expect(bestMatch.el.confidence).toBeGreaterThan(0.35);
    }

    // Verify NMS guarantees no high-overlap duplicates remain
    for (let i = 0; i < result.elements.length; i += 1) {
      for (let j = i + 1; j < result.elements.length; j += 1) {
        const iou = computeRectIoU(result.elements[i]!.bounds, result.elements[j]!.bounds);
        expect(iou).toBeLessThan(0.45);
      }
    }
  });

  it('accepts PNG buffers directly and respects ignoreRects', () => {
    const { image } = buildRealisticCanvasUiScreenshot();
    const png = encodePng(image);

    const ignoredZone: Rect = { x: 940, y: 140, width: 280, height: 130 };
    const result = detectUiElements(png, { ignoreRects: [ignoredZone] });

    expect(result.elements.length).toBeGreaterThanOrEqual(4);
    for (const el of result.elements) {
      // Nothing inside the ignored slider inspector block should remain
      const cx = el.bounds.x + el.bounds.width / 2;
      const cy = el.bounds.y + el.bounds.height / 2;
      const insideIgnored =
        cx >= ignoredZone.x &&
        cx <= ignoredZone.x + ignoredZone.width &&
        cy >= ignoredZone.y &&
        cy <= ignoredZone.y + ignoredZone.height;
      expect(insideIgnored).toBe(false);
    }
  });

  it('integrates seamlessly with renderSetOfMark() when OS A11y tree is empty or sparse', () => {
    const { image } = buildRealisticCanvasUiScreenshot();

    // Case 1: Canvas-only app with ZERO OS A11y nodes -> auto CV fallback stamps [1], [2], ...
    const canvasSom = renderSetOfMark(image, [], { encodeOutputPng: true });
    expect(canvasSom.usedCvFallback).toBe(true);
    expect(canvasSom.cvLatencyMs).toBeDefined();
    expect(canvasSom.cvLatencyMs!).toBeLessThan(50);
    expect(canvasSom.badges.length).toBeGreaterThanOrEqual(6);
    expect(canvasSom.badges[0]?.label).toBe('[1]');
    expect(canvasSom.badges[1]?.label).toBe('[2]');
    expect(canvasSom.pngBuffer).toBeDefined();

    // Confirm badge pixels were actually stamped onto the output image
    const firstBadge = canvasSom.badges[0]!.badgeRect;
    const stampedPx = getPixelRgba(canvasSom.image, firstBadge.x + 2, firstBadge.y + 2);
    expect(stampedPx.r).toBeLessThan(80);

    // Case 2: Native app with abundant OS A11y nodes (>= 3) -> skips CV fallback cleanly
    const richA11y: AccessibilityElement[] = [
      { id: 1, role: 'button', name: 'Open', bounds: { x: 20, y: 20, width: 80, height: 30 }, enabled: true },
      { id: 2, role: 'button', name: 'Save', bounds: { x: 120, y: 20, width: 80, height: 30 }, enabled: true },
      { id: 3, role: 'textfield', name: 'Find', bounds: { x: 220, y: 20, width: 160, height: 30 }, enabled: true },
    ];
    const nativeSom = renderSetOfMark(image, richA11y);
    expect(nativeSom.usedCvFallback).toBe(false);
    expect(nativeSom.elements).toHaveLength(3);
    expect(nativeSom.badges).toHaveLength(3);

    // Case 3: Sparse A11y (1 node) merges non-overlapping CV widgets without duplicating the A11y node
    const merged = mergeA11yWithCvProposals(
      [{ id: 1, role: 'button', name: 'Export', bounds: { x: 1100, y: 10, width: 132, height: 34 }, enabled: true }],
      image,
    );
    expect(merged.usedCvFallback).toBe(true);
    expect(merged.elements[0]?.name).toBe('Export');
    expect(merged.elements.length).toBeGreaterThan(4);
    expect(merged.elements.map((e) => e.id)).toEqual(
      merged.elements.map((_, idx) => idx + 1),
    );
  });
});
