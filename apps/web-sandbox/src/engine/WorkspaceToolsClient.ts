import type {
  AddMcpServerInput,
  AdvisorSummary,
  BrowserBridgeStatusSummary,
  CompiledRoutinePreview,
  CompiledRoutinePreviewStep,
  DisplayTopologySummary,
  McpServerSummary,
  McpToolSummary,
  RoutineSummaryItem,
  RoutineTemplateItem,
  TimelineStepItem,
} from '@libredive/overlay-ui';
import { ProviderSpeedCostAdvisor } from '@libredive/providers';
import type { SafetyRiskLevel } from '@libredive/shared';
import type { DesktopAppId } from '../desktop/desktopStore.js';
import { buildDaemonAuthHeaders } from './SandboxAgentController.js';

export interface WorkspaceExtrasSnapshot {
  routines: RoutineSummaryItem[];
  routineTemplates: RoutineTemplateItem[];
  timeline: TimelineStepItem[];
  mcpServers: McpServerSummary[];
  mcpTools: McpToolSummary[];
  shellFastPathEnabled: boolean;
  shellWorkspaceRoot: string;
  isRecordingRoutine: boolean;
  compiledRoutinePreview: CompiledRoutinePreview | null;
  isCompilingRoutine: boolean;
  activeProfileName: string | null;
  browserBridgeStatus: BrowserBridgeStatusSummary;
  displays: DisplayTopologySummary[];
  advisorSummary: AdvisorSummary;
}

const DEMO_ROUTINES: RoutineSummaryItem[] = [
  {
    id: 'routine-photo-enhance',
    name: 'Photo Studio Vibrant Warmth',
    description: 'Boosts vibrance (+58), warmth (+46), and zooms in to 130% in Photo Studio.',
    voiceTrigger: 'enhance blossoms',
    stepCount: 3,
    builtIn: true,
  },
  {
    id: 'routine-hike-guide',
    name: 'Oregon Coast Hike Guide',
    description: 'Overlays 5-day elevation bands, peak callout, and prep checklist in Guide Mode.',
    voiceTrigger: 'guide hike chart',
    stepCount: 2,
    builtIn: true,
  },
  {
    id: 'routine-premiere-export',
    name: 'Premiere Cut & Export',
    description: 'Moves playhead to 15:50, cuts V1 clip, and prepares sequence export.',
    voiceTrigger: 'cut and export',
    stepCount: 3,
    builtIn: true,
  },
];

const DEMO_TIMELINE: TimelineStepItem[] = [
  {
    id: 'step-demo-1',
    timestampMs: Date.now() - 42_000,
    actionLabel: 'Drag Vibrance slider → +58',
    status: 'executed',
    providerLabel: 'Local LFM3-Omni-2B',
    modelId: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
    latency: { vadMs: 14, prefillMs: 38, modelMs: 112, groundMs: 18, actMs: 11 },
    costUsd: 0,
    safetyVerdict: 'allowed',
    undoable: true,
  },
  {
    id: 'step-demo-2',
    timestampMs: Date.now() - 18_000,
    actionLabel: 'Guide Callout: Oswald West Ridge (1,160 ft)',
    status: 'guided',
    providerLabel: 'Local LFM3-Omni-2B',
    modelId: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
    latency: { vadMs: 12, prefillMs: 29, modelMs: 96, groundMs: 9, actMs: 4 },
    costUsd: 0,
    safetyVerdict: 'guide',
    undoable: false,
  },
];

const DEMO_MCP_SERVERS: McpServerSummary[] = [
  {
    id: 'mcp-demo-workspace',
    name: 'LibreDive Demo MCP (stdio)',
    transport: 'stdio',
    commandOrUrl: 'npx tsx packages/mcp-tools/src/demo-mcp-server.ts',
    status: 'connected',
    toolCount: 4,
  },
];

const DEMO_MCP_TOOLS: McpToolSummary[] = [
  {
    name: 'calculate_expression',
    serverName: 'LibreDive Demo MCP (stdio)',
    description: 'Evaluates safe math expressions with zero UI latency.',
    risk: 'low',
  },
  {
    name: 'fs_read_file',
    serverName: 'Local Toolset (Path-Jailed)',
    description: 'Reads workspace files strictly inside the configured project jail.',
    risk: 'low',
  },
  {
    name: 'clipboard_read',
    serverName: 'Local Toolset (Path-Jailed)',
    description: 'Reads current clipboard text for fast pasting & summarization.',
    risk: 'low',
  },
  {
    name: 'shell_exec',
    serverName: 'Sandboxed Shell Fast-Path',
    description: 'Runs workspace CLI commands guarded by deterministic SafetyGate.',
    risk: 'high',
  },
];

export const SIMULATED_APP_PROFILE_LABELS: Record<DesktopAppId, string> = {
  photo: 'Photo Studio · Balanced · Auto-Profile',
  timeline: 'Timeline Studio · Fast · Auto-Profile',
  mail: 'Mail & Publish · Strict Safety · Auto-Profile',
  vault: 'Vault & Banking · Blackout Active · Auto-Profile',
  budget: 'Budget & Hike · Guide Read-Only · Auto-Profile',
};

function createDefaultDisplays(): DisplayTopologySummary[] {
  const width = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1440;
  const height = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 900;
  const scaleFactor =
    typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 2;
  return [
    {
      id: 'display-primary',
      label: 'Sandbox Retina Display',
      width,
      height,
      scaleFactor,
      primary: true,
    },
  ];
}

export function computeStandaloneAdvisorSummary(sessionCostUsd = 0): AdvisorSummary {
  const advisor = new ProviderSpeedCostAdvisor();
  const savings = advisor.computeSkydiveSavings({
    activeMinutes: 18,
    idleMinutes: 72,
    libreDiveCostUsd: sessionCostUsd,
  });
  const candidates = ['llama-cpp', 'groq', 'gemini', 'openrouter'] as const;
  const voiceRec = advisor.recommendBestForRole('voice', [...candidates], {
    preferFree: true,
    preferLocal: true,
  }).best;
  const plannerRec = advisor.recommendBestForRole('planner', [...candidates], {
    preferFree: true,
  }).best;
  const grounderRec = advisor.recommendBestForRole('grounder', [...candidates], {
    preferFree: true,
    preferLocal: true,
  }).best;

  const totalMin = Math.max(1, savings.totalMinutesAnalyzed);
  const silenceSavedPct = Math.round((savings.zeroSilentBurnMinutesSaved / totalMin) * 100);

  return {
    savingsPro100Usd: Math.round(savings.tiers.pro100.monthlySavingsUsd),
    savingsPro500Usd: Math.round(savings.tiers.pro500.monthlySavingsUsd),
    silenceBurnSavedPct: silenceSavedPct,
    fastestVoice: voiceRec ? `${voiceRec.providerKind} · ${voiceRec.model.split('/').pop()}` : 'llama-cpp · LFM3-Omni-2B',
    fastestPlanner: plannerRec ? `${plannerRec.providerKind} · ${plannerRec.model.split('/').pop()}` : 'groq · gpt-oss-120b',
    fastestGrounder: grounderRec ? `${grounderRec.providerKind} · ${grounderRec.model.split('/').pop()}` : 'llama-cpp · LFM3-VL-2B',
  };
}

export const DEMO_ROUTINE_TEMPLATES: readonly RoutineTemplateItem[] = [
  {
    id: 'morning-inbox-triage',
    name: 'Morning Inbox Triage',
    description:
      'Highlights priority threads and builds an actionable morning reply checklist in 100% read-only Guide Mode.',
    mode: 'guide',
    category: 'productivity',
    voiceTrigger: 'triage my morning inbox',
    safetyLabel: 'read-only-guide',
    stepCount: 3,
    installed: false,
  },
  {
    id: 'photo-color-balance',
    name: 'Photo Color & Warmth Guide',
    description:
      'Circles Vibrance & Warmth sliders and walks through balanced color grading in read-only Guide Mode.',
    mode: 'guide',
    category: 'creative',
    voiceTrigger: 'guide photo color balance',
    safetyLabel: 'read-only-guide',
    stepCount: 3,
    installed: false,
  },
  {
    id: 'budget-outlier-audit',
    name: 'Budget Outlier Audit',
    description:
      'Spotlights high-cost days, circles your total, and underlines budget anomalies without touching cells.',
    mode: 'guide',
    category: 'finance',
    voiceTrigger: 'audit budget outliers',
    safetyLabel: 'read-only-guide',
    stepCount: 3,
    installed: false,
  },
  {
    id: 'screenshot-to-markdown',
    name: 'Screenshot to Markdown Notes',
    description:
      'Captures the active window summary and writes structured Markdown notes via the path-jailed local toolset.',
    mode: 'act',
    category: 'developer',
    voiceTrigger: 'save screen as markdown',
    safetyLabel: 'sandboxed-tool',
    stepCount: 2,
    installed: false,
  },
  {
    id: 'safe-tab-declutter',
    name: 'Safe Browser Tab Declutter',
    description:
      'Groups open browser tabs while skipping banking, password-manager, and private blackout domains.',
    mode: 'act',
    category: 'browser',
    voiceTrigger: 'declutter my tabs safely',
    safetyLabel: 'privacy-guarded',
    stepCount: 2,
    installed: false,
  },
  {
    id: 'local-lfm3-health',
    name: 'Local LFM3-Omni Health Check',
    description:
      'Checks local llama.cpp (:9931 / :9932) latency, KV-cache status, and $0/mo savings vs Skydive Pro.',
    mode: 'guide',
    category: 'system',
    voiceTrigger: 'check local lfm3 health',
    safetyLabel: 'read-only-guide',
    stepCount: 2,
    installed: false,
  },
];

export function createInitialWorkspaceExtras(): WorkspaceExtrasSnapshot {
  return {
    routines: DEMO_ROUTINES.map((r) => ({ ...r })),
    routineTemplates: DEMO_ROUTINE_TEMPLATES.map((t) => ({ ...t })),
    timeline: DEMO_TIMELINE.map((t) => ({ ...t, latency: { ...t.latency } })),
    mcpServers: DEMO_MCP_SERVERS.map((s) => ({ ...s })),
    mcpTools: DEMO_MCP_TOOLS.map((t) => ({ ...t })),
    shellFastPathEnabled: true,
    shellWorkspaceRoot: '/workspace/libredive',
    isRecordingRoutine: false,
    compiledRoutinePreview: null,
    isCompilingRoutine: false,
    activeProfileName: SIMULATED_APP_PROFILE_LABELS.photo,
    browserBridgeStatus: {
      connected: false,
      domElementCount: 0,
      redactedFieldCount: 0,
    },
    displays: createDefaultDisplays(),
    advisorSummary: computeStandaloneAdvisorSummary(0),
  };
}

/**
 * Deterministic standalone English-to-Routine preview compiler (used when no daemon is connected).
 */
export function compileRoutineLocally(description: string): CompiledRoutinePreview {
  const cleaned = description.trim();
  const clauses = cleaned
    .split(/(?:,\s*|\s+then\s+|\s+and\s+then\s+|;\s*|\n+)/i)
    .map((part) => part.trim())
    .filter(Boolean);

  const effectiveClauses = clauses.length > 0 ? clauses : [cleaned || 'Inspect active window'];

  const steps: CompiledRoutinePreviewStep[] = effectiveClauses.map((clause) => {
    const lower = clause.toLowerCase();
    let risk: SafetyRiskLevel = 'low';
    let requiresConfirmation = false;

    if (/\b(rm\s+-rf|delete permanently|erase|drop table|truncate|wire transfer|sudo)\b/.test(lower)) {
      risk = 'critical';
      requiresConfirmation = true;
    } else if (/\b(send|publish|post|pay|checkout|submit payment|delete|transfer)\b/.test(lower)) {
      risk = 'high';
      requiresConfirmation = true;
    } else if (/\b(export|save|cut|type|drag|boost|click)\b/.test(lower)) {
      risk = 'medium';
    }

    return {
      description: clause.charAt(0).toUpperCase() + clause.slice(1),
      risk,
      requiresConfirmation,
    };
  });

  const shortWords = cleaned.split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
  const name = shortWords
    ? shortWords.charAt(0).toUpperCase() + shortWords.slice(1)
    : 'Compiled Routine';

  return {
    name,
    description: cleaned,
    voiceTrigger: shortWords.toLowerCase() || undefined,
    steps,
  };
}

/**
 * Syncs Routines, NL Routine Compiler, Action Timeline, Session Bundle Export, Per-App Smart Profiles,
 * Chrome MV3 Companion Extension status, Multi-Monitor Topology, and MCP Tools & Servers with a live
 * LibreDive daemon while seamlessly supporting interactive standalone operation when disconnected.
 */
export class WorkspaceToolsClient {
  private snapshot: WorkspaceExtrasSnapshot = createInitialWorkspaceExtras();
  private listeners = new Set<(snap: WorkspaceExtrasSnapshot) => void>();
  private hasDaemonProfile = false;
  private authToken: string | null = null;

  setAuthToken(token: string | null | undefined): void {
    const cleaned = token?.trim() ?? '';
    this.authToken = cleaned.length > 0 ? cleaned : null;
  }

  getAuthToken(): string | null {
    return this.authToken;
  }

  private headers(includeJson = false, overrideToken?: string | null): Record<string, string> {
    return buildDaemonAuthHeaders(
      overrideToken !== undefined ? overrideToken : this.authToken,
      includeJson,
    );
  }

  getSnapshot(): WorkspaceExtrasSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: WorkspaceExtrasSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<WorkspaceExtrasSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const l of this.listeners) {
      l(this.snapshot);
    }
  }

  syncSimulatedActiveApp(appId: DesktopAppId): void {
    if (!this.hasDaemonProfile) {
      this.emit({
        activeProfileName: SIMULATED_APP_PROFILE_LABELS[appId],
      });
    }
  }

  recordLocalStep(step: Omit<TimelineStepItem, 'id' | 'timestampMs'>): void {
    const item: TimelineStepItem = {
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestampMs: Date.now(),
      ...step,
    };
    this.emit({ timeline: [item, ...this.snapshot.timeline].slice(0, 50) });
  }

  async syncFromDaemon(daemonHttpUrl: string | null, authToken?: string | null): Promise<void> {
    if (!daemonHttpUrl || typeof fetch !== 'function') {
      this.hasDaemonProfile = false;
      return;
    }
    const base = daemonHttpUrl.replace(/\/$/, '');
    const reqInit: RequestInit = { headers: this.headers(false, authToken) };

    try {
      const [
        routinesRes,
        templatesRes,
        timelineRes,
        toolsRes,
        profilesRes,
        browserRes,
        displaysRes,
        advisorRes,
      ] = await Promise.allSettled([
        fetch(`${base}/api/routines`, reqInit),
        fetch(`${base}/api/routines/templates`, reqInit),
        fetch(`${base}/api/timeline`, reqInit),
        fetch(`${base}/api/tools`, reqInit),
        fetch(`${base}/api/profiles`, reqInit),
        fetch(`${base}/api/browser`, reqInit),
        fetch(`${base}/api/displays`, reqInit),
        fetch(`${base}/api/advisor`, reqInit),
      ]);

      const patch: Partial<WorkspaceExtrasSnapshot> = {};

      if (routinesRes.status === 'fulfilled' && routinesRes.value.ok) {
        const data = (await routinesRes.value.json()) as {
          routines?: Array<{
            id: string;
            name: string;
            description?: string;
            voiceTrigger?: string;
            steps?: unknown[];
            builtIn?: boolean;
            lastRunAtMs?: number;
          }>;
        };
        if (Array.isArray(data.routines) && data.routines.length > 0) {
          patch.routines = data.routines.map((r) => ({
            id: r.id,
            name: r.name,
            description: r.description ?? 'Saved LibreDive routine',
            voiceTrigger: r.voiceTrigger,
            stepCount: Array.isArray(r.steps) ? r.steps.length : 1,
            builtIn: r.builtIn,
            lastRunAtMs: r.lastRunAtMs,
          }));
        }
      }

      if (timelineRes.status === 'fulfilled' && timelineRes.value.ok) {
        const data = (await timelineRes.value.json()) as {
          entries?: Array<{
            id: string;
            timestampMs?: number;
            action?: { kind?: string; intent?: string; targetDescription?: string };
            actionLabel?: string;
            status?: string;
            providerLabel?: string;
            modelId?: string;
            latencyMs?: number;
            costUsd?: number;
            safetyVerdict?: string;
            undoable?: boolean;
          }>;
        };
        if (Array.isArray(data.entries) && data.entries.length > 0) {
          patch.timeline = data.entries.map((e) => ({
            id: e.id,
            timestampMs: e.timestampMs ?? Date.now(),
            actionLabel:
              e.actionLabel ??
              e.action?.intent ??
              e.action?.targetDescription ??
              e.action?.kind ??
              'Action',
            status:
              e.status === 'blocked' || e.status === 'guided' || e.status === 'undone'
                ? e.status
                : 'executed',
            providerLabel: e.providerLabel ?? 'LibreDive Daemon',
            modelId: e.modelId ?? 'LFM3-Omni-2B',
            latency: {
              vadMs: 12,
              prefillMs: 32,
              modelMs: Math.max(10, Math.round((e.latencyMs ?? 120) * 0.65)),
              groundMs: 14,
              actMs: 9,
            },
            costUsd: e.costUsd ?? 0,
            safetyVerdict:
              e.safetyVerdict === 'blocked' ||
              e.safetyVerdict === 'confirmed' ||
              e.safetyVerdict === 'guide'
                ? e.safetyVerdict
                : 'allowed',
            undoable: e.undoable ?? true,
          }));
        }
      }

      if (toolsRes.status === 'fulfilled' && toolsRes.value.ok) {
        const data = (await toolsRes.value.json()) as {
          servers?: McpServerSummary[];
          tools?: Array<{
            name: string;
            serverName?: string;
            source?: string;
            description?: string;
            risk?: SafetyRiskLevel;
          }>;
        };
        if (Array.isArray(data.servers) && data.servers.length > 0) {
          patch.mcpServers = data.servers;
        }
        if (Array.isArray(data.tools) && data.tools.length > 0) {
          patch.mcpTools = data.tools.map((t) => ({
            name: t.name,
            serverName: t.serverName ?? t.source ?? 'LibreDive MCP',
            description: t.description ?? 'Daemon tool',
            risk: t.risk ?? 'low',
          }));
        }
      }

      if (profilesRes.status === 'fulfilled' && profilesRes.value.ok) {
        const data = (await profilesRes.value.json()) as {
          activeProfile?: {
            name?: string;
            mouseSpeed?: string;
            controlMode?: string;
          } | null;
        };
        if (data.activeProfile?.name) {
          this.hasDaemonProfile = true;
          const speed = data.activeProfile.mouseSpeed ?? 'balanced';
          const mode = data.activeProfile.controlMode ?? 'Auto-Profile';
          patch.activeProfileName = `${data.activeProfile.name} · ${speed} · ${mode}`;
        }
      }

      if (browserRes.status === 'fulfilled' && browserRes.value.ok) {
        const data = (await browserRes.value.json()) as {
          connectedClients?: number;
          latestSnapshot?: {
            url?: string;
            elements?: unknown[];
            redactedFields?: unknown[];
            sensitiveZones?: unknown[];
          } | null;
        };
        const snap = data.latestSnapshot;
        patch.browserBridgeStatus = {
          connected: (data.connectedClients ?? 0) > 0,
          activeUrl: snap?.url,
          domElementCount: Array.isArray(snap?.elements) ? snap.elements.length : 0,
          redactedFieldCount: Array.isArray(snap?.redactedFields)
            ? snap.redactedFields.length
            : Array.isArray(snap?.sensitiveZones)
              ? snap.sensitiveZones.length
              : 0,
        };
      }

      if (displaysRes.status === 'fulfilled' && displaysRes.value.ok) {
        const data = (await displaysRes.value.json()) as {
          displays?: Array<{
            id: string;
            name?: string;
            label?: string;
            primary?: boolean;
            dpiScale?: number;
            scaleFactor?: number;
            bounds?: { width?: number; height?: number };
            width?: number;
            height?: number;
          }>;
        };
        if (Array.isArray(data.displays) && data.displays.length > 0) {
          patch.displays = data.displays.map((d) => ({
            id: d.id,
            label: d.name ?? d.label ?? d.id,
            width: d.bounds?.width ?? d.width ?? 1280,
            height: d.bounds?.height ?? d.height ?? 800,
            scaleFactor: d.dpiScale ?? d.scaleFactor ?? 1,
            primary: Boolean(d.primary),
          }));
        }
      }

      if (advisorRes.status === 'fulfilled' && advisorRes.value.ok) {
        const data = (await advisorRes.value.json()) as {
          rankings?: {
            voice?: Array<{ providerKind?: string; model?: string }>;
            planner?: Array<{ providerKind?: string; model?: string }>;
            grounder?: Array<{ providerKind?: string; model?: string }>;
          };
          savings?: {
            totalMinutesAnalyzed?: number;
            zeroSilentBurnMinutesSaved?: number;
            tiers?: {
              pro100?: { monthlySavingsUsd?: number };
              pro500?: { monthlySavingsUsd?: number };
            };
          };
        };
        const fallback = this.snapshot.advisorSummary;
        const v0 = data.rankings?.voice?.[0];
        const p0 = data.rankings?.planner?.[0];
        const g0 = data.rankings?.grounder?.[0];
        const totalMin = data.savings?.totalMinutesAnalyzed ?? 0;
        const savedMin = data.savings?.zeroSilentBurnMinutesSaved ?? 0;
        patch.advisorSummary = {
          savingsPro100Usd:
            data.savings?.tiers?.pro100?.monthlySavingsUsd !== undefined
              ? Math.round(data.savings.tiers.pro100.monthlySavingsUsd)
              : fallback.savingsPro100Usd,
          savingsPro500Usd:
            data.savings?.tiers?.pro500?.monthlySavingsUsd !== undefined
              ? Math.round(data.savings.tiers.pro500.monthlySavingsUsd)
              : fallback.savingsPro500Usd,
          silenceBurnSavedPct:
            totalMin > 0 ? Math.round((savedMin / totalMin) * 100) : fallback.silenceBurnSavedPct,
          fastestVoice:
            v0?.providerKind && v0?.model
              ? `${v0.providerKind} · ${v0.model.split('/').pop()}`
              : fallback.fastestVoice,
          fastestPlanner:
            p0?.providerKind && p0?.model
              ? `${p0.providerKind} · ${p0.model.split('/').pop()}`
              : fallback.fastestPlanner,
          fastestGrounder:
            g0?.providerKind && g0?.model
              ? `${g0.providerKind} · ${g0.model.split('/').pop()}`
              : fallback.fastestGrounder,
        };
      }

      if (templatesRes.status === 'fulfilled' && templatesRes.value.ok) {
        const data = (await templatesRes.value.json()) as {
          templates?: Array<{
            id: string;
            title?: string;
            name?: string;
            description?: string;
            mode?: string;
            category?: string;
            triggerPhrase?: string;
            voiceTrigger?: string;
            safetyBadge?: string;
            safetyLabel?: string;
            stepDescriptions?: unknown[];
            actions?: unknown[];
            installed?: boolean;
          }>;
        };
        if (Array.isArray(data.templates) && data.templates.length > 0) {
          patch.routineTemplates = data.templates.map((tpl) => ({
            id: tpl.id,
            name: tpl.title ?? tpl.name ?? tpl.id,
            description: tpl.description ?? 'Starter LibreDive routine template',
            mode: tpl.mode === 'act' ? 'act' : 'guide',
            category: tpl.category,
            voiceTrigger: tpl.triggerPhrase ?? tpl.voiceTrigger,
            safetyLabel: tpl.safetyBadge ?? tpl.safetyLabel,
            stepCount: Array.isArray(tpl.stepDescriptions)
              ? tpl.stepDescriptions.length
              : Array.isArray(tpl.actions)
                ? tpl.actions.length
                : 1,
            installed: Boolean(tpl.installed),
          }));
        }
      }

      if (Object.keys(patch).length > 0) {
        this.emit(patch);
      }
    } catch {
      // Keep standalone demo snapshot cleanly if daemon is unreachable
    }
  }

  async installRoutineTemplate(
    templateId: string,
    daemonHttpUrl: string | null,
    authToken?: string | null,
  ): Promise<RoutineSummaryItem | null> {
    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(
          `${daemonHttpUrl.replace(/\/$/, '')}/api/routines/install-template`,
          {
            method: 'POST',
            headers: this.headers(true, authToken),
            body: JSON.stringify({ templateId }),
          },
        );
        if (res.ok) {
          await this.syncFromDaemon(daemonHttpUrl, authToken);
          return this.snapshot.routines.find((r) => r.id === templateId) ?? null;
        }
      } catch {
        // Fallback to local standalone installation
      }
    }

    const tpl = this.snapshot.routineTemplates.find((t) => t.id === templateId);
    if (!tpl) return null;

    const existing = this.snapshot.routines.find((r) => r.id === tpl.id);
    const installedRoutine: RoutineSummaryItem = existing ?? {
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      voiceTrigger: tpl.voiceTrigger,
      stepCount: tpl.stepCount ?? 2,
      builtIn: false,
    };

    this.emit({
      routines: existing ? this.snapshot.routines : [installedRoutine, ...this.snapshot.routines],
      routineTemplates: this.snapshot.routineTemplates.map((t) =>
        t.id === templateId ? { ...t, installed: true } : t,
      ),
    });
    return installedRoutine;
  }

  async compileRoutine(
    description: string,
    daemonHttpUrl: string | null,
    authToken?: string | null,
  ): Promise<CompiledRoutinePreview | null> {
    const trimmed = description.trim();
    if (!trimmed) return null;

    this.emit({ isCompilingRoutine: true });

    try {
      if (daemonHttpUrl && typeof fetch === 'function') {
        try {
          const res = await fetch(`${daemonHttpUrl.replace(/\/$/, '')}/api/routines/compile`, {
            method: 'POST',
            headers: this.headers(true, authToken),
            body: JSON.stringify({ description: trimmed, save: false }),
          });
          if (res.ok) {
            const json = (await res.json()) as {
              routine?: {
                name?: string;
                description?: string;
                voiceTrigger?: string;
                steps?: Array<{ intent?: string; kind?: string }>;
              };
              safetyPreview?: {
                stepChecks?: Array<{
                  stepIndex: number;
                  verdict: string;
                  riskLevel: SafetyRiskLevel;
                  title?: string;
                  description?: string;
                }>;
              };
            };
            const checks = json.safetyPreview?.stepChecks ?? [];
            const steps: CompiledRoutinePreviewStep[] =
              checks.length > 0
                ? checks.map((chk) => ({
                    description: chk.description || chk.title || `Step ${chk.stepIndex + 1}`,
                    risk: chk.riskLevel ?? 'low',
                    requiresConfirmation:
                      chk.verdict === 'require_confirmation' || chk.verdict === 'blocked',
                  }))
                : (json.routine?.steps ?? []).map((st, idx) => ({
                    description: st.intent || st.kind || `Step ${idx + 1}`,
                    risk: 'low' as const,
                    requiresConfirmation: false,
                  }));

            const preview: CompiledRoutinePreview = {
              name: json.routine?.name || 'Compiled Routine',
              description: json.routine?.description || trimmed,
              voiceTrigger: json.routine?.voiceTrigger,
              steps: steps.length > 0 ? steps : compileRoutineLocally(trimmed).steps,
            };
            this.emit({ compiledRoutinePreview: preview, isCompilingRoutine: false });
            return preview;
          }
        } catch {
          // Fall through to deterministic standalone compiler
        }
      }

      const localPreview = compileRoutineLocally(trimmed);
      this.emit({ compiledRoutinePreview: localPreview, isCompilingRoutine: false });
      return localPreview;
    } catch {
      this.emit({ isCompilingRoutine: false });
      return null;
    }
  }

  async saveCompiledRoutine(
    preview: CompiledRoutinePreview,
    daemonHttpUrl: string | null,
    authToken?: string | null,
  ): Promise<RoutineSummaryItem> {
    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(`${daemonHttpUrl.replace(/\/$/, '')}/api/routines/compile`, {
          method: 'POST',
          headers: this.headers(true, authToken),
          body: JSON.stringify({
            description: preview.description,
            name: preview.name,
            voiceTrigger: preview.voiceTrigger,
            save: true,
          }),
        });
        if (res.ok) {
          await this.syncFromDaemon(daemonHttpUrl, authToken);
          this.emit({ compiledRoutinePreview: null });
          const synced = this.snapshot.routines.find((r) => r.name === preview.name);
          if (synced) return synced;
        }
      } catch {
        // Fallback to local save below
      }
    }

    const saved: RoutineSummaryItem = {
      id: `routine-compiled-${Date.now()}`,
      name: preview.name,
      description: preview.description,
      voiceTrigger: preview.voiceTrigger,
      stepCount: preview.steps.length,
      builtIn: false,
    };
    this.emit({
      routines: [saved, ...this.snapshot.routines],
      compiledRoutinePreview: null,
    });
    return saved;
  }

  dismissCompiledPreview(): void {
    this.emit({ compiledRoutinePreview: null });
  }

  async exportSession(
    daemonHttpUrl: string | null,
    authToken?: string | null,
  ): Promise<{ filename: string; payload: string }> {
    let filename = `libredive-session-${Date.now()}.libredive-session.json`;
    let payload: string | null = null;

    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(`${daemonHttpUrl.replace(/\/$/, '')}/api/session/export`, {
          headers: this.headers(false, authToken),
        });
        if (res.ok) {
          payload = await res.text();
          const disp = res.headers.get('content-disposition') ?? '';
          const match = disp.match(/filename="([^"]+)"/i);
          if (match?.[1]) {
            filename = match[1];
          }
        }
      } catch {
        // Fall through to redacted standalone session bundle export
      }
    }

    if (!payload) {
      const standaloneBundle = {
        format: 'libredive-session-v1',
        sessionId: `sandbox-${Date.now()}`,
        exportedAt: new Date().toISOString(),
        redacted: true,
        activeProfile: this.snapshot.activeProfileName,
        displays: this.snapshot.displays,
        browserBridge: this.snapshot.browserBridgeStatus,
        timeline: this.snapshot.timeline,
        routinesCount: this.snapshot.routines.length,
        secretsIncluded: false,
      };
      payload = JSON.stringify(standaloneBundle, null, 2);
    }

    if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
      try {
        const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(href);
      } catch {
        // Non-DOM or restricted environment
      }
    }

    return { filename, payload };
  }

  async runRoutine(
    id: string,
    daemonHttpUrl: string | null,
    onFallbackPrompt?: (prompt: string) => void,
    authToken?: string | null,
  ): Promise<void> {
    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(`${daemonHttpUrl.replace(/\/$/, '')}/api/routines/${encodeURIComponent(id)}/run`, {
          method: 'POST',
          headers: this.headers(true, authToken),
          body: JSON.stringify({}),
        });
        if (res.ok) {
          this.emit({
            routines: this.snapshot.routines.map((r) =>
              r.id === id ? { ...r, lastRunAtMs: Date.now() } : r,
            ),
          });
          return;
        }
      } catch {
        // Fallback to local execution
      }
    }

    const found = this.snapshot.routines.find((r) => r.id === id);
    if (!found) return;
    this.emit({
      routines: this.snapshot.routines.map((r) =>
        r.id === id ? { ...r, lastRunAtMs: Date.now() } : r,
      ),
    });

    if (id === 'routine-photo-enhance') {
      onFallbackPrompt?.('Add color and boost warmth, then zoom in');
    } else if (id === 'routine-hike-guide') {
      onFallbackPrompt?.('Overlay 5-day hike elevation bands');
    } else if (id === 'routine-premiere-export') {
      onFallbackPrompt?.('Put the playhead at 15:50 and cut');
    } else {
      onFallbackPrompt?.(found.voiceTrigger ?? found.name);
    }
  }

  deleteRoutine(id: string): void {
    this.emit({
      routines: this.snapshot.routines.filter((r) => r.id !== id),
    });
  }

  toggleRecordRoutine(): void {
    const next = !this.snapshot.isRecordingRoutine;
    if (!next) {
      const created: RoutineSummaryItem = {
        id: `routine-custom-${Date.now()}`,
        name: `Recorded Routine #${this.snapshot.routines.length + 1}`,
        description: 'Captured interactive desktop macro.',
        stepCount: Math.max(1, this.snapshot.timeline.length),
        builtIn: false,
      };
      this.emit({
        isRecordingRoutine: false,
        routines: [created, ...this.snapshot.routines],
      });
    } else {
      this.emit({ isRecordingRoutine: true });
    }
  }

  async undoLastStep(daemonHttpUrl: string | null, authToken?: string | null): Promise<void> {
    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        await fetch(`${daemonHttpUrl.replace(/\/$/, '')}/api/timeline/undo`, {
          method: 'POST',
          headers: this.headers(true, authToken),
          body: JSON.stringify({}),
        });
      } catch {
        // Fallback to local state update
      }
    }
    const idx = this.snapshot.timeline.findIndex((s) => s.status !== 'undone' && s.undoable !== false);
    if (idx === -1) return;
    this.emit({
      timeline: this.snapshot.timeline.map((s, i) => (i === idx ? { ...s, status: 'undone' } : s)),
    });
  }

  async addMcpServer(
    input: AddMcpServerInput,
    daemonHttpUrl: string | null,
    authToken?: string | null,
  ): Promise<void> {
    const id = `mcp-${Date.now()}`;
    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(`${daemonHttpUrl.replace(/\/$/, '')}/api/mcp/servers`, {
          method: 'POST',
          headers: this.headers(true, authToken),
          body: JSON.stringify({
            id,
            name: input.name,
            transport: input.transport,
            command: input.transport === 'stdio' ? input.commandOrUrl : undefined,
            url: input.transport === 'http' ? input.commandOrUrl : undefined,
          }),
        });
        if (res.ok) {
          await this.syncFromDaemon(daemonHttpUrl, authToken);
          return;
        }
      } catch {
        // Fallback to standalone preview registration
      }
    }

    const newServer: McpServerSummary = {
      id,
      name: input.name,
      transport: input.transport,
      commandOrUrl: input.commandOrUrl,
      status: 'connected',
      toolCount: 2,
    };
    this.emit({
      mcpServers: [...this.snapshot.mcpServers, newServer],
    });
  }

  async removeMcpServer(
    serverId: string,
    daemonHttpUrl: string | null,
    authToken?: string | null,
  ): Promise<void> {
    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        await fetch(
          `${daemonHttpUrl.replace(/\/$/, '')}/api/mcp/servers/${encodeURIComponent(serverId)}`,
          { method: 'DELETE', headers: this.headers(false, authToken) },
        );
      } catch {
        // Ignore network failure in standalone mode
      }
    }
    this.emit({
      mcpServers: this.snapshot.mcpServers.filter((s) => s.id !== serverId),
    });
  }

  async invokeTool(
    toolName: string,
    daemonHttpUrl: string | null,
    authToken?: string | null,
  ): Promise<string> {
    if (daemonHttpUrl && typeof fetch === 'function') {
      try {
        const res = await fetch(`${daemonHttpUrl.replace(/\/$/, '')}/api/tools/call`, {
          method: 'POST',
          headers: this.headers(true, authToken),
          body: JSON.stringify({
            name: toolName,
            args: toolName === 'calculate_expression' ? { expression: '(16 + 24) * 2' } : {},
          }),
        });
        if (res.ok) {
          const json = (await res.json()) as { result?: unknown; output?: unknown };
          const out = JSON.stringify(json.result ?? json.output ?? json);
          this.recordLocalStep({
            actionLabel: `MCP Tool: ${toolName}`,
            status: 'executed',
            providerLabel: 'LibreDive Daemon MCP',
            modelId: toolName,
            latency: { vadMs: 0, prefillMs: 4, modelMs: 12, groundMs: 0, actMs: 8 },
            costUsd: 0,
            safetyVerdict: 'allowed',
            undoable: false,
          });
          return out;
        }
      } catch {
        // Fallback to local demo preview
      }
    }

    const preview =
      toolName === 'calculate_expression'
        ? 'calculate_expression("(16 + 24) * 2") = 80'
        : `Invoked ${toolName} (standalone MCP preview)`;
    this.recordLocalStep({
      actionLabel: `MCP Tool: ${toolName}`,
      status: 'executed',
      providerLabel: 'Standalone MCP Demo',
      modelId: toolName,
      latency: { vadMs: 0, prefillMs: 2, modelMs: 6, groundMs: 0, actMs: 3 },
      costUsd: 0,
      safetyVerdict: 'allowed',
      undoable: false,
    });
    return preview;
  }

  toggleShellFastPath(enabled: boolean): void {
    this.emit({ shellFastPathEnabled: enabled });
  }
}
