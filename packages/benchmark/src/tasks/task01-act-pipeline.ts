import type {
  AccessibilityElement,
  DaemonToClientMessage,
  ModelAdapter,
  MouseSpeed,
  ProviderConfig,
  StreamChunk,
} from '@libredive/shared';
import { SkydiveOrchestrator } from '@libredive/core';
import { SimulatedDesktopDriver, type SimulatedWindow } from '@libredive/driver';
import { round2, type ArenaTaskResult } from '../types.js';

export interface SpeedProfileMeasurement {
  readonly speed: MouseSpeed;
  readonly totalMs: number;
  readonly avgMsPerStep: number;
  readonly effectiveActionsPerMin: number;
  readonly actionsExecuted: number;
  readonly expectedActions: number;
  readonly accuracyPct: number;
  readonly cursorEventsEmitted: number;
  readonly clickRipplesEmitted: number;
  readonly typedTextVerified: boolean;
  readonly finalCursor: { x: number; y: number };
}

export interface Task01Metrics extends Record<string, unknown> {
  readonly profiles: readonly SpeedProfileMeasurement[];
  readonly balancedMs: number;
  readonly fastMs: number;
  readonly instantMs: number;
  readonly fastSpeedupVsBalanced: number;
  readonly instantSpeedupVsBalanced: number;
  readonly overallAccuracyPct: number;
}

const PHOTO_STUDIO_WINDOWS: SimulatedWindow[] = [
  {
    pid: 4201,
    windowId: 'photo-studio-main',
    title: 'Cherry Blossoms.psd — Photo Studio',
    appName: 'Photo Studio',
    isSensitive: false,
    bounds: { x: 0, y: 28, width: 1280, height: 772 },
    bgHex: '#181B22',
    accentHex: '#007AFF',
  },
];

const PHOTO_STUDIO_ELEMENTS: AccessibilityElement[] = [
  {
    id: 1,
    role: 'button',
    name: 'Brush Tool',
    bounds: { x: 24, y: 68, width: 36, height: 32 },
    enabled: true,
    focused: false,
    actions: ['press'],
    pid: 4201,
    windowId: 'photo-studio-main',
    appName: 'Photo Studio',
    isSensitive: false,
  },
  {
    id: 2,
    role: 'slider',
    name: 'Exposure Slider',
    bounds: { x: 960, y: 160, width: 240, height: 16 },
    enabled: true,
    focused: false,
    actions: ['focus'],
    pid: 4201,
    windowId: 'photo-studio-main',
    appName: 'Photo Studio',
    isSensitive: false,
  },
  {
    id: 3,
    role: 'slider',
    name: 'Warmth Slider',
    bounds: { x: 960, y: 230, width: 240, height: 16 },
    enabled: true,
    focused: false,
    actions: ['focus'],
    pid: 4201,
    windowId: 'photo-studio-main',
    appName: 'Photo Studio',
    isSensitive: false,
  },
  {
    id: 4,
    role: 'textfield',
    name: 'Export Filename',
    value: '',
    bounds: { x: 960, y: 300, width: 240, height: 36 },
    enabled: true,
    focused: false,
    actions: ['focus', 'setValue'],
    pid: 4201,
    windowId: 'photo-studio-main',
    appName: 'Photo Studio',
    isSensitive: false,
  },
  {
    id: 5,
    role: 'button',
    name: 'Export PNG',
    bounds: { x: 1080, y: 360, width: 120, height: 36 },
    enabled: true,
    focused: false,
    actions: ['press'],
    pid: 4201,
    windowId: 'photo-studio-main',
    appName: 'Photo Studio',
    isSensitive: false,
  },
];

const EXPORT_FILENAME = 'cherry-blossoms-graded.png';

function createPhotoStudioPlanner(): ModelAdapter {
  const config: ProviderConfig = {
    id: 'arena-deterministic-planner',
    kind: 'llama-cpp',
    label: 'Arena Deterministic Planner',
    enabled: true,
  };

  const chunks: StreamChunk[] = [
    {
      type: 'tool_call',
      toolCall: {
        id: 'tc-photo-studio-5step',
        name: 'computer_act',
        arguments: {
          taskTitle: 'Grading Cherry Blossoms',
          speak: 'Adjusting exposure, warmth, and naming the export file.',
          actions: [
            {
              kind: 'click',
              button: 'left',
              clicks: 1,
              x: 42,
              y: 84,
              targetDescription: 'Brush Tool',
              intent: 'Select brush tool',
            },
            {
              kind: 'drag',
              startX: 960,
              startY: 168,
              endX: 1090,
              endY: 168,
              intent: 'Boost exposure slider',
            },
            {
              kind: 'drag',
              startX: 960,
              startY: 238,
              endX: 1120,
              endY: 238,
              intent: 'Boost warmth slider',
            },
            {
              kind: 'click',
              button: 'left',
              clicks: 1,
              x: 980,
              y: 318,
              targetDescription: 'Export Filename',
              intent: 'Focus export filename input',
            },
            {
              kind: 'type',
              text: EXPORT_FILENAME,
              pressEnter: true,
              intent: 'Enter graded export filename',
            },
          ],
        },
      },
    },
    { type: 'usage', usage: { inputTokens: 640, outputTokens: 112 } },
    { type: 'done' },
  ];

  return {
    config,
    listModels: async () => [],
    healthCheck: async () => ({ ok: true, latencyMs: 0.5 }),
    async *streamTurn() {
      for (const chunk of chunks) {
        yield chunk;
      }
    },
  };
}

async function runProfile(
  speed: MouseSpeed,
  actionDelayScale: number,
): Promise<SpeedProfileMeasurement> {
  const driver = new SimulatedDesktopDriver({
    width: 1280,
    height: 800,
    mouseSpeed: speed,
    initialWindows: PHOTO_STUDIO_WINDOWS,
    initialElements: PHOTO_STUDIO_ELEMENTS,
  });
  const planner = createPhotoStudioPlanner();

  const orchestrator = new SkydiveOrchestrator({
    deps: { driver, planner },
    initialSettings: {
      controlMode: 'act',
      mouseSpeed: speed,
    },
    actionDelayScale,
    calloutStreamIntervalMs: 0,
    autoStartVision: false,
  });

  const events: DaemonToClientMessage[] = [];
  orchestrator.subscribe((msg) => events.push(msg));

  const t0 = performance.now();
  const result = await orchestrator.submitPrompt(
    'Select Brush Tool, boost Exposure and Warmth sliders, and type cherry-blossoms-graded.png',
    { mode: 'act' },
  );
  const totalMs = Math.max(0.01, performance.now() - t0);

  const actionLog = driver.getActionLog();
  const clicks = actionLog.filter((e) => e.kind === 'click');
  const drags = actionLog.filter((e) => e.kind === 'drag');
  const types = actionLog.filter((e) => e.kind === 'type');
  const typedEntry = types.find((e) => e.detail.text === EXPORT_FILENAME);
  const finalCursor = await driver.getCursorPosition();

  // Verify each of the 5 steps landed cleanly on target (orchestrator may A11y-snap clicks to element center)
  let accurateSteps = 0;
  if (
    clicks.some((c) => {
      const x = Number(c.detail.x);
      const y = Number(c.detail.y);
      return x >= 24 && x <= 60 && y >= 68 && y <= 100;
    })
  ) {
    accurateSteps += 1;
  }
  if (
    drags.some(
      (d) =>
        (d.detail.from as { x: number; y: number } | undefined)?.x === 960 &&
        (d.detail.to as { x: number; y: number } | undefined)?.x === 1090,
    )
  ) {
    accurateSteps += 1;
  }
  if (
    drags.some(
      (d) =>
        (d.detail.from as { x: number; y: number } | undefined)?.x === 960 &&
        (d.detail.to as { x: number; y: number } | undefined)?.x === 1120,
    )
  ) {
    accurateSteps += 1;
  }
  if (
    clicks.some((c) => {
      const x = Number(c.detail.x);
      const y = Number(c.detail.y);
      return x >= 960 && x <= 1200 && y >= 300 && y <= 336;
    })
  ) {
    accurateSteps += 1;
  }
  if (typedEntry) accurateSteps += 1;

  const expectedActions = 5;
  const accuracyPct = round2((accurateSteps / expectedActions) * 100);
  const avgMsPerStep = round2(totalMs / expectedActions);
  const effectiveActionsPerMin = round2((expectedActions / totalMs) * 60_000);

  await orchestrator.dispose();

  return {
    speed,
    totalMs: round2(totalMs),
    avgMsPerStep,
    effectiveActionsPerMin,
    actionsExecuted: result.actionsExecuted,
    expectedActions,
    accuracyPct,
    cursorEventsEmitted: events.filter((e) => e.type === 'cursor_update').length,
    clickRipplesEmitted: events.filter((e) => e.type === 'click_ripple').length,
    typedTextVerified: Boolean(typedEntry),
    finalCursor,
  };
}

export async function runTask01ActPipeline(
  actionDelayScale = 1.0,
): Promise<ArenaTaskResult<Task01Metrics>> {
  const t0 = performance.now();

  const balanced = await runProfile('balanced', actionDelayScale);
  const fast = await runProfile('fast', actionDelayScale);
  const instant = await runProfile('instant', actionDelayScale);

  const profiles = [balanced, fast, instant] as const;
  const fastSpeedupVsBalanced = round2(balanced.totalMs / Math.max(0.01, fast.totalMs));
  const instantSpeedupVsBalanced = round2(balanced.totalMs / Math.max(0.01, instant.totalMs));
  const overallAccuracyPct = round2(
    profiles.reduce((sum, p) => sum + p.accuracyPct, 0) / profiles.length,
  );

  const assertions = [
    {
      label: 'All 3 MouseSpeed profiles achieve 100% (5/5) step accuracy',
      passed: profiles.every((p) => p.accuracyPct === 100 && p.actionsExecuted === 5),
      actual: `${overallAccuracyPct}% (${profiles.map((p) => `${p.speed}:${p.actionsExecuted}/5`).join(', ')})`,
      expected: '100% (5/5 on all profiles)',
    },
    {
      label: 'Fast profile is faster than Balanced profile',
      passed: fast.totalMs < balanced.totalMs,
      actual: `fast=${fast.totalMs}ms vs balanced=${balanced.totalMs}ms (${fastSpeedupVsBalanced}x)`,
      expected: 'fastMs < balancedMs',
    },
    {
      label: 'Instant profile is faster than Fast profile and completes under 150ms',
      passed: instant.totalMs < fast.totalMs && instant.totalMs < 150,
      actual: `instant=${instant.totalMs}ms (${instantSpeedupVsBalanced}x vs balanced)`,
      expected: 'instantMs < fastMs && instantMs < 150ms',
    },
    {
      label: 'Click ripples and cursor glide events emitted across orchestration pipeline',
      passed: profiles.every((p) => p.cursorEventsEmitted >= 4 && p.clickRipplesEmitted >= 2),
      actual: `balanced(cursors=${balanced.cursorEventsEmitted}, ripples=${balanced.clickRipplesEmitted})`,
      expected: 'cursors >= 4 && ripples >= 2',
    },
  ];

  const passed = assertions.every((a) => a.passed);
  const durationMs = round2(performance.now() - t0);

  return {
    id: 'task-01-act-pipeline',
    number: 1,
    name: 'High-Speed Act Mode Multi-Step Pipeline',
    category: 'speed',
    packagesTested: ['@libredive/core', '@libredive/driver', '@libredive/shared'],
    passed,
    durationMs,
    headlineMetric: `Balanced ${balanced.totalMs}ms → Fast ${fast.totalMs}ms (${fastSpeedupVsBalanced}×) → Instant ${instant.totalMs}ms (${instantSpeedupVsBalanced}×), ${overallAccuracyPct}% acc`,
    summary: `Executed 5-step Photo Studio click+drag+type sequence through SkydiveOrchestrator + SimulatedDesktopDriver across Balanced, Fast, and Instant MouseSpeed profiles with ${overallAccuracyPct}% accuracy.`,
    metrics: {
      profiles,
      balancedMs: balanced.totalMs,
      fastMs: fast.totalMs,
      instantMs: instant.totalMs,
      fastSpeedupVsBalanced,
      instantSpeedupVsBalanced,
      overallAccuracyPct,
    },
    assertions,
  };
}
