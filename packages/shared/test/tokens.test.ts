import { describe, expect, it } from 'vitest';
import {
  OFFICIAL_SKYDIVE_SETTINGS_ROWS,
  SKYDIVE_COLORS,
  SKYDIVE_DIMENSIONS,
  SKYDIVE_MORPH_SHAPES,
  SKYDIVE_MOTION,
  SKYDIVE_SVG,
} from '../src/skydive-tokens.js';

describe('@libredive/shared official Skydive design tokens', () => {
  it('embeds all four 96-point morph shapes with identical vertex counts for smooth CSS morphing', () => {
    const countPoints = (d: string) => d.trim().split(/\s+/).length;
    expect(countPoints(SKYDIVE_MORPH_SHAPES.long)).toBe(96);
    expect(countPoints(SKYDIVE_MORPH_SHAPES.narrow)).toBe(96);
    expect(countPoints(SKYDIVE_MORPH_SHAPES.bud)).toBe(96);
    expect(countPoints(SKYDIVE_MORPH_SHAPES.flower)).toBe(96);
  });

  it('preserves exact official SVG paths and viewBoxes', () => {
    expect(SKYDIVE_SVG.cloudCursorMonochrome.viewBox).toBe('107 108 809 809');
    expect(SKYDIVE_SVG.cloudCursorMonochrome.path).toContain('M 603.735230 168.269149');
    expect(SKYDIVE_SVG.roundedPointer.path).toContain('M0.548058 4.632088');
  });

  it('matches exact official dimensions, colors, ripple keyframes, and 6 Settings rows', () => {
    expect(SKYDIVE_DIMENSIONS.expandedBar.defaultWidthPx).toBe(320);
    expect(SKYDIVE_DIMENSIONS.expandedBar.maxWidthPx).toBe(600);
    expect(SKYDIVE_DIMENSIONS.expandedBar.heightPx).toBe(48);
    expect(SKYDIVE_DIMENSIONS.compactOrb.diameterPx).toBe(48);
    expect(SKYDIVE_DIMENSIONS.compactOrb.pillHeightPx).toBe(32);

    expect(SKYDIVE_COLORS.cursorAndRipple.rippleLight).toBe('#216EE9');
    expect(SKYDIVE_COLORS.cursorAndRipple.rippleDark).toBe('#83C7FF');
    expect(SKYDIVE_COLORS.liquidGlass.lightIdle.micStroke).toBe('#111820');
    expect(SKYDIVE_COLORS.liquidGlass.darkVoice.borderColor).toBe('#4AA8FF');
    expect(SKYDIVE_MOTION.clickRipple.durationMs).toBe(350);
    expect(SKYDIVE_MOTION.barToOrbMorph.durationMs).toBe(380);

    expect(OFFICIAL_SKYDIVE_SETTINGS_ROWS).toHaveLength(6);
    expect(OFFICIAL_SKYDIVE_SETTINGS_ROWS.map((r) => r.label)).toEqual([
      'Open Skydive',
      'Custom instructions',
      'Model speed',
      'Mouse speed',
      'Keep focus in Skydive',
      'Memory',
    ]);
  });
});
