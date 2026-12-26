import { describe, expect, it } from 'vitest';
import {
  ActionBatchSchema,
  ComputerActionSchema,
  getRectCenter,
  mapToLogicalScreen,
  pointInRect,
} from '../src/actions.js';

describe('@libredive/shared actions & coordinate mapping', () => {
  it('maps screenshot-pixels space accurately onto Retina logical displays', () => {
    // 1512x982 logical screen captured as 1280x831 screenshot
    const pt = mapToLogicalScreen(640, 415.5, 'screenshot-pixels', 1280, 831, 1512, 982);
    expect(pt).toEqual({ x: 756, y: 491 });
  });

  it('maps normalized-1000 space (Gemini / Qwen3-VL / LFM3-VL) to logical pixels', () => {
    const pt = mapToLogicalScreen(500, 250, 'normalized-1000', 1280, 720, 1920, 1080);
    expect(pt).toEqual({ x: 960, y: 270 });
  });

  it('maps normalized-1 space (OmniParser) and clamps out-of-bounds values', () => {
    expect(mapToLogicalScreen(1.2, -0.5, 'normalized-1', 1280, 720, 1440, 900)).toEqual({
      x: 1439,
      y: 0,
    });
  });

  it('throws on unsupported coordinate spaces for pixel math', () => {
    expect(() =>
      mapToLogicalScreen(10, 10, 'som-element-id', 1280, 720, 1440, 900),
    ).toThrow(/not applicable/);
  });

  it('computes rect centers and containment checks', () => {
    const rect = { x: 100, y: 200, width: 80, height: 40 };
    expect(getRectCenter(rect)).toEqual({ x: 140, y: 220 });
    expect(pointInRect({ x: 140, y: 220 }, rect)).toBe(true);
    expect(pointInRect({ x: 181, y: 220 }, rect)).toBe(false);
  });

  it('validates canonical ComputerAction union and ActionBatch payloads', () => {
    const batch = ActionBatchSchema.parse({
      speak: 'Searching quarterly report',
      taskTitle: 'Search quarterly report',
      continuePreviousTask: false,
      actions: [
        { kind: 'click', elementId: 3, button: 'left', clicks: 1 },
        { kind: 'key', combo: 'ctrl+a' },
        { kind: 'type', text: 'quarterly report', pressEnter: true },
        { kind: 'guide_highlight', elementId: 4, label: 'Click Export', stepNumber: 1 },
        {
          kind: 'guide_callout',
          text: 'Click Export PNG',
          x: 420,
          y: 180,
          bgColor: '#33C557',
          textColor: '#0A0A0C',
          arrowTo: { x: 520, y: 240 },
        },
        {
          kind: 'guide_chart_bands',
          bands: [{ bounds: { x: 100, y: 200, width: 80, height: 180 }, label: 'Day 1', color: '#38BDF8' }],
        },
        {
          kind: 'guide_checklist',
          title: 'Export Steps',
          x: 600,
          y: 120,
          items: [{ id: 's1', text: 'Select H.264', done: true }],
        },
        { kind: 'guide_clear' },
      ],
    });
    expect(batch.actions).toHaveLength(8);
    expect(batch.actions[0]?.kind).toBe('click');
  });

  it('rejects invalid ComputerAction kinds', () => {
    const res = ComputerActionSchema.safeParse({ kind: 'fly_to_moon' });
    expect(res.success).toBe(false);
  });
});
