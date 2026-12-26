import React, { useEffect, useState } from 'react';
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
  type AdvisorSummary,
  type McpServerSummary,
  type McpToolSummary,
  type ProviderDiscoverySummary,
  type RoutineSummaryItem,
  type RoutineTemplateItem,
  type SettingsTabId,
  type TimelineStepItem,
} from '@libredive/overlay-ui';
import type {
  ControlMode,
  DiscoveredModel,
  HudAnchorPosition,
  OverlayState,
  PermissionsReport,
  ProviderHealthStatus,
  RouterPresetId,
  SafetyConfirmDecision,
  SafetyConfirmRequest,
  SkydiveSettings,
  UsageNotice,
} from '@libredive/shared';

// ============================================================================
// 1. SkydiveOverlay Binding (Window 1: Full-screen Click-Through Visual Layer)
// ============================================================================

export interface DesktopOverlayAdapterProps {
  state: OverlayState;
  defaultCalloutColor?: string | null;
  onDismissAnnotation?: (annotationId: string) => void;
}

export const DesktopOverlayView: React.FC<DesktopOverlayAdapterProps> = ({
  state,
  defaultCalloutColor = null,
  onDismissAnnotation,
}) => (
  <SkydiveOverlay
    annotations={state.annotations}
    cursor={state.cursor}
    mouseSpeed={state.settings.mouseSpeed}
    ripples={state.ripples}
    theme={state.settings.theme}
    showPerimeterAura={state.settings.showPerimeterAura}
    hudState={state.hudState}
    controlMode={state.controlMode}
    defaultCalloutColor={defaultCalloutColor}
    positioning="fixed"
    onDismissAnnotation={onDismissAnnotation}
  />
);

// ============================================================================
// 2. SkydivePill Binding (Window 2: Top-Center Floating Liquid Glass Bar / Orb)
// ============================================================================

export interface DesktopPillAdapterProps {
  state: OverlayState;
  onSubmitPrompt: (prompt: string) => void;
  onToggleVoice: () => void;
  onStopAction: () => void;
  onOpenSettings: () => void;
  onChangeMode: (mode: ControlMode) => void;
  onExpandFromCompact: () => void;
  onCollapseToCompact: () => void;
  onDismissHud: () => void;
  onAnchorChange: (anchor: HudAnchorPosition) => void;
  onResumeTakeover: () => void;
  onDragStart: (e: React.PointerEvent) => void;
}

export const DesktopPillView: React.FC<DesktopPillAdapterProps> = ({
  state,
  onSubmitPrompt,
  onToggleVoice,
  onStopAction,
  onOpenSettings,
  onChangeMode,
  onExpandFromCompact,
  onCollapseToCompact,
  onDismissHud,
  onAnchorChange,
  onResumeTakeover,
  onDragStart,
}) => {
  const [draft, setDraft] = useState(state.inputText);

  useEffect(() => {
    setDraft(state.inputText);
  }, [state.inputText]);

  const hangingStatus =
    state.hudState === 'expanded-acting' || state.hudState === 'expanded-voice'
      ? state.liveTaskTitle
      : null;

  return (
    <div onPointerDown={onDragStart} style={{ display: 'flex', justifyContent: 'center' }}>
      <SkydivePill
        hudState={state.hudState}
        anchor={state.anchor}
        inputText={draft}
        liveTaskTitle={state.liveTaskTitle}
        hangingStatus={hangingStatus}
        lastReplyText={state.lastReplyText}
        voiceConnected={state.voiceConnected}
        micMuted={state.micMuted}
        voiceLevels={state.voiceLevels}
        controlMode={state.controlMode}
        keepFocus={state.settings.keepFocus}
        theme={state.settings.theme}
        positioning="relative"
        draggable={false}
        onInputChange={setDraft}
        onSubmit={(text) => {
          onSubmitPrompt(text);
          setDraft('');
        }}
        onToggleVoice={onToggleVoice}
        onStop={onStopAction}
        onExpand={onExpandFromCompact}
        onCollapse={onCollapseToCompact}
        onDismiss={onDismissHud}
        onOpenSettings={onOpenSettings}
        onAnchorChange={onAnchorChange}
        onControlModeChange={onChangeMode}
        onResumeTakeover={onResumeTakeover}
      />
    </div>
  );
};

// ============================================================================
// 3. SkydiveSettingsPanel Binding (5 Tabs incl. Tools & MCP)
// ============================================================================

export interface DesktopSettingsAdapterProps {
  open: boolean;
  state: OverlayState;
  providerStatuses: readonly ProviderHealthStatus[];
  discoveredModels: readonly DiscoveredModel[];
  discoverySummary?: ProviderDiscoverySummary;
  isDiscovering: boolean;
  mcpServers: readonly McpServerSummary[];
  shellFastPathEnabled: boolean;
  defaultCalloutColor: string | null;
  advisorSummary?: AdvisorSummary;
  echoGateEnabled: boolean;
  noiseFloorDb?: number;
  isCalibratingNoise: boolean;
  onUpdateSettings: (patch: Partial<SkydiveSettings>) => void;
  onResetMemory: () => void;
  onSelectPreset: (presetId: RouterPresetId) => void;
  onDiscoverProviders: () => void | Promise<ProviderDiscoverySummary | void>;
  onApplyRecommendedPreset?: (presetId: string) => void;
  onTestProvider: (providerId: string) => void;
  onAddMcpServer: (input: AddMcpServerInput) => void;
  onRemoveMcpServer: (serverId: string) => void;
  onReconnectMcpServer: (serverId: string) => void;
  onToggleShellFastPath: (enabled: boolean) => void;
  onChangeCalloutColor: (color: string | null) => void;
  onToggleEchoGate: (enabled: boolean) => void;
  onCalibrateNoiseFloor: () => void;
  onTestAiCursor?: () => void;
  onTabChange?: (tab: SettingsTabId) => void;
  onClose: () => void;
}

export const DesktopSettingsView: React.FC<DesktopSettingsAdapterProps> = React.memo(
  ({
    open,
    state,
    providerStatuses,
    discoveredModels,
    discoverySummary,
    isDiscovering,
    mcpServers,
    shellFastPathEnabled,
    defaultCalloutColor,
    advisorSummary,
    echoGateEnabled,
    noiseFloorDb,
    isCalibratingNoise,
    onUpdateSettings,
    onResetMemory,
    onSelectPreset,
    onDiscoverProviders,
    onApplyRecommendedPreset,
    onTestProvider,
    onAddMcpServer,
    onRemoveMcpServer,
    onReconnectMcpServer,
    onToggleShellFastPath,
    onChangeCalloutColor,
    onToggleEchoGate,
    onCalibrateNoiseFloor,
    onTestAiCursor,
    onTabChange,
    onClose,
  }) => (
    <SkydiveSettingsPanel
      open={open}
      modal={false}
      settings={state.settings}
      theme={state.settings.theme}
      metrics={state.metrics}
      advisorSummary={advisorSummary}
      providerStatuses={providerStatuses}
      discoveredModels={discoveredModels}
      discoverySummary={discoverySummary}
      isDiscovering={isDiscovering}
      mcpServers={mcpServers}
      shellFastPathEnabled={shellFastPathEnabled}
      defaultCalloutColor={defaultCalloutColor}
      echoGateEnabled={echoGateEnabled}
      noiseFloorDb={noiseFloorDb}
      isCalibratingNoise={isCalibratingNoise}
      onClose={onClose}
      onTabChange={onTabChange}
      onUpdateSettings={onUpdateSettings}
      onResetMemory={onResetMemory}
      onSelectPreset={onSelectPreset}
      onDiscoverProviders={onDiscoverProviders}
      onApplyRecommendedPreset={onApplyRecommendedPreset}
      onTestProvider={onTestProvider}
      onAddMcpServer={onAddMcpServer}
      onRemoveMcpServer={onRemoveMcpServer}
      onReconnectMcpServer={onReconnectMcpServer}
      onToggleShellFastPath={onToggleShellFastPath}
      onChangeCalloutColor={onChangeCalloutColor}
      onToggleEchoGate={onToggleEchoGate}
      onCalibrateNoiseFloor={onCalibrateNoiseFloor}
      onTestAiCursor={onTestAiCursor}
    />
  ),
  (prev, next) =>
    prev.open === next.open &&
    prev.state.settings === next.state.settings &&
    prev.state.metrics === next.state.metrics &&
    prev.providerStatuses === next.providerStatuses &&
    prev.discoveredModels === next.discoveredModels &&
    prev.discoverySummary === next.discoverySummary &&
    prev.isDiscovering === next.isDiscovering &&
    prev.mcpServers === next.mcpServers &&
    prev.shellFastPathEnabled === next.shellFastPathEnabled &&
    prev.defaultCalloutColor === next.defaultCalloutColor &&
    prev.advisorSummary === next.advisorSummary &&
    prev.echoGateEnabled === next.echoGateEnabled &&
    prev.noiseFloorDb === next.noiseFloorDb &&
    prev.isCalibratingNoise === next.isCalibratingNoise,
);

// ============================================================================
// 3b. SkydiveShortcutCheatsheet Binding (Tray -> "Keyboard Shortcuts" or Cmd/Ctrl+/)
// ============================================================================

export interface DesktopShortcutCheatsheetAdapterProps {
  open: boolean;
  state: OverlayState;
  onClose: () => void;
}

export const DesktopShortcutCheatsheetView: React.FC<DesktopShortcutCheatsheetAdapterProps> = ({
  open,
  state,
  onClose,
}) => (
  <SkydiveShortcutCheatsheet
    open={open}
    modal={false}
    openShortcut={state.settings.openShortcut}
    theme={state.settings.theme}
    onClose={onClose}
  />
);

// ============================================================================
// 4. SkydiveOnboardingWizard Binding (Tray -> "Setup Wizard")
// ============================================================================

export interface DesktopOnboardingAdapterProps {
  open: boolean;
  state: OverlayState;
  providerStatuses: readonly ProviderHealthStatus[];
  discoverySummary?: ProviderDiscoverySummary;
  permissions?: PermissionsReport;
  onSelectPreset: (presetId: RouterPresetId) => void;
  onDiscoverProviders?: () => void | Promise<ProviderDiscoverySummary | void>;
  onApplyRecommendedPreset?: (presetId: string) => void;
  onToggleBlackoutZone: (zoneId: string) => void;
  onCheckPermissions: () => void;
  onPickStarterPrompt: (prompt: string) => void;
  onComplete: (presetId: RouterPresetId) => void;
  onClose: () => void;
}

export const DesktopOnboardingView: React.FC<DesktopOnboardingAdapterProps> = ({
  open,
  state,
  providerStatuses,
  discoverySummary,
  permissions,
  onSelectPreset,
  onDiscoverProviders,
  onApplyRecommendedPreset,
  onToggleBlackoutZone,
  onCheckPermissions,
  onPickStarterPrompt,
  onComplete,
  onClose,
}) => (
  <SkydiveOnboardingWizard
    open={open}
    modal={false}
    selectedPresetId={state.settings.activePresetId}
    providerStatuses={providerStatuses}
    discoverySummary={discoverySummary}
    permissions={permissions}
    blackoutZones={state.settings.blackoutZones}
    theme={state.settings.theme}
    onClose={onClose}
    onSelectPreset={onSelectPreset}
    onDiscoverProviders={onDiscoverProviders}
    onApplyRecommendedPreset={onApplyRecommendedPreset}
    onToggleBlackoutZone={onToggleBlackoutZone}
    onCheckPermissions={onCheckPermissions}
    onPickStarterPrompt={onPickStarterPrompt}
    onComplete={onComplete}
  />
);

// ============================================================================
// 5. SkydiveTimelineDrawer Binding (Tray -> "Timeline & Routines")
// ============================================================================

export interface DesktopTimelineDrawerAdapterProps {
  open: boolean;
  state: OverlayState;
  routines: readonly RoutineSummaryItem[];
  routineTemplates?: readonly RoutineTemplateItem[];
  timeline: readonly TimelineStepItem[];
  mcpServers: readonly McpServerSummary[];
  mcpTools: readonly McpToolSummary[];
  shellFastPathEnabled: boolean;
  isRecordingRoutine: boolean;
  onRunRoutine: (id: string) => void;
  onDeleteRoutine: (id: string) => void;
  onToggleRecordRoutine: () => void;
  onInstallRoutineTemplate?: (templateId: string) => void;
  onUndoLastStep: () => void;
  onExportTimeline: () => void;
  onInvokeTool: (toolName: string) => void;
  onClose: () => void;
}

export const DesktopTimelineDrawerView: React.FC<DesktopTimelineDrawerAdapterProps> = ({
  open,
  state,
  routines,
  routineTemplates,
  timeline,
  mcpServers,
  mcpTools,
  shellFastPathEnabled,
  isRecordingRoutine,
  onRunRoutine,
  onDeleteRoutine,
  onToggleRecordRoutine,
  onInstallRoutineTemplate,
  onUndoLastStep,
  onExportTimeline,
  onInvokeTool,
  onClose,
}) => (
  <SkydiveTimelineDrawer
    open={open}
    positioning="relative"
    routines={routines}
    routineTemplates={routineTemplates}
    timeline={timeline}
    mcpServers={mcpServers}
    mcpTools={mcpTools}
    shellFastPathEnabled={shellFastPathEnabled}
    isRecordingRoutine={isRecordingRoutine}
    theme={state.settings.theme}
    onClose={onClose}
    onRunRoutine={onRunRoutine}
    onDeleteRoutine={onDeleteRoutine}
    onToggleRecordRoutine={onToggleRecordRoutine}
    onInstallRoutineTemplate={onInstallRoutineTemplate}
    onUndoLastStep={onUndoLastStep}
    onExportTimeline={onExportTimeline}
    onInvokeTool={onInvokeTool}
  />
);

// ============================================================================
// 6. SkydiveA11yAnnouncer Binding (WCAG 2.2 AA Screen-Reader Live Regions)
// ============================================================================

export interface DesktopA11yAnnouncerProps {
  state: OverlayState;
  lastActionSummary: string | null;
}

export const DesktopA11yAnnouncerView: React.FC<DesktopA11yAnnouncerProps> = ({
  state,
  lastActionSummary,
}) => (
  <SkydiveA11yAnnouncer
    hudState={state.hudState}
    controlMode={state.controlMode}
    liveTaskTitle={state.liveTaskTitle}
    lastReplyText={state.lastReplyText}
    lastActionSummary={lastActionSummary}
    annotations={state.annotations}
    pendingConfirm={state.pendingConfirm}
    usageNotice={state.usageNotice}
  />
);

// ============================================================================
// 7. SafetyConfirmPopover Binding (Window 3: ConfirmWindow)
// ============================================================================

export interface DesktopConfirmAdapterProps {
  request: SafetyConfirmRequest | null;
  theme: SkydiveSettings['theme'];
  onDecision: (decision: SafetyConfirmDecision) => void;
  onAddToNeverList?: (pattern: string, request: SafetyConfirmRequest) => void;
}

export const DesktopConfirmView: React.FC<DesktopConfirmAdapterProps> = ({
  request,
  theme,
  onDecision,
  onAddToNeverList,
}) => (
  <SafetyConfirmPopover
    request={request}
    theme={theme}
    modal={false}
    onDecision={onDecision}
    onAddToNeverList={onAddToNeverList}
  />
);

// ============================================================================
// 8. UsageNoticeToast Binding
// ============================================================================

export interface DesktopUsageNoticeProps {
  notice: UsageNotice | null;
  theme: SkydiveSettings['theme'];
  onAction: (action: 'continue' | 'continue-voice' | 'stop') => void;
}

export const DesktopUsageNoticeView: React.FC<DesktopUsageNoticeProps> = ({
  notice,
  theme,
  onAction,
}) => (
  <UsageNoticeToast
    notice={notice}
    theme={theme}
    positioning="relative"
    onContinue={() => onAction('continue')}
    onResumeVoice={() => onAction('continue-voice')}
    onStop={() => onAction('stop')}
  />
);
