import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  Activity,
  Check,
  ChevronDown,
  Cpu,
  KeyRound,
  Lock,
  Mic,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  BlackoutZone,
  ControlMode,
  DiscoveredModel,
  KeepFocusMode,
  ModelSpeed,
  MouseSpeed,
  ProviderConfig,
  ProviderHealthStatus,
  RouterPresetId,
  SafetyPreset,
  SessionMetrics,
  SkydiveSettings,
  ThemeMode,
  UsageNotice,
  VoiceActivationMode,
  VoiceRepliesMode,
} from '@libredive/shared';
import { DEFAULT_SKYDIVE_SETTINGS, OFFICIAL_SKYDIVE_SETTINGS_ROWS } from '@libredive/shared';
import { SkydiveGlyph } from './SkydiveOrb.js';
import { UsageNoticeToast } from './UsageNoticeToast.js';
import { ModelSelectorCombo } from './ModelSelectorCombo.js';
import type { McpServerSummary } from './SkydiveTimelineDrawer.js';
import {
  findProviderMeta,
  LOCAL_SERVER_KINDS,
  PROVIDER_CATALOG_METADATA,
  ROUTER_PRESET_CARDS,
} from '../utils/providerCatalog.js';
import {
  getAccessibleAccentPalette,
  restorePreviousFocus,
  useResolvedTheme,
  type SkydiveThemeInput,
} from '../utils/theme.js';

export type SettingsTabId = 'general' | 'providers' | 'safety' | 'telemetry' | 'tools';

export interface CalloutAccentSwatch {
  id: string;
  label: string;
  color: string | null;
}

export const CALLOUT_ACCENT_SWATCHES: readonly CalloutAccentSwatch[] = [
  { id: 'default-glass', label: 'Default Glass', color: null },
  { id: 'emerald', label: 'Emerald', color: '#33C557' },
  { id: 'cobalt', label: 'Cobalt', color: '#216EE9' },
  { id: 'amber', label: 'Amber', color: '#FF9F0A' },
  { id: 'violet', label: 'Violet', color: '#AF52DE' },
] as const;

export interface AdvisorSummary {
  savingsPro100Usd?: number;
  savingsPro500Usd?: number;
  silenceBurnSavedPct?: number;
  fastestVoice?: string;
  fastestPlanner?: string;
  fastestGrounder?: string;
}

export interface DiscoveredLocalRuntimeSummary {
  id: string;
  label: string;
  online: boolean;
  latencyMs?: number;
  modelsCount?: number;
}

export interface ProviderDiscoverySummary {
  localRuntimes: readonly DiscoveredLocalRuntimeSummary[];
  /** Number of configured cloud env vars detected (strictly ZERO secrets ever stored or shown). */
  configuredCloudEnvCount: number;
  recommendedPresetId: string;
  recommendedPresetLabel: string;
  estimatedMonthlyCostLabel: string;
  reason?: string;
}

export interface AddMcpServerInput {
  name: string;
  transport: 'stdio' | 'http';
  commandOrUrl: string;
}

export interface LatencyBreakdown {
  vadMs: number;
  prefillMs: number;
  modelMs: number;
  groundMs: number;
  clickMs: number;
}

export interface ZeroBurnStats {
  staticFramesSkipped: number;
  silentAudioSecondsSkipped: number;
  estimatedTokensSaved: number;
}

export interface SkydiveSettingsPanelProps {
  open: boolean;
  settings?: SkydiveSettings;
  initialTab?: SettingsTabId;
  /** Controlled active tab (optional). */
  activeTab?: SettingsTabId;
  theme?: SkydiveThemeInput;
  /** Opt-in WCAG 2.2 AA/AAA high-contrast styling. */
  highContrast?: boolean;
  /** Render inside native modal <dialog> (default true) or inline sheet (false for studio). */
  modal?: boolean;
  /** Live discovered provider health statuses. */
  providerStatuses?: readonly ProviderHealthStatus[];
  /** Live discovered models across providers. */
  discoveredModels?: readonly DiscoveredModel[];
  /** Live session telemetry metrics. */
  metrics?: SessionMetrics;
  /** Optional live latency pipeline breakdown. */
  latencyBreakdown?: LatencyBreakdown;
  /** Optional zero-silent-burn savings stats. */
  zeroBurnStats?: ZeroBurnStats;
  /** Live savings vs. OpenAI Skydive & fastest-provider advisor card data. */
  advisorSummary?: AdvisorSummary;
  /** Optional pre-populated auto-discovery summary card (or returned from onDiscoverProviders). */
  discoverySummary?: ProviderDiscoverySummary | null;
  /** Whether local discovery refresh is currently in flight. */
  isDiscovering?: boolean;
  /** Connected or configured MCP servers shown in the Tools & MCP tab. */
  mcpServers?: readonly McpServerSummary[];
  /** Whether Sandboxed Shell Fast-Path is enabled. */
  shellFastPathEnabled?: boolean;
  /** Optional default accent color for Guide Mode callout cards (`null` = Default Glass). */
  defaultCalloutColor?: string | null;
  /** Custom wake phrase for hands-free voice activation (default "hey skydive"). */
  wakePhrase?: string;
  /** Whether acoustic echo gate suppresses mic bleed during 24 kHz TTS playback. */
  echoGateEnabled?: boolean;
  /** Live ambient noise floor reading in dBFS (e.g. -54). */
  noiseFloorDb?: number;
  /** Whether ambient noise floor calibration is currently running. */
  isCalibratingNoise?: boolean;

  onClose?: () => void;
  onTabChange?: (tab: SettingsTabId) => void;
  onUpdateSettings?: (patch: Partial<SkydiveSettings>) => void;
  onResetMemory?: () => void;
  onSelectPreset?: (presetId: RouterPresetId) => void;
  onDiscoverProviders?: () => void | Promise<ProviderDiscoverySummary | void>;
  onApplyRecommendedPreset?: (presetId: string) => void;
  onTestProvider?: (providerId: string) => void;
  onAddMcpServer?: (server: AddMcpServerInput) => void;
  onRemoveMcpServer?: (serverId: string) => void;
  onReconnectMcpServer?: (serverId: string) => void;
  onToggleShellFastPath?: (enabled: boolean) => void;
  onChangeCalloutColor?: (color: string | null) => void;
  onChangeWakePhrase?: (phrase: string) => void;
  onToggleEchoGate?: (enabled: boolean) => void;
  onCalibrateNoiseFloor?: () => void;
  onTestAiCursor?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

const DEFAULT_LATENCY: LatencyBreakdown = {
  vadMs: 14,
  prefillMs: 42,
  modelMs: 118,
  groundMs: 19,
  clickMs: 8,
};

const DEFAULT_ZERO_BURN: ZeroBurnStats = {
  staticFramesSkipped: 1420,
  silentAudioSecondsSkipped: 312,
  estimatedTokensSaved: 284_000,
};

const DEFAULT_ADVISOR_SUMMARY: Required<AdvisorSummary> = {
  savingsPro100Usd: 100,
  savingsPro500Usd: 500,
  silenceBurnSavedPct: 92,
  fastestVoice: 'LFM3-Omni-2B (Local)',
  fastestPlanner: 'LFM3-Omni-2B (Local)',
  fastestGrounder: 'LFM3-VL-2B (Local)',
};

const DEFAULT_METRICS: SessionMetrics = {
  sessionStartedAtMs: null,
  activeSeconds: 0,
  inputTokens: 0,
  outputTokens: 0,
  estimatedCostUsd: 0,
  lastLatencyMs: 201,
  currentFps: 1,
  providerLabel: 'Local llama.cpp (LFM3-Omni-2B)',
  modelId: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
};

const TAB_ITEMS: ReadonlyArray<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
  { id: 'general', label: 'Skydive', icon: <Sliders size={14} aria-hidden="true" /> },
  { id: 'providers', label: 'Models & Providers', icon: <Cpu size={14} aria-hidden="true" /> },
  { id: 'safety', label: 'Safety & Privacy', icon: <Shield size={14} aria-hidden="true" /> },
  { id: 'telemetry', label: 'Usage & Telemetry', icon: <Activity size={14} aria-hidden="true" /> },
  { id: 'tools', label: 'Tools & MCP', icon: <Wrench size={14} aria-hidden="true" /> },
];

export function formatShortcutDisplay(shortcut: string): string {
  return shortcut
    .replace(/CommandOrControl\+/g, '⌘')
    .replace(/CommandOrControl/g, '⌘')
    .replace(/Command\+/g, '⌘')
    .replace(/Control\+/g, '⌃')
    .replace(/Ctrl\+/g, '⌃')
    .replace(/Shift\+/g, '⇧')
    .replace(/Option\+/g, '⌥')
    .replace(/Alt\+/g, '⌥')
    .replace(/Meta\+/g, '⌘');
}

export interface ShortcutKeyLikeEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export interface ShortcutCaptureResult {
  kind: 'cancel' | 'ignore' | 'captured';
  shortcut?: string;
}

/**
 * Pure keyboard shortcut capture helper for the Open Skydive hotkey recorder.
 * Cancels on Escape, ignores bare modifiers or single non-function keys, and
 * normalizes valid modifier+key combinations (e.g. `Control+Space`, `CommandOrControl+Shift+K`).
 */
export function captureKeyboardShortcut(event: ShortcutKeyLikeEvent): ShortcutCaptureResult {
  if (event.key === 'Escape') {
    return { kind: 'cancel' };
  }
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'Dead', 'Unidentified'].includes(event.key)) {
    return { kind: 'ignore' };
  }
  const hasModifier = Boolean(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey);
  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(event.key);
  if (!hasModifier && !isFunctionKey) {
    return { kind: 'ignore' };
  }

  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Control');
  if (event.metaKey) parts.push('CommandOrControl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');

  const keyName =
    event.key === ' ' || event.key === 'Spacebar'
      ? 'Space'
      : event.key.length === 1
        ? event.key.toUpperCase()
        : event.key;
  parts.push(keyName);
  return { kind: 'captured', shortcut: parts.join('+') };
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

/**
 * Authentic Apple/OpenAI macOS Settings Modal (`Settings -> Integrations -> Skydive`)
 * implementing the exact 6 official Skydive rows in exact order plus LibreDive's
 * 29-Provider 3-Role Router, On-Device Blackout Privacy Controls, Zero-Burn Telemetry, and MCP Tools.
 */
export const SkydiveSettingsPanel: React.FC<SkydiveSettingsPanelProps> = ({
  open,
  settings = DEFAULT_SKYDIVE_SETTINGS,
  initialTab = 'general',
  activeTab: controlledTab,
  theme,
  highContrast = false,
  modal = true,
  providerStatuses = [],
  discoveredModels = [],
  metrics = DEFAULT_METRICS,
  latencyBreakdown = DEFAULT_LATENCY,
  zeroBurnStats = DEFAULT_ZERO_BURN,
  advisorSummary,
  discoverySummary: controlledDiscoverySummary = null,
  isDiscovering = false,
  mcpServers = [],
  shellFastPathEnabled = true,
  defaultCalloutColor,
  wakePhrase = 'hey skydive',
  echoGateEnabled = true,
  noiseFloorDb,
  isCalibratingNoise = false,
  onClose,
  onTabChange,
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
  onChangeWakePhrase,
  onToggleEchoGate,
  onCalibrateNoiseFloor,
  onTestAiCursor,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme ?? settings.theme);
  const aa = getAccessibleAccentPalette(resolvedTheme);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerDownOnBackdropRef = useRef(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const headingId = useId();
  const tabPrefix = useId();

  const [internalTab, setInternalTab] = useState<SettingsTabId>(initialTab);
  const currentTab = controlledTab ?? internalTab;

  // General tab interactive states
  const [recordingShortcut, setRecordingShortcut] = useState(false);
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState(settings.customInstructions);
  const [confirmResetMemory, setConfirmResetMemory] = useState(false);

  // Providers tab selected provider config drawer + local draft inputs (never lose keystrokes on daemon echo!)
  const [selectedConfigProviderId, setSelectedConfigProviderId] = useState<string>(
    settings.roleAssignments.plannerProviderId || 'llama-cpp-local',
  );
  const [draftBaseUrl, setDraftBaseUrl] = useState('');
  const [draftApiKey, setDraftApiKey] = useState('');
  const [localSavedKeyIds, setLocalSavedKeyIds] = useState<Record<string, boolean>>({});
  const [savedConfigNotice, setSavedConfigNotice] = useState<string | null>(null);
  const [localDiscovering, setLocalDiscovering] = useState(false);
  const [localDiscoverySummary, setLocalDiscoverySummary] =
    useState<ProviderDiscoverySummary | null>(null);
  const effectiveDiscovering = isDiscovering || localDiscovering;
  const activeDiscoverySummary = controlledDiscoverySummary ?? localDiscoverySummary;

  // Safety tab custom rule inputs
  const [newBlackoutKind, setNewBlackoutKind] = useState<BlackoutZone['kind']>('app');
  const [newBlackoutLabel, setNewBlackoutLabel] = useState('');
  const [newNeverUiPattern, setNewNeverUiPattern] = useState('');
  const [newNeverShellPattern, setNewNeverShellPattern] = useState('');

  // Telemetry tab interactive usage notice preview
  const [previewNoticeMode, setPreviewNoticeMode] = useState<'none' | 'toast-30' | 'pause-50'>(
    'toast-30',
  );

  // Tools & MCP tab form state
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpTransport, setNewMcpTransport] = useState<'stdio' | 'http'>('stdio');
  const [newMcpTarget, setNewMcpTarget] = useState('');
  const [internalCalloutColor, setInternalCalloutColor] = useState<string | null>(
    defaultCalloutColor ?? null,
  );
  const activeCalloutColor =
    defaultCalloutColor !== undefined ? defaultCalloutColor : internalCalloutColor;

  useEffect(() => {
    setInstructionsDraft(settings.customInstructions);
  }, [settings.customInstructions]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open) {
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        if (!dialog || !dialog.contains(document.activeElement)) {
          previousFocusRef.current = document.activeElement;
        }
      }
      if (dialog && modal) {
        if (typeof dialog.showModal === 'function') {
          if (!dialog.open) {
            try {
              dialog.showModal();
            } catch {
              dialog.setAttribute('open', '');
            }
          }
        } else {
          dialog.setAttribute('open', '');
        }
      }
      // Focus the dialog sheet container (not Close X) to prevent blue focus ring on open
      cardRef.current?.focus({ preventScroll: true });
    } else {
      if (dialog && dialog.open && typeof dialog.close === 'function') {
        dialog.close();
      }
      if (previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        restorePreviousFocus(prev);
      }
    }
    return () => {
      if (dialog && dialog.open && typeof dialog.close === 'function') {
        dialog.close();
      }
      if (open && previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        restorePreviousFocus(prev);
      }
    };
  }, [open, modal]);

  const setTab = (tab: SettingsTabId) => {
    if (controlledTab === undefined) setInternalTab(tab);
    onTabChange?.(tab);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let targetIdx: number | null = null;
    if (e.key === 'ArrowRight') {
      targetIdx = (idx + 1) % TAB_ITEMS.length;
    } else if (e.key === 'ArrowLeft') {
      targetIdx = (idx - 1 + TAB_ITEMS.length) % TAB_ITEMS.length;
    } else if (e.key === 'Home') {
      targetIdx = 0;
    } else if (e.key === 'End') {
      targetIdx = TAB_ITEMS.length - 1;
    }
    if (targetIdx === null) return;
    e.preventDefault();
    const target = TAB_ITEMS[targetIdx];
    if (target) {
      setTab(target.id);
      tabRefs.current[targetIdx]?.focus();
    }
  };

  const patchSettings = (patch: Partial<SkydiveSettings>) => {
    onUpdateSettings?.(patch);
  };

  const statusByKind = useMemo(() => {
    const map = new Map<string, ProviderHealthStatus>();
    for (const s of providerStatuses) {
      map.set(s.kind, s);
      map.set(s.providerId, s);
    }
    return map;
  }, [providerStatuses]);

  const selectedProviderMeta = useMemo(
    () => findProviderMeta(selectedConfigProviderId) ?? PROVIDER_CATALOG_METADATA[0]!,
    [selectedConfigProviderId],
  );

  const selectedProviderConfig = useMemo<ProviderConfig>(() => {
    const existing = settings.providerConfigs.find(
      (c) => c.id === selectedProviderMeta.id || c.kind === selectedProviderMeta.kind,
    );
    return (
      existing ?? {
        id: selectedProviderMeta.id,
        kind: selectedProviderMeta.kind,
        label: selectedProviderMeta.label,
        enabled: true,
        baseUrl: selectedProviderMeta.defaultBaseUrl,
        apiKey: '',
      }
    );
  }, [selectedProviderMeta, settings.providerConfigs]);

  useEffect(() => {
    setDraftBaseUrl(selectedProviderConfig.baseUrl ?? selectedProviderMeta.defaultBaseUrl);
    setDraftApiKey(selectedProviderConfig.apiKey ?? '');
    setSavedConfigNotice(null);
    // Intentionally sync only when switching which provider is selected so daemon echoes never wipe typing!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProviderMeta.id]);

  const handleSaveAndUseProvider = (activateAsPlanner: boolean) => {
    const trimmedKey = draftApiKey.trim();
    const trimmedUrl = draftBaseUrl.trim() || selectedProviderMeta.defaultBaseUrl;
    const isSavedKey = Boolean(
      trimmedKey || selectedProviderConfig.hasApiKey || localSavedKeyIds[selectedProviderMeta.id],
    );
    const nextConfig: ProviderConfig = {
      ...selectedProviderConfig,
      id: selectedProviderMeta.id,
      kind: selectedProviderMeta.kind,
      label: selectedProviderMeta.label,
      enabled: true,
      baseUrl: trimmedUrl,
      ...(trimmedKey ? { apiKey: trimmedKey, hasApiKey: true } : isSavedKey ? { hasApiKey: true } : {}),
    };
    const others = settings.providerConfigs.filter(
      (c) => c.id !== nextConfig.id && c.kind !== nextConfig.kind,
    );
    const nextRoleAssignments = activateAsPlanner
      ? {
          ...settings.roleAssignments,
          plannerProviderId: selectedProviderMeta.id,
          plannerModel:
            selectedProviderMeta.recommendedModels[0] ?? settings.roleAssignments.plannerModel,
          ...(selectedProviderMeta.kind === 'gemini'
            ? {
                grounderProviderId: selectedProviderMeta.id,
                grounderModel: selectedProviderMeta.recommendedModels[0] ?? settings.roleAssignments.grounderModel,
              }
            : {}),
        }
      : settings.roleAssignments;

    patchSettings({
      providerConfigs: [...others, nextConfig],
      ...(activateAsPlanner
        ? { activePresetId: 'custom', roleAssignments: nextRoleAssignments }
        : {}),
    });

    if (trimmedKey) {
      setLocalSavedKeyIds((prev) => ({ ...prev, [selectedProviderMeta.id]: true }));
      setDraftApiKey('');
    }
    setSavedConfigNotice(
      activateAsPlanner
        ? `Saved & switched Planner to ${selectedProviderMeta.label}. Testing…`
        : `Saved ${selectedProviderMeta.label} config locally.`,
    );
    onTestProvider?.(selectedProviderMeta.id);
  };

  const handleApplyPreset = (presetId: Exclude<RouterPresetId, 'custom'>) => {
    const card = ROUTER_PRESET_CARDS.find((p) => p.id === presetId);
    if (!card) return;
    patchSettings({
      activePresetId: presetId,
      roleAssignments: {
        voiceProviderId: card.voiceRole.providerId,
        voiceModel: card.voiceRole.model,
        plannerProviderId: card.plannerRole.providerId,
        plannerModel: card.plannerRole.model,
        grounderProviderId: card.grounderRole.providerId,
        grounderModel: card.grounderRole.model,
      },
    });
    onSelectPreset?.(presetId);
  };

  const handleShortcutKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!recordingShortcut) return;
    e.preventDefault();
    e.stopPropagation();
    const captured = captureKeyboardShortcut({
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
    });
    if (captured.kind === 'cancel') {
      setRecordingShortcut(false);
      return;
    }
    if (captured.kind === 'captured' && captured.shortcut) {
      patchSettings({ openShortcut: captured.shortcut });
      setRecordingShortcut(false);
    }
  };

  const handleSelectCalloutColor = (color: string | null) => {
    if (defaultCalloutColor === undefined) {
      setInternalCalloutColor(color);
    }
    onChangeCalloutColor?.(color);
  };

  const handleToggleBlackoutZone = (id: string) => {
    patchSettings({
      blackoutZones: settings.blackoutZones.map((z) =>
        z.id === id ? { ...z, enabled: !z.enabled } : z,
      ),
    });
  };

  const handleAddBlackoutZone = () => {
    const trimmed = newBlackoutLabel.trim();
    if (!trimmed) return;
    const zone: BlackoutZone = {
      id: `custom-${Date.now()}`,
      kind: newBlackoutKind,
      label: trimmed,
      pattern: trimmed,
      enabled: true,
    };
    patchSettings({ blackoutZones: [...settings.blackoutZones, zone] });
    setNewBlackoutLabel('');
  };

  const handleRemoveBlackoutZone = (id: string) => {
    patchSettings({
      blackoutZones: settings.blackoutZones.filter((z) => z.id !== id),
    });
  };

  const previewNotice: UsageNotice | null =
    previewNoticeMode === 'toast-30'
      ? {
          id: 'preview-30',
          level: 'info',
          message: '30% of weekly usage used · $0.00 local/free tier',
          percentUsed: 30,
          autoDismissMs: 20_000,
          requiresContinue: false,
        }
      : previewNoticeMode === 'pause-50'
        ? {
            id: 'preview-50',
            level: 'pause-50',
            message: "You've used 50% of your session budget allowance. Continue?",
            percentUsed: 50,
            requiresContinue: true,
          }
        : null;

  if (!open) return null;

  const totalLatencyMs =
    latencyBreakdown.vadMs +
    latencyBreakdown.prefillMs +
    latencyBreakdown.modelMs +
    latencyBreakdown.groundMs +
    latencyBreakdown.clickMs;

  const isFreeActive =
    metrics.estimatedCostUsd === 0 ||
    findProviderMeta(settings.roleAssignments.plannerProviderId)?.freeTier;

  const selectStyle: React.CSSProperties = {
    appearance: 'none',
    WebkitAppearance: 'none',
    MozAppearance: 'none',
    padding: '5px 28px 5px 11px',
  };

  const renderSelectControl = <T extends string>(
    id: string,
    ariaLabel: string,
    value: T,
    options: ReadonlyArray<{ value: T; label: string }>,
    onChange: (next: T) => void,
  ) => (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <select
        id={id}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="skydive-settings-control"
        style={selectStyle}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown
        size={14}
        aria-hidden="true"
        style={{
          position: 'absolute',
          right: '9px',
          pointerEvents: 'none',
          color: 'var(--skydive-settings-muted)',
        }}
      />
    </span>
  );

  const panelContent = (
    <div
      ref={cardRef}
      tabIndex={-1}
      data-skydive-theme={resolvedTheme}
      data-testid="skydive-settings-panel"
      className={clsx(
        'skydive-root skydive-settings-panel',
        highContrast && 'skydive-high-contrast',
        className,
      )}
      style={{
        width: 'min(94vw, 720px)',
        maxHeight: '90vh',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        outline: 'none',
        ...style,
      }}
    >
      {/* Header: macOS Settings Breadcrumb + Official "Skydive" Title + Close */}
      <div
        style={{
          padding: '18px 22px 12px',
          borderBottom: '1px solid var(--skydive-settings-rule)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '11px' }}>
          <span
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '9px',
              background: 'var(--skydive-settings-action)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--skydive-settings-text)',
            }}
          >
            <SkydiveGlyph size={20} />
          </span>
          <div>
            <div
              style={{
                fontSize: '11.5px',
                color: 'var(--skydive-settings-muted)',
                letterSpacing: '0.01em',
              }}
            >
              Settings → Integrations → Skydive
            </div>
            <h1
              id={headingId}
              style={{
                margin: 0,
                fontSize: '22px',
                fontWeight: 480,
                letterSpacing: '-0.02em',
                lineHeight: 1.2,
              }}
            >
              Skydive
            </h1>
          </div>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              padding: '3px 9px',
              borderRadius: '999px',
              background: isFreeActive ? aa.emeraldBg : 'var(--skydive-settings-action)',
              color: isFreeActive ? aa.emerald : 'var(--skydive-settings-muted)',
              fontSize: '11.5px',
              fontWeight: 650,
            }}
          >
            {isFreeActive ? '$0.00 FREE' : `$${metrics.estimatedCostUsd.toFixed(3)}`}
          </span>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Skydive settings"
              style={{
                width: '30px',
                height: '30px',
                borderRadius: '50%',
                border: 0,
                background: 'var(--skydive-settings-action)',
                color: 'var(--skydive-settings-text)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* 5-Tab Bar with WAI-ARIA ArrowLeft/ArrowRight Navigation */}
      <div
        role="tablist"
        aria-label="Skydive settings sections"
        style={{
          display: 'flex',
          gap: '2px',
          padding: '10px 16px',
          borderBottom: '1px solid var(--skydive-settings-rule)',
          overflowX: 'auto',
        }}
      >
        {TAB_ITEMS.map((tab, idx) => {
          const isSelected = currentTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`${tabPrefix}-tab-${tab.id}`}
              role="tab"
              type="button"
              tabIndex={isSelected ? 0 : -1}
              aria-selected={isSelected}
              aria-controls={isSelected ? `${tabPrefix}-panel-${tab.id}` : undefined}
              onClick={() => setTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '6px 9px',
                borderRadius: '10px',
                border: 0,
                background: isSelected ? 'var(--skydive-settings-action)' : 'transparent',
                color: isSelected
                  ? 'var(--skydive-settings-text)'
                  : 'var(--skydive-settings-muted)',
                fontSize: '12.5px',
                fontWeight: isSelected ? 600 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Scrollable Body */}
      <div
        role="tabpanel"
        id={`${tabPrefix}-panel-${currentTab}`}
        aria-labelledby={`${tabPrefix}-tab-${currentTab}`}
        style={{
          padding: '10px 22px 32px',
          overflowY: 'auto',
          flex: '1 1 auto',
        }}
      >
        {/* ================================================================
            TAB 1: SKYDIVE (GENERAL) — EXACT 6 OFFICIAL ROWS + LIBREDIVE EXT
           ================================================================ */}
        {currentTab === 'general' && (
          <div data-testid="skydive-tab-general">
            {/* Exact 6 Official OpenAI Skydive Rows in Exact Order */}
            {OFFICIAL_SKYDIVE_SETTINGS_ROWS.map((row) => (
              <div
                key={row.id}
                data-testid={`skydive-official-row-${row.id}`}
                className="skydive-settings-row"
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500 }}>{row.label}</div>
                  {row.subtext && <small className="skydive-settings-subtext">{row.subtext}</small>}
                </div>

                {/* Row 1: Open Skydive interactive hotkey recorder */}
                {row.id === 'openShortcut' && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    {recordingShortcut && (
                      <button
                        type="button"
                        data-testid="skydive-shortcut-reset-btn"
                        aria-label="Reset Open Skydive shortcut to default"
                        title="Reset to default (⌃Space)"
                        onClick={() => {
                          patchSettings({ openShortcut: DEFAULT_SKYDIVE_SETTINGS.openShortcut });
                          setRecordingShortcut(false);
                        }}
                        style={{
                          width: '26px',
                          height: '26px',
                          borderRadius: '8px',
                          border: '1px solid var(--skydive-settings-field)',
                          background: 'var(--skydive-settings-action)',
                          color: 'var(--skydive-settings-muted)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="skydive-shortcut-recorder-btn"
                      className={clsx(
                        'skydive-settings-control',
                        recordingShortcut && 'skydive-highlight-pulse',
                      )}
                      onClick={() => setRecordingShortcut((prev) => !prev)}
                      onKeyDown={handleShortcutKeyDown}
                      onBlur={() => setRecordingShortcut(false)}
                      aria-label="Record Open Skydive shortcut"
                      aria-pressed={recordingShortcut}
                      style={
                        {
                          borderColor: recordingShortcut ? '#007AFF' : undefined,
                          color: recordingShortcut ? '#007AFF' : undefined,
                          '--skydive-hl-color': '#007AFF',
                        } as React.CSSProperties
                      }
                    >
                      <span>
                        {recordingShortcut
                          ? 'Press shortcut…'
                          : formatShortcutDisplay(settings.openShortcut)}
                      </span>
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                  </div>
                )}

                {/* Row 2: Custom instructions Edit... button */}
                {row.id === 'customInstructions' && (
                  <button
                    type="button"
                    className="skydive-settings-action-btn"
                    onClick={() => setEditingInstructions((prev) => !prev)}
                  >
                    {editingInstructions ? 'Close' : row.buttonLabel}
                  </button>
                )}

                {/* Row 3: Model speed (Default / Fastest) */}
                {row.id === 'modelSpeed' &&
                  renderSelectControl<ModelSpeed>(
                    'skydive-model-speed',
                    'Model speed',
                    settings.modelSpeed,
                    row.options,
                    (modelSpeed) => patchSettings({ modelSpeed }),
                  )}

                {/* Row 4: Mouse speed (Step-by-Step / Deliberate / Balanced / Fast / Instant) */}
                {row.id === 'mouseSpeed' &&
                  renderSelectControl<MouseSpeed>(
                    'skydive-mouse-speed',
                    'Mouse speed',
                    settings.mouseSpeed,
                    row.options,
                    (mouseSpeed) => patchSettings({ mouseSpeed }),
                  )}

                {/* Row 5: Keep focus in Skydive (Automatic / Always / Never) */}
                {row.id === 'keepFocus' &&
                  renderSelectControl<KeepFocusMode>(
                    'skydive-keep-focus',
                    'Keep focus in Skydive',
                    settings.keepFocus,
                    row.options,
                    (keepFocus) => patchSettings({ keepFocus }),
                  )}

                {/* Row 6: Memory (Red Trash Reset Skydive's memory) */}
                {row.id === 'memory' && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    {confirmResetMemory ? (
                      <>
                        <button
                          type="button"
                          className="skydive-settings-action-btn"
                          onClick={() => setConfirmResetMemory(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="skydive-settings-action-btn skydive-settings-danger-btn"
                          onClick={() => {
                            onResetMemory?.();
                            setConfirmResetMemory(false);
                          }}
                          style={{
                            background: 'rgba(180, 35, 48, 0.14)',
                            color: 'var(--skydive-settings-danger)',
                          }}
                        >
                          Confirm Reset
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="skydive-settings-action-btn skydive-settings-danger-btn"
                        onClick={() => setConfirmResetMemory(true)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>{row.buttonLabel}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}

            {/* Inline Custom Instructions Editor (revealed when Edit... clicked) */}
            {editingInstructions && (
              <div
                data-testid="skydive-custom-instructions-editor"
                style={{
                  marginTop: '10px',
                  padding: '12px',
                  borderRadius: '12px',
                  background: 'var(--skydive-settings-action)',
                  border: '1px solid var(--skydive-settings-rule)',
                }}
              >
                <label
                  htmlFor="skydive-instructions-textarea"
                  style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: 6 }}
                >
                  Custom instructions for Skydive
                </label>
                <textarea
                  id="skydive-instructions-textarea"
                  rows={3}
                  value={instructionsDraft}
                  onChange={(e) => setInstructionsDraft(e.target.value)}
                  placeholder="e.g., Prefer Apple Mail, always ask before posting to Slack, use concise Guide Mode callouts…"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    borderRadius: '8px',
                    border: '1px solid var(--skydive-settings-field)',
                    background: 'var(--skydive-settings-bg)',
                    color: 'var(--skydive-settings-text)',
                    padding: '8px 10px',
                    fontFamily: 'var(--skydive-font-sans)',
                    fontSize: '13px',
                    resize: 'vertical',
                  }}
                />
                <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  <button
                    type="button"
                    className="skydive-settings-action-btn"
                    onClick={() => {
                      setInstructionsDraft(settings.customInstructions);
                      setEditingInstructions(false);
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      patchSettings({ customInstructions: instructionsDraft });
                      setEditingInstructions(false);
                    }}
                    style={{
                      padding: '6px 12px',
                      borderRadius: '10px',
                      border: 0,
                      background: aa.ctaBg,
                      color: '#FFFFFF',
                      fontSize: '13px',
                      fontWeight: 560,
                      cursor: 'pointer',
                    }}
                  >
                    Save instructions
                  </button>
                </div>
              </div>
            )}

            {/* LibreDive Control, Voice & Appearance Sub-Section */}
            <div
              style={{
                marginTop: '18px',
                paddingTop: '12px',
                borderTop: '1px solid var(--skydive-settings-rule)',
              }}
            >
              <div
                style={{
                  fontSize: '11.5px',
                  fontWeight: 650,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--skydive-settings-muted)',
                  marginBottom: '4px',
                }}
              >
                LibreDive Controls & Voice
              </div>

              <div className="skydive-settings-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Control Mode</div>
                  <small className="skydive-settings-subtext">
                    Guide Read-Only physically locks mouse &amp; keyboard output.
                  </small>
                </div>
                {renderSelectControl<ControlMode>(
                  'skydive-control-mode',
                  'Control Mode',
                  settings.controlMode,
                  [
                    { value: 'auto', label: 'Auto' },
                    { value: 'act', label: 'Act' },
                    { value: 'guide', label: 'Guide Read-Only' },
                    { value: 'background', label: 'Background' },
                    { value: 'dry-run', label: 'Dry-Run' },
                  ],
                  (controlMode) => patchSettings({ controlMode }),
                )}
              </div>

              {onTestAiCursor && (
                <div className="skydive-settings-row">
                  <div>
                    <div style={{ fontWeight: 500 }}>Separate AI Cursor</div>
                    <small className="skydive-settings-subtext">
                      Preview the independent AI pointer, click ripple, and green talk bubble without touching your real mouse.
                    </small>
                  </div>
                  <button
                    type="button"
                    data-testid="skydive-test-ai-cursor-btn"
                    onClick={onTestAiCursor}
                    className="skydive-settings-control"
                    style={{ fontSize: '12px', padding: '5px 12px', cursor: 'pointer' }}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    Test AI Cursor
                  </button>
                </div>
              )}

              <div className="skydive-settings-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Voice Activation</div>
                  <small className="skydive-settings-subtext">
                    Local Silero VAD prevents burning cloud tokens on silence.
                  </small>
                </div>
                {renderSelectControl<VoiceActivationMode>(
                  'skydive-voice-activation',
                  'Voice Activation',
                  settings.voiceActivationMode,
                  [
                    { value: 'smart-turn-end', label: 'VAD Zero-Burn' },
                    { value: 'push-to-talk', label: 'Push-to-Talk' },
                    { value: 'vad-wake-word', label: 'Wake Word' },
                    { value: 'speculative-duplex', label: 'Speculative Duplex' },
                  ],
                  (voiceActivationMode) => patchSettings({ voiceActivationMode }),
                )}
              </div>

              <div className="skydive-settings-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Voice Replies</div>
                  <small className="skydive-settings-subtext">
                    Official Skydive is visual-first; opt into LFM3-Omni 24kHz speech replies.
                  </small>
                </div>
                {renderSelectControl<VoiceRepliesMode>(
                  'skydive-voice-replies',
                  'Voice Replies',
                  settings.voiceReplies,
                  [
                    { value: 'off', label: 'Off (Classic Visual)' },
                    { value: 'confirmations-only', label: 'Confirmations Only' },
                    { value: 'on', label: 'On (LFM3-Omni Speech)' },
                  ],
                  (voiceReplies) => patchSettings({ voiceReplies }),
                )}
              </div>

              <div className="skydive-settings-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Wake Phrase</div>
                  <small className="skydive-settings-subtext">
                    Hands-free wake trigger (prefix automatically stripped before planning).
                  </small>
                </div>
                <input
                  type="text"
                  data-testid="skydive-wake-phrase-input"
                  aria-label="Wake phrase"
                  value={wakePhrase}
                  onChange={(e) => onChangeWakePhrase?.(e.target.value)}
                  className="skydive-settings-control"
                  style={{ width: '165px', boxSizing: 'border-box', cursor: 'text' }}
                />
              </div>

              <div className="skydive-settings-row" data-testid="skydive-echo-gate-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Acoustic Echo Gate &amp; Noise Floor</div>
                  <small className="skydive-settings-subtext">
                    Suppresses mic bleed during 24 kHz TTS replies
                    {noiseFloorDb !== undefined ? ` · Floor ${Math.round(noiseFloorDb)} dBFS` : ''}.
                  </small>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    data-testid="skydive-calibrate-noise-btn"
                    disabled={isCalibratingNoise}
                    onClick={() => onCalibrateNoiseFloor?.()}
                    className="skydive-settings-action-btn"
                    style={{ fontSize: '12px', padding: '4px 9px' }}
                  >
                    <Mic size={12} aria-hidden="true" />
                    {isCalibratingNoise ? 'Calibrating…' : 'Calibrate'}
                  </button>
                  <input
                    type="checkbox"
                    aria-label="Enable acoustic echo gate"
                    checked={echoGateEnabled}
                    onChange={(e) => onToggleEchoGate?.(e.target.checked)}
                    style={{ width: 18, height: 18, accentColor: '#007AFF', cursor: 'pointer' }}
                  />
                </div>
              </div>

              <div className="skydive-settings-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Callout color</div>
                  <small className="skydive-settings-subtext">
                    Accent tint for Guide Mode visual callout cards and arrows.
                  </small>
                </div>
                <div
                  role="group"
                  aria-label="Guide callout accent color"
                  data-testid="skydive-callout-color-picker"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}
                >
                  {CALLOUT_ACCENT_SWATCHES.map((swatch) => {
                    const selected = (activeCalloutColor ?? null) === swatch.color;
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        data-testid={`skydive-callout-swatch-${swatch.id}`}
                        aria-label={swatch.color ? `${swatch.label} ${swatch.color}` : swatch.label}
                        aria-pressed={selected}
                        title={swatch.color ? `${swatch.label} (${swatch.color})` : swatch.label}
                        onClick={() => handleSelectCalloutColor(swatch.color)}
                        style={{
                          width: '22px',
                          height: '22px',
                          borderRadius: '50%',
                          padding: 0,
                          border: selected
                            ? '2px solid var(--skydive-settings-accent)'
                            : '1px solid var(--skydive-settings-field)',
                          boxShadow: selected
                            ? '0 0 0 2px var(--skydive-settings-sheet-bg) inset'
                            : undefined,
                          background:
                            swatch.color ??
                            (resolvedTheme === 'dark'
                              ? 'linear-gradient(135deg, rgba(255,255,255,0.28), rgba(40,44,54,0.92))'
                              : 'linear-gradient(135deg, #FFFFFF, #DCE5F2)'),
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="skydive-settings-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Appearance</div>
                </div>
                {renderSelectControl<ThemeMode>(
                  'skydive-theme-mode',
                  'Theme',
                  settings.theme,
                  [
                    { value: 'system', label: 'System' },
                    { value: 'light', label: 'Light' },
                    { value: 'dark', label: 'Dark' },
                  ],
                  (nextTheme) => patchSettings({ theme: nextTheme }),
                )}
              </div>

              <div className="skydive-settings-row">
                <div>
                  <div style={{ fontWeight: 500 }}>Perimeter Edge Aura</div>
                  <small className="skydive-settings-subtext">
                    Disabled by default for authentic OpenAI Skydive look.
                  </small>
                </div>
                <input
                  type="checkbox"
                  aria-label="Enable perimeter screen-edge aura"
                  checked={settings.showPerimeterAura}
                  onChange={(e) => patchSettings({ showPerimeterAura: e.target.checked })}
                  style={{ width: 18, height: 18, accentColor: '#007AFF', cursor: 'pointer' }}
                />
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            TAB 2: MODELS & PROVIDERS (5 Presets, Local Status, 3-Role 29 Providers)
           ================================================================ */}
        {currentTab === 'providers' && (
          <div data-testid="skydive-tab-providers" style={{ paddingTop: '8px' }}>
            {/* 5 One-Click Presets */}
            <div style={{ marginBottom: '16px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '8px',
                }}
              >
                <span style={{ fontSize: '12.5px', fontWeight: 620 }}>
                  One-Click Composable Presets
                </span>
                <span style={{ fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                  29 built-in providers · zero vendor lock-in
                </span>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: '8px',
                }}
              >
                {ROUTER_PRESET_CARDS.map((preset, presetIdx) => {
                  const active = settings.activePresetId === preset.id;
                  const isHero = presetIdx === 0;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`skydive-preset-${preset.id}`}
                      onClick={() => handleApplyPreset(preset.id)}
                      style={{
                        gridColumn: isHero ? '1 / -1' : undefined,
                        textAlign: 'left',
                        padding: isHero ? '11px 14px' : '10px 12px',
                        borderRadius: '12px',
                        border: active
                          ? '1.5px solid var(--skydive-settings-accent)'
                          : '1px solid var(--skydive-settings-rule)',
                        background: active
                          ? resolvedTheme === 'dark'
                            ? 'rgba(74, 168, 255, 0.12)'
                            : 'rgba(0, 122, 255, 0.06)'
                          : 'var(--skydive-settings-action)',
                        color: 'var(--skydive-settings-text)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '6px',
                        }}
                      >
                        <span style={{ fontSize: '12.5px', fontWeight: 620 }}>{preset.name}</span>
                        {active && <Check size={13} color="#007AFF" aria-hidden="true" />}
                      </div>
                      <span
                        style={{
                          fontSize: '11px',
                          color: 'var(--skydive-settings-muted)',
                          lineHeight: 1.35,
                        }}
                      >
                        {preset.subtitle}
                      </span>
                      <div style={{ marginTop: '4px', display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 700,
                            padding: '1px 6px',
                            borderRadius: '999px',
                            background: preset.costLabel.includes('FREE') ? aa.emeraldBg : aa.indigoBg,
                            color: preset.costLabel.includes('FREE') ? aa.emerald : aa.indigo,
                          }}
                        >
                          {preset.costLabel}
                        </span>
                        <span
                          style={{
                            fontSize: '10px',
                            fontWeight: 600,
                            color: 'var(--skydive-settings-muted)',
                          }}
                        >
                          {preset.badge}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live Local Server Status Pills + One-Click Auto-Discover Local & Env */}
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                border: '1px solid var(--skydive-settings-rule)',
                marginBottom: '16px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  marginBottom: '8px',
                }}
              >
                <span style={{ fontSize: '12.5px', fontWeight: 600 }}>Local Runtimes Auto-Discovery</span>
                <button
                  type="button"
                  data-testid="skydive-auto-discover-btn"
                  disabled={effectiveDiscovering}
                  onClick={() => {
                    if (!onDiscoverProviders) return;
                    setLocalDiscovering(true);
                    void Promise.resolve(onDiscoverProviders())
                      .then((summary) => {
                        if (summary) {
                          setLocalDiscoverySummary(summary);
                        }
                      })
                      .finally(() => setLocalDiscovering(false));
                  }}
                  className="skydive-settings-action-btn"
                  style={{ padding: '4px 9px', fontSize: '12px' }}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  {effectiveDiscovering ? 'Scanning…' : 'Auto-Discover Local & Env'}
                </button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {LOCAL_SERVER_KINDS.map((kind) => {
                  const meta = findProviderMeta(kind)!;
                  const status = statusByKind.get(kind) ?? statusByKind.get(meta.id);
                  const online = Boolean(status?.ok);
                  return (
                    <button
                      key={kind}
                      type="button"
                      data-testid={`skydive-local-status-${kind}`}
                      onClick={() => setSelectedConfigProviderId(meta.id)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '4px 10px',
                        borderRadius: '999px',
                        border: '1px solid var(--skydive-settings-field)',
                        background: 'var(--skydive-settings-bg)',
                        color: 'var(--skydive-settings-text)',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: '7px',
                          height: '7px',
                          borderRadius: '50%',
                          background: online ? '#10B981' : '#71717A',
                        }}
                      />
                      <span>{meta.label}</span>
                      {online && status && (
                        <span style={{ fontSize: '11px', color: 'var(--skydive-settings-muted)' }}>
                          {status.latencyMs}ms · {status.modelsCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {activeDiscoverySummary && (
                <div
                  data-testid="skydive-discovery-summary-card"
                  style={{
                    marginTop: '10px',
                    padding: '9px 11px',
                    borderRadius: '10px',
                    background: 'var(--skydive-settings-action)',
                    border: '1px solid var(--skydive-settings-rule)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'grid', gap: '3px', minWidth: 0 }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '12.5px', fontWeight: 620 }}>
                        Recommended: {activeDiscoverySummary.recommendedPresetLabel}
                      </span>
                      <span
                        style={{
                          fontSize: '10.5px',
                          fontWeight: 700,
                          padding: '1px 7px',
                          borderRadius: '999px',
                          background: activeDiscoverySummary.estimatedMonthlyCostLabel.includes('$0')
                            ? aa.emeraldBg
                            : aa.indigoBg,
                          color: activeDiscoverySummary.estimatedMonthlyCostLabel.includes('$0')
                            ? aa.emerald
                            : aa.indigo,
                        }}
                      >
                        {activeDiscoverySummary.estimatedMonthlyCostLabel}
                      </span>
                    </div>
                    <div style={{ fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                      {activeDiscoverySummary.localRuntimes.filter((r) => r.online).length} local{' '}
                      {activeDiscoverySummary.localRuntimes.filter((r) => r.online).length === 1
                        ? 'runtime'
                        : 'runtimes'}{' '}
                      online · {activeDiscoverySummary.configuredCloudEnvCount} cloud env{' '}
                      {activeDiscoverySummary.configuredCloudEnvCount === 1 ? 'var' : 'vars'} detected
                      (zero secrets displayed)
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="skydive-apply-recommended-btn"
                    onClick={() => {
                      onApplyRecommendedPreset?.(activeDiscoverySummary.recommendedPresetId);
                      const known = ROUTER_PRESET_CARDS.find(
                        (c) => c.id === activeDiscoverySummary.recommendedPresetId,
                      );
                      if (known) {
                        handleApplyPreset(known.id);
                      }
                    }}
                    style={{
                      flex: 'none',
                      padding: '5px 12px',
                      borderRadius: '9px',
                      border: 0,
                      background: aa.ctaBg,
                      color: '#FFFFFF',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Apply Recommended
                  </button>
                </div>
              )}
            </div>

            {/* Independent 3-Role Selectors across all 29 Providers */}
            <div style={{ marginBottom: '16px' }}>
              <div style={{ fontSize: '12.5px', fontWeight: 600, marginBottom: '8px' }}>
                Independent 3-Role Routing (All {PROVIDER_CATALOG_METADATA.length} Providers)
              </div>

              {(
                [
                  {
                    roleKey: 'voice',
                    label: 'Role A · Voice / Omni',
                    providerField: 'voiceProviderId',
                    modelField: 'voiceModel',
                  },
                  {
                    roleKey: 'planner',
                    label: 'Role B · Planner & Vision',
                    providerField: 'plannerProviderId',
                    modelField: 'plannerModel',
                  },
                  {
                    roleKey: 'grounder',
                    label: 'Role C · GUI Grounder',
                    providerField: 'grounderProviderId',
                    modelField: 'grounderModel',
                  },
                ] as const
              ).map((role) => {
                const currentProviderId = settings.roleAssignments[role.providerField];
                const currentModel = settings.roleAssignments[role.modelField];
                const meta = findProviderMeta(currentProviderId);
                const resolvedProviderValue = meta?.id ?? currentProviderId;
                const roleModels = discoveredModels.filter(
                  (m) =>
                    m.providerId === currentProviderId ||
                    (meta && (m.providerId === meta.id || m.providerKind === meta.kind)),
                );
                const suggestions = Array.from(
                  new Set([
                    ...roleModels.map((m) => m.id),
                    ...(meta?.recommendedModels ?? []),
                  ]),
                );

                const localProviders = PROVIDER_CATALOG_METADATA.filter((p) => p.category === 'local');
                const freeCloudProviders = PROVIDER_CATALOG_METADATA.filter(
                  (p) => p.category === 'free-cloud',
                );
                const byokProviders = PROVIDER_CATALOG_METADATA.filter(
                  (p) => p.category !== 'local' && p.category !== 'free-cloud',
                );

                return (
                  <div
                    key={role.roleKey}
                    data-testid={`skydive-role-${role.roleKey}`}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '150px minmax(150px, 0.9fr) minmax(225px, 1.35fr)',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 0',
                      borderTop: '1px solid var(--skydive-settings-rule)',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '12.5px', fontWeight: 560 }}>{role.label}</div>
                      {meta?.freeTier && (
                        <span style={{ fontSize: '10.5px', color: aa.emerald, fontWeight: 650 }}>
                          {meta.requiresApiKey ? '$0.00 FREE TIER' : 'FREE · NO KEY'}
                        </span>
                      )}
                    </div>

                    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: '100%' }}>
                      <select
                        aria-label={`${role.label} provider`}
                        value={resolvedProviderValue}
                        onChange={(e) => {
                          const nextMeta = findProviderMeta(e.target.value);
                          setSelectedConfigProviderId(nextMeta?.id ?? e.target.value);
                          setSavedConfigNotice(null);
                          patchSettings({
                            activePresetId: 'custom',
                            roleAssignments: {
                              ...settings.roleAssignments,
                              [role.providerField]: nextMeta?.id ?? e.target.value,
                              [role.modelField]: nextMeta?.recommendedModels[0] ?? currentModel,
                            },
                          });
                        }}
                        className="skydive-settings-control"
                        style={{ ...selectStyle, width: '100%', fontSize: '12.5px' }}
                      >
                        <optgroup label="Local & Browser (No Key Needed)">
                          {localProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Free Cloud Tier">
                          {freeCloudProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label} (Free)
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Cloud & Enterprise (BYOK / Custom)">
                          {byokProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label} {p.freeTier ? '(Free)' : '(BYOK)'}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <ChevronDown
                        size={14}
                        aria-hidden="true"
                        style={{
                          position: 'absolute',
                          right: '9px',
                          pointerEvents: 'none',
                          color: 'var(--skydive-settings-muted)',
                        }}
                      />
                    </span>

                    <ModelSelectorCombo
                      ariaLabel={`${role.label} model`}
                      value={currentModel}
                      options={suggestions}
                      placeholder="Select or type model ID"
                      onChange={(nextModel) =>
                        patchSettings({
                          activePresetId: 'custom',
                          roleAssignments: {
                            ...settings.roleAssignments,
                            [role.modelField]: nextModel,
                          },
                        })
                      }
                    />
                  </div>
                );
              })}
            </div>

            {/* Provider Endpoint, API Key & Connection Test */}
            <div
              style={{
                padding: '12px',
                borderRadius: '12px',
                background: 'var(--skydive-settings-action)',
                border: '1px solid var(--skydive-settings-rule)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  marginBottom: '10px',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
                  <KeyRound size={14} aria-hidden="true" />
                  <span style={{ fontSize: '13px', fontWeight: 600 }}>
                    Configure Provider: {selectedProviderMeta.label}
                  </span>
                  <span
                    style={{
                      fontSize: '10.5px',
                      padding: '1px 7px',
                      borderRadius: '999px',
                      background: selectedProviderMeta.freeTier
                        ? aa.emeraldBg
                        : 'rgba(113, 113, 122, 0.18)',
                      color: selectedProviderMeta.freeTier
                        ? aa.emerald
                        : 'var(--skydive-settings-muted)',
                      fontWeight: 650,
                    }}
                  >
                    {selectedProviderMeta.badge}
                  </span>
                  {!selectedProviderMeta.requiresApiKey && (
                    <span
                      style={{
                        fontSize: '10.5px',
                        padding: '1px 7px',
                        borderRadius: '999px',
                        background: aa.emeraldBg,
                        color: aa.emerald,
                        fontWeight: 650,
                      }}
                    >
                      No key needed
                    </span>
                  )}
                  {selectedProviderMeta.requiresApiKey &&
                    (selectedProviderConfig.hasApiKey || localSavedKeyIds[selectedProviderMeta.id]) && (
                      <span
                        style={{
                          fontSize: '10.5px',
                          padding: '1px 7px',
                          borderRadius: '999px',
                          background: aa.emeraldBg,
                          color: aa.emerald,
                          fontWeight: 650,
                        }}
                      >
                        Key saved
                      </span>
                    )}
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <button
                    type="button"
                    data-testid="skydive-provider-save-use-btn"
                    onClick={() => handleSaveAndUseProvider(true)}
                    className="skydive-settings-control"
                    style={{
                      fontSize: '12px',
                      padding: '4px 10px',
                      background: aa.ctaBg,
                      color: '#FFFFFF',
                      border: 0,
                      fontWeight: 600,
                    }}
                  >
                    {selectedProviderMeta.requiresApiKey ? 'Save & Use' : 'Use Provider'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveAndUseProvider(false)}
                    className="skydive-settings-control"
                    style={{ fontSize: '12px', padding: '4px 10px' }}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (draftApiKey.trim()) {
                        handleSaveAndUseProvider(false);
                      } else {
                        setSavedConfigNotice(`Testing ${selectedProviderMeta.label}…`);
                        onTestProvider?.(selectedProviderMeta.id);
                      }
                    }}
                    className="skydive-settings-control"
                    style={{ fontSize: '12px', padding: '4px 10px' }}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    Test
                  </button>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: selectedProviderMeta.requiresApiKey ? '1fr 1fr' : '1fr',
                  gap: '8px',
                }}
              >
                <div>
                  <label
                    htmlFor="skydive-provider-baseurl"
                    style={{ display: 'block', fontSize: '11.5px', color: 'var(--skydive-settings-muted)', marginBottom: 4 }}
                  >
                    Base URL
                  </label>
                  <input
                    id="skydive-provider-baseurl"
                    type="url"
                    value={draftBaseUrl}
                    onChange={(e) => {
                      setDraftBaseUrl(e.target.value);
                      setSavedConfigNotice(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveAndUseProvider(false);
                    }}
                    className="skydive-settings-control"
                    style={{ width: '100%', boxSizing: 'border-box', cursor: 'text' }}
                  />
                </div>

                {selectedProviderMeta.requiresApiKey && (
                  <div>
                    <label
                      htmlFor="skydive-provider-apikey"
                      style={{ display: 'block', fontSize: '11.5px', color: 'var(--skydive-settings-muted)', marginBottom: 4 }}
                    >
                      API Key (Click Save &amp; Use)
                    </label>
                    <input
                      id="skydive-provider-apikey"
                      type="password"
                      autoComplete="off"
                      placeholder={
                        selectedProviderConfig.hasApiKey || localSavedKeyIds[selectedProviderMeta.id]
                          ? 'Saved locally (paste to replace)'
                          : 'sk-… / AIza… / gsk_…'
                      }
                      value={draftApiKey}
                      onChange={(e) => setDraftApiKey(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSaveAndUseProvider(true);
                      }}
                      className="skydive-settings-control"
                      style={{ width: '100%', boxSizing: 'border-box', cursor: 'text' }}
                    />
                  </div>
                )}
              </div>

              {selectedProviderMeta.kind === 'llama-cpp' && (
                <div
                  style={{
                    marginTop: '8px',
                    fontSize: '11.5px',
                    color: 'var(--skydive-settings-muted)',
                    lineHeight: 1.4,
                  }}
                >
                  Zero keys needed: run <code>./scripts/setup-lfm3.sh</code> to auto-start LFM3-Omni-2B
                  with automatic <strong>Vulkan GPU offload</strong> (works on AMD Polaris RX 470/480/570/580,
                  RDNA &amp; Intel — no ROCm required).
                </div>
              )}

              {(() => {
                const st =
                  statusByKind.get(selectedProviderMeta.id) ??
                  statusByKind.get(selectedProviderMeta.kind);
                if (!savedConfigNotice && !st) return null;
                return (
                  <div
                    data-testid="skydive-provider-status-line"
                    style={{
                      marginTop: '8px',
                      fontSize: '11.5px',
                      color:
                        st && !st.ok
                          ? '#F05252'
                          : st?.ok
                            ? aa.emerald
                            : 'var(--skydive-settings-muted)',
                    }}
                  >
                    {st?.ok
                      ? `Connected in ${st.latencyMs} ms${st.modelsCount ? ` (${st.modelsCount} models available)` : ''}`
                      : st && !st.ok && st.error
                        ? `Error: ${st.error}`
                        : savedConfigNotice}
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* ================================================================
            TAB 3: SAFETY & PRIVACY (Blackout Zones, Never List, Deterministic Gate)
           ================================================================ */}
        {currentTab === 'safety' && (
          <div data-testid="skydive-tab-safety">
            <div className="skydive-settings-row">
              <div>
                <div style={{ fontWeight: 500 }}>Safety Preset</div>
                <small className="skydive-settings-subtext">
                  Deterministic pre-action gate runs before clicks reach OS input drivers.
                </small>
              </div>
              {renderSelectControl<SafetyPreset>(
                'skydive-safety-preset',
                'Safety preset',
                settings.safetyPreset,
                [
                  { value: 'strict', label: 'Strict' },
                  { value: 'balanced', label: 'Balanced' },
                  { value: 'power-user', label: 'Power User' },
                ],
                (safetyPreset) => patchSettings({ safetyPreset }),
              )}
            </div>

            <div className="skydive-settings-row">
              <div>
                <div style={{ fontWeight: 500 }}>Hard Physical Takeover Lock</div>
                <small className="skydive-settings-subtext">
                  Moving your mouse (&gt;24px) or pressing Esc×2 immediately pauses Skydive.
                </small>
              </div>
              <input
                type="checkbox"
                aria-label="Hard Physical Takeover Lock"
                checked={settings.hardTakeoverLock}
                onChange={(e) => patchSettings({ hardTakeoverLock: e.target.checked })}
                style={{ width: 18, height: 18, accentColor: '#007AFF', cursor: 'pointer' }}
              />
            </div>

            <div className="skydive-settings-row">
              <div>
                <div style={{ fontWeight: 500 }}>YubiKey / Safe Login Mode</div>
                <small className="skydive-settings-subtext">
                  Pause automatically whenever 2FA, passkey, or OS password prompts appear.
                </small>
              </div>
              <input
                type="checkbox"
                aria-label="YubiKey Safe Login Mode"
                checked={settings.yubikeySafeLoginMode}
                onChange={(e) => patchSettings({ yubikeySafeLoginMode: e.target.checked })}
                style={{ width: 18, height: 18, accentColor: '#007AFF', cursor: 'pointer' }}
              />
            </div>

            {/* On-Device Blackout Zones */}
            <div
              style={{
                marginTop: '14px',
                paddingTop: '12px',
                borderTop: '1px solid var(--skydive-settings-rule)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                <Lock size={14} color="#F59E0B" aria-hidden="true" />
                <span style={{ fontSize: '13px', fontWeight: 620 }}>
                  On-Device Privacy Blackout Zones
                </span>
              </div>
              <p style={{ margin: '0 0 10px', fontSize: '12px', color: 'var(--skydive-settings-muted)' }}>
                Masked in solid black inside local capture memory before pixels ever touch an LLM.
              </p>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}>
                {settings.blackoutZones.map((zone) => (
                  <label
                    key={zone.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '4px 9px',
                      borderRadius: '999px',
                      border: '1px solid var(--skydive-settings-field)',
                      background: zone.enabled
                        ? 'var(--skydive-settings-action)'
                        : 'transparent',
                      fontSize: '12px',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={zone.enabled}
                      onChange={() => handleToggleBlackoutZone(zone.id)}
                      style={{ accentColor: '#F59E0B' }}
                    />
                    <span>{zone.label}</span>
                    {zone.id.startsWith('custom-') && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          handleRemoveBlackoutZone(zone.id);
                        }}
                        aria-label={`Remove ${zone.label}`}
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: 'var(--skydive-settings-muted)',
                          cursor: 'pointer',
                          padding: 0,
                          display: 'inline-flex',
                        }}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    )}
                  </label>
                ))}
              </div>

              {/* Add custom blackout rule */}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <select
                  aria-label="Blackout rule type"
                  value={newBlackoutKind}
                  onChange={(e) => setNewBlackoutKind(e.target.value as BlackoutZone['kind'])}
                  className="skydive-settings-control"
                >
                  <option value="app">App</option>
                  <option value="domain">Domain</option>
                  <option value="region">Screen Rect</option>
                </select>
                <input
                  type="text"
                  aria-label="Custom blackout app or domain"
                  placeholder="e.g. Incognito, *.chase.com, Signal"
                  value={newBlackoutLabel}
                  onChange={(e) => setNewBlackoutLabel(e.target.value)}
                  className="skydive-settings-control"
                  style={{ flex: 1, minWidth: '180px', cursor: 'text' }}
                />
                <button
                  type="button"
                  onClick={handleAddBlackoutZone}
                  className="skydive-settings-action-btn"
                >
                  <Plus size={13} aria-hidden="true" />
                  Add Zone
                </button>
              </div>
            </div>

            {/* Never List Pattern Editor */}
            <div
              style={{
                marginTop: '16px',
                paddingTop: '12px',
                borderTop: '1px solid var(--skydive-settings-rule)',
              }}
            >
              <div style={{ fontSize: '13px', fontWeight: 620, marginBottom: '8px' }}>
                Never List Patterns (Always Require Explicit Approval)
              </div>

              <div style={{ marginBottom: '10px' }}>
                <div style={{ fontSize: '12px', color: 'var(--skydive-settings-muted)', marginBottom: 4 }}>
                  UI Button / Element Regexes
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: 6 }}>
                  {settings.neverListUiPatterns.map((pat, idx) => (
                    <span
                      key={`ui-${idx}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '3px 8px',
                        borderRadius: '8px',
                        background: 'var(--skydive-settings-action)',
                        fontFamily: 'var(--skydive-font-mono)',
                        fontSize: '11px',
                        maxWidth: '100%',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 380 }}>
                        {pat}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove UI pattern ${idx + 1}`}
                        onClick={() =>
                          patchSettings({
                            neverListUiPatterns: settings.neverListUiPatterns.filter(
                              (_, i) => i !== idx,
                            ),
                          })
                        }
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: 'var(--skydive-settings-danger)',
                          cursor: 'pointer',
                          padding: 0,
                          display: 'inline-flex',
                        }}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input
                    type="text"
                    aria-label="Add UI Never List pattern"
                    placeholder="Add button pattern (e.g. Deploy to Prod)"
                    value={newNeverUiPattern}
                    onChange={(e) => setNewNeverUiPattern(e.target.value)}
                    className="skydive-settings-control"
                    style={{ flex: 1, cursor: 'text' }}
                  />
                  <button
                    type="button"
                    className="skydive-settings-action-btn"
                    onClick={() => {
                      const v = newNeverUiPattern.trim();
                      if (!v) return;
                      patchSettings({ neverListUiPatterns: [...settings.neverListUiPatterns, v] });
                      setNewNeverUiPattern('');
                    }}
                  >
                    <Plus size={13} aria-hidden="true" />
                    Add
                  </button>
                </div>
              </div>

              <div>
                <div style={{ fontSize: '12px', color: 'var(--skydive-settings-muted)', marginBottom: 4 }}>
                  Shell Command Regexes
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: 6 }}>
                  {settings.neverListShellPatterns.map((pat, idx) => (
                    <span
                      key={`sh-${idx}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '3px 8px',
                        borderRadius: '8px',
                        background: 'var(--skydive-settings-action)',
                        fontFamily: 'var(--skydive-font-mono)',
                        fontSize: '11px',
                      }}
                    >
                      <span>{pat}</span>
                      <button
                        type="button"
                        aria-label={`Remove shell pattern ${idx + 1}`}
                        onClick={() =>
                          patchSettings({
                            neverListShellPatterns: settings.neverListShellPatterns.filter(
                              (_, i) => i !== idx,
                            ),
                          })
                        }
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: 'var(--skydive-settings-danger)',
                          cursor: 'pointer',
                          padding: 0,
                          display: 'inline-flex',
                        }}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input
                    type="text"
                    aria-label="Add Shell Never List pattern"
                    placeholder="Add shell regex (e.g. terraform destroy)"
                    value={newNeverShellPattern}
                    onChange={(e) => setNewNeverShellPattern(e.target.value)}
                    className="skydive-settings-control"
                    style={{ flex: 1, cursor: 'text' }}
                  />
                  <button
                    type="button"
                    className="skydive-settings-action-btn"
                    onClick={() => {
                      const v = newNeverShellPattern.trim();
                      if (!v) return;
                      patchSettings({
                        neverListShellPatterns: [...settings.neverListShellPatterns, v],
                      });
                      setNewNeverShellPattern('');
                    }}
                  >
                    <Plus size={13} aria-hidden="true" />
                    Add
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            TAB 4: USAGE & TELEMETRY (Savings Advisor, Latency, Zero-Burn, Notice Preview)
           ================================================================ */}
        {currentTab === 'telemetry' && (
          <div data-testid="skydive-tab-telemetry" style={{ paddingTop: '8px' }}>
            {/* Live "Savings vs. OpenAI Skydive" & Fastest-Provider Advisor Card */}
            {(() => {
              const adv: Required<AdvisorSummary> = {
                ...DEFAULT_ADVISOR_SUMMARY,
                ...advisorSummary,
              };
              const spentLabel = isFreeActive
                ? '$0.00 spent'
                : `$${metrics.estimatedCostUsd.toFixed(2)} spent`;
              return (
                <div
                  data-testid="skydive-advisor-savings-card"
                  style={{
                    padding: '12px 14px',
                    borderRadius: '14px',
                    background:
                      resolvedTheme === 'dark'
                        ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.14), rgba(0, 122, 255, 0.14))'
                        : 'linear-gradient(135deg, rgba(16, 185, 129, 0.1), rgba(0, 122, 255, 0.08))',
                    border: '1px solid rgba(16, 185, 129, 0.34)',
                    marginBottom: '12px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span
                      style={{
                        fontSize: '13px',
                        fontWeight: 650,
                        color: aa.emerald,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <Sparkles size={14} aria-hidden="true" />
                      {spentLabel} · Up to ${adv.savingsPro500Usd}/mo saved vs. Skydive Pro
                    </span>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 620,
                        padding: '2px 8px',
                        borderRadius: '999px',
                        background: 'var(--skydive-settings-bg)',
                        border: '1px solid var(--skydive-settings-field)',
                      }}
                    >
                      ${adv.savingsPro100Usd}/mo vs Pro 100 · {adv.silenceBurnSavedPct}% silence-burn saved
                    </span>
                  </div>
                  <div
                    style={{
                      marginTop: '8px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '6px',
                      fontSize: '11.5px',
                    }}
                  >
                    {[
                      { role: 'Fastest Voice', label: adv.fastestVoice },
                      { role: 'Fastest Planner', label: adv.fastestPlanner },
                      { role: 'Fastest Grounder', label: adv.fastestGrounder },
                    ].map((r) => (
                      <span
                        key={r.role}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '3px 9px',
                          borderRadius: '999px',
                          background: 'var(--skydive-settings-bg)',
                          border: '1px solid var(--skydive-settings-rule)',
                        }}
                      >
                        <span style={{ color: 'var(--skydive-settings-muted)' }}>{r.role}:</span>
                        <strong style={{ fontWeight: 600 }}>{r.label}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Summary Metric Cards */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
                gap: '8px',
                marginBottom: '14px',
              }}
            >
              {[
                {
                  label: 'Session Cost',
                  value: isFreeActive ? '$0.00 FREE' : `$${metrics.estimatedCostUsd.toFixed(4)}`,
                  accent: isFreeActive ? aa.emerald : undefined,
                },
                {
                  label: 'End-to-End Latency',
                  value: `${metrics.lastLatencyMs ?? totalLatencyMs} ms`,
                },
                {
                  label: 'Active Session',
                  value: `${formatDuration(metrics.activeSeconds)} · ${metrics.currentFps} FPS`,
                },
                {
                  label: 'Tokens (In / Out)',
                  value: `${metrics.inputTokens.toLocaleString()} / ${metrics.outputTokens.toLocaleString()}`,
                },
              ].map((stat) => (
                <div
                  key={stat.label}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '12px',
                    background: 'var(--skydive-settings-action)',
                    border: '1px solid var(--skydive-settings-rule)',
                  }}
                >
                  <div style={{ fontSize: '11px', color: 'var(--skydive-settings-muted)' }}>
                    {stat.label}
                  </div>
                  <div
                    style={{
                      marginTop: '3px',
                      fontSize: '15px',
                      fontWeight: 650,
                      color: stat.accent ?? 'var(--skydive-settings-text)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {stat.value}
                  </div>
                </div>
              ))}
            </div>

            {/* Live Pipeline Latency Breakdown: VAD -> Prefill -> Model -> Ground -> Click */}
            <div
              style={{
                padding: '12px',
                borderRadius: '12px',
                border: '1px solid var(--skydive-settings-rule)',
                marginBottom: '14px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  marginBottom: '8px',
                }}
              >
                <span>Live Latency Breakdown</span>
                <span style={{ color: 'var(--skydive-settings-muted)' }}>{totalLatencyMs} ms total</span>
              </div>
              <div
                style={{
                  display: 'flex',
                  height: '10px',
                  borderRadius: '999px',
                  overflow: 'hidden',
                  gap: '2px',
                  marginBottom: '8px',
                }}
              >
                {[
                  { label: 'VAD', ms: latencyBreakdown.vadMs, color: '#38BDF8' },
                  { label: 'Prefill', ms: latencyBreakdown.prefillMs, color: '#818CF8' },
                  { label: 'Model', ms: latencyBreakdown.modelMs, color: '#007AFF' },
                  { label: 'Ground', ms: latencyBreakdown.groundMs, color: '#10B981' },
                  { label: 'Click', ms: latencyBreakdown.clickMs, color: '#F59E0B' },
                ].map((stage) => (
                  <div
                    key={stage.label}
                    title={`${stage.label}: ${stage.ms}ms`}
                    style={{
                      flexGrow: Math.max(1, stage.ms),
                      background: stage.color,
                      height: '100%',
                    }}
                  />
                ))}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11.5px' }}>
                <span>VAD {latencyBreakdown.vadMs}ms</span>
                <span>→ Prefill {latencyBreakdown.prefillMs}ms</span>
                <span>→ Model {latencyBreakdown.modelMs}ms</span>
                <span>→ Ground {latencyBreakdown.groundMs}ms</span>
                <span>→ Click {latencyBreakdown.clickMs}ms</span>
              </div>
            </div>

            {/* Zero-Silent-Burn Savings Counter */}
            <div
              data-testid="skydive-zero-burn-card"
              style={{
                padding: '12px',
                borderRadius: '12px',
                background: 'rgba(16, 185, 129, 0.08)',
                border: '1px solid rgba(16, 185, 129, 0.28)',
                marginBottom: '14px',
              }}
            >
              <div style={{ fontSize: '12.5px', fontWeight: 640, color: aa.emerald }}>
                Zero-Silent-Burn Savings
              </div>
              <div
                style={{
                  marginTop: '6px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '14px',
                  fontSize: '12.5px',
                }}
              >
                <span>
                  <strong>{zeroBurnStats.staticFramesSkipped.toLocaleString()}</strong> duplicate
                  frames skipped
                </span>
                <span>
                  <strong>{zeroBurnStats.silentAudioSecondsSkipped}s</strong> silence gated locally
                </span>
                <span>
                  <strong>~{zeroBurnStats.estimatedTokensSaved.toLocaleString()}</strong> tokens
                  saved
                </span>
              </div>
            </div>

            {/* Usage Notice Banner Preview */}
            <div
              style={{
                padding: '12px',
                borderRadius: '12px',
                border: '1px solid var(--skydive-settings-rule)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  marginBottom: '10px',
                }}
              >
                <span style={{ fontSize: '12.5px', fontWeight: 600 }}>Usage Notice Banner Preview</span>
                <div style={{ display: 'inline-flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="skydive-settings-action-btn"
                    style={{ fontSize: '11.5px', padding: '4px 9px' }}
                    onClick={() => setPreviewNoticeMode('toast-30')}
                  >
                    20s Toast
                  </button>
                  <button
                    type="button"
                    className="skydive-settings-action-btn"
                    style={{ fontSize: '11.5px', padding: '4px 9px' }}
                    onClick={() => setPreviewNoticeMode('pause-50')}
                  >
                    50% Pause Card
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'center', padding: '6px 0' }}>
                <UsageNoticeToast
                  notice={previewNotice}
                  theme={resolvedTheme}
                  positioning="relative"
                  onDismiss={() => setPreviewNoticeMode('none')}
                  onContinue={() => setPreviewNoticeMode('toast-30')}
                  onStop={() => setPreviewNoticeMode('none')}
                />
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            TAB 5: TOOLS & MCP (MCP Server Registry + Sandboxed Shell Fast-Path)
           ================================================================ */}
        {currentTab === 'tools' && (
          <div data-testid="skydive-tab-tools">
            {/* Sandboxed Shell Fast-Path Toggle */}
            <div className="skydive-settings-row">
              <div>
                <div style={{ fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Terminal size={14} aria-hidden="true" />
                  Sandboxed Shell &amp; Filesystem Fast-Path
                </div>
                <small className="skydive-settings-subtext">
                  Workspace-jailed shell, fs, and clipboard tools with API-key env scrubbing and
                  SafetyGate approval (~60× faster than GUI clicking).
                </small>
              </div>
              <input
                type="checkbox"
                aria-label="Enable Sandboxed Shell Fast-Path"
                checked={shellFastPathEnabled}
                onChange={(e) => onToggleShellFastPath?.(e.target.checked)}
                style={{ width: 18, height: 18, accentColor: '#007AFF', cursor: 'pointer' }}
              />
            </div>

            {/* Configured MCP Servers List */}
            <div
              style={{
                marginTop: '14px',
                paddingTop: '12px',
                borderTop: '1px solid var(--skydive-settings-rule)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '8px',
                }}
              >
                <span style={{ fontSize: '13px', fontWeight: 620 }}>
                  MCP Servers ({mcpServers.length})
                </span>
                <span style={{ fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                  JSON-RPC 2.0 · stdio &amp; Streamable HTTP
                </span>
              </div>

              {mcpServers.length === 0 ? (
                <div
                  style={{
                    padding: '14px 12px',
                    borderRadius: '12px',
                    background: 'var(--skydive-settings-action)',
                    fontSize: '12.5px',
                    color: 'var(--skydive-settings-muted)',
                    marginBottom: '12px',
                  }}
                >
                  No MCP servers added yet. Add a local stdio command or Streamable HTTP endpoint
                  below.
                </div>
              ) : (
                <div style={{ display: 'grid', gap: '8px', marginBottom: '12px' }}>
                  {mcpServers.map((srv) => (
                    <div
                      key={srv.id}
                      data-testid={`skydive-settings-mcp-${srv.id}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        padding: '10px 12px',
                        borderRadius: '12px',
                        background: 'var(--skydive-settings-action)',
                        border: '1px solid var(--skydive-settings-rule)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontWeight: 600 }}>
                          <span
                            aria-hidden="true"
                            style={{
                              width: '8px',
                              height: '8px',
                              borderRadius: '50%',
                              background:
                                srv.status === 'connected'
                                  ? '#10B981'
                                  : srv.status === 'error'
                                    ? '#EF4444'
                                    : '#F59E0B',
                            }}
                          />
                          <span>{srv.name}</span>
                          <span
                            style={{
                              fontSize: '10px',
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: '999px',
                              background: 'var(--skydive-settings-bg)',
                              border: '1px solid var(--skydive-settings-field)',
                            }}
                          >
                            {srv.transport.toUpperCase()}
                          </span>
                          <span style={{ fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                            {srv.toolCount} tools
                          </span>
                        </div>
                        <div
                          style={{
                            marginTop: '2px',
                            fontSize: '11.5px',
                            fontFamily: 'var(--skydive-font-mono)',
                            color: 'var(--skydive-settings-muted)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {srv.commandOrUrl}
                        </div>
                      </div>

                      <div style={{ display: 'inline-flex', gap: '6px', flexShrink: 0 }}>
                        {onReconnectMcpServer && (
                          <button
                            type="button"
                            onClick={() => onReconnectMcpServer(srv.id)}
                            className="skydive-settings-control"
                            style={{ fontSize: '12px', padding: '4px 9px' }}
                          >
                            <RefreshCw size={11} aria-hidden="true" />
                            Reconnect
                          </button>
                        )}
                        {onRemoveMcpServer && (
                          <button
                            type="button"
                            onClick={() => onRemoveMcpServer(srv.id)}
                            aria-label={`Remove MCP server ${srv.name}`}
                            className="skydive-settings-action-btn skydive-settings-danger-btn"
                            style={{ padding: '5px 8px' }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Add MCP Server Form */}
              <div
                data-testid="skydive-add-mcp-form"
                style={{
                  padding: '12px',
                  borderRadius: '12px',
                  border: '1px solid var(--skydive-settings-rule)',
                  background: 'var(--skydive-settings-action)',
                }}
              >
                <div style={{ fontSize: '12.5px', fontWeight: 600, marginBottom: '8px' }}>
                  Add MCP Server
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 110px 1.6fr auto',
                    gap: '8px',
                    alignItems: 'center',
                  }}
                >
                  <input
                    type="text"
                    aria-label="MCP server name"
                    placeholder="Name (e.g. github)"
                    value={newMcpName}
                    onChange={(e) => setNewMcpName(e.target.value)}
                    className="skydive-settings-control"
                    style={{ width: '100%', boxSizing: 'border-box', cursor: 'text' }}
                  />
                  <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: '100%' }}>
                    <select
                      aria-label="MCP transport"
                      value={newMcpTransport}
                      onChange={(e) => setNewMcpTransport(e.target.value as 'stdio' | 'http')}
                      className="skydive-settings-control"
                      style={{ ...selectStyle, width: '100%' }}
                    >
                      <option value="stdio">stdio</option>
                      <option value="http">http</option>
                    </select>
                    <ChevronDown
                      size={14}
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        right: '9px',
                        pointerEvents: 'none',
                        color: 'var(--skydive-settings-muted)',
                      }}
                    />
                  </span>
                  <input
                    type="text"
                    aria-label="MCP command or URL"
                    placeholder={
                      newMcpTransport === 'stdio'
                        ? 'npx -y @modelcontextprotocol/server-filesystem'
                        : 'https://mcp.example.com/sse'
                    }
                    value={newMcpTarget}
                    onChange={(e) => setNewMcpTarget(e.target.value)}
                    className="skydive-settings-control"
                    style={{ width: '100%', boxSizing: 'border-box', cursor: 'text' }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const name = newMcpName.trim();
                      const commandOrUrl = newMcpTarget.trim();
                      if (!name || !commandOrUrl) return;
                      onAddMcpServer?.({ name, transport: newMcpTransport, commandOrUrl });
                      setNewMcpName('');
                      setNewMcpTarget('');
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '6px 12px',
                      borderRadius: '10px',
                      border: 0,
                      background: aa.ctaBg,
                      color: '#FFFFFF',
                      fontSize: '12.5px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <Plus size={13} aria-hidden="true" />
                    Add
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (!modal) {
    return panelContent;
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className="skydive-native-dialog"
      onPointerDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === dialogRef.current;
      }}
      onClick={(e) => {
        if (pointerDownOnBackdropRef.current && e.target === dialogRef.current) {
          onClose?.();
        }
        pointerDownOnBackdropRef.current = false;
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose?.();
      }}
    >
      {panelContent}
    </dialog>
  );
};
