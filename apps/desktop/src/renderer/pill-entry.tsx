import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopActivePanel } from '../shared-types.js';
import {
  DesktopA11yAnnouncerView,
  DesktopOnboardingView,
  DesktopPillView,
  DesktopSettingsView,
  DesktopShortcutCheatsheetView,
  DesktopTimelineDrawerView,
  DesktopUsageNoticeView,
} from './overlay-ui-adapter.js';
import { useDesktopState } from './use-desktop-state.js';
import './styles.css';

const PillWindowApp: React.FC = () => {
  const {
    state,
    platformInfo,
    lastHotkey,
    lastActionSummary,
    providerStatuses,
    discoveredModels,
    discoverySummary,
    isDiscovering,
    mcpServers,
    mcpTools,
    routines,
    routineTemplates,
    timeline,
    shellFastPathEnabled,
    isRecordingRoutine,
    defaultCalloutColor,
    advisorSummary,
    echoGateEnabled,
    noiseFloorDb,
    isCalibratingNoise,
    bridge,
    audio,
    sendCommand,
    discoverProviders,
    applyRecommendedPreset,
    setDefaultCalloutColor,
    setEchoGateEnabled,
    calibrateNoiseFloor,
    refreshAdvisorSummary,
    refreshToolsAndMcp,
    addMcpServer,
    removeMcpServer,
    reconnectMcpServer,
    setShellFastPathEnabled,
    refreshTimelineAndRoutines,
    runRoutine,
    deleteRoutine,
    toggleRecordRoutine,
    installRoutineTemplate,
    undoLastStep,
    exportTimeline,
    invokeTool,
  } = useDesktopState({ enableAudio: true });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastEscTimeRef = useRef<number>(0);
  const [drawerPanel, setDrawerPanel] = useState<'none' | 'onboarding' | 'timeline' | 'shortcuts'>(
    'none',
  );

  // Open Setup Wizard / Timeline & Routines / Keyboard Shortcuts drawers cleanly from System Tray
  // without adding ANY extra clutter to the floating idle Skydive pill.
  useEffect(() => {
    if (!lastHotkey) return;
    if (lastHotkey.action === 'open-onboarding') {
      setDrawerPanel('onboarding');
      void discoverProviders();
    } else if (lastHotkey.action === 'open-timeline') {
      setDrawerPanel('timeline');
      void refreshTimelineAndRoutines();
      void refreshToolsAndMcp();
    } else if (lastHotkey.action === 'open-shortcuts') {
      setDrawerPanel((prev) => (prev === 'shortcuts' ? 'none' : 'shortcuts'));
    } else if (lastHotkey.action === 'open-settings') {
      setDrawerPanel('none');
      void refreshToolsAndMcp();
      void refreshAdvisorSummary();
    }
  }, [
    discoverProviders,
    lastHotkey,
    refreshAdvisorSummary,
    refreshTimelineAndRoutines,
    refreshToolsAndMcp,
  ]);

  // Refresh tools, MCP servers, and live savings advisor whenever Settings opens.
  useEffect(() => {
    if (state.settingsOpen) {
      setDrawerPanel('none');
      void refreshToolsAndMcp();
      void refreshAdvisorSummary();
    }
  }, [state.settingsOpen, refreshAdvisorSummary, refreshToolsAndMcp]);

  const closeOverlayPanel = useCallback(() => {
    setDrawerPanel('none');
    if (bridge) {
      void bridge.setActivePanel('pill');
    }
  }, [bridge]);

  // Double-Escape emergency stop (<5ms audio barge-in stop + daemon abort), Cmd/Ctrl+D voice toggle,
  // and Cmd/Ctrl+/ Keyboard Shortcut Cheatsheet toggle.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (drawerPanel === 'shortcuts') {
          event.preventDefault();
          closeOverlayPanel();
          return;
        }
        const now = Date.now();
        if (now - lastEscTimeRef.current <= 1000) {
          lastEscTimeRef.current = 0;
          audio.triggerEmergencyStop();
          sendCommand({ type: 'emergency_stop', reason: 'double-esc' });
        } else {
          lastEscTimeRef.current = now;
        }
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        sendCommand({ type: 'toggle_voice' });
      } else if ((event.metaKey || event.ctrlKey) && event.key === '/') {
        event.preventDefault();
        setDrawerPanel((prev) => {
          const next = prev === 'shortcuts' ? 'none' : 'shortcuts';
          if (bridge) {
            void bridge.setActivePanel(next === 'shortcuts' ? 'shortcuts' : 'pill');
          }
          return next;
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [audio, bridge, closeOverlayPanel, drawerPanel, sendCommand]);

  // Dynamically fit PillWindow bounds cleanly ONLY when in 'pill' mode (never fight Settings/drawer
  // preset bounds!) and debounce with an 8px epsilon to eliminate GUI jitter on voice/speech ticks.
  const isPillOnlyMode = !state.settingsOpen && drawerPanel === 'none';
  const lastObservedSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !bridge || !isPillOnlyMode || typeof ResizeObserver === 'undefined') {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.ceil(entry.contentRect.width + 48);
      const height = Math.ceil(entry.contentRect.height + 36);
      if (width < 180 || height < 56) return;
      const prev = lastObservedSizeRef.current;
      if (Math.abs(width - prev.width) < 8 && Math.abs(height - prev.height) < 8) {
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        lastObservedSizeRef.current = { width, height };
        void bridge.resizePill({ width, height, animate: false });
      }, 60);
    });

    observer.observe(el);
    return () => {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    };
  }, [bridge, isPillOnlyMode]);

  // Smooth pointer drag along top edge snapping to top-left / top-center / top-right.
  // Only engage native window dragging after moving >= 6px so normal clicks never wobble or steal focus.
  const handleDragStart = useCallback(
    (event: React.PointerEvent) => {
      if (!bridge || event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target && target.closest('input, textarea, button, select, a, [role="button"]')) {
        return;
      }

      const startX = event.screenX;
      const startY = event.screenY;
      let dragActive = false;

      const onPointerMove = (moveEvent: PointerEvent) => {
        if (!dragActive) {
          const dx = moveEvent.screenX - startX;
          const dy = moveEvent.screenY - startY;
          if (Math.hypot(dx, dy) < 6) {
            return;
          }
          dragActive = true;
          void bridge.dragPill({
            phase: 'start',
            screenX: startX,
            screenY: startY,
          });
        }
        void bridge.dragPill({
          phase: 'move',
          screenX: moveEvent.screenX,
          screenY: moveEvent.screenY,
        });
      };

      const onPointerUp = (upEvent: PointerEvent) => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        if (!dragActive) return;
        void bridge.dragPill({
          phase: 'end',
          screenX: upEvent.screenX,
          screenY: upEvent.screenY,
        });
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
    },
    [bridge],
  );

  const activePanel: DesktopActivePanel = state.settingsOpen
    ? 'settings'
    : drawerPanel === 'onboarding'
      ? 'onboarding'
      : drawerPanel === 'timeline'
        ? 'timeline'
        : drawerPanel === 'shortcuts'
          ? 'shortcuts'
          : 'pill';

  return (
    <div ref={containerRef} className="libredive-pill-shell">
      <DesktopA11yAnnouncerView state={state} lastActionSummary={lastActionSummary} />

      {activePanel === 'settings' && (
        <DesktopSettingsView
          open={true}
          state={state}
          providerStatuses={providerStatuses}
          discoveredModels={discoveredModels}
          discoverySummary={discoverySummary}
          isDiscovering={isDiscovering}
          mcpServers={mcpServers}
          shellFastPathEnabled={shellFastPathEnabled}
          defaultCalloutColor={defaultCalloutColor}
          advisorSummary={advisorSummary}
          echoGateEnabled={echoGateEnabled}
          noiseFloorDb={noiseFloorDb}
          isCalibratingNoise={isCalibratingNoise}
          onUpdateSettings={(patch) => sendCommand({ type: 'update_settings', patch })}
          onResetMemory={() => sendCommand({ type: 'reset_memory' })}
          onSelectPreset={(presetId) => sendCommand({ type: 'select_preset', presetId })}
          onDiscoverProviders={discoverProviders}
          onApplyRecommendedPreset={(presetId) => {
            void applyRecommendedPreset(presetId);
          }}
          onTestProvider={(providerId) => sendCommand({ type: 'test_provider', providerId })}
          onAddMcpServer={(input) => {
            void addMcpServer(input);
          }}
          onRemoveMcpServer={(serverId) => {
            void removeMcpServer(serverId);
          }}
          onReconnectMcpServer={(serverId) => {
            void reconnectMcpServer(serverId);
          }}
          onToggleShellFastPath={setShellFastPathEnabled}
          onChangeCalloutColor={setDefaultCalloutColor}
          onToggleEchoGate={setEchoGateEnabled}
          onCalibrateNoiseFloor={calibrateNoiseFloor}
          onTestAiCursor={() => {
            if (bridge) {
              void bridge.closeSettings();
            }
            sendCommand({ type: 'test_ai_cursor' });
          }}
          onTabChange={(tab) => {
            if (tab === 'tools') {
              void refreshToolsAndMcp();
            } else if (tab === 'telemetry') {
              void refreshAdvisorSummary();
            }
          }}
          onClose={() => {
            if (bridge) {
              void bridge.closeSettings();
            }
          }}
        />
      )}

      {activePanel === 'shortcuts' && (
        <DesktopShortcutCheatsheetView open={true} state={state} onClose={closeOverlayPanel} />
      )}

      {activePanel === 'onboarding' && (
        <DesktopOnboardingView
          open={true}
          state={state}
          providerStatuses={providerStatuses}
          discoverySummary={discoverySummary}
          permissions={platformInfo?.permissions}
          onSelectPreset={(presetId) => sendCommand({ type: 'select_preset', presetId })}
          onDiscoverProviders={discoverProviders}
          onApplyRecommendedPreset={(presetId) => {
            void applyRecommendedPreset(presetId);
          }}
          onToggleBlackoutZone={(zoneId) => {
            const nextZones = state.settings.blackoutZones.map((zone) =>
              zone.id === zoneId ? { ...zone, enabled: !zone.enabled } : zone,
            );
            sendCommand({ type: 'update_settings', patch: { blackoutZones: nextZones } });
          }}
          onCheckPermissions={() => {
            if (bridge) {
              void bridge.getPlatformInfo();
            }
          }}
          onPickStarterPrompt={(prompt) => {
            closeOverlayPanel();
            sendCommand({ type: 'submit_prompt', prompt, source: 'text' });
          }}
          onComplete={(presetId) => {
            sendCommand({ type: 'select_preset', presetId });
            closeOverlayPanel();
          }}
          onClose={closeOverlayPanel}
        />
      )}

      {activePanel === 'timeline' && (
        <DesktopTimelineDrawerView
          open={true}
          state={state}
          routines={routines}
          routineTemplates={routineTemplates}
          timeline={timeline}
          mcpServers={mcpServers}
          mcpTools={mcpTools}
          shellFastPathEnabled={shellFastPathEnabled}
          isRecordingRoutine={isRecordingRoutine}
          onRunRoutine={(id) => {
            void runRoutine(id);
          }}
          onDeleteRoutine={(id) => {
            void deleteRoutine(id);
          }}
          onToggleRecordRoutine={() => {
            void toggleRecordRoutine();
          }}
          onInstallRoutineTemplate={(templateId) => {
            void installRoutineTemplate(templateId);
          }}
          onUndoLastStep={() => {
            void undoLastStep();
          }}
          onExportTimeline={() => {
            void exportTimeline();
          }}
          onInvokeTool={(toolName) => {
            void invokeTool(toolName);
          }}
          onClose={closeOverlayPanel}
        />
      )}

      {activePanel === 'pill' && (
        <>
          <DesktopPillView
            state={state}
            onSubmitPrompt={(prompt) =>
              sendCommand({ type: 'submit_prompt', prompt, source: 'text' })
            }
            onToggleVoice={() => sendCommand({ type: 'toggle_voice' })}
            onStopAction={() => {
              audio.bargeInStop();
              // Clicking Stop while listening/idle disconnects live voice mode cleanly;
              // clicking Stop mid-action stops the action AND disconnects live mode if requested.
              const keepVoice =
                state.hudState === 'compact-acting' || state.hudState === 'expanded-acting';
              sendCommand({ type: 'stop_action', keepVoiceConnected: keepVoice });
            }}
            onOpenSettings={() => {
              if (bridge) {
                void bridge.openSettings();
              }
            }}
            onChangeMode={(mode) => sendCommand({ type: 'set_control_mode', mode })}
            onExpandFromCompact={() =>
              sendCommand({ type: 'set_hud_state', hudState: 'expanded-idle' })
            }
            onCollapseToCompact={() =>
              sendCommand({ type: 'set_hud_state', hudState: 'compact-listening' })
            }
            onDismissHud={() => {
              if (bridge) {
                void bridge.minimizeHud();
              } else {
                sendCommand({ type: 'set_hud_state', hudState: 'hidden' });
              }
            }}
            onAnchorChange={(anchor) => {
              if (bridge) {
                void bridge.movePillAnchor(anchor);
              } else {
                sendCommand({ type: 'set_hud_anchor', anchor });
              }
            }}
            onResumeTakeover={() => sendCommand({ type: 'resume_from_takeover' })}
            onDragStart={handleDragStart}
          />
          <DesktopUsageNoticeView
            notice={state.usageNotice}
            theme={state.settings.theme}
            onAction={(action) => sendCommand({ type: 'usage_continue', action })}
          />
        </>
      )}
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <PillWindowApp />
    </React.StrictMode>,
  );
}
