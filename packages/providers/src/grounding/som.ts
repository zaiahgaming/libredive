import {
  getRectCenter,
  type AccessibilityElement,
  type Point,
  type Rect,
} from '@libredive/shared';

export interface SomBadge {
  id: number;
  role: string;
  name: string;
  bounds: Rect;
  center: Point;
  enabled: boolean;
}

/**
 * Builds an indexed Set-of-Mark lookup table from OS Accessibility / CDP / OmniParser elements.
 */
export function buildSomMap(
  elements: readonly AccessibilityElement[],
): Map<number, SomBadge> {
  const map = new Map<number, SomBadge>();
  for (const el of elements) {
    map.set(el.id, {
      id: el.id,
      role: el.role,
      name: el.name,
      bounds: el.bounds,
      center: getRectCenter(el.bounds),
      enabled: el.enabled,
    });
  }
  return map;
}

/**
 * Extracts an explicit Set-of-Mark tag reference (e.g. `[14]`, `#14`, `element 14`, `ref=14`)
 * from a model's target description.
 */
export function extractSomBadgeId(text: string): number | undefined {
  const patterns = [
    /\[(\d{1,4})\]/,
    /(?:^|\s)#(\d{1,4})(?:\s|$|[.,])/,
    /\b(?:element|ref|badge|som|id)\s*[=:#]?\s*(\d{1,4})\b/i,
  ];
  for (const regex of patterns) {
    const match = regex.exec(text);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
  }
  return undefined;
}

/**
 * Generates a lightweight isomorphic SVG Set-of-Mark overlay (safe in both Node and Browser)
 * that can be composited over a screenshot for any VLM without native pixel grounding.
 */
export function renderSomSvgOverlay(
  elements: readonly AccessibilityElement[],
  width: number,
  height: number,
): string {
  const shapes: string[] = [];
  for (const el of elements) {
    if (!el.enabled || el.bounds.width <= 0 || el.bounds.height <= 0) continue;
    const { x, y, width: bw, height: bh } = el.bounds;
    const badgeW = el.id >= 100 ? 28 : el.id >= 10 ? 22 : 16;
    const badgeH = 16;
    const bx = Math.max(0, Math.min(width - badgeW, x));
    const by = Math.max(0, y - badgeH >= 0 ? y - badgeH : y);
    shapes.push(
      `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" fill="none" stroke="#4AA8FF" stroke-width="1.5" rx="3"/>` +
        `<rect x="${bx}" y="${by}" width="${badgeW}" height="${badgeH}" fill="#111820" fill-opacity="0.88" stroke="#4AA8FF" stroke-width="1" rx="4"/>` +
        `<text x="${bx + badgeW / 2}" y="${by + 12}" fill="#FFFFFF" font-family="monospace" font-size="11" font-weight="700" text-anchor="middle">${el.id}</text>`,
    );
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapes.join('')}</svg>`;
}
