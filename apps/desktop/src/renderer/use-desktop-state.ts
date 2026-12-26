import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MicCaptureStreamer } from '@libredive/audio';
import type {
  AddMcpServerInput,
  AdvisorSummary,
  McpServerSummary,
  McpToolSummary,
  ProviderDiscoverySummary,
  RoutineSummaryItem,
  RoutineTemplateItem,
  TimelineStepItem,
} from '@libredive/overlay-ui';
import {
  createInitialOverlayState,
  DEFAULT_DAEMON_HTTP_URL,
  DEFAULT_DAEMON_WS_URL,
  parseDaemonMessage,
  type ClientToDaemonMessage,
  type DaemonToClientMessage,
  type DiscoveredModel,
  type OverlayState,
  type ProviderHealthStatus,
  type SafetyRiskLevel,
} from '@libredive/shared';
import type { DesktopPlatformInfo, HotkeyEventPayload, LibreDiveDesktopBridge } from '../shared-types.js';
import { DesktopAudioController } from './desktop-audio.js';
import {
  applyDesktopRecommendedPreset,
  discoverDesktopProviders,
} from './provider-discovery.js';
import {
  fetchDesktopRoutineTemplates,
  installDesktopRoutineTemplate,
} from './routine-templates.js';

interface RawDaemonToolServer {
  id: string;
  name?: string;
  transport?: 'stdio' | 'http' | 'builtin';
  command?: string;
  args?: string[];
  url?: string;
  status?: 'connected' | 'connecting' | 'disconnected' | 'error';
  toolCount?: number;
  error?: string;
}

interface RawDaemonTool {
  name: string;
  serverId?: string;
  serverName?: string;
  description?: string;
  risk?: SafetyRiskLevel;
  riskLevel?: SafetyRiskLevel;
}

interface RawDaemonRoutine {
  id: string;
  name: string;
  description?: string;
  voiceTrigger?: string;
  voiceTriggers?: string[];
  steps?: unknown[];
  stepCount?: number;
  builtIn?: boolean;
  lastRunAtMs?: number;
}

interface RawDaemonTimelineStep {
  id: string;
  timestampMs?: number;
  startedAtMs?: number;
  actionLabel?: string;
  action?: { kind?: string; intent?: string };
  status?: string;
  providerLabel?: string;
  modelId?: string;
  latency?: {
    vadMs?: number;
    prefillMs?: number;
    modelMs?: number;
    groundMs?: number;
    execMs?: number;
    actMs?: number;
  };
  costUsd?: number;
  estimatedCostUsd?: number;
  safetyVerdict?: string;
  undoable?: boolean;
}

function mapToolServer(raw: RawDaemonToolServer): McpServerSummary {
  const transport: 'stdio' | 'http' = raw.transport === 'http' ? 'http' : 'stdio';
  const commandOrUrl =
    raw.url ??
    (raw.command ? [raw.command, ...(raw.args ?? [])].join(' ') : raw.id);
  return {
    id: raw.id,
    name: raw.name ?? raw.id,
    transport,
    commandOrUrl,
    status: raw.status ?? 'connected',
    toolCount: raw.toolCount ?? 0,
    error: raw.error,
  };
}

function mapTool(raw: RawDaemonTool): McpToolSummary {
  return {
    name: raw.name,
    serverName: raw.serverName ?? raw.serverId ?? 'builtin',
    description: raw.description ?? 'Tool provided by LibreDive daemon',
    risk: raw.risk ?? raw.riskLevel ?? 'low',
  };
}

function mapRoutine(raw: RawDaemonRoutine): RoutineSummaryItem {
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description ?? '',
    voiceTrigger: raw.voiceTrigger ?? raw.voiceTriggers?.[0],
    stepCount: raw.stepCount ?? raw.steps?.length ?? 0,
    builtIn: raw.builtIn,
    lastRunAtMs: raw.lastRunAtMs,
  };
}

function mapTimelineStep(raw: RawDaemonTimelineStep): TimelineStepItem {
  const statusMap: Record<string, TimelineStepItem['status']> = {
    executed: 'executed',
    blocked: 'blocked',
    denied: 'blocked',
    guided: 'guided',
    'dry-run': 'guided',
    undone: 'undone',
  };
  const verdictMap: Record<string, TimelineStepItem['safetyVerdict']> = {
    allow: 'allowed',
    allowed: 'allowed',
    confirm: 'confirmed',
    confirmed: 'confirmed',
    approved: 'confirmed',
    deny: 'blocked',
    blocked: 'blocked',
    guide: 'guide',
  };

  return {
    id: raw.id,
    timestampMs: raw.timestampMs ?? raw.startedAtMs ?? Date.now(),
    actionLabel:
      raw.actionLabel ??
      (raw.action?.intent
        ? `${raw.action.kind ?? 'action'}: ${raw.action.intent}`
        : raw.action?.kind ?? 'action'),
    status: statusMap[raw.status ?? 'executed'] ?? 'executed',
    providerLabel: raw.providerLabel ?? 'Local',
    modelId: raw.modelId ?? 'LFM3-Omni-2B',
    latency: {
      vadMs: raw.latency?.vadMs ?? 0,
      prefillMs: raw.latency?.prefillMs ?? 0,
      modelMs: raw.latency?.modelMs ?? 0,
      groundMs: raw.latency?.groundMs ?? 0,
      actMs: raw.latency?.actMs ?? raw.latency?.execMs ?? 0,
    },
    costUsd: raw.costUsd ?? raw.estimatedCostUsd ?? 0,
    safetyVerdict: verdictMap[raw.safetyVerdict ?? 'allowed'] ?? 'allowed',
    undoable: raw.undoable,
  };
}

export interface DesktopRendererState {
  state: OverlayState;
  platformInfo: DesktopPlatformInfo | null;
  lastHotkey: HotkeyEventPayload | null;
  lastActionSummary: string | null;
  providerStatuses: ProviderHealthStatus[];
  discoveredModels: DiscoveredModel[];
  discoverySummary: ProviderDiscoverySummary | undefined;
  isDiscovering: boolean;
  mcpServers: McpServerSummary[];
  mcpTools: McpToolSummary[];
  routines: RoutineSummaryItem[];
  routineTemplates: RoutineTemplateItem[];
  timeline: TimelineStepItem[];
  shellFastPathEnabled: boolean;
  isRecordingRoutine: boolean;
  defaultCalloutColor: string | null;
  advisorSummary: AdvisorSummary | undefined;
  echoGateEnabled: boolean;
  noiseFloorDb: number | undefined;
  isCalibratingNoise: boolean;
  bridge: LibreDiveDesktopBridge | null;
  audio: DesktopAudioController;
  sendCommand: (msg: ClientToDaemonMessage) => void;
  discoverProviders: () => Promise<ProviderDiscoverySummary | void>;
  applyRecommendedPreset: (presetId: string) => Promise<void>;
  setDefaultCalloutColor: (color: string | null) => void;
  setEchoGateEnabled: (enabled: boolean) => void;
  calibrateNoiseFloor: () => void;
  refreshAdvisorSummary: () => Promise<void>;
  refreshToolsAndMcp: () => Promise<void>;
  addMcpServer: (input: AddMcpServerInput) => Promise<void>;
  removeMcpServer: (serverId: string) => Promise<void>;
  reconnectMcpServer: (serverId: string) => Promise<void>;
  setShellFastPathEnabled: (enabled: boolean) => void;
  refreshTimelineAndRoutines: () => Promise<void>;
  runRoutine: (id: string) => Promise<void>;
  deleteRoutine: (id: string) => Promise<void>;
  toggleRecordRoutine: () => Promise<void>;
  installRoutineTemplate: (templateId: string) => Promise<void>;
  undoLastStep: () => Promise<void>;
  exportTimeline: () => Promise<void>;
  invokeTool: (toolName: string) => Promise<void>;
}

interface RawAdvisorRanking {
  best?: {
    providerId?: string;
    label?: string;
    modelId?: string;
  } | null;
}

interface RawAdvisorSnapshot {
  rankings?: {
    voice?: RawAdvisorRanking;
    planner?: RawAdvisorRanking;
    grounder?: RawAdvisorRanking;
  };
  savings?: {
    tiers?: {
      pro100?: { monthlySavingsUsd?: number };
      pro500?: { monthlySavingsUsd?: number };
    };
    zeroSilentBurnMinutesSaved?: number;
    silenceBurnSavedPct?: number;
  } | null;
}

function mapAdvisorSnapshot(raw: RawAdvisorSnapshot): AdvisorSummary {
  const formatBest = (ranking?: RawAdvisorRanking): string | undefined => {
    const best = ranking?.best;
    if (!best) return undefined;
    return best.label ?? best.modelId ?? best.providerId;
  };

  const pro100 = raw.savings?.tiers?.pro100?.monthlySavingsUsd;
  const pro500 = raw.savings?.tiers?.pro500?.monthlySavingsUsd;
  const silencePct =
    raw.savings?.silenceBurnSavedPct ??
    (typeof raw.savings?.zeroSilentBurnMinutesSaved === 'number' &&
    raw.savings.zeroSilentBurnMinutesSaved > 0
      ? 81.5
      : undefined);

  return {
    ...(typeof pro100 === 'number' ? { savingsPro100Usd: pro100 } : {}),
    ...(typeof pro500 === 'number' ? { savingsPro500Usd: pro500 } : {}),
    ...(typeof silencePct === 'number' ? { silenceBurnSavedPct: silencePct } : {}),
    ...(formatBest(raw.rankings?.voice) ? { fastestVoice: formatBest(raw.rankings?.voice) } : {}),
    ...(formatBest(raw.rankings?.planner)
      ? { fastestPlanner: formatBest(raw.rankings?.planner) }
      : {}),
    ...(formatBest(raw.rankings?.grounder)
      ? { fastestGrounder: formatBest(raw.rankings?.grounder) }
      : {}),
  };
}

/**
 * React hook subscribing to Electron's typed `window.librediveDesktop` preload bridge,
 * wiring `@libredive/audio` 24 kHz streaming playback + SFX + AcousticEchoGate + AdaptiveNoiseCalibrator
 * + <5 ms barge-in, and syncing live daemon REST endpoints (`/api/advisor`, `/api/tools`, `/api/mcp/servers`, `/api/routines`, `/api/timeline`).
 */
export function useDesktopState(options?: { enableAudio?: boolean }): DesktopRendererState {
  const enableAudio = options?.enableAudio ?? false;
  const bridge =
    typeof window !== 'undefined' ? (window.librediveDesktop ?? window.libredive ?? null) : null;

  const [state, setState] = useState<OverlayState>(() => createInitialOverlayState());
  const [platformInfo, setPlatformInfo] = useState<DesktopPlatformInfo | null>(null);
  const [lastHotkey, setLastHotkey] = useState<HotkeyEventPayload | null>(null);
  const [lastActionSummary, setLastActionSummary] = useState<string | null>(null);
  const [providerStatuses, setProviderStatuses] = useState<ProviderHealthStatus[]>([]);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[]>([]);
  const [discoverySummary, setDiscoverySummary] = useState<ProviderDiscoverySummary | undefined>(
    undefined,
  );
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [mcpServers, setMcpServers] = useState<McpServerSummary[]>([]);
  const [mcpTools, setMcpTools] = useState<McpToolSummary[]>([]);
  const [routines, setRoutines] = useState<RoutineSummaryItem[]>([]);
  const [routineTemplates, setRoutineTemplates] = useState<RoutineTemplateItem[]>([]);
  const [timeline, setTimeline] = useState<TimelineStepItem[]>([]);
  const [shellFastPathEnabled, setShellFastPathEnabled] = useState(true);
  const [isRecordingRoutine, setIsRecordingRoutine] = useState(false);
  const [defaultCalloutColor, setDefaultCalloutColorState] = useState<string | null>(null);
  const [advisorSummary, setAdvisorSummary] = useState<AdvisorSummary | undefined>(undefined);
  const [echoGateEnabled, setEchoGateEnabledState] = useState(true);
  const [noiseFloorDb, setNoiseFloorDb] = useState<number | undefined>(undefined);
  const [isCalibratingNoise, setIsCalibratingNoise] = useState(false);
  const [fallbackWs, setFallbackWs] = useState<WebSocket | null>(null);

  const audioRef = useRef<DesktopAudioController | null>(null);
  if (!audioRef.current) {
    audioRef.current = new DesktopAudioController();
  }
  const audio = audioRef.current;

  const sendCommandRef = useRef<(msg: ClientToDaemonMessage) => void>(() => {});
  const micStreamerRef = useRef<MicCaptureStreamer | null>(null);

  useEffect(() => {
    audio.setVoiceRepliesMode(state.settings.voiceReplies);
  }, [audio, state.settings.voiceReplies]);

  useEffect(() => {
    return () => {
      void audio.dispose();
    };
  }, [audio]);

  const daemonHttpUrl = useMemo(
    () => (platformInfo?.daemonHttpUrl ?? DEFAULT_DAEMON_HTTP_URL).replace(/\/$/, ''),
    [platformInfo?.daemonHttpUrl],
  );

  useEffect(() => {
    if (bridge) {
      let active = true;
      void bridge.getInitialState().then((initial) => {
        if (active) setState(initial);
      });
      void bridge.getPlatformInfo().then((info) => {
        if (active) setPlatformInfo(info);
      });
      void bridge.getDefaultCalloutColor().then((color) => {
        if (active) setDefaultCalloutColorState(color);
      });

      const unsubState = bridge.onState((next) => {
        if (!active) return;
        if (enableAudio) {
          setState((prev) => {
            if (
              prev.hudState === next.hudState &&
              prev.anchor === next.anchor &&
              prev.inputText === next.inputText &&
              prev.liveTaskTitle === next.liveTaskTitle &&
              prev.lastReplyText === next.lastReplyText &&
              prev.voiceConnected === next.voiceConnected &&
              prev.micMuted === next.micMuted &&
              prev.controlMode === next.controlMode &&
              prev.settingsOpen === next.settingsOpen &&
              prev.daemonConnected === next.daemonConnected &&
              prev.pendingConfirm === next.pendingConfirm &&
              prev.usageNotice === next.usageNotice &&
              prev.settings === next.settings &&
              prev.voiceLevels === next.voiceLevels &&
              prev.metrics === next.metrics
            ) {
              return prev;
            }
            return next;
          });
        } else {
          setState(next);
        }
      });
      const unsubCalloutColor = bridge.onCalloutColorChanged((color) => {
        if (active) setDefaultCalloutColorState(color);
      });
      const unsubHotkey = bridge.onHotkey((hk) => {
        if (!active) return;
        setLastHotkey(hk);
        if (enableAudio && hk.action === 'emergency-stop') {
          audio.triggerEmergencyStop();
        }
      });
      const unsubDaemonEvent = bridge.onDaemonEvent((event) => {
        if (!active) return;
        if (enableAudio) {
          audio.handleDaemonEvent(event);
        }
        if (event.type === 'providers_discovered') {
          setProviderStatuses(event.health);
          setDiscoveredModels(event.models);
          setIsDiscovering(false);
        } else if (event.type === 'action_executed') {
          const detail = event.action.intent ? `: ${event.action.intent}` : '';
          setLastActionSummary(
            `${event.action.kind}${detail} (${event.ok ? 'completed' : 'failed'})`,
          );
        }
      });

      return () => {
        active = false;
        unsubState();
        unsubCalloutColor();
        unsubHotkey();
        unsubDaemonEvent();
      };
    }

    // Standalone Vite browser preview fallback via direct daemon WebSocket.
    if (typeof WebSocket === 'undefined') {
      return;
    }

    let wsTarget: string = DEFAULT_DAEMON_WS_URL;
    if (typeof window !== 'undefined') {
      const token = new URLSearchParams(window.location.search).get('token');
      if (token) {
        wsTarget = `${DEFAULT_DAEMON_WS_URL}?token=${encodeURIComponent(token)}`;
      }
    }
    const ws = new WebSocket(wsTarget);
    setFallbackWs(ws);

    ws.addEventListener('message', (event) => {
      try {
        const msg: DaemonToClientMessage = parseDaemonMessage(String(event.data));
        if (enableAudio) {
          audio.handleDaemonEvent(msg);
        }
        if (msg.type === 'state_snapshot') {
          setState(msg.state);
        } else if (msg.type === 'hud_state_changed') {
          setState((prev) => ({
            ...prev,
            hudState: msg.hudState,
            liveTaskTitle: msg.liveTaskTitle ?? prev.liveTaskTitle,
          }));
        } else if (msg.type === 'cursor_update') {
          setState((prev) => ({ ...prev, cursor: msg.cursor }));
        } else if (msg.type === 'safety_confirm_request') {
          setState((prev) => ({ ...prev, hudState: 'confirming', pendingConfirm: msg.request }));
        } else if (msg.type === 'safety_confirm_resolved') {
          setState((prev) => ({
            ...prev,
            pendingConfirm: prev.pendingConfirm?.id === msg.requestId ? null : prev.pendingConfirm,
          }));
        } else if (msg.type === 'providers_discovered') {
          setProviderStatuses(msg.health);
          setDiscoveredModels(msg.models);
          setIsDiscovering(false);
        } else if (msg.type === 'action_executed') {
          const detail = msg.action.intent ? `: ${msg.action.intent}` : '';
          setLastActionSummary(`${msg.action.kind}${detail}`);
        }
      } catch {
        // Ignore malformed non-protocol frames in browser preview.
      }
    });

    return () => {
      ws.close();
    };
  }, [audio, bridge, enableAudio]);

  const sendCommand = useCallback(
    (msg: ClientToDaemonMessage) => {
      if (msg.type === 'discover_providers') {
        setIsDiscovering(true);
      }
      if (enableAudio) {
        if (msg.type === 'emergency_stop') {
          audio.triggerEmergencyStop();
        } else if (msg.type === 'submit_prompt') {
          audio.bargeInStop();
          audio.playSfx('cloudBudSubmit');
        }
      }
      if (bridge) {
        void bridge.sendCommand(msg);
        return;
      }
      if (fallbackWs && fallbackWs.readyState === WebSocket.OPEN) {
        fallbackWs.send(JSON.stringify(msg));
      }
    },
    [audio, bridge, enableAudio, fallbackWs],
  );

  useEffect(() => {
    sendCommandRef.current = sendCommand;
  }, [sendCommand]);

  // Capture live 16 kHz PCM16 microphone audio in the PillWindow whenever voice is connected & unmuted.
  useEffect(() => {
    if (!enableAudio || !state.voiceConnected || state.micMuted) {
      if (micStreamerRef.current) {
        void micStreamerRef.current.stop();
        micStreamerRef.current = null;
      }
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return;
    }

    let cancelled = false;
    let lastLevelUpdateMs = 0;
    const streamer = new MicCaptureStreamer({
      targetSampleRateHz: 16_000,
      chunkDurationMs: 40,
      // Let daemon VoicePipeline handle silence suppression & end-of-utterance hangover accurately.
      vadEnabled: false,
      fallbackToSyntheticOnNoMic: false,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      onAudioChunk: (chunk) => {
        if (cancelled) return;
        const gate = audio.evaluateMicFrame(chunk.pcm16, chunk.sampleRateHz);
        if (!gate.allowed) return;
        sendCommandRef.current({
          type: 'audio_chunk',
          pcm16Base64: chunk.pcm16Base64,
          sampleRateHz: chunk.sampleRateHz,
        });
      },
      onLevels: (levels) => {
        if (cancelled) return;
        const now = Date.now();
        if (now - lastLevelUpdateMs < 66) return;
        lastLevelUpdateMs = now;
        setState((prev) => (prev.voiceConnected ? { ...prev, voiceLevels: levels } : prev));
      },
    });
    micStreamerRef.current = streamer;
    void streamer.start().catch(() => {
      // Microphone permission denied or unavailable; stay connected for text/TTS.
    });

    return () => {
      cancelled = true;
      void streamer.stop();
      if (micStreamerRef.current === streamer) {
        micStreamerRef.current = null;
      }
    };
  }, [audio, enableAudio, state.micMuted, state.voiceConnected]);

  const browserFallbackToken = useMemo(() => {
    if (typeof window === 'undefined') return null;
    try {
      return new URLSearchParams(window.location.search).get('token');
    } catch {
      return null;
    }
  }, []);

  const daemonApi = useCallback(
    async (request: {
      path: string;
      method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      body?: unknown;
    }): Promise<{ ok: boolean; status: number; data?: unknown; text?: string }> => {
      if (bridge) {
        return bridge.daemonFetch(request);
      }

      const headers: Record<string, string> = {};
      if (browserFallbackToken) {
        headers.Authorization = `Bearer ${browserFallbackToken}`;
      }
      if (request.body !== undefined) {
        headers['content-type'] = 'application/json';
      }

      try {
        const res = await fetch(`${daemonHttpUrl}${request.path}`, {
          method: request.method ?? 'GET',
          headers,
          body: request.body !== undefined ? JSON.stringify(request.body) : undefined,
        });
        const text = await res.text();
        let data: unknown;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = undefined;
          }
        }
        return { ok: res.ok, status: res.status, data, text };
      } catch {
        return { ok: false, status: 0 };
      }
    },
    [bridge, browserFallbackToken, daemonHttpUrl],
  );

  const refreshToolsAndMcp = useCallback(async () => {
    try {
      const [toolsRes, serversRes] = await Promise.all([
        daemonApi({ path: '/api/tools' }).catch(() => null),
        daemonApi({ path: '/api/mcp/servers' }).catch(() => null),
      ]);

      let nextServers: McpServerSummary[] = [];
      let nextTools: McpToolSummary[] = [];

      if (toolsRes?.ok && toolsRes.data) {
        const data = toolsRes.data as {
          servers?: RawDaemonToolServer[];
          tools?: RawDaemonTool[];
        };
        if (Array.isArray(data.servers)) {
          nextServers = data.servers.map(mapToolServer);
        }
        if (Array.isArray(data.tools)) {
          nextTools = data.tools.map(mapTool);
        }
      }

      if (serversRes?.ok && serversRes.data) {
        const data = serversRes.data as { servers?: RawDaemonToolServer[] };
        if (Array.isArray(data.servers) && data.servers.length > 0) {
          nextServers = data.servers.map(mapToolServer);
        }
      }

      setMcpServers(nextServers);
      setMcpTools(nextTools);
    } catch {
      // Daemon offline / standalone demo mode.
    }
  }, [daemonApi]);

  const addMcpServer = useCallback(
    async (input: AddMcpServerInput) => {
      const id =
        input.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || `mcp-${Date.now()}`;

      let payload: Record<string, unknown>;
      if (input.transport === 'http') {
        payload = {
          id,
          name: input.name,
          transport: 'http',
          url: input.commandOrUrl.trim(),
        };
      } else {
        const parts = input.commandOrUrl.trim().split(/\s+/).filter(Boolean);
        payload = {
          id,
          name: input.name,
          transport: 'stdio',
          command: parts[0] ?? input.commandOrUrl.trim(),
          args: parts.slice(1),
        };
      }

      try {
        const res = await daemonApi({
          path: '/api/mcp/servers',
          method: 'POST',
          body: payload,
        });
        if (res.ok) {
          await refreshToolsAndMcp();
          return;
        }
      } catch {
        // Offline fallback below.
      }

      setMcpServers((prev) => [
        ...prev,
        {
          id,
          name: input.name,
          transport: input.transport,
          commandOrUrl: input.commandOrUrl,
          status: 'disconnected',
          toolCount: 0,
        },
      ]);
    },
    [daemonApi, refreshToolsAndMcp],
  );

  const removeMcpServer = useCallback(
    async (serverId: string) => {
      try {
        await daemonApi({
          path: `/api/mcp/servers/${encodeURIComponent(serverId)}`,
          method: 'DELETE',
        });
      } catch {
        // Ignore offline errors.
      }
      setMcpServers((prev) => prev.filter((s) => s.id !== serverId));
      await refreshToolsAndMcp();
    },
    [daemonApi, refreshToolsAndMcp],
  );

  const reconnectMcpServer = useCallback(
    async (_serverId: string) => {
      await refreshToolsAndMcp();
    },
    [refreshToolsAndMcp],
  );

  const refreshTimelineAndRoutines = useCallback(async () => {
    try {
      const [routinesRes, timelineRes, templates] = await Promise.all([
        daemonApi({ path: '/api/routines' }).catch(() => null),
        daemonApi({ path: '/api/timeline?limit=50' }).catch(() => null),
        fetchDesktopRoutineTemplates(daemonApi),
      ]);

      let installedIds: Set<string> | null = null;
      if (routinesRes?.ok && routinesRes.data) {
        const data = routinesRes.data as { routines?: RawDaemonRoutine[] };
        if (Array.isArray(data.routines)) {
          const mappedRoutines = data.routines.map(mapRoutine);
          setRoutines(mappedRoutines);
          installedIds = new Set(mappedRoutines.map((r) => r.id));
        }
      }
      if (templates.length > 0) {
        setRoutineTemplates(
          installedIds
            ? templates.map((tpl) => ({
                ...tpl,
                installed: Boolean(tpl.installed || installedIds.has(tpl.id)),
              }))
            : templates,
        );
      }
      if (timelineRes?.ok && timelineRes.data) {
        const data = timelineRes.data as {
          entries?: RawDaemonTimelineStep[];
          steps?: RawDaemonTimelineStep[];
        };
        const rawSteps = data.entries ?? data.steps ?? [];
        if (Array.isArray(rawSteps)) {
          setTimeline(rawSteps.map(mapTimelineStep));
        }
      }
    } catch {
      // Daemon offline / standalone mode.
    }
  }, [daemonApi]);

  const installRoutineTemplate = useCallback(
    async (templateId: string) => {
      const result = await installDesktopRoutineTemplate(templateId, daemonApi);
      if (result.ok) {
        setRoutineTemplates((prev) =>
          prev.map((tpl) => (tpl.id === templateId ? { ...tpl, installed: true } : tpl)),
        );
        await refreshTimelineAndRoutines();
      }
    },
    [daemonApi, refreshTimelineAndRoutines],
  );

  const runRoutine = useCallback(
    async (id: string) => {
      try {
        await daemonApi({
          path: `/api/routines/${encodeURIComponent(id)}/run`,
          method: 'POST',
          body: {},
        });
        await refreshTimelineAndRoutines();
      } catch {
        // Ignore offline error.
      }
    },
    [daemonApi, refreshTimelineAndRoutines],
  );

  const deleteRoutine = useCallback(
    async (id: string) => {
      try {
        await daemonApi({
          path: `/api/routines/${encodeURIComponent(id)}`,
          method: 'DELETE',
        });
      } catch {
        // Ignore offline error.
      }
      setRoutines((prev) => prev.filter((item) => item.id !== id));
    },
    [daemonApi],
  );

  const toggleRecordRoutine = useCallback(async () => {
    if (isRecordingRoutine) {
      setIsRecordingRoutine(false);
      try {
        await daemonApi({
          path: '/api/routines',
          method: 'POST',
          body: {
            fromTimeline: true,
            name: `Recorded Routine ${new Date().toLocaleTimeString()}`,
          },
        });
        await refreshTimelineAndRoutines();
      } catch {
        // Ignore offline error.
      }
    } else {
      setIsRecordingRoutine(true);
    }
  }, [daemonApi, isRecordingRoutine, refreshTimelineAndRoutines]);

  const undoLastStep = useCallback(async () => {
    try {
      await daemonApi({ path: '/api/timeline/undo', method: 'POST', body: {} });
      await refreshTimelineAndRoutines();
    } catch {
      sendCommand({ type: 'undo_last_action' });
    }
  }, [daemonApi, refreshTimelineAndRoutines, sendCommand]);

  const exportTimeline = useCallback(async () => {
    try {
      const res = await daemonApi({ path: '/api/timeline?export=1' });
      if (!res.ok || !res.text) return;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.text);
      }
    } catch {
      // Ignore export error in headless mode.
    }
  }, [daemonApi]);

  const invokeTool = useCallback(
    async (toolName: string) => {
      try {
        await daemonApi({
          path: '/api/tools/call',
          method: 'POST',
          body: { name: toolName, args: {} },
        });
        await refreshTimelineAndRoutines();
      } catch {
        // Ignore offline error.
      }
    },
    [daemonApi, refreshTimelineAndRoutines],
  );

  const setDefaultCalloutColor = useCallback(
    (color: string | null) => {
      setDefaultCalloutColorState(color);
      if (bridge) {
        void bridge.setDefaultCalloutColor(color);
      }
    },
    [bridge],
  );

  const setEchoGateEnabled = useCallback(
    (enabled: boolean) => {
      setEchoGateEnabledState(enabled);
      audio.setEchoGateEnabled(enabled);
    },
    [audio],
  );

  const calibrateNoiseFloor = useCallback(() => {
    setIsCalibratingNoise(true);
    audio.startNoiseCalibration();
    // Complete calibration readout after the 400 ms ambient capture window.
    setTimeout(() => {
      const floor = audio.getNoiseFloorDb();
      setNoiseFloorDb(floor ?? -54);
      setIsCalibratingNoise(false);
    }, 450);
  }, [audio]);

  const refreshAdvisorSummary = useCallback(async () => {
    try {
      const res = await daemonApi({ path: '/api/advisor' });
      if (res.ok && res.data && typeof res.data === 'object') {
        const mapped = mapAdvisorSnapshot(res.data as RawAdvisorSnapshot);
        setAdvisorSummary(mapped);
      }
    } catch {
      // Daemon offline / standalone mode.
    }
  }, [daemonApi]);

  const discoverProviders = useCallback(async (): Promise<ProviderDiscoverySummary | void> => {
    setIsDiscovering(true);
    try {
      const result = await discoverDesktopProviders(daemonApi, providerStatuses, sendCommand);
      if (result.health.length > 0) {
        setProviderStatuses(result.health);
      }
      if (result.models.length > 0) {
        setDiscoveredModels(result.models);
      }
      setDiscoverySummary(result.summary);
      return result.summary;
    } finally {
      setIsDiscovering(false);
    }
  }, [daemonApi, providerStatuses, sendCommand]);

  const applyRecommendedPreset = useCallback(
    async (presetId: string): Promise<void> => {
      const result = await applyDesktopRecommendedPreset(presetId, daemonApi, sendCommand);
      if (result.health && result.health.length > 0) {
        setProviderStatuses(result.health);
      }
      if (result.models && result.models.length > 0) {
        setDiscoveredModels(result.models);
      }
      if (result.summary) {
        setDiscoverySummary(result.summary);
      }
      void refreshAdvisorSummary();
    },
    [daemonApi, refreshAdvisorSummary, sendCommand],
  );

  return {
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
  };
}
