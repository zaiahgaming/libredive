import { useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Cpu,
  HelpCircle,
  Play,
  Plug,
  Radio,
  RefreshCw,
  Rocket,
  Sparkles,
  Volume2,
  VolumeX,
  Wand2,
} from 'lucide-react';
import {
  DEFAULT_DAEMON_WS_URL,
  type ProviderKind,
  type RouterPresetId,
} from '@libredive/shared';
import {
  PROVIDER_CATALOG,
  listPresetProfiles,
  getProviderCatalogEntry,
} from '@libredive/providers';
import type {
  DirectProviderEndpoint,
  ProviderDiscoverySnapshot,
  SandboxBackendMode,
} from '../engine/SandboxAgentController.js';
import { STUDIO_SCENES, type StudioSceneId } from './scenes.js';

export interface StudioInspectorProps {
  open: boolean;
  cleanMode: boolean;
  activeSceneId: StudioSceneId | null;
  activePresetId: RouterPresetId;
  backendMode: SandboxBackendMode;
  daemonConnected: boolean;
  initialDaemonAuthToken?: string;
  sfxEnabled: boolean;
  discovery: ProviderDiscoverySnapshot;
  onToggleOpen: () => void;
  onToggleSfx: () => void;
  onStartTour: () => void;
  onOpenCheatsheet: () => void;
  onOpenOnboarding: () => void;
  onOpenTimelineDrawer: () => void;
  onSelectScene: (id: StudioSceneId) => void;
  onRunQuickPrompt: (prompt: string) => void;
  onConnectDaemon: (url: string, authToken?: string) => void;
  onDisconnectDaemon: () => void;
  onSelectPreset: (presetId: RouterPresetId) => void;
  onDiscoverProviders: () => void;
  onConfigureDirectProvider: (endpoint: DirectProviderEndpoint) => void;
  onUseDemoBrain: () => void;
}

const QUICK_DEMO_COMMANDS = [
  { label: 'Photo: Color + Warmth + Zoom', prompt: 'Add color and boost warmth, then zoom in' },
  { label: 'Photo: Mask Guide (White)', prompt: 'Tell me how to mask the branch' },
  { label: 'Photo: Turn Callout Green', prompt: 'change the background of the text to green' },
  { label: 'Premiere: Cut 15:50', prompt: 'Put the playhead at 15:50 and cut' },
  { label: 'Premiere: Export Sequence', prompt: 'Export sequence as "I Love Me"' },
  { label: 'Mail: Send (Safety Gate!)', prompt: 'Send email to Leah' },
  { label: 'Vault: Test Blackout', prompt: 'Check my bank password in vault' },
  { label: 'Guide: Hike Elevation Bands', prompt: 'Overlay 5-day hike elevation bands' },
];

const ALL_29_PROVIDERS = Object.values(PROVIDER_CATALOG);
const ALL_5_PRESETS = listPresetProfiles();

export function StudioInspector({
  open,
  cleanMode,
  activeSceneId,
  activePresetId,
  backendMode,
  daemonConnected,
  initialDaemonAuthToken = '',
  sfxEnabled,
  discovery,
  onToggleOpen,
  onToggleSfx,
  onStartTour,
  onOpenCheatsheet,
  onOpenOnboarding,
  onOpenTimelineDrawer,
  onSelectScene,
  onRunQuickPrompt,
  onConnectDaemon,
  onDisconnectDaemon,
  onSelectPreset,
  onDiscoverProviders,
  onConfigureDirectProvider,
  onUseDemoBrain,
}: StudioInspectorProps) {
  const [tab, setTab] = useState<'scenes' | 'prompts' | 'backend'>('scenes');
  const [wsUrl, setWsUrl] = useState<string>(DEFAULT_DAEMON_WS_URL);
  const [daemonToken, setDaemonToken] = useState<string>(initialDaemonAuthToken);
  const [directProvider, setDirectProvider] = useState<ProviderKind>('llama-cpp');
  const initialEntry = getProviderCatalogEntry('llama-cpp');
  const [directUrl, setDirectUrl] = useState<string>(initialEntry.defaultBaseUrl ?? 'http://127.0.0.1:9931/v1');
  const [directModel, setDirectModel] = useState<string>(
    initialEntry.defaultModels[0]?.id ?? 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
  );
  const [directKey, setDirectKey] = useState<string>('');

  if (cleanMode && !open) {
    return null;
  }

  const handleSelectProviderKind = (kind: ProviderKind) => {
    setDirectProvider(kind);
    const entry = getProviderCatalogEntry(kind);
    setDirectUrl(entry.defaultBaseUrl ?? '');
    setDirectModel(entry.defaultModels[0]?.id ?? '');
  };

  const selectedEntry = getProviderCatalogEntry(directProvider);

  return (
    <div
      data-testid="frame-fidelity-studio"
      className="fixed bottom-3.5 left-3.5 z-[9990] flex flex-col items-start gap-2"
    >
      {open && (
        <aside
          aria-label="Frame-Fidelity Studio Inspector"
          className="w-[368px] max-h-[74vh] rounded-[16px] bg-[#14161b]/94 text-white border border-white/14 shadow-[0_20px_54px_rgba(0,0,0,0.48)] backdrop-blur-2xl flex flex-col overflow-hidden"
        >
          {/* Header */}
          <div className="px-3.5 py-2.5 border-b border-white/10 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Camera className="w-4 h-4 text-[#4aa8ff]" />
              <span className="text-[12.5px] font-semibold tracking-tight">
                Frame-Fidelity Studio
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onOpenCheatsheet}
                title="Keyboard Shortcuts (⌘/)"
                aria-label="Open keyboard shortcuts cheatsheet"
                className="p-1 rounded text-white/65 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onToggleSfx}
                title={sfxEnabled ? 'Mute Liquid Glass UI chimes' : 'Enable Liquid Glass UI chimes'}
                aria-label={sfxEnabled ? 'Mute UI chimes' : 'Enable UI chimes'}
                className={`p-1 rounded cursor-pointer ${
                  sfxEnabled
                    ? 'text-[#4aa8ff] hover:bg-white/10'
                    : 'text-white/45 hover:bg-white/10'
                }`}
              >
                {sfxEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={onToggleOpen}
                className="p-1 rounded hover:bg-white/10 text-white/65 cursor-pointer"
                aria-label="Collapse Studio Inspector"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Wave 5 Quick Surfaces Bar (Onboarding Wizard + Timeline & Routines Drawer) */}
          <div className="px-2.5 pt-2 pb-1.5 border-b border-white/8 flex items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="flex-1 py-1.5 px-2 rounded-[8px] bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 flex items-center justify-center gap-1.5 font-medium cursor-pointer"
            >
              <Rocket className="w-3.5 h-3.5 text-[#4aa8ff]" />
              Setup Wizard
            </button>
            <button
              type="button"
              onClick={onOpenTimelineDrawer}
              className="flex-1 py-1.5 px-2 rounded-[8px] bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 flex items-center justify-center gap-1.5 font-medium cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              Timeline &amp; MCP
            </button>
          </div>

          {/* Sub-tabs */}
          <div className="grid grid-cols-3 gap-1 p-1.5 bg-black/25 border-b border-white/8 text-[11px] font-medium">
            <button
              type="button"
              onClick={() => setTab('scenes')}
              className={`py-1.5 rounded-[8px] flex items-center justify-center gap-1 cursor-pointer ${
                tab === 'scenes' ? 'bg-[#216ee9] text-white' : 'text-white/65 hover:bg-white/8'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              {STUDIO_SCENES.length} Scenes
            </button>
            <button
              type="button"
              onClick={() => setTab('prompts')}
              className={`py-1.5 rounded-[8px] flex items-center justify-center gap-1 cursor-pointer ${
                tab === 'prompts' ? 'bg-[#216ee9] text-white' : 'text-white/65 hover:bg-white/8'
              }`}
            >
              <Wand2 className="w-3 h-3" />
              Live Demos
            </button>
            <button
              type="button"
              onClick={() => setTab('backend')}
              className={`py-1.5 rounded-[8px] flex items-center justify-center gap-1 cursor-pointer ${
                tab === 'backend' ? 'bg-[#216ee9] text-white' : 'text-white/65 hover:bg-white/8'
              }`}
            >
              <Cpu className="w-3 h-3" />
              29 Providers
            </button>
          </div>

          {/* Body */}
          <div className="p-3 overflow-y-auto space-y-2.5">
            {tab === 'scenes' && (
              <>
                <p className="text-[11px] text-white/55 leading-relaxed">
                  1-click switch across all 12 official OpenAI Skydive UI states + 3 Wave 5 surfaces (via{' '}
                  <code className="font-mono text-[#7fd4ff]">?scene=&lt;id&gt;</code>).
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  {STUDIO_SCENES.map((scene) => {
                    const active = activeSceneId === scene.id;
                    return (
                      <button
                        key={scene.id}
                        type="button"
                        onClick={() => onSelectScene(scene.id)}
                        title={scene.description}
                        className={`text-left px-2.5 py-2 rounded-[9px] border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#216ee9]/28 border-[#4aa8ff] text-white'
                            : 'bg-white/[0.04] border-white/8 text-white/80 hover:bg-white/[0.09]'
                        }`}
                      >
                        <div className="text-[11.5px] font-semibold truncate">{scene.label}</div>
                        <div className="text-[9.5px] font-mono text-white/45 truncate">
                          ?scene={scene.id}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {tab === 'prompts' && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-white/55">
                  Run real animated Bezier cursor, slider drags, Guide callouts, or Safety Gate interception:
                </p>
                {QUICK_DEMO_COMMANDS.map((cmd) => (
                  <button
                    key={cmd.label}
                    type="button"
                    onClick={() => onRunQuickPrompt(cmd.prompt)}
                    className="w-full text-left px-2.5 py-2 rounded-[9px] bg-white/[0.05] hover:bg-white/[0.11] border border-white/8 flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-semibold text-white truncate">{cmd.label}</div>
                      <div className="text-[10.5px] text-white/50 truncate">&ldquo;{cmd.prompt}&rdquo;</div>
                    </div>
                    <Play className="w-3.5 h-3.5 shrink-0 text-[#4aa8ff]" />
                  </button>
                ))}
              </div>
            )}

            {tab === 'backend' && (
              <div className="space-y-3 text-[11.5px]">
                {/* Mode 1: Built-In Demo Brain */}
                <div className="rounded-[10px] bg-white/[0.04] border border-white/10 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Interactive Local Demo Brain</span>
                    <button
                      type="button"
                      onClick={onUseDemoBrain}
                      className={`px-2 py-0.5 rounded text-[10.5px] font-semibold cursor-pointer ${
                        backendMode === 'demo-local'
                          ? 'bg-emerald-500/25 text-emerald-300'
                          : 'bg-white/10 text-white/70 hover:bg-white/15'
                      }`}
                    >
                      {backendMode === 'demo-local' ? 'Active' : 'Use'}
                    </button>
                  </div>
                  <p className="text-[10.5px] text-white/55">
                    Zero-setup deterministic command parser &amp; animated desktop actuation ($0.00).
                  </p>
                </div>

                {/* 5 One-Click Router Presets from @libredive/providers */}
                <div className="rounded-[10px] bg-white/[0.04] border border-white/10 p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">5 One-Click Router Presets</span>
                    <span className="text-[10px] font-mono text-emerald-300">
                      {ALL_29_PROVIDERS.length} providers
                    </span>
                  </div>
                  <div className="space-y-1">
                    {ALL_5_PRESETS.map((preset) => {
                      const active = activePresetId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => onSelectPreset(preset.id)}
                          className={`w-full text-left px-2 py-1.5 rounded-[7px] border flex items-center justify-between gap-2 cursor-pointer ${
                            active
                              ? 'bg-[#216ee9]/28 border-[#4aa8ff] text-white'
                              : 'bg-black/25 border-white/8 text-white/80 hover:bg-white/[0.08]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold truncate">{preset.name}</div>
                            <div className="text-[9.5px] text-white/50 truncate">
                              {preset.roles.roleB_planner.model}
                            </div>
                          </div>
                          <span className="text-[9.5px] font-mono shrink-0 text-emerald-300">
                            {preset.requiresApiKey ? 'BYOK' : '$0.00'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Live Local Probing & Honest WebGPU LFM3-Omni Status */}
                <div className="rounded-[10px] bg-white/[0.04] border border-white/10 p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">Local Servers &amp; WebGPU</span>
                    <button
                      type="button"
                      onClick={onDiscoverProviders}
                      disabled={discovery.isDiscovering}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/18 text-[10.5px] text-white cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${discovery.isDiscovering ? 'animate-spin' : ''}`}
                      />
                      {discovery.isDiscovering ? 'Probing…' : 'Probe Local'}
                    </button>
                  </div>
                  <div className="px-2 py-1.5 rounded bg-black/25 space-y-0.5">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span>WebGPU LFM3-Omni-2B (In-Browser)</span>
                      <span
                        className={`font-mono font-semibold ${
                          discovery.webGpuAvailable ? 'text-emerald-400' : 'text-amber-300'
                        }`}
                      >
                        {discovery.webGpuAvailable ? 'READY' : 'FALLBACK'}
                      </span>
                    </div>
                    {discovery.webGpuProbe?.reason && !discovery.webGpuProbe.supported && (
                      <div className="text-[9.5px] text-white/45 truncate" title={discovery.webGpuProbe.reason}>
                        {discovery.webGpuProbe.reason}
                      </div>
                    )}
                  </div>
                  {discovery.statuses.length > 0 && (
                    <div className="grid grid-cols-2 gap-1 max-h-[86px] overflow-y-auto">
                      {discovery.statuses.map((st) => (
                        <div
                          key={st.providerId}
                          className="flex items-center justify-between px-2 py-1 rounded bg-black/25 text-[10px]"
                        >
                          <span className="truncate text-white/80">{st.kind}</span>
                          <span
                            className={`font-mono ${
                              st.ok ? 'text-emerald-400' : 'text-white/40'
                            }`}
                          >
                            {st.ok ? `${st.modelsCount}m` : 'off'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Mode 2: Live LibreDive Daemon WS */}
                <div className="rounded-[10px] bg-white/[0.04] border border-white/10 p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <Radio className="w-3.5 h-3.5 text-[#4aa8ff]" />
                      Local LibreDive Daemon
                    </span>
                    <span
                      className={`text-[10px] font-mono ${
                        daemonConnected ? 'text-emerald-400' : 'text-white/45'
                      }`}
                    >
                      {daemonConnected ? 'CONNECTED' : 'OFFLINE'}
                    </span>
                  </div>
                  <input
                    type="text"
                    aria-label="Daemon WebSocket URL"
                    value={wsUrl}
                    onChange={(e) => setWsUrl(e.target.value)}
                    placeholder="ws://127.0.0.1:43120/ws"
                    className="w-full rounded-[7px] bg-black/40 border border-white/12 px-2.5 py-1.5 font-mono text-[11px] text-white focus:outline-none focus:border-[#4aa8ff]"
                  />
                  <input
                    type="password"
                    aria-label="Daemon Auth Token"
                    autoComplete="off"
                    value={daemonToken}
                    onChange={(e) => setDaemonToken(e.target.value)}
                    placeholder="Daemon Auth Token (Bearer)"
                    className="w-full rounded-[7px] bg-black/40 border border-white/12 px-2.5 py-1.5 font-mono text-[11px] text-white focus:outline-none focus:border-[#4aa8ff]"
                  />
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => onConnectDaemon(wsUrl, daemonToken || undefined)}
                      className="flex-1 py-1.5 rounded-[7px] bg-[#216ee9] hover:bg-[#1a5fd0] text-white font-medium cursor-pointer"
                    >
                      Connect WS
                    </button>
                    {daemonConnected && (
                      <button
                        type="button"
                        onClick={onDisconnectDaemon}
                        className="px-2.5 py-1.5 rounded-[7px] bg-white/10 hover:bg-white/15 text-white cursor-pointer"
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>

                {/* Mode 3: Direct Browser Multi-Provider Selector (All 29 Providers from PROVIDER_CATALOG) */}
                <div className="rounded-[10px] bg-white/[0.04] border border-white/10 p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <Plug className="w-3.5 h-3.5 text-amber-400" />
                      Direct Browser Provider ({ALL_29_PROVIDERS.length})
                    </span>
                    {selectedEntry.freeBadge && (
                      <span className="text-[9.5px] font-mono text-emerald-300">
                        {selectedEntry.freeBadge}
                      </span>
                    )}
                  </div>
                  <select
                    aria-label="Direct provider"
                    value={directProvider}
                    onChange={(e) => handleSelectProviderKind(e.target.value as ProviderKind)}
                    className="w-full rounded-[7px] bg-black/40 border border-white/12 px-2 py-1.5 text-[11px] text-white"
                  >
                    {ALL_29_PROVIDERS.map((entry) => (
                      <option key={entry.kind} value={entry.kind}>
                        {entry.label}
                        {entry.isLocal ? ' [Local]' : entry.isFreeTier ? ' [Free Tier]' : ''}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    aria-label="Base URL"
                    value={directUrl}
                    onChange={(e) => setDirectUrl(e.target.value)}
                    placeholder="Base URL"
                    className="w-full rounded-[7px] bg-black/40 border border-white/12 px-2.5 py-1 font-mono text-[10.5px] text-white"
                  />
                  <input
                    type="text"
                    aria-label="Model ID"
                    value={directModel}
                    onChange={(e) => setDirectModel(e.target.value)}
                    placeholder="Model ID"
                    className="w-full rounded-[7px] bg-black/40 border border-white/12 px-2.5 py-1 font-mono text-[10.5px] text-white"
                  />
                  <input
                    type="password"
                    aria-label="Optional API Key"
                    value={directKey}
                    onChange={(e) => setDirectKey(e.target.value)}
                    placeholder={
                      selectedEntry.authScheme === 'none'
                        ? 'No API key required (100% local)'
                        : `API Key (${selectedEntry.apiKeyEnvVar ?? 'BYOK'})`
                    }
                    className="w-full rounded-[7px] bg-black/40 border border-white/12 px-2.5 py-1 font-mono text-[10.5px] text-white"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onConfigureDirectProvider({
                        provider: directProvider,
                        baseUrl: directUrl || undefined,
                        model: directModel,
                        apiKey: directKey || undefined,
                      })
                    }
                    className="w-full py-1.5 rounded-[7px] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-semibold cursor-pointer"
                  >
                    Activate Direct Provider (Router)
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Discreet Bottom-Left Toggle & Guided Tour Toolbar (strictly hidden when ?clean=1) */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#14161b]/82 hover:bg-[#14161b]/95 text-white border border-white/18 backdrop-blur-xl px-3 py-1.5 text-[11.5px] font-medium shadow-lg cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF]"
        >
          <Camera className="w-3.5 h-3.5 text-[#4aa8ff]" aria-hidden="true" />
          <span>Studio</span>
          {activeSceneId && (
            <span className="text-[10px] font-mono text-[#7fd4ff] opacity-90">• {activeSceneId}</span>
          )}
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          data-testid="studio-guided-tour-btn"
          onClick={onStartTour}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#0062CC] hover:bg-[#0052AD] text-white border border-white/20 backdrop-blur-xl px-3 py-1.5 text-[11.5px] font-semibold shadow-lg cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#4AA8FF]"
        >
          <Compass className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Guided Tour</span>
        </button>
      </div>
    </div>
  );
}
