import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OverlayState } from '@libredive/shared';
import { DesktopShell } from './desktop/DesktopShell.js';
import { useDesktopStore } from './desktop/desktopStore.js';
import { targetRegistry } from './desktop/targetRegistry.js';
import {
  SandboxAgentController,
  matchesShortcutEvent,
  type DesktopMutator,
  type DirectProviderEndpoint,
  type ProviderDiscoverySnapshot,
} from './engine/SandboxAgentController.js';
import { VoiceAudioEngine } from './engine/VoiceAudioEngine.js';
import {
  WorkspaceToolsClient,
  type WorkspaceExtrasSnapshot,
} from './engine/WorkspaceToolsClient.js';
import { OverlayBridge } from './overlay/OverlayBridge.js';
import {
  GUIDED_TOUR_STEPS,
  GuidedTourBar,
  stepTourIndex,
} from './studio/GuidedTourBar.js';
import { StudioInspector } from './studio/StudioInspector.js';
import {
  STUDIO_SCENE_MAP,
  parseStudioQueryParams,
  type SettingsTabId,
  type StudioSceneId,
} from './studio/scenes.js';

function readInitialDaemonAuthToken(): string {
  if (typeof window !== 'undefined') {
    const fromQuery = new URLSearchParams(window.location.search).get('token')?.trim();
    if (fromQuery) return fromQuery;
  }
  const envToken = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  ).env?.VITE_LIBREDIVE_TOKEN?.trim();
  return envToken ?? '';
}

export function App() {
  const wallpaper = useDesktopStore((s) => s.wallpaper);
  const setWallpaper = useDesktopStore((s) => s.setWallpaper);
  const focusApp = useDesktopStore((s) => s.focusApp);

  const initialQuery = useMemo(
    () =>
      parseStudioQueryParams(typeof window !== 'undefined' ? window.location.search : ''),
    [],
  );
  const initialDaemonAuthToken = useMemo(() => readInitialDaemonAuthToken(), []);

  const [studioOpen, setStudioOpen] = useState(initialQuery.studioOpen);
  const [activeSceneId, setActiveSceneId] = useState<StudioSceneId | null>(initialQuery.sceneId);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('general');
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [timelineDrawerOpen, setTimelineDrawerOpen] = useState(false);
  const [cheatsheetOpen, setCheatsheetOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStepIndex, setTourStepIndex] = useState(0);
  const [tourShowingAlt, setTourShowingAlt] = useState(false);
  const [tourAutoPlay, setTourAutoPlay] = useState(false);
  const [defaultCalloutColor, setDefaultCalloutColor] = useState<string | null>(null);
  const [wakePhrase, setWakePhrase] = useState('hey skydive');
  const [echoGateEnabled, setEchoGateEnabled] = useState(true);
  const [noiseFloorDb, setNoiseFloorDb] = useState<number>(-48);
  const [isCalibratingNoise, setIsCalibratingNoise] = useState(false);
  const [sfxEnabled, setSfxEnabled] = useState(true);
  const [sceneShowCloudBud, setSceneShowCloudBud] = useState(false);
  const [sceneHangingStatus, setSceneHangingStatus] = useState<string | null>(null);

  const desktopMutator = useMemo<DesktopMutator>(
    () => ({
      getActiveApp: () => useDesktopStore.getState().activeApp,
      getWallpaper: () => useDesktopStore.getState().wallpaper,
      setWallpaper: (mode) => useDesktopStore.getState().setWallpaper(mode),
      focusApp: (app) => useDesktopStore.getState().focusApp(app),
      patchPhoto: (patch) => useDesktopStore.getState().patchPhoto(patch),
      resetPhoto: () => useDesktopStore.getState().resetPhoto(),
      patchTimeline: (patch) => useDesktopStore.getState().patchTimeline(patch),
      cutTimelineAtPlayhead: () => useDesktopStore.getState().cutTimelineAtPlayhead(),
      patchMail: (patch) => useDesktopStore.getState().patchMail(patch),
      markMailDispatched: () => useDesktopStore.getState().markMailDispatched(),
      patchVault: (patch) => useDesktopStore.getState().patchVault(patch),
      updateBudgetCell: (rowId, field, value) =>
        useDesktopStore.getState().updateBudgetCell(rowId, field as never, value),
      getTargetCenter: (key, fallback) => targetRegistry.getCenter(key, fallback),
      getTargetRect: (key) => targetRegistry.getRect(key),
      getSliderPoint: (key, ratio01, fallback) => targetRegistry.getSliderPoint(key, ratio01, fallback),
      collectAccessibilityTree: () => targetRegistry.collectAccessibilityTree(),
    }),
    [],
  );

  const controllerRef = useRef<SandboxAgentController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new SandboxAgentController(desktopMutator);
    if (initialDaemonAuthToken) {
      controllerRef.current.setDaemonAuthToken(initialDaemonAuthToken);
    }
  }
  const controller = controllerRef.current;

  const voiceEngineRef = useRef<VoiceAudioEngine | null>(null);
  if (!voiceEngineRef.current) {
    voiceEngineRef.current = new VoiceAudioEngine({ sfxEnabled: true });
  }
  const voiceEngine = voiceEngineRef.current;

  const workspaceClientRef = useRef<WorkspaceToolsClient | null>(null);
  if (!workspaceClientRef.current) {
    workspaceClientRef.current = new WorkspaceToolsClient();
    if (initialDaemonAuthToken) {
      workspaceClientRef.current.setAuthToken(initialDaemonAuthToken);
    }
  }
  const workspaceClient = workspaceClientRef.current;

  const [overlayState, setOverlayState] = useState<OverlayState>(() => controller.getState());
  const [discovery, setDiscovery] = useState<ProviderDiscoverySnapshot>(() =>
    controller.getDiscoverySnapshot(),
  );
  const [workspaceExtras, setWorkspaceExtras] = useState<WorkspaceExtrasSnapshot>(() =>
    workspaceClient.getSnapshot(),
  );

  // Wire @libredive/audio playback + chimes + Action Timeline step recording into controller
  useEffect(() => {
    controller.onAudioOutput = (pcm16Base64, sampleRateHz) => {
      voiceEngine.playPcmBase64(pcm16Base64, sampleRateHz);
    };
    controller.onSfx = (id) => {
      voiceEngine.playSfx(id);
    };
    controller.onStepRecorded = (label, status) => {
      const metrics = controller.getState().metrics;
      workspaceClient.recordLocalStep({
        actionLabel: label,
        status,
        providerLabel: metrics.providerLabel,
        modelId: metrics.modelId,
        latency: {
          vadMs: 12,
          prefillMs: 32,
          modelMs: metrics.lastLatencyMs ?? 110,
          groundMs: 14,
          actMs: 10,
        },
        costUsd: metrics.estimatedCostUsd,
        safetyVerdict: status === 'blocked' ? 'blocked' : status === 'guided' ? 'guide' : 'allowed',
        undoable: status === 'executed',
      });
    };

    const unsub = controller.subscribe(setOverlayState);
    const unsubDiscovery = controller.subscribeDiscovery(setDiscovery);
    const unsubWorkspace = workspaceClient.subscribe(setWorkspaceExtras);
    return () => {
      unsub();
      unsubDiscovery();
      unsubWorkspace();
      voiceEngine.dispose();
      controller.dispose();
    };
  }, [controller, voiceEngine, workspaceClient]);

  // Sync Routines, Timeline & MCP Tools from live daemon whenever connected
  useEffect(() => {
    if (overlayState.daemonConnected) {
      void workspaceClient.syncFromDaemon(controller.getDaemonHttpBaseUrl());
    }
  }, [overlayState.daemonConnected, controller, workspaceClient]);

  const applyScene = useCallback(
    (sceneId: StudioSceneId, updateUrl = true) => {
      const scene = STUDIO_SCENE_MAP.get(sceneId);
      if (!scene) return;
      setActiveSceneId(sceneId);
      setWallpaper(scene.wallpaper);
      focusApp(scene.activeApp);
      setSettingsTab(scene.settingsTab ?? 'general');
      setOnboardingOpen(Boolean(scene.onboardingOpen));
      setTimelineDrawerOpen(Boolean(scene.timelineDrawerOpen));
      setCheatsheetOpen(false);
      setDefaultCalloutColor(null);
      setSceneShowCloudBud(Boolean(scene.showCloudBud));
      setSceneHangingStatus(scene.hangingStatus ?? null);

      scene.applyDesktopState?.({
        patchPhoto: (p) => useDesktopStore.getState().patchPhoto(p),
        patchTimeline: (p) => useDesktopStore.getState().patchTimeline(p),
        patchMail: (p) => useDesktopStore.getState().patchMail(p),
        patchVault: (p) => useDesktopStore.getState().patchVault(p),
      });

      controller.setStateSnapshot(scene.buildOverlayState());

      if (updateUrl && typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.set('scene', sceneId);
        window.history.replaceState({}, '', url.toString());
      }

      if (sceneId === 'ps_idle_light' && typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          const input = document.querySelector<HTMLInputElement>('.skydive-bar-input');
          input?.focus({ preventScroll: true });
        });
      }
    },
    [controller, focusApp, setWallpaper],
  );

  // Apply initial `?scene=<id>` query parameter immediately on mount
  useEffect(() => {
    if (initialQuery.sceneId) {
      applyScene(initialQuery.sceneId, false);
    }
  }, [initialQuery.sceneId, applyScene]);

  // Keep WakePhraseDetector gate aligned with Settings -> Voice Activation mode
  useEffect(() => {
    voiceEngine.setWakeWordRequired(overlayState.settings.voiceActivationMode === 'vad-wake-word');
  }, [overlayState.settings.voiceActivationMode, voiceEngine]);

  // Manage real-time 16 kHz PCM16 mic streamer, 4-bar FFT EQ, zero-silent-burn VAD, Echo Gate & <5ms barge-in
  useEffect(() => {
    if (overlayState.voiceConnected && !activeSceneId) {
      void voiceEngine.start({
        onLevels: (levels) => controller.setVoiceLevels(levels),
        onAudioChunk: (chunk) => {
          controller.sendAudioChunk(chunk.pcm16Base64, chunk.sampleRateHz);
        },
        onBargeIn: () => {
          voiceEngine.stopPlaybackImmediately();
        },
        onNoiseFloorUpdated: (db) => {
          setNoiseFloorDb(db);
        },
        onTranscript: (text, isFinal) => {
          controller.setInputText(text);
          if (isFinal) {
            void controller.submitPrompt(text, 'voice');
          }
        },
      });
      return () => voiceEngine.stop();
    }
    voiceEngine.stop();
    return undefined;
  }, [overlayState.voiceConnected, activeSceneId, controller, voiceEngine]);

  const applyTourStep = useCallback(
    (index: number, useAlt = false) => {
      const clamped = stepTourIndex(index, 0, GUIDED_TOUR_STEPS.length);
      const step = GUIDED_TOUR_STEPS[clamped]!;
      const targetScene = useAlt && step.altSceneId ? step.altSceneId : step.sceneId;
      setTourStepIndex(clamped);
      setTourShowingAlt(Boolean(useAlt && step.altSceneId));
      applyScene(targetScene, false);
    },
    [applyScene],
  );

  const startGuidedTour = useCallback(() => {
    if (initialQuery.cleanMode) return;
    setStudioOpen(false);
    setTourOpen(true);
    setTourAutoPlay(false);
    applyTourStep(0, false);
  }, [initialQuery.cleanMode, applyTourStep]);

  const exitGuidedTour = useCallback(() => {
    setTourOpen(false);
    setTourAutoPlay(false);
    setTourShowingAlt(false);
    const current = controller.getState();
    if (current.settingsOpen || current.pendingConfirm) {
      controller.setStateSnapshot({
        ...current,
        settingsOpen: false,
        pendingConfirm: null,
        hudState: current.voiceConnected ? 'compact-listening' : 'expanded-idle',
      });
    }
  }, [controller]);

  // Auto-Play interval for Guided Tour (advances every 3.8s and stops cleanly on exit/last step)
  useEffect(() => {
    if (!tourOpen || !tourAutoPlay || initialQuery.cleanMode) return undefined;
    const timer = window.setInterval(() => {
      setTourStepIndex((prev) => {
        const next = stepTourIndex(prev, 1, GUIDED_TOUR_STEPS.length, true);
        const step = GUIDED_TOUR_STEPS[next]!;
        setTourShowingAlt(false);
        applyScene(step.sceneId, false);
        return next;
      });
    }, 3800);
    return () => window.clearInterval(timer);
  }, [tourOpen, tourAutoPlay, initialQuery.cleanMode, applyScene]);

  // Global keyboard shortcuts: Esc×2 Emergency Stop (<5ms audio cut), ⌘D Voice toggle, ⌘/ Cheatsheet, dynamic Open Skydive shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const currentState = controller.getState();
      // Escape exits an active Guided Tour (and dismisses tour-opened modals) cleanly in capture phase
      if (e.key === 'Escape' && tourOpen) {
        e.preventDefault();
        e.stopPropagation();
        exitGuidedTour();
        return;
      }
      // Esc×2 Emergency Stop MUST always fire even if the focused pill <input> called e.preventDefault(),
      // except while Settings or Shortcut Cheatsheet is open (where Escape closes them cleanly).
      if (e.key === 'Escape' && !currentState.settingsOpen && !cheatsheetOpen) {
        if (controller.handleEscapeKey(Date.now())) {
          voiceEngine.stopPlaybackImmediately();
        }
        return;
      }
      // Never hijack non-Escape keys already consumed by interactive hotkey recorder or modal inputs
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault();
        setCheatsheetOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        controller.setSettingsOpen(!currentState.settingsOpen);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setActiveSceneId(null);
        setSceneShowCloudBud(false);
        controller.toggleVoiceMode();
        return;
      }
      if (currentState.settingsOpen || cheatsheetOpen) return;
      const openShortcut = currentState.settings.openShortcut || 'Control+Space';
      if (matchesShortcutEvent(openShortcut, e)) {
        e.preventDefault();
        controller.summonOrToggleHud();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.isTrusted) {
        if (controller.handlePhysicalMouseMove({ x: e.clientX, y: e.clientY })) {
          voiceEngine.stopPlaybackImmediately();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointermove', onPointerMove);
    };
  }, [controller, voiceEngine, cheatsheetOpen, tourOpen, exitGuidedTour]);

  const resolvedTheme: 'light' | 'dark' =
    overlayState.settings.theme === 'dark'
      ? 'dark'
      : overlayState.settings.theme === 'light'
        ? 'light'
        : wallpaper;

  const handleSubmit = useCallback(
    (text: string) => {
      setActiveSceneId(null);
      setSceneShowCloudBud(false);
      setSceneHangingStatus(null);
      void controller.submitPrompt(text, 'text');
    },
    [controller],
  );

  // Clear lingering non-scene status reply bubbles and sync simulated active app profile
  const activeApp = useDesktopStore((s) => s.activeApp);
  useEffect(() => {
    workspaceClient.syncSimulatedActiveApp(activeApp);
    if (!activeSceneId) {
      controller.clearReplyText();
    }
  }, [activeApp, activeSceneId, controller, workspaceClient]);

  const daemonHttpUrl = overlayState.daemonConnected ? controller.getDaemonHttpBaseUrl() : null;

  return (
    <div className="relative w-full h-full overflow-hidden">
      <DesktopShell
        daemonConnected={overlayState.daemonConnected}
        providerLabel={overlayState.metrics.providerLabel}
        onSummonSkydive={() => controller.summonOrToggleHud()}
        onOpenSettings={() => {
          setSettingsTab('general');
          controller.setSettingsOpen(true);
        }}
        onTriggerSafetyAction={(kind) => {
          setActiveSceneId(null);
          controller.triggerMailSafetyDemo(kind);
        }}
      />

      <OverlayBridge
        state={overlayState}
        resolvedTheme={resolvedTheme}
        showCloudBud={sceneShowCloudBud}
        hangingStatus={sceneHangingStatus}
        settingsTab={settingsTab}
        onboardingOpen={onboardingOpen}
        timelineDrawerOpen={timelineDrawerOpen}
        cheatsheetOpen={cheatsheetOpen}
        defaultCalloutColor={defaultCalloutColor}
        wakePhrase={wakePhrase}
        echoGateEnabled={echoGateEnabled}
        noiseFloorDb={noiseFloorDb}
        isCalibratingNoise={isCalibratingNoise}
        providerStatuses={discovery.statuses}
        discoveredModels={discovery.models}
        isDiscovering={discovery.isDiscovering}
        workspaceExtras={workspaceExtras}
        onSettingsTabChange={setSettingsTab}
        onChangeCalloutColor={setDefaultCalloutColor}
        onChangeWakePhrase={(phrase) => {
          setWakePhrase(phrase);
          voiceEngine.setWakePhrase(phrase);
        }}
        onToggleEchoGate={(enabled) => {
          setEchoGateEnabled(enabled);
          voiceEngine.setEchoGateEnabled(enabled);
        }}
        onCalibrateNoiseFloor={() => {
          setIsCalibratingNoise(true);
          void voiceEngine.calibrateNoiseFloor(400).then((st) => {
            if (Number.isFinite(st.ambientFloorDbfs)) {
              setNoiseFloorDb(Math.round(st.ambientFloorDbfs));
            }
            setIsCalibratingNoise(false);
          });
        }}
        onCloseCheatsheet={() => setCheatsheetOpen(false)}
        onCloseOnboarding={() => setOnboardingOpen(false)}
        onPickStarterPrompt={handleSubmit}
        onCloseTimelineDrawer={() => setTimelineDrawerOpen(false)}
        onRunRoutine={(id) => {
          setTimelineDrawerOpen(false);
          void workspaceClient.runRoutine(id, daemonHttpUrl, handleSubmit);
        }}
        onDeleteRoutine={(id) => workspaceClient.deleteRoutine(id)}
        onToggleRecordRoutine={() => workspaceClient.toggleRecordRoutine()}
        onInstallRoutineTemplate={(templateId) => {
          void workspaceClient.installRoutineTemplate(templateId, daemonHttpUrl);
        }}
        onCompileRoutine={(desc) => {
          void workspaceClient.compileRoutine(desc, daemonHttpUrl);
        }}
        onSaveCompiledRoutine={(preview) => {
          void workspaceClient.saveCompiledRoutine(preview, daemonHttpUrl);
        }}
        onDismissCompiledPreview={() => workspaceClient.dismissCompiledPreview()}
        onUndoLastStep={() => void workspaceClient.undoLastStep(daemonHttpUrl)}
        onExportSession={() => {
          void workspaceClient.exportSession(daemonHttpUrl);
        }}
        onInvokeTool={(toolName) => {
          void workspaceClient.invokeTool(toolName, daemonHttpUrl);
        }}
        onAddMcpServer={(input) => {
          void workspaceClient.addMcpServer(input, daemonHttpUrl);
        }}
        onRemoveMcpServer={(serverId) => {
          void workspaceClient.removeMcpServer(serverId, daemonHttpUrl);
        }}
        onToggleShellFastPath={(enabled) => workspaceClient.toggleShellFastPath(enabled)}
        onInputChange={(text) => {
          setActiveSceneId(null);
          controller.setInputText(text);
        }}
        onSubmit={handleSubmit}
        onToggleVoice={() => {
          setActiveSceneId(null);
          setSceneShowCloudBud(false);
          controller.toggleVoiceMode();
        }}
        onStop={() => {
          setActiveSceneId(null);
          setSceneShowCloudBud(false);
          setSceneHangingStatus(null);
          voiceEngine.stopPlaybackImmediately();
          controller.stopCurrentAction(true);
        }}
        onToggleCompact={() => {
          setActiveSceneId(null);
          controller.toggleCompactOrb();
        }}
        onDismissReply={() => controller.clearReplyText()}
        onAnchorChange={(anchor) => controller.setAnchor(anchor)}
        onControlModeChange={(mode) => controller.setControlMode(mode)}
        onResumeTakeover={() => controller.resumeFromTakeover()}
        onDismissAnnotation={(id) => controller.dismissAnnotation(id)}
        onToggleChecklistItem={(annId, itemId) => controller.toggleChecklistItem(annId, itemId)}
        onSafetyDecision={(decision) => void controller.resolveSafetyDecision(decision)}
        onAddToNeverList={(pattern, request) => controller.addToNeverList(pattern, request)}
        onOpenSettings={() => controller.setSettingsOpen(true)}
        onCloseSettings={() => controller.setSettingsOpen(false)}
        onUpdateSettings={(patch) => controller.updateSettings(patch)}
        onSelectPreset={(presetId) => controller.selectPreset(presetId)}
        onDiscoverProviders={() => controller.discoverProvidersWithSummary()}
        onApplyRecommendedPreset={(presetId) => void controller.applyRecommendedPreset(presetId)}
        onTestProvider={(providerId) => void controller.testProvider(providerId)}
        onResetMemory={() => {
          useDesktopStore.getState().resetAllApps();
          controller.clearAnnotations();
        }}
        onReportWhitelistRects={(rects) => controller.setTakeoverWhitelistRects(rects)}
      />

      <StudioInspector
        open={studioOpen}
        cleanMode={initialQuery.cleanMode}
        activeSceneId={activeSceneId}
        activePresetId={overlayState.settings.activePresetId}
        backendMode={controller.getBackendMode()}
        daemonConnected={overlayState.daemonConnected}
        initialDaemonAuthToken={initialDaemonAuthToken}
        sfxEnabled={sfxEnabled}
        discovery={discovery}
        onToggleOpen={() => setStudioOpen((v) => !v)}
        onToggleSfx={() => {
          const next = !sfxEnabled;
          setSfxEnabled(next);
          voiceEngine.setSfxEnabled(next);
        }}
        onStartTour={startGuidedTour}
        onOpenCheatsheet={() => {
          setStudioOpen(false);
          setCheatsheetOpen(true);
        }}
        onOpenOnboarding={() => {
          setStudioOpen(false);
          setOnboardingOpen(true);
        }}
        onOpenTimelineDrawer={() => {
          setStudioOpen(false);
          setTimelineDrawerOpen(true);
        }}
        onSelectScene={(id) => applyScene(id, true)}
        onRunQuickPrompt={(prompt) => {
          setStudioOpen(false);
          handleSubmit(prompt);
        }}
        onConnectDaemon={(url, authToken) => {
          controller.connectDaemon(url, authToken);
          workspaceClient.setAuthToken(controller.getDaemonAuthToken());
        }}
        onDisconnectDaemon={() => controller.disconnectDaemon()}
        onSelectPreset={(presetId) => controller.selectPreset(presetId)}
        onDiscoverProviders={() => void controller.discoverProviders()}
        onConfigureDirectProvider={(endpoint: DirectProviderEndpoint) =>
          controller.setBackendMode('direct-provider', endpoint)
        }
        onUseDemoBrain={() => controller.setBackendMode('demo-local')}
      />

      <GuidedTourBar
        open={tourOpen}
        cleanMode={initialQuery.cleanMode}
        stepIndex={tourStepIndex}
        showingAltScene={tourShowingAlt}
        autoPlay={tourAutoPlay}
        onSelectStep={(idx) => {
          setTourAutoPlay(false);
          applyTourStep(idx, false);
        }}
        onPrev={() => {
          setTourAutoPlay(false);
          applyTourStep(stepTourIndex(tourStepIndex, -1), false);
        }}
        onNext={() => {
          setTourAutoPlay(false);
          applyTourStep(stepTourIndex(tourStepIndex, 1), false);
        }}
        onToggleAltScene={() => {
          setTourAutoPlay(false);
          applyTourStep(tourStepIndex, !tourShowingAlt);
        }}
        onToggleAutoPlay={() => setTourAutoPlay((v) => !v)}
        onExit={exitGuidedTour}
      />
    </div>
  );
}
