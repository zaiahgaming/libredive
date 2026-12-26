import { describe, expect, it } from 'vitest';
import {
  GUIDED_TOUR_STEPS,
  shouldRenderGuidedTour,
  stepTourIndex,
} from '../studio/GuidedTourBar.js';
import { STUDIO_SCENE_MAP } from '../studio/scenes.js';

describe('Wave 23 Interactive Guided Demo Tour', () => {
  it('defines all 4 required tour steps mapped to valid Studio scenes', () => {
    expect(GUIDED_TOUR_STEPS).toHaveLength(4);
    expect(GUIDED_TOUR_STEPS.map((s) => s.sceneId)).toEqual([
      'orb_listening',
      'guide_spotlight',
      'orb_acting',
      'settings_providers',
    ]);
    expect(GUIDED_TOUR_STEPS[2]?.altSceneId).toBe('safety_confirm');

    for (const step of GUIDED_TOUR_STEPS) {
      expect(STUDIO_SCENE_MAP.has(step.sceneId)).toBe(true);
      if (step.altSceneId) {
        expect(STUDIO_SCENE_MAP.has(step.altSceneId)).toBe(true);
      }
      expect(step.title.length).toBeGreaterThan(3);
      expect(step.summary.length).toBeGreaterThan(10);
    }
  });

  it('strictly hides the Guided Tour bar whenever ?clean=1 is active', () => {
    expect(shouldRenderGuidedTour(true, false)).toBe(true);
    expect(shouldRenderGuidedTour(false, false)).toBe(false);
    expect(shouldRenderGuidedTour(true, true)).toBe(false);
    expect(shouldRenderGuidedTour(false, true)).toBe(false);
  });

  it('clamps manual Back/Next navigation and wraps cleanly in Auto-Play mode', () => {
    expect(stepTourIndex(0, -1)).toBe(0);
    expect(stepTourIndex(0, 1)).toBe(1);
    expect(stepTourIndex(3, 1)).toBe(3);
    expect(stepTourIndex(3, -1)).toBe(2);

    // Auto-play wrap
    expect(stepTourIndex(3, 1, 4, true)).toBe(0);
    expect(stepTourIndex(0, -1, 4, true)).toBe(3);
  });
});
