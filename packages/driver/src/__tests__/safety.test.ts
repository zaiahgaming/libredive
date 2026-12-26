import { describe, expect, it, vi } from 'vitest';
import { AGENT_EVENT_MAGIC, type MouseSpeed, type TakeoverEvent } from '@libredive/shared';
import {
  EmergencyKillSwitch,
  generateBezierPath,
  MOUSE_SPEED_DURATIONS_MS,
  PhysicalTakeoverDetector,
  STANDARD_HELD_MODIFIERS,
} from '../index.js';

describe('safety/bezier cursor motion paths', () => {
  it('matches all 5 MouseSpeed canonical durations and lands on exact destination', () => {
    const expected: Record<MouseSpeed, number> = {
      'step-by-step': 320,
      deliberate: 280,
      balanced: 130,
      fast: 45,
      instant: 0,
    };

    const from = { x: 100, y: 100 };
    const to = { x: 700, y: 420 };

    for (const [speed, expectedMs] of Object.entries(expected) as [MouseSpeed, number][]) {
      expect(MOUSE_SPEED_DURATIONS_MS[speed]).toBe(expectedMs);
      const path = generateBezierPath(from, to, { speed });
      expect(path.durationMs).toBe(expectedMs);
      const last = path.waypoints[path.waypoints.length - 1]!;
      expect(last.x).toBe(to.x);
      expect(last.y).toBe(to.y);

      if (speed === 'instant') {
        expect(path.waypoints).toHaveLength(1);
      } else {
        expect(path.waypoints.length).toBeGreaterThanOrEqual(2);
        const sumDelays = path.waypoints.reduce((acc, wp) => acc + wp.delayMs, 0);
        expect(sumDelays).toBe(expectedMs);
      }
    }
  });

  it('applies subtle micro-arc curvature between start and end', () => {
    const path = generateBezierPath({ x: 0, y: 0 }, { x: 400, y: 0 }, {
      speed: 'deliberate',
      arcSide: 1,
    });
    const mid = path.waypoints[Math.floor(path.waypoints.length / 2)]!;
    // Perpendicular micro-arc displaces Y smoothly above 0 along horizontal glide
    expect(Math.abs(mid.y)).toBeGreaterThan(2);
    expect(Math.abs(mid.y)).toBeLessThanOrEqual(36);
  });
});

describe('safety/takeover PhysicalTakeoverDetector', () => {
  it('ignores synthetic events tagged with AGENT_EVENT_MAGIC (0x534B5944)', () => {
    const events: TakeoverEvent[] = [];
    const detector = new PhysicalTakeoverDetector();
    detector.onTakeover((ev) => events.push(ev));
    detector.seedCursorPosition({ x: 100, y: 100 });

    const res = detector.handlePointerSample({
      x: 800,
      y: 600,
      timestampMs: 1000,
      eventTag: AGENT_EVENT_MAGIC,
    });
    expect(res).toBeNull();
    expect(events).toHaveLength(0);
  });

  it('enforces ConfirmWindow & PillWindow rect whitelist so Approve clicks never trigger takeover', () => {
    const events: TakeoverEvent[] = [];
    const detector = new PhysicalTakeoverDetector();
    detector.onTakeover((ev) => events.push(ev));
    detector.seedCursorPosition({ x: 100, y: 100 });

    const confirmRect = { x: 450, y: 300, width: 380, height: 210 };
    const pillRect = { x: 480, y: 16, width: 320, height: 48 };
    detector.setWhitelistRects([confirmRect, pillRect]);

    // Human moves mouse across screen to click "Approve" inside ConfirmWindow
    expect(
      detector.handlePointerSample({ x: 640, y: 450, timestampMs: 2000, isClick: true }),
    ).toBeNull();
    // Human clicks mute/mode toggle inside PillWindow
    expect(
      detector.handlePointerSample({ x: 560, y: 36, timestampMs: 2200, isClick: true }),
    ).toBeNull();
    expect(events).toHaveLength(0);

    // Moving >24px OUTSIDE both whitelisted rects DOES trigger genuine takeover
    const outside = detector.handlePointerSample({ x: 200, y: 500, timestampMs: 2500 });
    expect(outside).not.toBeNull();
    expect(outside?.reason).toBe('mouse-move');
    expect(outside?.displacementPx).toBeGreaterThanOrEqual(24);
    expect(events).toHaveLength(1);
  });

  it('applies 80ms Linux post-dispatch deadband and 24px displacement threshold', () => {
    let nowMs = 10_000;
    const detector = new PhysicalTakeoverDetector({ now: () => nowMs });
    detector.seedCursorPosition({ x: 100, y: 100 });

    // Agent dispatches synthetic move from (100,100) -> (500,500) at t=10000
    detector.recordSyntheticMove({ x: 500, y: 500 }, nowMs);

    // At t=10020 (+20ms, inside 80ms deadband): stale poll at (100,100) or landing at (505,498) suppressed
    expect(detector.handlePointerSample({ x: 100, y: 100, timestampMs: 10_020 })).toBeNull();
    expect(detector.handlePointerSample({ x: 505, y: 498, timestampMs: 10_050 })).toBeNull();

    // At t=10120 (+120ms, outside 80ms deadband): minor 10px jitter (< 24px) ignored
    expect(detector.handlePointerSample({ x: 508, y: 504, timestampMs: 10_120 })).toBeNull();

    // At t=10160 (+160ms, outside deadband): 30px physical move (>= 24px) triggers takeover!
    const triggered = detector.handlePointerSample({ x: 530, y: 500, timestampMs: 10_160 });
    expect(triggered).not.toBeNull();
    expect(triggered?.reason).toBe('mouse-move');
    expect(triggered?.displacementPx).toBeGreaterThanOrEqual(24);
  });
});

describe('safety/kill-switch EmergencyKillSwitch', () => {
  it('detects double-Esc within 1000ms in <15ms, aborts batches, and releases all held modifiers', () => {
    const released: string[] = [];
    const abortedEvents: TakeoverEvent[] = [];

    const killSwitch = new EmergencyKillSwitch({
      doubleEscWindowMs: 1000,
      onReleaseModifiers: (mods) => {
        released.push(...mods);
      },
      onAbortBatch: (ev) => {
        abortedEvents.push(ev);
      },
    });

    const controller = new AbortController();
    killSwitch.registerBatchAbortController(controller);

    // 1st Escape does not trigger
    const first = killSwitch.handleKeyDown('Escape', 1000);
    expect(first.triggered).toBe(false);
    expect(controller.signal.aborted).toBe(false);

    // 2nd Escape after 1200ms (> 1000ms window) does not trigger; starts fresh window
    const expired = killSwitch.handleKeyDown('Escape', 2200);
    expect(expired.triggered).toBe(false);
    expect(controller.signal.aborted).toBe(false);

    // 3rd Escape 350ms later (inside 1000ms window) fires immediately (< 15ms)!
    const fired = killSwitch.handleKeyDown('Escape', 2550);
    expect(fired.triggered).toBe(true);
    expect(fired.latencyMs).toBeLessThan(15);
    expect(fired.event?.reason).toBe('double-esc');
    expect(controller.signal.aborted).toBe(true);
    expect(abortedEvents).toHaveLength(1);
    expect(released).toEqual([...STANDARD_HELD_MODIFIERS]);
  });

  it('triggers synchronously on fallback emergency hotkey CommandOrControl+Shift+.', () => {
    const onStop = vi.fn();
    const ks = new EmergencyKillSwitch();
    ks.onEmergencyStop(onStop);

    const res = ks.handleKeyDown('CommandOrControl+Shift+.', 5000);
    expect(res.triggered).toBe(true);
    expect(res.latencyMs).toBeLessThan(15);
    expect(res.event?.reason).toBe('emergency-hotkey');
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});
