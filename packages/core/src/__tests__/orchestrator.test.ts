import { describe, expect, it, vi } from 'vitest';
import type {
  DaemonToClientMessage,
  ModelAdapter,
  ProviderConfig,
  StreamChunk,
} from '@libredive/shared';
import { SkydiveOrchestrator, synthesizeTaskTitle } from '../orchestrator.js';
import { VirtualDesktopDriver } from '../fallback-driver.js';

function createMockModelAdapter(chunks: StreamChunk[]): ModelAdapter {
  const config: ProviderConfig = {
    id: 'mock-local',
    kind: 'llama-cpp',
    label: 'Mock Local',
    enabled: true,
  };
  return {
    config,
    listModels: async () => [],
    healthCheck: async () => ({ ok: true, latencyMs: 1 }),
    async *streamTurn() {
      for (const c of chunks) {
        yield c;
      }
    },
  };
}

describe('SkydiveOrchestrator', () => {
  it('synthesizes crisp 2-4 word live task titles', () => {
    const t1 = synthesizeTaskTitle('Adjust the exposure slider in Photoshop right now');
    const t2 = synthesizeTaskTitle('Highlight the Q3 revenue drop');
    const t3 = synthesizeTaskTitle('Export');

    for (const title of [t1, t2, t3]) {
      const words = title.trim().split(/\s+/);
      expect(words.length).toBeGreaterThanOrEqual(2);
      expect(words.length).toBeLessThanOrEqual(4);
    }
    expect(t1.startsWith('Adjusting')).toBe(true);
    expect(t2.startsWith('Highlighting')).toBe(true);
  });

  it('executes optimistic action batches with cursor glides, click ripples, and streaming guide callouts', async () => {
    const driver = new VirtualDesktopDriver();
    const clickSpy = vi.spyOn(driver, 'click');
    const typeSpy = vi.spyOn(driver, 'typeText');

    const planner = createMockModelAdapter([
      {
        type: 'tool_call',
        toolCall: {
          id: 'tc-1',
          name: 'computer_act',
          arguments: {
            taskTitle: 'Updating Q3 formula',
            speak: 'Updating cell D8 now.',
            actions: [
              { kind: 'click', button: 'left', clicks: 1, x: 480, y: 310, targetDescription: 'Cell D8' },
              { kind: 'type', text: '=SUM(D2:D7)', pressEnter: true },
              {
                kind: 'guide_callout',
                text: 'Formula updated in D8',
                x: 500,
                y: 240,
                arrowTo: { x: 480, y: 310 },
              },
            ],
          },
        },
      },
      { type: 'usage', usage: { inputTokens: 320, outputTokens: 85 } },
      { type: 'done' },
    ]);

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver, planner },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });

    const events: DaemonToClientMessage[] = [];
    orchestrator.subscribe((msg) => events.push(msg));

    const result = await orchestrator.submitPrompt('Update Q3 total in D8', { mode: 'act' });
    expect(result.ok).toBe(true);
    expect(result.actionsExecuted).toBe(3);
    expect(clickSpy).toHaveBeenCalledWith(480, 310, expect.anything());
    expect(typeSpy).toHaveBeenCalledWith('=SUM(D2:D7)', expect.anything());

    // Verify cursor_update, click_ripple, and token-by-token callout_stream_* + arrow annotations
    expect(events.some((e) => e.type === 'cursor_update')).toBe(true);
    expect(events.some((e) => e.type === 'click_ripple')).toBe(true);
    expect(events.some((e) => e.type === 'callout_stream_start')).toBe(true);
    expect(events.some((e) => e.type === 'callout_stream_delta')).toBe(true);
    expect(events.some((e) => e.type === 'callout_stream_end')).toBe(true);
    expect(orchestrator.getState().annotations.some((a) => a.kind === 'callout')).toBe(true);
    expect(orchestrator.getState().annotations.some((a) => a.kind === 'arrow')).toBe(true);
    expect(orchestrator.getState().metrics.inputTokens).toBe(320);
    expect(orchestrator.getState().metrics.outputTokens).toBe(85);
  });

  it('hard-locks OS mutations in guide mode even if a model attempts to click or type', async () => {
    const driver = new VirtualDesktopDriver();
    const clickSpy = vi.spyOn(driver, 'click');
    const typeSpy = vi.spyOn(driver, 'typeText');

    const roguePlanner = createMockModelAdapter([
      {
        type: 'tool_call',
        toolCall: {
          id: 'tc-rogue',
          name: 'computer_act',
          arguments: {
            actions: [
              { kind: 'click', button: 'left', clicks: 1, x: 200, y: 200 },
              { kind: 'type', text: 'should never type' },
              { kind: 'guide_highlight', label: 'Safe Highlight', x: 200, y: 200 },
            ],
          },
        },
      },
      { type: 'done' },
    ]);

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver, planner: roguePlanner },
      initialSettings: { controlMode: 'guide' },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });

    const res = await orchestrator.submitPrompt('Show me the button', { mode: 'guide' });
    expect(clickSpy).not.toHaveBeenCalled();
    expect(typeSpy).not.toHaveBeenCalled();
    expect(res.actionsExecuted).toBe(1); // Only guide_highlight executed!
    expect(orchestrator.getState().annotations.some((a) => a.kind === 'highlight')).toBe(true);
  });

  it('pauses on dangerous send-email action, emits ConfirmWindow request, and executes only after approve', async () => {
    const driver = new VirtualDesktopDriver();
    const clickSpy = vi.spyOn(driver, 'click');

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
      confirmTimeoutMs: 5000,
    });

    let confirmRequestId: string | null = null;
    orchestrator.subscribe((msg) => {
      if (msg.type === 'safety_confirm_request') {
        confirmRequestId = msg.request.id;
      }
    });

    const batchPromise = orchestrator.executeActionBatch(
      {
        actions: [
          {
            kind: 'click',
            button: 'left',
            clicks: 1,
            x: 820,
            y: 540,
            targetDescription: 'Send Email',
          },
        ],
      },
      'act',
    );

    // Wait a tick for the confirmation request to pause execution
    await new Promise((r) => setTimeout(r, 10));
    expect(confirmRequestId).not.toBeNull();
    expect(orchestrator.getState().hudState).toBe('confirming');
    expect(clickSpy).not.toHaveBeenCalled();

    // User approves via ConfirmWindow
    orchestrator.submitSafetyDecision({
      requestId: confirmRequestId!,
      decision: 'approve',
      source: 'click',
    });

    const batchResult = await batchPromise;
    expect(batchResult.executedCount).toBe(1);
    expect(clickSpy).toHaveBeenCalledWith(820, 540, expect.anything());
  });

  it('handles emergency stop, physical takeover hard lock, and memory reset', async () => {
    const driver = new VirtualDesktopDriver();
    const releaseSpy = vi.spyOn(driver, 'releaseAllHeldInputs');

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
    });

    // Save a memory + turn, then reset Skydive's memory
    await orchestrator.submitPrompt('Remember that I always prefer Apple Mail');
    expect(orchestrator.memoryStore.listMemories().length).toBeGreaterThan(0);
    expect(orchestrator.memoryStore.getTurnHistory().length).toBeGreaterThan(0);

    const reset = orchestrator.resetMemory();
    expect(reset.clearedMemories).toBeGreaterThan(0);
    expect(orchestrator.memoryStore.listMemories()).toHaveLength(0);
    expect(orchestrator.memoryStore.getTurnHistory()).toHaveLength(0);

    // Physical takeover triggers hard pause + releaseAllHeldInputs
    driver.emitSimulatedTakeover({
      reason: 'mouse-move',
      timestampMs: Date.now(),
      displacementPx: 48,
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(releaseSpy).toHaveBeenCalled();
    expect(orchestrator.getState().hudState).toBe('paused-takeover');

    // Resume exits paused-takeover
    orchestrator.resumeFromTakeover();
    expect(orchestrator.getState().hudState).toBe('expanded-idle');
  });

  it('preserves guide_highlight shape (circle, underline, spotlight, default) on GuideAnnotation overlay items', async () => {
    const driver = new VirtualDesktopDriver();
    const orchestrator = new SkydiveOrchestrator({
      deps: { driver },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });

    const upsertedShapes: Array<{ label?: string; shape?: string }> = [];
    orchestrator.subscribe((msg) => {
      if (msg.type === 'annotation_upsert' && msg.annotation.kind === 'highlight') {
        upsertedShapes.push({ label: msg.annotation.label, shape: msg.annotation.shape });
      }
    });

    const res = await orchestrator.executeActionBatch(
      {
        taskTitle: 'Spotlighting Q3 metrics',
        actions: [
          {
            kind: 'guide_highlight',
            label: 'Total Revenue',
            bounds: { x: 180, y: 120, width: 140, height: 48 },
            shape: 'circle',
            color: '#216EE9',
          },
          {
            kind: 'guide_highlight',
            label: 'Q3 Growth Headline',
            bounds: { x: 180, y: 72, width: 220, height: 28 },
            shape: 'underline',
          },
          {
            kind: 'guide_highlight',
            label: 'Export Panel',
            bounds: { x: 420, y: 140, width: 280, height: 180 },
            shape: 'spotlight',
          },
          {
            kind: 'guide_highlight',
            label: 'Default Control',
            x: 640,
            y: 360,
          },
        ],
      },
      'guide',
    );

    expect(res.executedCount).toBe(4);
    expect(res.blockedCount).toBe(0);

    const highlights = orchestrator
      .getState()
      .annotations.filter((a) => a.kind === 'highlight');
    expect(highlights).toHaveLength(4);
    expect(highlights.map((h) => ({ label: h.label, shape: h.shape }))).toEqual([
      { label: 'Total Revenue', shape: 'circle' },
      { label: 'Q3 Growth Headline', shape: 'underline' },
      { label: 'Export Panel', shape: 'spotlight' },
      { label: 'Default Control', shape: undefined },
    ]);
    expect(upsertedShapes).toEqual([
      { label: 'Total Revenue', shape: 'circle' },
      { label: 'Q3 Growth Headline', shape: 'underline' },
      { label: 'Export Panel', shape: 'spotlight' },
      { label: 'Default Control', shape: undefined },
    ]);
  });

  it('exposes flat top-level guide_highlight & guide_callout tools in Guide Mode and executes them cleanly for 2B models', async () => {
    const driver = new VirtualDesktopDriver();
    const receivedToolNamesByMode: Record<string, string[]> = {};

    const mock2bPlanner = {
      config: {
        id: 'llama-cpp-local',
        kind: 'llama-cpp' as const,
        label: 'LFM3-Omni-2B',
        enabled: true,
      },
      listModels: async () => [],
      healthCheck: async () => ({ ok: true, latencyMs: 5 }),
      async *streamTurn(params: { tools?: Array<{ name: string }>; messages: unknown[] }) {
        const names = (params.tools ?? []).map((t) => t.name);
        const modeKey = names.includes('guide_highlight') ? 'guide' : 'act';
        receivedToolNamesByMode[modeKey] = names;

        if (modeKey === 'guide') {
          yield {
            type: 'tool_call' as const,
            toolCall: {
              id: 'call-hl-1',
              name: 'guide_highlight',
              arguments: {
                label: 'Q3 Revenue',
                shape: 'circle',
                bounds: { x: 200, y: 120, width: 150, height: 48 },
                color: '#FF9F0A',
              },
            },
          };
          yield {
            type: 'tool_call' as const,
            toolCall: {
              id: 'call-co-1',
              name: 'guide_callout',
              arguments: {
                text: 'Revenue jumped 24% this quarter.',
                position: { x: 400, y: 140 },
                arrowTo: { x: 350, y: 144 },
                color: '#216EE9',
              },
            },
          };
        }
        yield { type: 'done' as const };
      },
    };

    const orchestrator = new SkydiveOrchestrator({
      deps: { driver, planner: mock2bPlanner },
      actionDelayScale: 0,
      calloutStreamIntervalMs: 0,
    });

    const upserted: Array<{ kind: string; shape?: string; text?: string; bgColor?: string }> = [];
    orchestrator.subscribe((msg) => {
      if (msg.type === 'annotation_upsert') {
        if (msg.annotation.kind === 'highlight') {
          upserted.push({ kind: 'highlight', shape: msg.annotation.shape });
        } else if (msg.annotation.kind === 'callout') {
          upserted.push({
            kind: 'callout',
            text: msg.annotation.text,
            bgColor: msg.annotation.bgColor,
          });
        }
      }
    });

    const guideResult = await orchestrator.submitPrompt('Circle Q3 revenue and explain it', {
      mode: 'guide',
      source: 'text',
    });
    expect(guideResult.ok).toBe(true);
    expect(guideResult.actionsExecuted).toBe(2);

    // Guide Mode exposes flat top-level guide_highlight + guide_callout alongside computer_act
    expect(receivedToolNamesByMode.guide).toEqual([
      'guide_highlight',
      'guide_callout',
      'computer_act',
    ]);

    const annotations = orchestrator.getState().annotations;
    const hl = annotations.find((a) => a.kind === 'highlight');
    const co = annotations.find((a) => a.kind === 'callout');
    expect(hl?.kind === 'highlight' && hl.shape).toBe('circle');
    expect(hl?.kind === 'highlight' && hl.label).toBe('Q3 Revenue');
    expect(hl?.kind === 'highlight' && hl.color).toBe('#FF9F0A');
    expect(co?.kind === 'callout' && co.text).toBe('Revenue jumped 24% this quarter.');
    expect(co?.kind === 'callout' && co.bgColor).toBe('#216EE9');
    expect(co?.kind === 'callout' && co.arrowTo).toEqual({ x: 350, y: 144 });

    expect(upserted).toEqual([
      { kind: 'highlight', shape: 'circle' },
      { kind: 'callout', text: 'Revenue jumped 24% this quarter.', bgColor: '#216EE9' },
    ]);

    // Act Mode keeps standard computer_act tool list
    await orchestrator.submitPrompt('Check screen', { mode: 'act', source: 'text' });
    expect(receivedToolNamesByMode.act).toEqual(['computer_act']);
  });
});
