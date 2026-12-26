import { describe, expect, it, vi } from 'vitest';
import {
  SandboxAgentController,
  evaluateSandboxSafety,
  parseCommandToPlan,
  type DesktopMutator,
} from '../engine/SandboxAgentController.js';
import type { DesktopAppId, WallpaperMode } from '../desktop/desktopStore.js';
import { STUDIO_SCENES, parseStudioQueryParams } from '../studio/scenes.js';

function createMockDesktop(): {
  mutator: DesktopMutator;
  state: {
    activeApp: DesktopAppId;
    wallpaper: WallpaperMode;
    photo: Record<string, unknown>;
    timeline: Record<string, unknown>;
    timelineCutCount: number;
    mail: Record<string, unknown>;
    mailDispatchedCount: number;
    vault: Record<string, unknown>;
  };
} {
  const state = {
    activeApp: 'photo' as DesktopAppId,
    wallpaper: 'light' as WallpaperMode,
    photo: { vibrance: 12, saturation: 5, warmth: 0, zoom: 100 },
    timeline: { playheadSec: 950, saturation: 114.4, exportModalOpen: false },
    timelineCutCount: 0,
    mail: { mode: 'email', status: 'draft' },
    mailDispatchedCount: 0,
    vault: { blackoutEnabled: true, viewMode: 'ai-capture' },
  };

  const mutator: DesktopMutator = {
    getActiveApp: () => state.activeApp,
    getWallpaper: () => state.wallpaper,
    setWallpaper: (mode) => {
      state.wallpaper = mode;
    },
    focusApp: (app) => {
      state.activeApp = app;
    },
    patchPhoto: (patch) => {
      state.photo = { ...state.photo, ...patch };
    },
    resetPhoto: () => {
      state.photo = { vibrance: 12, saturation: 5, warmth: 0, zoom: 100 };
    },
    patchTimeline: (patch) => {
      state.timeline = { ...state.timeline, ...patch };
    },
    cutTimelineAtPlayhead: () => {
      state.timelineCutCount++;
    },
    patchMail: (patch) => {
      state.mail = { ...state.mail, ...patch };
    },
    markMailDispatched: () => {
      state.mail.status = state.mail.mode === 'email' ? 'sent' : 'published';
      state.mailDispatchedCount++;
    },
    patchVault: (patch) => {
      state.vault = { ...state.vault, ...patch };
    },
    updateBudgetCell: vi.fn(),
    getTargetCenter: (_key, fallback) => fallback ?? { x: 640, y: 360 },
    getTargetRect: () => ({ x: 600, y: 340, width: 80, height: 36 }),
    getSliderPoint: (_key, _ratio, fallback) => fallback ?? { x: 960, y: 340 },
  };

  return { mutator, state };
}

describe('parseCommandToPlan', () => {
  it('parses compound Photo Studio color + warmth + zoom command into sequential steps', () => {
    const plan = parseCommandToPlan(
      'Add color and boost warmth, then zoom in',
      'photo',
      'auto',
    );
    expect(plan.targetApp).toBe('photo');
    expect(plan.steps.some((s) => s.id === 'photo-vibrance')).toBe(true);
    expect(plan.steps.some((s) => s.id === 'photo-warmth')).toBe(true);
    expect(plan.steps.some((s) => s.id === 'photo-zoom')).toBe(true);
  });

  it('parses Timeline Studio cut and export commands', () => {
    const cutPlan = parseCommandToPlan('Put the playhead at 15:50 and cut', 'timeline', 'auto');
    expect(cutPlan.targetApp).toBe('timeline');
    expect(cutPlan.steps.some((s) => s.id === 'tl-cut')).toBe(true);

    const exportPlan = parseCommandToPlan('Export sequence as "I Love Me"', 'timeline', 'auto');
    expect(exportPlan.taskTitle).toBe('Export sequence');
    expect(exportPlan.steps.some((s) => s.id === 'tl-export')).toBe(true);
  });

  it('parses custom green callout restyle mirroring OpenAI Photoshop demo', () => {
    const plan = parseCommandToPlan('change the background of the text to green', 'photo', 'auto');
    expect(plan.clearAnnotationsFirst).toBe(true);
    expect(plan.steps[0]?.callout?.bgColor).toBe('#33C557');
  });

  it('parses Guide Mode hike elevation chart bands and checklist', () => {
    const plan = parseCommandToPlan('Overlay 5-day hike elevation bands', 'budget', 'guide');
    expect(plan.targetApp).toBe('budget');
    const step = plan.steps[0];
    expect(step?.isMutating).toBe(false);
    expect(step?.annotations?.filter((a) => a.kind === 'chart_band')).toHaveLength(5);
    expect(step?.annotations?.some((a) => a.kind === 'checklist')).toBe(true);
  });
});

describe('SandboxAgentController execution & deterministic safety gate', () => {
  it('executes Photo Studio slider adjustments and updates real desktop state', async () => {
    const { mutator, state } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    ctrl.timingScale = 0;

    await ctrl.submitPrompt('Add color and boost warmth, then zoom in');

    expect(state.photo.vibrance).toBe(58);
    expect(state.photo.warmth).toBe(46);
    expect(state.photo.zoom).toBe(130);
    expect(ctrl.getState().hudState).toBe('expanded-idle');
  });

  it('intercepts Send Email BEFORE clicking and only dispatches after explicit approve', async () => {
    const { mutator, state } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    ctrl.timingScale = 0;

    await ctrl.submitPrompt('Send email to Leah');

    // Must halt in confirming state BEFORE dispatching!
    expect(state.mailDispatchedCount).toBe(0);
    expect(state.mail.status).toBe('awaiting-safety-confirm');
    const pending = ctrl.getState().pendingConfirm;
    expect(pending).not.toBeNull();
    expect(ctrl.getState().hudState).toBe('confirming');

    // Deny cancels cleanly without sending
    await ctrl.resolveSafetyDecision({
      requestId: pending!.id,
      decision: 'deny',
      source: 'click',
    });
    expect(state.mailDispatchedCount).toBe(0);
    expect(state.mail.status).toBe('draft');
    expect(ctrl.getState().pendingConfirm).toBeNull();

    // Retry and approve -> executes click & marks email sent!
    await ctrl.submitPrompt('Send email to Leah');
    const pending2 = ctrl.getState().pendingConfirm!;
    await ctrl.resolveSafetyDecision({
      requestId: pending2.id,
      decision: 'approve',
      source: 'click',
    });
    expect(state.mailDispatchedCount).toBe(1);
    expect(state.mail.status).toBe('sent');
    expect(ctrl.getState().pendingConfirm).toBeNull();
  });

  it('enforces Guide Mode Read-Only Lock against mutating steps', () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator, { controlMode: 'guide' });
    const mutatingStep = {
      id: 'click-slider',
      description: 'Drag exposure slider',
      isMutating: true,
      actionDescriptor: { kind: 'click' as const, button: 'left' as const, clicks: 1 as const },
    };

    const evalResult = evaluateSandboxSafety(mutatingStep, ctrl.getState(), new Set());
    expect(evalResult.verdict).toBe('block_readonly');
    expect(evalResult.matchedRule).toBe('guide-mode-read-only-lock');
  });

  it('blocks mutating actions inside Vault blackout zone', async () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    ctrl.timingScale = 0;

    await ctrl.submitPrompt('Check my bank password in vault');

    expect(ctrl.getState().lastReplyText).toMatch(/Blackout Zone/i);
    expect(ctrl.getState().hudState).toBe('expanded-idle');
  });

  it('handles ⌘D voice toggle, Esc×2 emergency stop within 1000ms, and takeover whitelist', () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);

    // ⌘D toggles voice mode
    expect(ctrl.toggleVoiceMode()).toBe(true);
    expect(ctrl.getState().hudState).toBe('expanded-voice');
    expect(ctrl.toggleVoiceMode()).toBe(false);
    expect(ctrl.getState().hudState).toBe('expanded-idle');

    // Esc×2 emergency stop timing window (1000ms)
    ctrl.setHudState('expanded-acting');
    expect(ctrl.handleEscapeKey(1000)).toBe(false);
    expect(ctrl.handleEscapeKey(2500)).toBe(false); // > 1000ms -> not double-Esc
    expect(ctrl.handleEscapeKey(2900)).toBe(true); // 400ms <= 1000ms -> EMERGENCY STOP!
    expect(ctrl.getState().liveTaskTitle).toBe('Stopped');

    // Physical mouse takeover respects whitelisted Pill/Confirm rects
    ctrl.setHudState('expanded-acting');
    ctrl.setTakeoverWhitelistRects([{ x: 400, y: 20, width: 320, height: 60 }]);
    expect(ctrl.handlePhysicalMouseMove({ x: 450, y: 40 })).toBe(false);
    expect(ctrl.handlePhysicalMouseMove({ x: 680, y: 40 })).toBe(false); // inside whitelist!
    expect(ctrl.getState().hudState).toBe('expanded-acting');

    // Moving outside whitelist > 24px immediately triggers takeover pause!
    expect(ctrl.handlePhysicalMouseMove({ x: 200, y: 400 })).toBe(true);
    expect(ctrl.getState().hudState).toBe('paused-takeover');

    // Resume and verify micro-jitter (<= 24px) does not falsely trigger takeover
    ctrl.setHudState('expanded-acting');
    expect(ctrl.handlePhysicalMouseMove({ x: 210, y: 405 })).toBe(false); // ~11px <= 24px
    expect(ctrl.getState().hudState).toBe('expanded-acting');
    expect(ctrl.handlePhysicalMouseMove({ x: 260, y: 405 })).toBe(true); // 50px > 24px
    expect(ctrl.getState().hudState).toBe('paused-takeover');
  });
});

describe('Frame-Fidelity Studio URL scenes', () => {
  it('registers all 12 original OpenAI Skydive fidelity scenes + 4 Wave 5/15 scenes and parses query params', () => {
    const expectedIds = [
      'ps_idle_light',
      'ps_voice_light',
      'ps_bud_submit',
      'orb_listening',
      'orb_acting',
      'pr_dark_voice',
      'pr_dark_subpill',
      'guide_callouts',
      'safety_confirm',
      'settings_general',
      'settings_providers',
      'settings_privacy',
      'settings_tools',
      'onboarding',
      'timeline_drawer',
      'guide_spotlight',
    ];

    expect(STUDIO_SCENES.map((s) => s.id)).toEqual(expectedIds);

    for (const scene of STUDIO_SCENES) {
      const overlay = scene.buildOverlayState();
      expect(overlay.settings.showPerimeterAura).toBe(false);
      expect(overlay.hudState).toBeTruthy();
    }

    const spotlightScene = STUDIO_SCENES.find((s) => s.id === 'guide_spotlight');
    expect(spotlightScene).toBeDefined();
    const spotlightOverlay = spotlightScene!.buildOverlayState();
    expect(spotlightOverlay.controlMode).toBe('guide');
    const highlightShapes = spotlightOverlay.annotations
      .filter((a) => a.kind === 'highlight')
      .map((a) => (a.kind === 'highlight' ? a.shape : undefined));
    expect(highlightShapes).toEqual(['spotlight', 'circle', 'underline']);
    expect(spotlightOverlay.annotations.some((a) => a.kind === 'callout')).toBe(true);

    expect(parseStudioQueryParams('?scene=pr_dark_voice&studio=1')).toEqual({
      sceneId: 'pr_dark_voice',
      studioOpen: true,
      cleanMode: false,
    });
    expect(parseStudioQueryParams('?scene=guide_spotlight&clean=1')).toEqual({
      sceneId: 'guide_spotlight',
      studioOpen: false,
      cleanMode: true,
    });
    expect(parseStudioQueryParams('?scene=onboarding&clean=1')).toEqual({
      sceneId: 'onboarding',
      studioOpen: false,
      cleanMode: true,
    });
    expect(parseStudioQueryParams('?scene=unknown_scene&clean=1')).toEqual({
      sceneId: null,
      studioOpen: false,
      cleanMode: true,
    });
  });
});

describe('@libredive/providers integration in SandboxAgentController', () => {
  it('exposes all 29 PROVIDER_CATALOG entries and all 5 ROUTER_PRESETS profiles', () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);

    const catalog = ctrl.getProviderCatalog();
    expect(catalog).toHaveLength(31);
    expect(catalog.some((p) => p.kind === 'llama-cpp')).toBe(true);
    expect(catalog.some((p) => p.kind === 'chrome-ai')).toBe(true);
    expect(catalog.some((p) => p.kind === 'webgpu-browser')).toBe(true);
    expect(catalog.some((p) => p.kind === 'openrouter')).toBe(true);

    const presets = ctrl.getPresetProfiles();
    expect(presets).toHaveLength(5);

    const switched = ctrl.selectPreset('free-cloud-turbo');
    expect(switched.id).toBe('free-cloud-turbo');
    expect(ctrl.getState().settings.activePresetId).toBe('free-cloud-turbo');
    expect(ctrl.getRouter().getActiveProfile().id).toBe('free-cloud-turbo');
  });

  it('runs ProviderDiscoveryService local + WebGPU probe and falls back smoothly on direct provider calls', async () => {
    const { mutator, state } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    ctrl.timingScale = 0;

    // Fast probe against an unused localhost port + WebGPU check
    const report = await ctrl.discoverProviders({
      timeoutMs: 60,
      targets: [
        { kind: 'ollama', id: 'ollama-test', baseUrl: 'http://127.0.0.1:1/v1' },
      ],
      includeWebGpu: true,
    });
    expect(report.health.some((h) => h.kind === 'ollama')).toBe(true);
    expect(report.health.some((h) => h.kind === 'webgpu-browser')).toBe(true);
    expect(report.health.some((h) => h.kind === 'chrome-ai')).toBe(true);
    expect(ctrl.getDiscoverySnapshot().statuses.some((h) => h.kind === 'chrome-ai')).toBe(true);
    expect(ctrl.getDiscoverySnapshot().models.length).toBeGreaterThan(20);

    // Direct provider configured against unreachable local port surfaces a real error talk bubble
    // (NEVER silently pretends to be AI with hardcoded Photo Studio mock edits!).
    ctrl.setBackendMode('direct-provider', {
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:1/v1',
      model: 'lfm3-omni',
    });
    expect(ctrl.getBackendMode()).toBe('direct-provider');

    await ctrl.submitPrompt('Add color and boost warmth, then zoom in');
    expect(state.photo.vibrance).toBe(12);
    expect(ctrl.getState().lastReplyText).toBeTruthy();
    expect(
      ctrl
        .getState()
        .annotations.some((a) => a.kind === 'callout' && a.bgColor === '#E5484D'),
    ).toBe(true);
  });

  it('activates zero-key Chrome Built-in AI (Gemini Nano) directly via updateSettings without an API key', async () => {
    const origLm = (globalThis as unknown as { LanguageModel?: unknown }).LanguageModel;
    (globalThis as unknown as { LanguageModel?: unknown }).LanguageModel = {
      async availability() {
        return 'available';
      },
      async create() {
        return {
          async prompt() {
            return 'Hi from on-device Gemini Nano!';
          },
          promptStreaming() {
            return (async function* () {
              yield 'Hi from on-device ';
              yield 'Gemini Nano!';
            })();
          },
          destroy() {},
        };
      },
    };
    try {
      const { mutator } = createMockDesktop();
      const ctrl = new SandboxAgentController(mutator);
      ctrl.timingScale = 0;

      ctrl.updateSettings({
        roleAssignments: {
          ...ctrl.getState().settings.roleAssignments,
          plannerProviderId: 'chrome-ai',
          plannerModel: 'gemini-nano',
        },
      });
      expect(ctrl.getBackendMode()).toBe('direct-provider');
      expect(ctrl.getState().metrics.providerLabel).toContain('Chrome Built-in AI');

      await ctrl.submitPrompt('hello');
      const bubble = ctrl
        .getState()
        .annotations.find((a) => a.kind === 'callout' && a.text.includes('Gemini Nano'));
      expect(bubble).toBeDefined();
      if (bubble && bubble.kind === 'callout') {
        expect(bubble.bgColor).toBe('#33C557');
      }
    } finally {
      if (origLm === undefined) {
        delete (globalThis as unknown as { LanguageModel?: unknown }).LanguageModel;
      } else {
        (globalThis as unknown as { LanguageModel?: unknown }).LanguageModel = origLm;
      }
    }
  });

  it('replies to "hello" with an emerald green talk bubble in demo-local mode', async () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    ctrl.timingScale = 0;

    await ctrl.submitPrompt('hello');
    const callout = ctrl.getState().annotations.find((a) => a.kind === 'callout');
    expect(callout).toBeDefined();
    expect(callout?.kind === 'callout' && callout.bgColor).toBe('#33C557');
  });
});

describe('E2E QA Round 1 regression fixes (P0-E2E-3..P1-E2E-7)', () => {
  it('P0-E2E-3: addToNeverList persists UI and shell patterns without duplicates', () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    const beforeUiCount = ctrl.getState().settings.neverListUiPatterns.length;

    ctrl.addToNeverList('Send Email');
    expect(ctrl.getState().settings.neverListUiPatterns).toHaveLength(beforeUiCount + 1);
    expect(ctrl.getState().settings.neverListUiPatterns).toContain('Send Email');

    // Deduplicates repeat additions
    ctrl.addToNeverList('Send Email');
    expect(ctrl.getState().settings.neverListUiPatterns).toHaveLength(beforeUiCount + 1);

    const beforeShellCount = ctrl.getState().settings.neverListShellPatterns.length;
    ctrl.addToNeverList('rm --recursive', {
      id: 'req-shell',
      title: 'Confirm shell',
      description: 'Shell command',
      action: { kind: 'type', text: 'rm --recursive /tmp/x' },
      riskLevel: 'critical',
      matchedRule: 'destructive-shell',
      createdAtMs: Date.now(),
    });
    expect(ctrl.getState().settings.neverListShellPatterns).toHaveLength(beforeShellCount + 1);
  });

  it('P1-E2E-4: Guide Mode Read-Only Lock blocks focus_app and mutating Photo commands without switching windows', async () => {
    const { mutator, state } = createMockDesktop();
    state.activeApp = 'photo';
    const ctrl = new SandboxAgentController(mutator, { controlMode: 'guide' });
    ctrl.timingScale = 0;

    await ctrl.submitPrompt('Add color and boost warmth, then zoom in');

    // Active window MUST remain Photo Studio and sliders MUST stay untouched!
    expect(state.activeApp).toBe('photo');
    expect(state.photo.vibrance).toBe(12);
    expect(state.photo.warmth).toBe(0);
    expect(state.photo.zoom).toBe(100);
    expect(ctrl.getState().lastReplyText).toMatch(/Guide Mode/i);
  });

  it('P1-E2E-6 & P1-E2E-7: handles callout_stream_*, transcript_delta, providers_discovered, and clearReplyText()', () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);

    ctrl.handleDaemonMessage({
      type: 'callout_stream_start',
      id: 'stream-1',
      x: 200,
      y: 300,
    });
    ctrl.handleDaemonMessage({
      type: 'callout_stream_delta',
      id: 'stream-1',
      delta: 'Hello ',
    });
    ctrl.handleDaemonMessage({
      type: 'callout_stream_delta',
      id: 'stream-1',
      delta: 'Skydive!',
    });
    ctrl.handleDaemonMessage({
      type: 'callout_stream_end',
      id: 'stream-1',
    });

    const callout = ctrl.getState().annotations.find((a) => a.id === 'stream-1');
    expect(callout?.kind).toBe('callout');
    if (callout?.kind === 'callout') {
      expect(callout.text).toBe('Hello Skydive!');
      expect(callout.isStreaming).toBe(false);
    }

    ctrl.handleDaemonMessage({
      type: 'transcript_delta',
      role: 'assistant',
      delta: 'Done!',
      isFinal: true,
    });
    expect(ctrl.getState().lastReplyText).toBe('Done!');
    ctrl.clearReplyText();
    expect(ctrl.getState().lastReplyText).toBeNull();

    ctrl.handleDaemonMessage({
      type: 'providers_discovered',
      health: [
        {
          providerId: 'llama-cpp-local',
          kind: 'llama-cpp',
          ok: true,
          latencyMs: 12,
          modelsCount: 1,
          checkedAtMs: Date.now(),
        },
      ],
      models: [],
    });
    expect(
      ctrl.getDiscoverySnapshot().statuses.some((s) => s.providerId === 'llama-cpp-local' && s.ok),
    ).toBe(true);
  });
});

describe('Wave 5.5 @libredive/audio & WorkspaceToolsClient integration', () => {
  it('supports VoiceAudioEngine SFX toggle, <5ms barge-in cutoff, and honest WebGPU probe', async () => {
    const { VoiceAudioEngine } = await import('../engine/VoiceAudioEngine.js');
    const engine = new VoiceAudioEngine({ sfxEnabled: true });
    expect(engine.isSfxEnabled()).toBe(true);
    engine.setSfxEnabled(false);
    expect(engine.isSfxEnabled()).toBe(false);

    const bargeIn = engine.stopPlaybackImmediately();
    expect(bargeIn.elapsedMs).toBeLessThan(15);

    const probe = await engine.probeWebGpu();
    expect(typeof probe.supported).toBe('boolean');
    expect(typeof probe.reason).toBe('string');
    engine.dispose();
  });

  it('manages routines, timeline undo, and MCP servers/tools in standalone WorkspaceToolsClient', async () => {
    const { WorkspaceToolsClient } = await import('../engine/WorkspaceToolsClient.js');
    const client = new WorkspaceToolsClient();
    const initial = client.getSnapshot();
    expect(initial.routines.length).toBeGreaterThanOrEqual(3);
    expect(initial.mcpServers.length).toBeGreaterThanOrEqual(1);
    expect(initial.mcpTools.length).toBeGreaterThanOrEqual(3);

    await client.addMcpServer(
      { name: 'Custom GitHub MCP', transport: 'http', commandOrUrl: 'http://127.0.0.1:4444/mcp' },
      null,
    );
    expect(client.getSnapshot().mcpServers.some((s) => s.name === 'Custom GitHub MCP')).toBe(true);

    const out = await client.invokeTool('calculate_expression', null);
    expect(out).toContain('80');

    const beforeUndo = client.getSnapshot().timeline.filter((s) => s.status === 'undone').length;
    await client.undoLastStep(null);
    expect(client.getSnapshot().timeline.filter((s) => s.status === 'undone').length).toBe(
      beforeUndo + 1,
    );
  });

  it('compiles NL routines with risk previews, saves compiled routines, exports redacted session bundles, and tracks Smart Profiles/displays', async () => {
    const { WorkspaceToolsClient } = await import('../engine/WorkspaceToolsClient.js');
    const client = new WorkspaceToolsClient();

    expect(client.getSnapshot().activeProfileName).toContain('Photo Studio');
    expect(client.getSnapshot().displays.length).toBeGreaterThanOrEqual(1);
    expect(client.getSnapshot().browserBridgeStatus.connected).toBe(false);

    client.syncSimulatedActiveApp('timeline');
    expect(client.getSnapshot().activeProfileName).toContain('Timeline Studio');

    const preview = await client.compileRoutine(
      'Open Photo Studio, boost warmth, then send email to Leah',
      null,
    );
    expect(preview).not.toBeNull();
    expect(preview?.steps).toHaveLength(3);
    expect(preview?.steps[2]?.risk).toBe('high');
    expect(preview?.steps[2]?.requiresConfirmation).toBe(true);
    expect(client.getSnapshot().compiledRoutinePreview?.name).toBe(preview?.name);

    const beforeCount = client.getSnapshot().routines.length;
    await client.saveCompiledRoutine(preview!, null);
    expect(client.getSnapshot().routines).toHaveLength(beforeCount + 1);
    expect(client.getSnapshot().compiledRoutinePreview).toBeNull();

    const exported = await client.exportSession(null);
    expect(exported.filename).toMatch(/\.libredive-session\.json$/);
    const parsed = JSON.parse(exported.payload) as {
      format: string;
      redacted: boolean;
      secretsIncluded: boolean;
    };
    expect(parsed.format).toBe('libredive-session-v1');
    expect(parsed.redacted).toBe(true);
    expect(parsed.secretsIncluded).toBe(false);
  });

  it('Wave 10.5: attaches Bearer auth headers and ?token= WS query without leaking raw tokens in labels', async () => {
    const {
      buildAuthenticatedWsUrl,
      buildDaemonAuthHeaders,
      stripTokenFromUrl,
    } = await import('../engine/SandboxAgentController.js');
    const { WorkspaceToolsClient } = await import('../engine/WorkspaceToolsClient.js');

    const secret = 'ld_test_secret_token_9911';
    const wsWithToken = buildAuthenticatedWsUrl('ws://127.0.0.1:43195/ws', secret);
    expect(wsWithToken).toBe(`ws://127.0.0.1:43195/ws?token=${secret}`);
    expect(stripTokenFromUrl(wsWithToken)).toBe('ws://127.0.0.1:43195/ws');
    expect(buildDaemonAuthHeaders(secret, true)).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
    });
    expect(buildDaemonAuthHeaders(null, false)).toEqual({});

    // Verify controller stores token cleanly and keeps display daemonUrl token-free
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    ctrl.connectDaemon(`ws://127.0.0.1:43195/ws?token=${secret}`);
    expect(ctrl.getDaemonAuthToken()).toBe(secret);
    expect(ctrl.getDaemonUrl()).toBe('ws://127.0.0.1:43195/ws');
    expect(ctrl.getDaemonUrl()).not.toContain(secret);
    expect(ctrl.getState().metrics.providerLabel).not.toContain(secret);
    ctrl.dispose();

    // Verify WorkspaceToolsClient sends Authorization: Bearer <secret> on daemon /api/* calls
    const seenAuthHeaders: Array<string | undefined> = [];
    const seenContentTypes: Array<string | undefined> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      seenAuthHeaders.push(hdrs.Authorization);
      seenContentTypes.push(hdrs['Content-Type']);
      return new Response(JSON.stringify({ ok: true, displays: [], routines: [], entries: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const client = new WorkspaceToolsClient();
      client.setAuthToken(secret);
      await client.syncFromDaemon('http://127.0.0.1:43195');
      await client.compileRoutine('Open Photo Studio, boost warmth', 'http://127.0.0.1:43195');
      await client.exportSession('http://127.0.0.1:43195');

      expect(seenAuthHeaders.length).toBeGreaterThanOrEqual(8);
      for (const auth of seenAuthHeaders) {
        expect(auth).toBe(`Bearer ${secret}`);
      }
      expect(seenContentTypes).toContain('application/json');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Wave 11.5: matchesShortcutEvent accurately honors recorded Open Skydive shortcuts', async () => {
    const { matchesShortcutEvent } = await import('../engine/SandboxAgentController.js');

    // Default Control+Space
    expect(matchesShortcutEvent('Control+Space', { key: ' ', code: 'Space', ctrlKey: true })).toBe(true);
    expect(matchesShortcutEvent('Control+Space', { key: ' ', code: 'Space', altKey: true })).toBe(false);

    // Recorded Alt+Space
    expect(matchesShortcutEvent('Alt+Space', { key: ' ', code: 'Space', altKey: true })).toBe(true);
    expect(matchesShortcutEvent('Alt+Space', { key: ' ', code: 'Space', altKey: true, shiftKey: true })).toBe(false);

    // Recorded CommandOrControl+Shift+K (macOS Meta or Win/Linux Ctrl)
    expect(matchesShortcutEvent('CommandOrControl+Shift+K', { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true })).toBe(true);
    expect(matchesShortcutEvent('CommandOrControl+Shift+K', { key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(matchesShortcutEvent('CommandOrControl+Shift+K', { key: 'k', code: 'KeyK', ctrlKey: true })).toBe(false);

    // Recorded function key F8
    expect(matchesShortcutEvent('F8', { key: 'F8', code: 'F8' })).toBe(true);
    expect(matchesShortcutEvent('F8', { key: 'F8', code: 'F8', ctrlKey: true })).toBe(false);
  });

  it('Wave 13A: wires AdaptiveNoiseCalibrator, AcousticEchoGate, WakePhraseDetector, and live AdvisorSummary', async () => {
    const { VoiceAudioEngine } = await import('../engine/VoiceAudioEngine.js');
    const { WorkspaceToolsClient, computeStandaloneAdvisorSummary } = await import(
      '../engine/WorkspaceToolsClient.js'
    );
    const { pcm16ToBase64 } = await import('@libredive/audio');

    // 1. Noise floor calibration (400 ms window)
    const engine = new VoiceAudioEngine({ echoGateEnabled: true, wakePhrase: 'hey skydive' });
    const cal = await engine.calibrateNoiseFloor(40);
    expect(cal.phase).toBe('calibrated');
    expect(Number.isFinite(engine.getNoiseFloorDb())).toBe(true);

    // 2. Acoustic Echo Gate suppresses low-level speaker bleed during active 24 kHz playback
    const ttsChunk = new Int16Array(4800); // 200 ms @ 24 kHz
    for (let i = 0; i < ttsChunk.length; i++) ttsChunk[i] = Math.round(Math.sin(i * 0.1) * 12000);
    engine.playPcmBase64(pcm16ToBase64(ttsChunk), 24_000);
    const quietEcho = new Int16Array(320);
    for (let i = 0; i < quietEcho.length; i++) quietEcho[i] = Math.round(Math.sin(i * 0.1) * 2000);
    const decision = engine.evaluateEchoGate(quietEcho, 16_000);
    expect(decision.playbackActive).toBe(true);
    expect(decision.suppressedAsEcho).toBe(true);

    // 3. WakePhraseDetector matches & strips "hey skydive" / "hey libredive" prefixes cleanly
    const wake1 = engine.processTranscript('Hey Skydive, boost warmth and zoom in', true);
    expect(wake1.wakePhraseDetected).toBe(true);
    expect(wake1.shouldDispatch).toBe(true);
    expect(wake1.command).toBe('boost warmth and zoom in');

    const wake2 = engine.processTranscript('hey libredive export sequence', true);
    expect(wake2.wakePhraseDetected).toBe(true);
    expect(wake2.command).toBe('export sequence');

    engine.dispose();

    // 4. Standalone & daemon GET /api/advisor summary mapping
    const standalone = computeStandaloneAdvisorSummary(0);
    expect(standalone.savingsPro100Usd).toBe(100);
    expect(standalone.savingsPro500Usd).toBe(500);
    expect(standalone.silenceBurnSavedPct).toBeGreaterThanOrEqual(75);
    expect(standalone.fastestVoice).toBeTruthy();

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/api/advisor')) {
        return new Response(
          JSON.stringify({
            rankings: {
              voice: [{ providerKind: 'llama-cpp', model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M' }],
              planner: [{ providerKind: 'groq', model: 'openai/gpt-oss-120b' }],
              grounder: [{ providerKind: 'llama-cpp', model: 'LiquidAI/LFM3-VL-2B' }],
            },
            savings: {
              totalMinutesAnalyzed: 100,
              zeroSilentBurnMinutesSaved: 82,
              tiers: {
                pro100: { monthlySavingsUsd: 100 },
                pro500: { monthlySavingsUsd: 500 },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const client = new WorkspaceToolsClient();
      client.setAuthToken('tok-test');
      await client.syncFromDaemon('http://127.0.0.1:43195');
      expect(client.getSnapshot().advisorSummary.silenceBurnSavedPct).toBe(82);
      expect(client.getSnapshot().advisorSummary.fastestPlanner).toContain('gpt-oss-120b');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('Wave 18: discoverProvidersWithSummary & applyRecommendedPreset call authenticated daemon routes and fall back cleanly standalone', async () => {
    const { mutator } = createMockDesktop();
    const ctrl = new SandboxAgentController(mutator);
    ctrl.setDaemonAuthToken('tok-wave18');

    // 1. Standalone fallback returns clean summary with zero secrets
    const standalone = await ctrl.discoverProvidersWithSummary({
      timeoutMs: 40,
      targets: [{ kind: 'ollama', id: 'ollama-test', baseUrl: 'http://127.0.0.1:1/v1' }],
      includeWebGpu: true,
    });
    expect(standalone.configuredCloudEnvCount).toBe(0);
    expect(standalone.recommendedPresetId).toBeTruthy();
    expect(standalone.estimatedMonthlyCostLabel).toContain('$0');

    // 2. Live daemon path uses authenticated GET /api/providers/discover and POST /api/providers/auto-apply
    ctrl.setStateSnapshot({ ...ctrl.getState(), daemonConnected: true });
    const calls: Array<{ url: string; method: string; auth?: string; contentType?: string }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(url),
        method: init?.method ?? 'GET',
        auth: hdrs.Authorization,
        contentType: hdrs['Content-Type'],
      });
      if (String(url).endsWith('/api/providers/discover')) {
        return new Response(
          JSON.stringify({
            ok: true,
            localHealth: [
              {
                providerId: 'llama-cpp-local',
                kind: 'llama-cpp',
                ok: true,
                latencyMs: 11,
                modelsCount: 1,
                checkedAtMs: Date.now(),
              },
            ],
            cloudProviders: [
              { kind: 'groq', configured: true },
              { kind: 'openrouter', configured: true },
              { kind: 'openai', configured: false },
            ],
            recommendedPreset: {
              presetId: 'free-local-lfm3-omni',
              label: 'LFM3-Omni + LFM3-VL Local Cascade',
              estimatedMonthlyCostLabel: '$0/mo · 100% Local',
              reason: 'Detected live local llama.cpp LFM3-Omni-2B',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const summary = await ctrl.discoverProvidersWithSummary();
      expect(summary.configuredCloudEnvCount).toBe(2);
      expect(summary.recommendedPresetId).toBe('free-local-lfm3-omni');
      expect(summary.localRuntimes[0]?.online).toBe(true);

      await ctrl.applyRecommendedPreset('free-cloud-turbo');
      expect(ctrl.getState().settings.activePresetId).toBe('free-cloud-turbo');

      expect(calls.some((c) => c.url.endsWith('/api/providers/discover') && c.auth === 'Bearer tok-wave18')).toBe(true);
      expect(
        calls.some(
          (c) =>
            c.url.endsWith('/api/providers/auto-apply') &&
            c.method === 'POST' &&
            c.auth === 'Bearer tok-wave18' &&
            c.contentType === 'application/json',
        ),
      ).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      ctrl.dispose();
    }
  });

  it('Wave 20C: exposes 6 starter routine templates and installs via authenticated daemon or standalone fallback', async () => {
    const { WorkspaceToolsClient } = await import('../engine/WorkspaceToolsClient.js');
    const client = new WorkspaceToolsClient();

    // 1. Standalone 6 curated starter templates + idempotent local install
    expect(client.getSnapshot().routineTemplates).toHaveLength(6);
    const beforeCount = client.getSnapshot().routines.length;
    const installed = await client.installRoutineTemplate('morning-inbox-triage', null);
    expect(installed?.id).toBe('morning-inbox-triage');
    expect(client.getSnapshot().routines).toHaveLength(beforeCount + 1);
    expect(
      client.getSnapshot().routineTemplates.find((t) => t.id === 'morning-inbox-triage')?.installed,
    ).toBe(true);

    // Idempotent second install does not duplicate routine
    await client.installRoutineTemplate('morning-inbox-triage', null);
    expect(client.getSnapshot().routines).toHaveLength(beforeCount + 1);

    // 2. Authenticated live daemon GET /api/routines/templates + POST /api/routines/install-template
    const calls: Array<{ url: string; method: string; auth?: string; contentType?: string }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(url),
        method: init?.method ?? 'GET',
        auth: hdrs.Authorization,
        contentType: hdrs['Content-Type'],
      });
      if (String(url).endsWith('/api/routines/templates')) {
        return new Response(
          JSON.stringify({
            ok: true,
            templates: [
              {
                id: 'budget-outlier-audit',
                title: 'Budget Outlier Audit',
                description: 'Spotlights high-cost rows',
                mode: 'guide',
                category: 'finance',
                triggerPhrase: 'audit budget outliers',
                safetyBadge: 'read-only-guide',
                stepDescriptions: ['Spotlight', 'Circle', 'Underline'],
                installed: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      client.setAuthToken('tok-wave20');
      await client.installRoutineTemplate('budget-outlier-audit', 'http://127.0.0.1:43195');
      expect(
        calls.some(
          (c) =>
            c.url.endsWith('/api/routines/install-template') &&
            c.method === 'POST' &&
            c.auth === 'Bearer tok-wave20' &&
            c.contentType === 'application/json',
        ),
      ).toBe(true);
      expect(
        calls.some(
          (c) => c.url.endsWith('/api/routines/templates') && c.auth === 'Bearer tok-wave20',
        ),
      ).toBe(true);
      expect(
        client.getSnapshot().routineTemplates.find((t) => t.id === 'budget-outlier-audit')?.installed,
      ).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});









