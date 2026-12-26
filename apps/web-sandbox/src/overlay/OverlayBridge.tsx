import { useEffect } from 'react';
import {
  SafetyConfirmPopover,
  SkydiveA11yAnnouncer,
  SkydiveOnboardingWizard,
  SkydiveOverlay,
  SkydivePill,
  SkydiveSettingsPanel,
  SkydiveShortcutCheatsheet,
  SkydiveTimelineDrawer,
  UsageNoticeToast,
  type AddMcpServerInput,
  type CompiledRoutinePreview,
  type ProviderDiscoverySummary,
  type SettingsTabId as OverlaySettingsTabId,
} from '@libredive/overlay-ui';
import type {
  ControlMode,
  DiscoveredModel,
  HudAnchorPosition,
  OverlayState,
  ProviderHealthStatus,
  Rect,
  RouterPresetId,
  SafetyConfirmDecision,
  SafetyConfirmRequest,
  SkydiveSettings,
} from '@libredive/shared';
import type { WorkspaceExtrasSnapshot } from '../engine/WorkspaceToolsClient.js';
import type { SettingsTabId } from '../studio/scenes.js';

export interface OverlayBridgeProps {
  state: OverlayState;
  resolvedTheme: 'light' | 'dark';
  showCloudBud?: boolean;
  hangingStatus?: string | null;
  settingsTab: SettingsTabId;
  onboardingOpen: boolean;
  timelineDrawerOpen: boolean;
  cheatsheetOpen: boolean;
  defaultCalloutColor?: string | null;
  wakePhrase?: string;
  echoGateEnabled?: boolean;
  noiseFloorDb?: number;
  isCalibratingNoise?: boolean;
  providerStatuses: readonly ProviderHealthStatus[];
  discoveredModels: readonly DiscoveredModel[];
  isDiscovering: boolean;
  workspaceExtras: WorkspaceExtrasSnapshot;
  onSettingsTabChange: (tab: SettingsTabId) => void;
  onChangeCalloutColor?: (color: string | null) => void;
  onChangeWakePhrase?: (phrase: string) => void;
  onToggleEchoGate?: (enabled: boolean) => void;
  onCalibrateNoiseFloor?: () => void;
  onCloseCheatsheet: () => void;
  onCloseOnboarding: () => void;
  onPickStarterPrompt: (prompt: string) => void;
  onCloseTimelineDrawer: () => void;
  onRunRoutine: (id: string) => void;
  onDeleteRoutine: (id: string) => void;
  onToggleRecordRoutine: () => void;
  onInstallRoutineTemplate: (templateId: string) => void;
  onCompileRoutine: (description: string) => void;
  onSaveCompiledRoutine: (preview: CompiledRoutinePreview) => void;
  onDismissCompiledPreview: () => void;
  onUndoLastStep: () => void;
  onExportSession: () => void;
  onInvokeTool: (toolName: string) => void;
  onAddMcpServer: (server: AddMcpServerInput) => void;
  onRemoveMcpServer: (serverId: string) => void;
  onToggleShellFastPath: (enabled: boolean) => void;
  onInputChange: (text: string) => void;
  onSubmit: (text: string) => void;
  onToggleVoice: () => void;
  onStop: () => void;
  onToggleCompact: () => void;
  onDismissReply: () => void;
  onAnchorChange: (anchor: HudAnchorPosition) => void;
  onControlModeChange: (mode: ControlMode) => void;
  onResumeTakeover: () => void;
  onDismissAnnotation: (id: string) => void;
  onToggleChecklistItem: (annotationId: string, itemId: string) => void;
  onSafetyDecision: (decision: SafetyConfirmDecision) => void;
  onAddToNeverList: (pattern: string, request: SafetyConfirmRequest) => void;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
  onUpdateSettings: (patch: Partial<SkydiveSettings>) => void;
  onSelectPreset: (presetId: RouterPresetId) => void;
  onDiscoverProviders: () => Promise<ProviderDiscoverySummary | void> | void;
  onApplyRecommendedPreset: (presetId: string) => void;
  onTestProvider: (providerId: string) => void;
  onResetMemory: () => void;
  onReportWhitelistRects?: (rects: Rect[]) => void;
}

function toOverlayTab(tab: SettingsTabId): OverlaySettingsTabId {
  if (tab === 'privacy') return 'safety';
  if (tab === 'usage') return 'telemetry';
  return tab;
}

function fromOverlayTab(tab: OverlaySettingsTabId): SettingsTabId {
  if (tab === 'safety') return 'privacy';
  if (tab === 'telemetry') return 'usage';
  return tab;
}

const WHITELIST_SELECTOR = [
  '[data-testid="skydive-expanded-bar-wrap"]',
  '[data-testid="skydive-compact-hud"]',
  '[data-testid="skydive-takeover-pill"]',
  '[data-testid="skydive-safety-confirm-card"]',
  '[data-testid="skydive-timeline-drawer"]',
  '[data-testid="skydive-onboarding-wizard"]',
  'dialog[open]',
].join(', ');

/**
 * Directly wires @libredive/overlay-ui's pixel-exact OpenAI Skydive Liquid Glass components
 * (`SkydiveOverlay`, `SkydivePill`, `SafetyConfirmPopover`, `SkydiveSettingsPanel`,
 * `UsageNoticeToast`, `SkydiveA11yAnnouncer`, `SkydiveOnboardingWizard`, `SkydiveTimelineDrawer`)
 * into the Interactive Desktop Simulator, feeding live @libredive/providers & MCP Tools state
 * and reporting accurate HUD/Confirm/Drawer bounds for DeskDive #299 takeover whitelisting.
 */
export function OverlayBridge(props: OverlayBridgeProps) {
  useEffect(() => {
    const report = () => {
      const rects: Rect[] = [];
      const nodes = document.querySelectorAll<HTMLElement>(WHITELIST_SELECTOR);
      for (const el of nodes) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          rects.push({ x: r.left, y: r.top, width: r.width, height: r.height });
        }
      }
      props.onReportWhitelistRects?.(rects);
    };
    report();
    const rafId = window.requestAnimationFrame(report);
    window.addEventListener('resize', report);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', report);
    };
  }, [
    props.state.hudState,
    props.state.pendingConfirm,
    props.state.anchor,
    props.state.lastReplyText,
    props.onboardingOpen,
    props.timelineDrawerOpen,
    props.onReportWhitelistRects,
  ]);

  const mappedTab = toOverlayTab(props.settingsTab);
  const lastStep = props.workspaceExtras.timeline[0]?.actionLabel ?? null;

  return (
    <>
      {/* WCAG 2.2 AA Polite & Assertive Live Region Announcer (0 visual footprint) */}
      <SkydiveA11yAnnouncer
        hudState={props.state.hudState}
        controlMode={props.state.controlMode}
        liveTaskTitle={props.state.liveTaskTitle}
        lastReplyText={props.state.lastReplyText}
        lastActionSummary={lastStep}
        annotations={props.state.annotations}
        pendingConfirm={props.state.pendingConfirm}
        usageNotice={props.state.usageNotice}
      />

      <SkydiveOverlay
        cursor={props.state.cursor}
        ripples={props.state.ripples}
        annotations={props.state.annotations}
        mouseSpeed={props.state.settings.mouseSpeed}
        theme={props.resolvedTheme}
        showPerimeterAura={props.state.settings.showPerimeterAura}
        defaultCalloutColor={props.defaultCalloutColor}
        hudState={props.state.hudState}
        controlMode={props.state.controlMode}
        onDismissAnnotation={props.onDismissAnnotation}
        onToggleChecklistItem={props.onToggleChecklistItem}
      />

      <SkydivePill
        hudState={props.state.hudState}
        anchor={props.state.anchor}
        inputText={props.state.inputText}
        liveTaskTitle={props.state.liveTaskTitle}
        hangingStatus={props.hangingStatus ?? null}
        lastReplyText={props.state.lastReplyText}
        voiceConnected={props.state.voiceConnected}
        micMuted={props.state.micMuted}
        voiceLevels={props.state.voiceLevels}
        controlMode={props.state.controlMode}
        keepFocus={props.state.settings.keepFocus}
        theme={props.resolvedTheme}
        showCloudBud={props.showCloudBud}
        topOffsetPx={36}
        onInputChange={props.onInputChange}
        onSubmit={props.onSubmit}
        onToggleVoice={props.onToggleVoice}
        onStop={props.onStop}
        onExpand={props.onToggleCompact}
        onCollapse={props.onToggleCompact}
        onDismissReply={props.onDismissReply}
        onOpenSettings={props.onOpenSettings}
        onAnchorChange={props.onAnchorChange}
        onControlModeChange={props.onControlModeChange}
        onResumeTakeover={props.onResumeTakeover}
      />

      {props.state.usageNotice && (
        <UsageNoticeToast
          notice={props.state.usageNotice}
          theme={props.resolvedTheme}
          positioning="fixed"
          onStop={() => props.onStop()}
        />
      )}

      {props.state.pendingConfirm && (
        <SafetyConfirmPopover
          request={props.state.pendingConfirm}
          theme={props.resolvedTheme}
          modal={true}
          onDecision={props.onSafetyDecision}
          onAddToNeverList={props.onAddToNeverList}
        />
      )}

      {props.state.settingsOpen && (
        <SkydiveSettingsPanel
          open={props.state.settingsOpen}
          settings={props.state.settings}
          metrics={props.state.metrics}
          advisorSummary={props.workspaceExtras.advisorSummary}
          providerStatuses={props.providerStatuses}
          discoveredModels={props.discoveredModels}
          isDiscovering={props.isDiscovering}
          mcpServers={props.workspaceExtras.mcpServers}
          shellFastPathEnabled={props.workspaceExtras.shellFastPathEnabled}
          defaultCalloutColor={props.defaultCalloutColor}
          wakePhrase={props.wakePhrase}
          echoGateEnabled={props.echoGateEnabled}
          noiseFloorDb={props.noiseFloorDb}
          isCalibratingNoise={props.isCalibratingNoise}
          theme={props.resolvedTheme}
          initialTab={mappedTab}
          activeTab={mappedTab}
          onTabChange={(nextTab) => props.onSettingsTabChange(fromOverlayTab(nextTab))}
          onClose={props.onCloseSettings}
          onUpdateSettings={props.onUpdateSettings}
          onSelectPreset={props.onSelectPreset}
          onDiscoverProviders={props.onDiscoverProviders}
          onApplyRecommendedPreset={props.onApplyRecommendedPreset}
          onTestProvider={props.onTestProvider}
          onAddMcpServer={props.onAddMcpServer}
          onRemoveMcpServer={props.onRemoveMcpServer}
          onToggleShellFastPath={props.onToggleShellFastPath}
          onChangeCalloutColor={props.onChangeCalloutColor}
          onChangeWakePhrase={props.onChangeWakePhrase}
          onToggleEchoGate={props.onToggleEchoGate}
          onCalibrateNoiseFloor={props.onCalibrateNoiseFloor}
          onResetMemory={props.onResetMemory}
        />
      )}

      {props.cheatsheetOpen && (
        <SkydiveShortcutCheatsheet
          open={props.cheatsheetOpen}
          modal={true}
          openShortcut={props.state.settings.openShortcut}
          theme={props.resolvedTheme}
          onClose={props.onCloseCheatsheet}
        />
      )}

      {props.onboardingOpen && (
        <SkydiveOnboardingWizard
          open={props.onboardingOpen}
          modal={true}
          selectedPresetId={props.state.settings.activePresetId}
          providerStatuses={props.providerStatuses}
          blackoutZones={props.state.settings.blackoutZones}
          theme={props.resolvedTheme}
          onClose={props.onCloseOnboarding}
          onSelectPreset={props.onSelectPreset}
          onDiscoverProviders={props.onDiscoverProviders}
          onApplyRecommendedPreset={props.onApplyRecommendedPreset}
          onToggleBlackoutZone={(zoneId) => {
            const next = props.state.settings.blackoutZones.map((z) =>
              z.id === zoneId ? { ...z, enabled: !z.enabled } : z,
            );
            props.onUpdateSettings({ blackoutZones: next });
          }}
          onCheckPermissions={props.onDiscoverProviders}
          onPickStarterPrompt={(prompt) => {
            props.onCloseOnboarding();
            props.onPickStarterPrompt(prompt);
          }}
          onComplete={(presetId) => {
            props.onSelectPreset(presetId);
            props.onCloseOnboarding();
          }}
        />
      )}

      {props.timelineDrawerOpen && (
        <SkydiveTimelineDrawer
          open={props.timelineDrawerOpen}
          routines={props.workspaceExtras.routines}
          routineTemplates={props.workspaceExtras.routineTemplates}
          timeline={props.workspaceExtras.timeline}
          mcpServers={props.workspaceExtras.mcpServers}
          mcpTools={props.workspaceExtras.mcpTools}
          shellFastPathEnabled={props.workspaceExtras.shellFastPathEnabled}
          shellWorkspaceRoot={props.workspaceExtras.shellWorkspaceRoot}
          isRecordingRoutine={props.workspaceExtras.isRecordingRoutine}
          compiledRoutinePreview={props.workspaceExtras.compiledRoutinePreview}
          isCompilingRoutine={props.workspaceExtras.isCompilingRoutine}
          activeProfileName={props.workspaceExtras.activeProfileName}
          browserBridgeStatus={props.workspaceExtras.browserBridgeStatus}
          displays={props.workspaceExtras.displays}
          theme={props.resolvedTheme}
          positioning="fixed"
          onClose={props.onCloseTimelineDrawer}
          onRunRoutine={props.onRunRoutine}
          onDeleteRoutine={props.onDeleteRoutine}
          onToggleRecordRoutine={props.onToggleRecordRoutine}
          onInstallRoutineTemplate={props.onInstallRoutineTemplate}
          onCompileRoutine={props.onCompileRoutine}
          onSaveCompiledRoutine={props.onSaveCompiledRoutine}
          onDismissCompiledPreview={props.onDismissCompiledPreview}
          onUndoLastStep={props.onUndoLastStep}
          onExportSession={props.onExportSession}
          onInvokeTool={props.onInvokeTool}
        />
      )}
    </>
  );
}
