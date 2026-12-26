import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCoreDaemon, type SkydiveDaemon } from '../daemon.js';
import { VirtualDesktopDriver } from '../fallback-driver.js';
import { SkydiveOrchestrator } from '../orchestrator.js';
import { RoutineStore, STARTER_ROUTINE_TEMPLATES } from '../routines.js';
import { ActionTimeline } from '../timeline.js';

describe('Reusable Workflow Routines / Macros (RoutineStore & Orchestrator)', () => {
  const tempDirs: string[] = [];
  let daemon: SkydiveDaemon | null = null;

  afterEach(async () => {
    if (daemon) {
      await daemon.stop();
      daemon = null;
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ships all 4 built-in starter routines and matches voice triggers cleanly', () => {
    const store = new RoutineStore();
    const names = store.list().map((r) => r.name);

    expect(names).toEqual(
      expect.arrayContaining([
        'Photo Warmth & Zoom',
        'Premiere 4K Export',
        'Guide Oregon Coast Hike',
        'Safe Email Draft',
      ]),
    );

    expect(store.matchVoiceTrigger('run photo warmth')?.id).toBe('photo-warmth-zoom');
    expect(store.matchVoiceTrigger('Hey Dive, run premiere export please')?.id).toBe(
      'premiere-4k-export',
    );
    expect(store.matchVoiceTrigger('guide oregon coast')?.id).toBe('guide-oregon-coast-hike');
    expect(store.matchVoiceTrigger('draft safe email')?.id).toBe('safe-email-draft');
    expect(store.matchVoiceTrigger('unrelated random sentence')).toBeNull();
  });

  it('persists saved routines to JSON, reloads across instances, and supports delete()', () => {
    const dir = mkdtempSync(join(tmpdir(), 'libredive-routines-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'routines.json');

    const storeA = new RoutineStore({ filePath });
    const saved = storeA.save({
      name: 'Morning Inbox Triage',
      voiceTrigger: 'run morning triage',
      mode: 'guide',
      actions: [{ kind: 'guide_highlight', label: 'Unread Filter', x: 180, y: 120 }],
    });
    expect(saved.id).toBe('morning-inbox-triage');

    // Reload from disk in a fresh RoutineStore
    const storeB = new RoutineStore({ filePath });
    expect(storeB.get('morning-inbox-triage')?.name).toBe('Morning Inbox Triage');
    expect(storeB.matchVoiceTrigger('run morning triage')?.id).toBe('morning-inbox-triage');

    // Delete persists to disk
    expect(storeB.delete('morning-inbox-triage')).toBe(true);
    const storeC = new RoutineStore({ filePath, includeBuiltIns: false });
    expect(storeC.get('morning-inbox-triage')).toBeNull();
  });

  it('records reusable routines directly from ActionTimeline executed steps only', () => {
    const timeline = new ActionTimeline();
    timeline.record({
      action: { kind: 'click', button: 'left', clicks: 1, x: 300, y: 200, targetDescription: 'Cell A1' },
      mode: 'act',
      status: 'executed',
      providerLabel: 'local',
      modelId: 'lfm3-omni',
      safety: { verdict: 'allow', riskLevel: 'low', matchedRule: 'allowed' },
      appName: 'Spreadsheet',
      summary: 'Clicked Cell A1',
    });
    timeline.record({
      action: { kind: 'click', button: 'left', clicks: 1, targetDescription: 'Delete Permanently' },
      mode: 'act',
      status: 'denied',
      providerLabel: 'local',
      modelId: 'lfm3-omni',
      safety: { verdict: 'confirm', riskLevel: 'critical', matchedRule: 'permanent-delete', decision: 'deny' },
      appName: 'Spreadsheet',
      summary: 'Denied Delete Permanently',
    });
    timeline.record({
      action: { kind: 'type', text: '=SUM(B2:B9)', pressEnter: true },
      mode: 'act',
      status: 'executed',
      providerLabel: 'local',
      modelId: 'lfm3-omni',
      safety: { verdict: 'allow', riskLevel: 'low', matchedRule: 'allowed' },
      appName: 'Spreadsheet',
      summary: 'Typed formula',
    });

    const store = new RoutineStore({ includeBuiltIns: false });
    const recorded = store.recordFromTimeline(timeline, {
      name: 'Sum Column B',
      voiceTrigger: 'sum column b',
    });

    // Denied step MUST be excluded; only the 2 executed steps are recorded
    expect(recorded.actions).toHaveLength(2);
    expect(recorded.actions[0]?.kind).toBe('click');
    expect(recorded.actions[1]?.kind).toBe('type');
    expect(recorded.appName).toBe('Spreadsheet');
  });

  it('executes routines through the real SafetyGate + SkydiveOrchestrator (with param templating)', async () => {
    const driver = new VirtualDesktopDriver();
    const typeSpy = vi.spyOn(driver, 'typeText');
    const clickSpy = vi.spyOn(driver, 'click');

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      confirmTimeoutMs: 5000,
    });

    // 1. Guide Oregon Coast Hike runs cleanly in Guide Mode with zero OS mutations
    const guideRes = await orchestrator.executeRoutine('guide-oregon-coast-hike', {
      highlightTitle: 'Day 2 Coastal Ridge',
    });
    expect(guideRes.ok).toBe(true);
    expect(guideRes.mode).toBe('guide');
    expect(guideRes.actionsExecuted).toBe(3);
    expect(clickSpy).not.toHaveBeenCalled();
    expect(
      orchestrator.getState().annotations.some(
        (a) => a.kind === 'callout' && a.text.includes('Day 2 Coastal Ridge'),
      ),
    ).toBe(true);

    // 2. Safe Email Draft types parameterized body, then PAUSES at SafetyGate before Send Email!
    let confirmId: string | null = null;
    orchestrator.subscribe((msg) => {
      if (msg.type === 'safety_confirm_request') {
        confirmId = msg.request.id;
      }
    });

    const emailPromise = orchestrator.executeRoutine('safe-email-draft', {
      recipient: 'Jordan',
      body: 'Hi Jordan, shipping Wave 5 now.',
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(typeSpy).toHaveBeenCalledWith('Hi Jordan, shipping Wave 5 now.', expect.anything());
    expect(confirmId).not.toBeNull();
    expect(clickSpy).not.toHaveBeenCalled();

    // Deny send -> click never fires
    orchestrator.submitSafetyDecision({
      requestId: confirmId!,
      decision: 'deny',
      source: 'click',
    });
    const emailRes = await emailPromise;
    expect(emailRes.actionsExecuted).toBe(1);
    expect(emailRes.actionsBlocked).toBe(1);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('exposes GET/POST/DELETE /api/routines and POST /api/routines/:id/run over HTTP', async () => {
    daemon = createCoreDaemon({
      port: 0,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });
    const addr = await daemon.start();
    const authHeaders = { Authorization: `Bearer ${daemon.getAuthToken()}` };

    // List built-in routines
    const listRes = await fetch(`${addr.httpUrl}/api/routines`, { headers: authHeaders });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { routines: Array<{ id: string }> };
    expect(listBody.routines.length).toBeGreaterThanOrEqual(4);

    // Create custom routine
    const createRes = await fetch(`${addr.httpUrl}/api/routines`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Quick Highlight',
        voiceTrigger: 'run quick highlight',
        mode: 'guide',
        actions: [{ kind: 'guide_highlight', label: 'Target {{item}}', x: 250, y: 180 }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { ok: boolean; routine: { id: string } };
    expect(created.ok).toBe(true);

    // Run custom routine with params
    const runRes = await fetch(`${addr.httpUrl}/api/routines/${created.routine.id}/run`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ params: { item: 'Export Button' } }),
    });
    expect(runRes.status).toBe(200);
    const runBody = (await runRes.json()) as { ok: boolean; actionsExecuted: number };
    expect(runBody.ok).toBe(true);
    expect(runBody.actionsExecuted).toBe(1);

    // Record another routine directly from ActionTimeline via POST /api/routines { fromTimeline: true }
    const recRes = await fetch(`${addr.httpUrl}/api/routines`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromTimeline: true,
        name: 'Replayed Highlight',
      }),
    });
    expect(recRes.status).toBe(201);
    const recBody = (await recRes.json()) as { ok: boolean; routine: { id: string; actions: unknown[] } };
    expect(recBody.ok).toBe(true);
    expect(recBody.routine.actions.length).toBeGreaterThanOrEqual(1);

    // Delete custom routine
    const delRes = await fetch(`${addr.httpUrl}/api/routines/${created.routine.id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean; deleted: boolean };
    expect(delBody.deleted).toBe(true);
  });

  it('Wave 20: exports 6 curated STARTER_ROUTINE_TEMPLATES and serves authenticated GET /api/routines/templates & idempotent POST /api/routines/install-template', async () => {
    expect(STARTER_ROUTINE_TEMPLATES).toHaveLength(6);
    expect(STARTER_ROUTINE_TEMPLATES.map((t) => t.id)).toEqual([
      'morning-inbox-triage',
      'photo-color-balance',
      'budget-outlier-audit',
      'screenshot-to-markdown',
      'safe-tab-declutter',
      'local-lfm3-health',
    ]);
    for (const tpl of STARTER_ROUTINE_TEMPLATES) {
      expect(tpl.title.length).toBeGreaterThan(3);
      expect(tpl.triggerPhrase.length).toBeGreaterThan(3);
      expect(tpl.stepDescriptions.length).toBeGreaterThanOrEqual(3);
      expect(tpl.safetyBadge).toBeTruthy();
      expect(tpl.icon).toBeTruthy();
      expect(tpl.category).toBeTruthy();
    }

    daemon = createCoreDaemon({
      port: 0,
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });
    const addr = await daemon.start();
    const authHeaders = { Authorization: `Bearer ${daemon.getAuthToken()}` };

    // 1. Unauthenticated requests MUST return 401
    expect((await fetch(`${addr.httpUrl}/api/routines/templates`)).status).toBe(401);
    expect(
      (
        await fetch(`${addr.httpUrl}/api/routines/install-template`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
        })
      ).status,
    ).toBe(401);

    // 2. Authenticated GET /api/routines/templates returns all 6 starter templates (initially installed: false)
    const tplRes = await fetch(`${addr.httpUrl}/api/routines/templates`, { headers: authHeaders });
    expect(tplRes.status).toBe(200);
    const tplBody = (await tplRes.json()) as {
      ok: boolean;
      templates: Array<{ id: string; installed: boolean; mode: string; safetyBadge: string }>;
    };
    expect(tplBody.ok).toBe(true);
    expect(tplBody.templates).toHaveLength(6);
    expect(tplBody.templates.every((t) => t.installed === false)).toBe(true);

    // 3. Unknown templateId returns 404; invalid payload returns 400
    const missingRes = await fetch(`${addr.httpUrl}/api/routines/install-template`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'does-not-exist' }),
    });
    expect(missingRes.status).toBe(404);

    const badPayloadRes = await fetch(`${addr.httpUrl}/api/routines/install-template`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: '' }),
    });
    expect(badPayloadRes.status).toBe(400);

    // 4. First install returns 201 { ok: true, alreadyInstalled: false, routine }
    const install1 = await fetch(`${addr.httpUrl}/api/routines/install-template`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    expect(install1.status).toBe(201);
    const inst1Body = (await install1.json()) as {
      ok: boolean;
      alreadyInstalled: boolean;
      routine: { id: string; name: string; mode: string };
    };
    expect(inst1Body.ok).toBe(true);
    expect(inst1Body.alreadyInstalled).toBe(false);
    expect(inst1Body.routine.id).toBe('morning-inbox-triage');
    expect(inst1Body.routine.mode).toBe('guide');

    // 5. Second install is idempotent -> 200 { ok: true, alreadyInstalled: true }
    const install2 = await fetch(`${addr.httpUrl}/api/routines/install-template`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    expect(install2.status).toBe(200);
    const inst2Body = (await install2.json()) as { ok: boolean; alreadyInstalled: boolean };
    expect(inst2Body.ok).toBe(true);
    expect(inst2Body.alreadyInstalled).toBe(true);

    // 6. GET /api/routines/templates now reports installed: true, and installed routine runs cleanly!
    const tplAfter = (await (
      await fetch(`${addr.httpUrl}/api/routines/templates`, { headers: authHeaders })
    ).json()) as { templates: Array<{ id: string; installed: boolean }> };
    expect(tplAfter.templates.find((t) => t.id === 'morning-inbox-triage')?.installed).toBe(true);

    const runInstalled = await fetch(`${addr.httpUrl}/api/routines/morning-inbox-triage/run`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(runInstalled.status).toBe(200);
    const runInstalledBody = (await runInstalled.json()) as { ok: boolean; actionsExecuted: number };
    expect(runInstalledBody.ok).toBe(true);
    expect(runInstalledBody.actionsExecuted).toBe(3);
  });
});
