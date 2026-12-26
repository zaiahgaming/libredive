import { describe, expect, it } from 'vitest';
import { createInitialOverlayState, pointInRect } from '@libredive/shared';
import {
  clampPillSize,
  computeAllDisplaysUnionBounds,
  computeConfirmWindowBounds,
  computeDraggedPillBounds,
  computeOverlayBounds,
  computePillBounds,
  computeTakeoverWhitelistRects,
  getPillPresetSizeForState,
  getTopEdgeOffsetPx,
  PILL_SHADOW_PADDING,
  PILL_WINDOW_PRESETS,
  shouldShowOverlayWindow,
  snapPillAnchorFromX,
} from '../src/main/geometry.js';

describe('Desktop Window Geometry & Bounds Math', () => {
  const display1440 = { x: 0, y: 0, width: 1440, height: 900 };
  const workAreaMac = { x: 0, y: 25, width: 1440, height: 875 };

  it('computes exact full-screen display-spanning OverlayWindow bounds', () => {
    expect(computeOverlayBounds({ x: 0, y: 0, width: 1920.4, height: 1080.2 })).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
  });

  it('computes union bounds across multiple monitors', () => {
    const union = computeAllDisplaysUnionBounds([
      { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { bounds: { x: 1920, y: -120, width: 2560, height: 1440 }, workArea: { x: 1920, y: -120, width: 2560, height: 1400 } },
    ]);
    expect(union).toEqual({ x: 0, y: -120, width: 4480, height: 1440 });
  });

  it('anchors PillWindow at top-center (NEVER bottom-center) with platform top offsets', () => {
    expect(getTopEdgeOffsetPx('darwin')).toBe(12);
    expect(getTopEdgeOffsetPx('win32')).toBe(16);
    expect(getTopEdgeOffsetPx('linux')).toBe(16);

    const idleBoundsMac = computePillBounds(workAreaMac, PILL_WINDOW_PRESETS.idle, 'top-center', {
      platform: 'darwin',
    });

    expect(idleBoundsMac.width).toBe(PILL_WINDOW_PRESETS.idle.width);
    expect(idleBoundsMac.height).toBe(PILL_WINDOW_PRESETS.idle.height);
    expect(idleBoundsMac.x).toBe(Math.round((1440 - idleBoundsMac.width) / 2));
    // Clamped safely to workArea.y so top glow halo never clips under macOS menu bar
    expect(idleBoundsMac.y).toBe(workAreaMac.y);
    expect(idleBoundsMac.y).toBeLessThan(workAreaMac.y + 40);

    const idleBoundsLinux = computePillBounds(display1440, PILL_WINDOW_PRESETS.idle, 'top-center', {
      platform: 'linux',
    });
    expect(idleBoundsLinux.y + PILL_SHADOW_PADDING.topPx).toBe(display1440.y + 16);
  });

  it('satisfies P1-DT-1 shadow headroom for dark voice glow, compact 280px orb+pill, and acting reply bubble', () => {
    expect(PILL_SHADOW_PADDING.topPx).toBe(14);
    expect(PILL_SHADOW_PADDING.horizontalPx).toBe(24);
    expect(PILL_WINDOW_PRESETS.compact).toEqual({ width: 328, height: 112 });
    expect(PILL_WINDOW_PRESETS.acting.height).toBe(148 + 14 + 22);
  });

  it('anchors PillWindow cleanly to top-left and top-right with edge margins', () => {
    const left = computePillBounds(display1440, PILL_WINDOW_PRESETS.compact, 'top-left', {
      platform: 'linux',
    });
    const right = computePillBounds(display1440, PILL_WINDOW_PRESETS.compact, 'top-right', {
      platform: 'linux',
    });

    expect(left.x).toBe(16);
    expect(right.x).toBe(1440 - PILL_WINDOW_PRESETS.compact.width - 16);
    expect(left.y).toBe(right.y);
  });

  it('snaps dragged PillWindow horizontally into top-left, top-center, and top-right zones', () => {
    expect(snapPillAnchorFromX(180, display1440)).toBe('top-left');
    expect(snapPillAnchorFromX(400, display1440)).toBe('top-left');
    expect(snapPillAnchorFromX(720, display1440)).toBe('top-center');
    expect(snapPillAnchorFromX(1030, display1440)).toBe('top-center');
    expect(snapPillAnchorFromX(1200, display1440)).toBe('top-right');
  });

  it('clamps dragged PillWindow along the top edge band so it cannot get lost off-screen', () => {
    const start = computePillBounds(display1440, PILL_WINDOW_PRESETS.idle, 'top-center', {
      platform: 'linux',
    });

    const draggedFarRight = computeDraggedPillBounds(start, 2000, 500, display1440);
    expect(draggedFarRight.x).toBe(display1440.width - start.width - 4);
    expect(draggedFarRight.y).toBeLessThanOrEqual(44);

    const draggedFarLeft = computeDraggedPillBounds(start, -2000, -500, display1440);
    expect(draggedFarLeft.x).toBe(4);
    expect(draggedFarLeft.y).toBe(0);
  });

  it('maps HUD visual states and Settings modal cleanly to canonical PillWindow presets', () => {
    expect(getPillPresetSizeForState('compact-listening', false)).toEqual(PILL_WINDOW_PRESETS.compact);
    expect(getPillPresetSizeForState('expanded-idle', false)).toEqual(PILL_WINDOW_PRESETS.idle);
    expect(getPillPresetSizeForState('expanded-typing', false)).toEqual(PILL_WINDOW_PRESETS.typing);
    expect(getPillPresetSizeForState('expanded-acting', false)).toEqual(PILL_WINDOW_PRESETS.acting);
    expect(getPillPresetSizeForState('expanded-idle', true)).toEqual(PILL_WINDOW_PRESETS.settings);

    // Clamps cleanly on small displays (e.g. 640x480)
    const clamped = clampPillSize(PILL_WINDOW_PRESETS.settings, { x: 0, y: 0, width: 640, height: 480 });
    expect(clamped.width).toBe(640 - 32);
    expect(clamped.height).toBe(480 - 32);
  });

  it('centers ConfirmWindow and computes takeover whitelist rects covering both Pill & Confirm', () => {
    const confirmBounds = computeConfirmWindowBounds(display1440);
    expect(confirmBounds.x).toBe(Math.round((1440 - confirmBounds.width) / 2));
    expect(confirmBounds.y).toBe(Math.round((900 - confirmBounds.height) / 2));

    const pillBounds = computePillBounds(display1440, PILL_WINDOW_PRESETS.idle, 'top-center');

    // When ConfirmWindow is hidden, only PillWindow is whitelisted
    const pillOnly = computeTakeoverWhitelistRects({
      pillBounds,
      pillVisible: true,
      confirmBounds,
      confirmVisible: false,
      paddingPx: 8,
    });
    expect(pillOnly).toHaveLength(1);
    expect(pointInRect({ x: pillBounds.x + 20, y: pillBounds.y + 20 }, pillOnly[0]!)).toBe(true);

    // When ConfirmWindow is open, clicking Approve inside ConfirmWindow MUST fall inside whitelist rects
    const both = computeTakeoverWhitelistRects({
      pillBounds,
      pillVisible: true,
      confirmBounds,
      confirmVisible: true,
      paddingPx: 10,
    });
    expect(both).toHaveLength(2);
    const approveClickPoint = {
      x: confirmBounds.x + confirmBounds.width - 50,
      y: confirmBounds.y + confirmBounds.height - 32,
    };
    expect(both.some((rect) => pointInRect(approveClickPoint, rect))).toBe(true);
  });

  it('hides OverlayWindow while idle (P2-E2E-9) and shows it when cursor, annotations, ripples, or aura are active', () => {
    const idle = createInitialOverlayState();
    expect(shouldShowOverlayWindow(idle)).toBe(false);

    expect(
      shouldShowOverlayWindow({
        ...idle,
        cursor: { ...idle.cursor, visible: true },
      }),
    ).toBe(true);

    expect(
      shouldShowOverlayWindow({
        ...idle,
        ripples: [{ id: 'r1', x: 100, y: 100, button: 'left', clicks: 1, timestampMs: 1 }],
      }),
    ).toBe(true);

    expect(
      shouldShowOverlayWindow({
        ...idle,
        annotations: [
          {
            kind: 'callout',
            id: 'c1',
            text: 'Click Save',
            isStreaming: false,
            x: 100,
            y: 100,
            showSeedDot: true,
            showTrailingDot: true,
            dismissible: true,
            completed: false,
          },
        ],
      }),
    ).toBe(true);

    expect(
      shouldShowOverlayWindow({
        ...idle,
        settings: { ...idle.settings, showPerimeterAura: true },
      }),
    ).toBe(true);

    expect(
      shouldShowOverlayWindow({
        ...idle,
        hudState: 'hidden',
        settings: { ...idle.settings, showPerimeterAura: true },
      }),
    ).toBe(false);
  });
});
