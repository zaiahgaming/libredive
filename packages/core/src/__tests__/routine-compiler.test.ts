import { afterEach, describe, expect, it } from 'vitest';
import { createCoreDaemon, type SkydiveDaemon } from '../daemon.js';
import {
  compileNaturalLanguageRoutine,
  previewRoutineSafety,
} from '../routine-compiler.js';

describe('Natural-Language Routine Compiler & Dry-Run Safety Preview', () => {
  let daemon: SkydiveDaemon | null = null;

  afterEach(async () => {
    if (daemon) {
      await daemon.stop();
      daemon = null;
    }
  });

  it('compiles multi-step natural language with {{variable}} placeholders into a validated WorkflowRoutine', () => {
    const compiled = compileNaturalLanguageRoutine(
      'Open {{app}}, wait 500ms, click Export, type {{filename}} and press enter',
      {
        name: 'Quick Export Macro',
        defaultParams: { app: 'Timeline Studio', filename: 'final-cut.mp4' },
      },
    );

    expect(compiled.extractedVariables).toEqual(['app', 'filename']);
    expect(compiled.routine.name).toBe('Quick Export Macro');
    expect(compiled.routine.actions).toHaveLength(4);
    expect(compiled.routine.actions[0]).toMatchObject({ kind: 'focus_app', appName: '{{app}}' });
    expect(compiled.routine.actions[1]).toMatchObject({ kind: 'wait', seconds: 0.5 });
    expect(compiled.routine.actions[2]).toMatchObject({ kind: 'click', targetDescription: 'Export' });
    expect(compiled.routine.actions[3]).toMatchObject({
      kind: 'type',
      text: '{{filename}}',
      pressEnter: true,
    });
    expect(compiled.safetyPreview.overallVerdict).toBe('safe');
    expect(compiled.safetyPreview.safeCount).toBe(4);
  });

  it('compiles slider boost instructions and infers Guide Mode for guide-only instructions', () => {
    const photoCompiled = compileNaturalLanguageRoutine(
      'Boost vibrance and warmth on Photo Studio, then zoom in',
    );
    expect(photoCompiled.routine.appName).toBe('Photo Studio');
    expect(photoCompiled.routine.actions.map((a) => a.kind)).toEqual([
      'focus_app',
      'drag',
      'drag',
      'key',
    ]);
    expect(photoCompiled.safetyPreview.overallVerdict).toBe('safe');

    const guideCompiled = compileNaturalLanguageRoutine(
      'Highlight Export button, guide Review codec settings first',
    );
    expect(guideCompiled.routine.mode).toBe('guide');
    expect(guideCompiled.routine.actions.map((a) => a.kind)).toEqual([
      'guide_highlight',
      'guide_callout',
    ]);
    expect(guideCompiled.safetyPreview.overallVerdict).toBe('safe');
  });

  it('flags dangerous compiled steps via previewRoutineSafety() without executing anything', () => {
    const dangerous = compileNaturalLanguageRoutine(
      'Open Terminal, type "rm -r -f /important" and press enter',
    );
    expect(dangerous.safetyPreview.overallVerdict).toBe('requires-confirmation');
    expect(dangerous.safetyPreview.confirmCount).toBe(1);
    expect(dangerous.safetyPreview.stepChecks[1]?.matchedRule).toBe('destructive-shell-command');

    // In explicit Guide Mode, OS mutation actions are previewed as blocked!
    const guideCheck = previewRoutineSafety(dangerous.routine, { mode: 'guide' });
    expect(guideCheck.overallVerdict).toBe('blocked');
    expect(guideCheck.blockedCount).toBe(2);
  });

  it('serves POST /api/routines/compile with optional save: true persistence', async () => {
    daemon = createCoreDaemon({ port: 0, actionDelayScale: 0 });
    const addr = await daemon.start();
    const authHeaders = { Authorization: `Bearer ${daemon.getAuthToken()}` };

    const res = await fetch(`${addr.httpUrl}/api/routines/compile`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Save Compiled Demo',
        description: 'Open {{app}}, wait 250ms, click Send Email',
        save: true,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      extractedVariables: string[];
      routine: { id: string; actions: unknown[] };
      safetyPreview: { overallVerdict: string; confirmCount: number };
    };
    expect(body.ok).toBe(true);
    expect(body.extractedVariables).toEqual(['app']);
    expect(body.routine.actions).toHaveLength(3);
    expect(body.safetyPreview.overallVerdict).toBe('requires-confirmation');
    expect(body.safetyPreview.confirmCount).toBe(1);

    // Because save: true was passed, routine is now present in GET /api/routines
    const listBody = (await (
      await fetch(`${addr.httpUrl}/api/routines`, { headers: authHeaders })
    ).json()) as {
      routines: Array<{ id: string }>;
    };
    expect(listBody.routines.some((r) => r.id === body.routine.id)).toBe(true);
  });
});
