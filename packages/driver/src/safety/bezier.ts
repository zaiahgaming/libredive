import type { MouseSpeed, Point } from '@libredive/shared';

export interface BezierWaypoint {
  readonly x: number;
  readonly y: number;
  /** Normalized progress in [0..1]. */
  readonly t: number;
  /** Cumulative elapsed milliseconds from motion start. */
  readonly elapsedMs: number;
  /** Delta milliseconds since previous waypoint. */
  readonly delayMs: number;
}

export interface BezierPathResult {
  readonly speed: MouseSpeed;
  readonly durationMs: number;
  readonly distancePx: number;
  readonly waypoints: BezierWaypoint[];
}

export interface BezierPathOptions {
  speed?: MouseSpeed;
  /** Override duration in ms (used by explicit drag durationMs). */
  durationMsOverride?: number;
  /** Target frame interval in ms (default 16ms ~ 60fps). */
  frameIntervalMs?: number;
  /** Perpendicular micro-arc factor relative to distance (default 0.08, 0 for straight line). */
  arcCurvature?: number;
  /** Direction of arc (+1 or -1); deterministic from coordinates when omitted. */
  arcSide?: 1 | -1;
}

/**
 * Canonical cursor glide durations matching ARCHITECTURE_CONTRACTS.md & Skydive settings:
 * step-by-step (320ms), deliberate (280ms), balanced (130ms), fast (45ms), instant (0ms).
 */
export const MOUSE_SPEED_DURATIONS_MS: Readonly<Record<MouseSpeed, number>> = {
  'step-by-step': 320,
  deliberate: 280,
  balanced: 130,
  fast: 45,
  instant: 0,
};

/** Smooth cubic-out easing: brisk start, natural deceleration into target. */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

function evalCubicBezier(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/**
 * Generates a smooth cubic Bézier cursor trajectory with subtle perpendicular micro-arc
 * and cubic-out easing for all 5 MouseSpeed profiles.
 */
export function generateBezierPath(
  from: Point,
  to: Point,
  opts: BezierPathOptions = {},
): BezierPathResult {
  const speed: MouseSpeed = opts.speed ?? 'balanced';
  const baseDuration =
    opts.durationMsOverride !== undefined
      ? Math.max(0, Math.round(opts.durationMsOverride))
      : MOUSE_SPEED_DURATIONS_MS[speed];

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distancePx = Math.hypot(dx, dy);

  const roundedTo: Point = { x: Math.round(to.x), y: Math.round(to.y) };

  if (baseDuration <= 0 || distancePx < 1) {
    return {
      speed,
      durationMs: baseDuration <= 0 ? 0 : baseDuration,
      distancePx,
      waypoints: [
        {
          x: roundedTo.x,
          y: roundedTo.y,
          t: 1,
          elapsedMs: baseDuration <= 0 ? 0 : baseDuration,
          delayMs: 0,
        },
      ],
    };
  }

  const frameIntervalMs = Math.max(4, opts.frameIntervalMs ?? 16);
  const steps = Math.max(2, Math.round(baseDuration / frameIntervalMs));

  // Perpendicular unit vector for subtle natural hand micro-arc
  const nx = -dy / distancePx;
  const ny = dx / distancePx;
  const arcSide: 1 | -1 =
    opts.arcSide ?? ((Math.round(from.x + to.y) & 1) === 0 ? 1 : -1);
  const arcCurvature = opts.arcCurvature ?? 0.08;
  // Cap micro-arc offset at 36px so long screen traverses remain clean and direct
  const arcOffset = Math.min(36, distancePx * arcCurvature) * arcSide;

  const cp1x = from.x + dx * 0.28 + nx * arcOffset;
  const cp1y = from.y + dy * 0.28 + ny * arcOffset;
  const cp2x = from.x + dx * 0.72 + nx * (arcOffset * 0.55);
  const cp2y = from.y + dy * 0.72 + ny * (arcOffset * 0.55);

  const waypoints: BezierWaypoint[] = [];
  let prevElapsed = 0;

  for (let i = 1; i <= steps; i += 1) {
    const rawT = i / steps;
    const easedT = easeOutCubic(rawT);
    const x =
      i === steps
        ? roundedTo.x
        : Math.round(evalCubicBezier(from.x, cp1x, cp2x, to.x, easedT));
    const y =
      i === steps
        ? roundedTo.y
        : Math.round(evalCubicBezier(from.y, cp1y, cp2y, to.y, easedT));
    const elapsedMs = i === steps ? baseDuration : Math.round(rawT * baseDuration);
    const delayMs = Math.max(0, elapsedMs - prevElapsed);
    prevElapsed = elapsedMs;

    waypoints.push({ x, y, t: rawT, elapsedMs, delayMs });
  }

  return {
    speed,
    durationMs: baseDuration,
    distancePx,
    waypoints,
  };
}
