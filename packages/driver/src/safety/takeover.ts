import {
  AGENT_EVENT_MAGIC,
  TAKEOVER_THRESHOLDS,
  pointInRect,
  type Point,
  type Rect,
  type TakeoverEvent,
} from '@libredive/shared';

export interface PointerSample {
  x: number;
  y: number;
  timestampMs?: number;
  /** Platform native event tag (macOS CGEventSourceUserData / Windows dwExtraInfo). */
  eventTag?: number;
  isClick?: boolean;
}

export interface KeyboardSample {
  key: string;
  timestampMs?: number;
  eventTag?: number;
}

export interface TakeoverDetectorOptions {
  /** Minimum physical pointer displacement (px) outside grace window to trigger takeover. Default: 24px. */
  displacementThresholdPx?: number;
  /** Post-dispatch grace window (ms) for Linux X11 synthetic moves lacking native tags. Default: 80ms. */
  linuxGraceWindowMs?: number;
  /** Trajectory deadband (px) during Linux synthetic grace window. Default: 14px. */
  linuxDeadbandPx?: number;
  /** Clock provider for deterministic unit testing. */
  now?: () => number;
}

interface ExpectedTrajectory {
  from: Point;
  to: Point;
  untilMs: number;
}

function pointToSegmentDistance(p: Point, a: Point, b: Point): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq));
  const projX = a.x + t * vx;
  const projY = a.y + t * vy;
  return Math.hypot(p.x - projX, p.y - projY);
}

/**
 * Bulletproof Physical Human Takeover Detector:
 * 1. Ignores synthetic events tagged with AGENT_EVENT_MAGIC (0x534B5944) — fixes Dive Makeup #32.
 * 2. Enforces ConfirmWindow & PillWindow rect whitelisting — fixes DeskDive #299.
 * 3. Enforces Linux X11 80ms post-dispatch expected-trajectory deadband + 24px displacement threshold.
 */
export class PhysicalTakeoverDetector {
  private readonly displacementThresholdPx: number;
  private readonly linuxGraceWindowMs: number;
  private readonly linuxDeadbandPx: number;
  private readonly now: () => number;

  private whitelistRects: Rect[] = [];
  private lastKnownCursor: Point | null = null;
  private expectedTrajectory: ExpectedTrajectory | null = null;
  private syntheticKeyboardUntilMs = 0;
  private armed = true;
  private readonly listeners = new Set<(event: TakeoverEvent) => void>();

  constructor(opts: TakeoverDetectorOptions = {}) {
    this.displacementThresholdPx =
      opts.displacementThresholdPx ?? TAKEOVER_THRESHOLDS.mouseDisplacementPx;
    this.linuxGraceWindowMs =
      opts.linuxGraceWindowMs ?? TAKEOVER_THRESHOLDS.linuxSyntheticGraceMs;
    this.linuxDeadbandPx =
      opts.linuxDeadbandPx ?? TAKEOVER_THRESHOLDS.linuxExpectedDeadbandPx;
    this.now = opts.now ?? (() => Date.now());
  }

  /** Checks whether a native OS event tag belongs to LibreDive's synthetic dispatcher. */
  static isSyntheticTag(eventTag?: number): boolean {
    return eventTag === AGENT_EVENT_MAGIC;
  }

  setArmed(armed: boolean): void {
    this.armed = armed;
  }

  isArmed(): boolean {
    return this.armed;
  }

  /**
   * Registers ConfirmWindow & PillWindow screen bounds so clicking Approve/Deny
   * or interacting with the HUD capsule NEVER triggers a false takeover pause.
   */
  setWhitelistRects(rects: readonly Rect[]): void {
    this.whitelistRects = rects.map((r) => ({ ...r }));
  }

  getWhitelistRects(): Rect[] {
    return this.whitelistRects.map((r) => ({ ...r }));
  }

  isPointWhitelisted(point: Point): boolean {
    for (const rect of this.whitelistRects) {
      if (pointInRect(point, rect)) {
        return true;
      }
    }
    return false;
  }

  /** Seeds or updates the baseline cursor position without triggering takeover. */
  seedCursorPosition(point: Point): void {
    this.lastKnownCursor = { x: point.x, y: point.y };
  }

  getLastKnownCursor(): Point | null {
    return this.lastKnownCursor ? { ...this.lastKnownCursor } : null;
  }

  /**
   * Called immediately BEFORE dispatching a synthetic mouse move/click/drag/scroll.
   * Opens the Linux 80ms post-dispatch trajectory deadband window.
   */
  recordSyntheticMove(target: Point, timestampMs?: number, graceOverrideMs?: number): void {
    const ts = timestampMs ?? this.now();
    const graceMs = graceOverrideMs ?? this.linuxGraceWindowMs;
    const from = this.lastKnownCursor ?? { x: target.x, y: target.y };
    this.expectedTrajectory = {
      from: { ...from },
      to: { x: target.x, y: target.y },
      untilMs: ts + graceMs,
    };
    this.lastKnownCursor = { x: target.x, y: target.y };
  }

  /** Called immediately BEFORE dispatching synthetic typing or hotkeys. */
  recordSyntheticKeyboard(timestampMs?: number, graceOverrideMs?: number): void {
    const ts = timestampMs ?? this.now();
    const graceMs = graceOverrideMs ?? this.linuxGraceWindowMs;
    this.syntheticKeyboardUntilMs = Math.max(this.syntheticKeyboardUntilMs, ts + graceMs);
  }

  onTakeover(handler: (event: TakeoverEvent) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  emitTakeover(event: TakeoverEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /**
   * Evaluates an observed OS pointer sample.
   * Returns a TakeoverEvent when genuine physical human takeover is detected, or null when suppressed.
   */
  handlePointerSample(sample: PointerSample): TakeoverEvent | null {
    const ts = sample.timestampMs ?? this.now();
    const point: Point = { x: sample.x, y: sample.y };

    // 1. Native synthetic event magic tag (macOS CGEventSourceUserData / Windows dwExtraInfo)
    if (PhysicalTakeoverDetector.isSyntheticTag(sample.eventTag)) {
      this.lastKnownCursor = point;
      return null;
    }

    // 2. ConfirmWindow / PillWindow whitelist — NEVER trigger takeover inside our own HUD/Confirm dialogs!
    if (this.isPointWhitelisted(point)) {
      this.lastKnownCursor = point;
      return null;
    }

    // 3. First observation seeds baseline cleanly
    if (!this.lastKnownCursor) {
      this.lastKnownCursor = point;
      return null;
    }

    // 4. Linux X11 80ms post-dispatch expected-trajectory deadband
    if (this.expectedTrajectory && ts <= this.expectedTrajectory.untilMs) {
      const distToTarget = Math.hypot(
        point.x - this.expectedTrajectory.to.x,
        point.y - this.expectedTrajectory.to.y,
      );
      const distToPath = pointToSegmentDistance(
        point,
        this.expectedTrajectory.from,
        this.expectedTrajectory.to,
      );

      // Inside grace window: suppress expected synthetic landing, stale pre-dispatch poll,
      // and minor OS acceleration jitter along the trajectory.
      if (distToTarget <= this.linuxDeadbandPx || distToPath <= this.linuxDeadbandPx) {
        return null;
      }

      // Also suppress displacements strictly below the 24px physical takeover threshold during grace
      if (distToTarget < this.displacementThresholdPx) {
        return null;
      }
    }

    const displacementPx = Math.hypot(
      point.x - this.lastKnownCursor.x,
      point.y - this.lastKnownCursor.y,
    );

    if (displacementPx < this.displacementThresholdPx) {
      return null;
    }

    this.lastKnownCursor = point;
    if (!this.armed) {
      return null;
    }

    const event: TakeoverEvent = {
      reason: 'mouse-move',
      timestampMs: ts,
      displacementPx: Math.round(displacementPx * 100) / 100,
    };
    this.emitTakeover(event);
    return event;
  }

  /**
   * Evaluates an observed OS keyboard event.
   * Ignores AGENT_EVENT_MAGIC events and events inside the synthetic keyboard grace window.
   */
  handleKeyboardSample(sample: KeyboardSample): TakeoverEvent | null {
    const ts = sample.timestampMs ?? this.now();

    if (PhysicalTakeoverDetector.isSyntheticTag(sample.eventTag)) {
      return null;
    }
    if (ts <= this.syntheticKeyboardUntilMs) {
      return null;
    }
    if (!this.armed) {
      return null;
    }

    const event: TakeoverEvent = {
      reason: 'keyboard-input',
      timestampMs: ts,
      key: sample.key,
    };
    this.emitTakeover(event);
    return event;
  }

  reset(): void {
    this.lastKnownCursor = null;
    this.expectedTrajectory = null;
    this.syntheticKeyboardUntilMs = 0;
  }
}
