import type { AccessibilityElement, Point, Rect } from '@libredive/shared';

export interface RegisteredTarget {
  key: string;
  role: string;
  name: string;
  appName: string;
  isSensitive?: boolean;
  getElement: () => HTMLElement | null;
  getValue?: () => string | undefined;
}

/**
 * Live DOM Target Registry used by both the Local Demo Brain and connected
 * LibreDive daemon / LLM providers to obtain exact pixel Rects & AccessibilityElements.
 */
class TargetRegistry {
  private targets = new Map<string, RegisteredTarget>();

  register(target: RegisteredTarget): () => void {
    this.targets.set(target.key, target);
    return () => {
      if (this.targets.get(target.key) === target) {
        this.targets.delete(target.key);
      }
    };
  }

  getRect(key: string): Rect | null {
    const target = this.targets.get(key);
    const el = target?.getElement();
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  }

  getCenter(key: string, fallback?: Point): Point {
    const rect = this.getRect(key);
    if (!rect) {
      return fallback ?? { x: 640, y: 380 };
    }
    return {
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
    };
  }

  /**
   * Computes a point along a horizontal range slider for a target percentage [0..1].
   */
  getSliderPoint(key: string, ratio01: number, fallback?: Point): Point {
    const rect = this.getRect(key);
    if (!rect) {
      return fallback ?? { x: 960, y: 340 };
    }
    const clamped = Math.max(0.02, Math.min(0.98, ratio01));
    return {
      x: Math.round(rect.x + rect.width * clamped),
      y: Math.round(rect.y + rect.height / 2),
    };
  }

  collectAccessibilityTree(filterApp?: string): AccessibilityElement[] {
    const result: AccessibilityElement[] = [];
    let id = 1;
    for (const target of this.targets.values()) {
      if (filterApp && target.appName !== filterApp) continue;
      const rect = this.getRect(target.key);
      if (!rect) continue;
      result.push({
        id: id++,
        role: target.role,
        name: target.name,
        value: target.isSensitive ? '[REDACTED]' : target.getValue?.(),
        bounds: rect,
        enabled: true,
        appName: target.appName,
        isSensitive: target.isSensitive,
      });
    }
    return result;
  }

  clear(): void {
    this.targets.clear();
  }
}

export const targetRegistry = new TargetRegistry();
