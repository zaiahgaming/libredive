import type {
  AccessibilityElement,
  CapturedFrame,
  ChatMessage,
  ComputerAction,
  ControlMode,
  DaemonToClientMessage,
  DesktopDriver,
  DiscoveredModel,
  ForegroundWindowInfo,
  GrounderAdapter,
  ModelAdapter,
  ProviderConfig,
  ProviderHealthStatus,
  RealtimeVoiceAdapter,
  RouterPresetId,
  RouterProfile,
  SafetyConfirmRequest,
  SafetyRiskLevel,
  SkydiveSettings,
  STTAdapter,
  TTSAdapter,
} from '@libredive/shared';

// ============================================================================
// Dependency Injection & Factory Contracts
// ============================================================================

export interface ProviderDiscoveryResult {
  health: ProviderHealthStatus[];
  models: DiscoveredModel[];
}

export interface ProviderCatalogHook {
  listProviders?: () => ProviderConfig[];
  listPresets?: () => RouterProfile[];
  discover?: (opts?: { includeCloudCatalogs?: boolean }) => Promise<ProviderDiscoveryResult>;
  discoverAll?: (opts?: {
    timeoutMs?: number;
    includeOpenRouterCatalog?: boolean;
  }) => Promise<Record<string, unknown>>;
  testProvider?: (providerId: string) => Promise<ProviderHealthStatus>;
  selectPreset?: (presetId: RouterPresetId) => Partial<SkydiveSettings> | Promise<Partial<SkydiveSettings>>;
  resolveModelAdapter?: (providerId: string, modelId: string) => ModelAdapter | undefined;
  resolveRealtimeAdapter?: (providerId: string, modelId: string) => RealtimeVoiceAdapter | undefined;
  resolveGrounderAdapter?: (providerId: string, modelId: string) => GrounderAdapter | undefined;
}

export interface CvDetectHook {
  /**
   * Auto Tier 1B classical CV canvas widget detector (`detectUiElements` + `mergeA11yWithCvProposals`).
   * Invoked automatically when OS A11y elements are sparse (`< 3`).
   */
  enrichSparseA11y(params: {
    frame: CapturedFrame;
    a11yElements: AccessibilityElement[];
    appName?: string;
  }):
    | Promise<{
        elements: AccessibilityElement[];
        usedCvFallback: boolean;
        cvCount: number;
        latencyMs: number;
      }>
    | {
        elements: AccessibilityElement[];
        usedCvFallback: boolean;
        cvCount: number;
        latencyMs: number;
      };
}

export interface BrowserActionHook {
  /** Returns true when a Chrome MV3 Companion Extension is connected and active tab is NOT blacked out. */
  isAvailable(): boolean;
  /** Returns active browser tab grounding metadata (selectors + blackout status). */
  getActiveTabInfo(): {
    connected: boolean;
    pageBlackedOut: boolean;
    tabId?: number;
    url?: string;
    selectors: Record<string, string>;
  };
  /**
   * Auto Tier 0B fast-path dispatcher (<2 ms DOM execution over `/ws/browser`).
   * Caller (`SkydiveOrchestrator`) has already evaluated SafetyGate; hook still enforces pageBlackedOut/Guide locks.
   */
  dispatchAction(params: {
    action: ComputerAction;
    mode: ControlMode;
    targetElement?: AccessibilityElement | null;
  }): Promise<{
    ok: boolean;
    handled: boolean;
    summary: string;
    latencyMs: number;
    error?: string;
  }>;
}

export interface AdvisorSnapshot {
  rankings: {
    voice: { best: unknown; ranked: unknown[] };
    planner: { best: unknown; ranked: unknown[] };
    grounder: { best: unknown; ranked: unknown[] };
  };
  savings: unknown;
  providerStats: unknown[];
  sessionSummary: unknown;
}

export interface AdvisorHook {
  getSnapshot(opts?: {
    activeMinutes?: number;
    idleMinutes?: number;
    sessionsPerMonth?: number;
  }): AdvisorSnapshot;
}

export interface CoreDependencies {
  driver?: DesktopDriver;
  planner?: ModelAdapter;
  realtimeVoice?: RealtimeVoiceAdapter;
  stt?: STTAdapter;
  tts?: TTSAdapter;
  grounder?: GrounderAdapter;
  /** Speculative concurrent race grounder (Tier 0/1B vs Tier 3 VLM) used when `modelSpeed === 'fastest'`. */
  speculativeGrounder?: GrounderAdapter;
  providerCatalog?: ProviderCatalogHook;
  toolExecutor?: ToolExecutorHook;
  cvDetectHook?: CvDetectHook;
  browserActionHook?: BrowserActionHook;
  advisorHook?: AdvisorHook;
  onSettingsPersisted?: (settings: SkydiveSettings) => void | Promise<void>;
}

// ============================================================================
// Vision Ring Buffer & Distant Screenshot Folding Types
// ============================================================================

export interface VisionBufferConfig {
  /** Maximum number of frames retained in the in-memory ring buffer. Default: 16. */
  capacity?: number;
  /** Capture rate while idle (diff-gated, zero silent burn). Default: 1 fps. */
  idleFps?: number;
  /** Capture rate while voice/action is active (5-10 fps). Default: 6 fps. */
  activeFps?: number;
  /** Minimum tile diffRatio [0..1] to treat a frame as changed. Default: 0.015. */
  diffThreshold?: number;
  /** Minimum 64-bit dHash Hamming distance to treat a frame as changed. Default: 3. */
  hammingThreshold?: number;
  /** Maximum full high-res screenshots kept in active LLM context. Default: 2. */
  maxRecentImagesInContext?: number;
  /** Inactivity cooldown before dropping from activeFps back to idleFps. Default: 5000 ms. */
  activeCooldownMs?: number;
}

export interface VisionFrameEntry {
  seq: number;
  frame: CapturedFrame;
  changed: boolean;
  hammingDistance: number;
  capturedAtMs: number;
}

export interface TurnHistoryEntry {
  turnIndex: number;
  timestampMs: number;
  userPrompt?: string;
  assistantReply?: string;
  actionSummary: string;
  frame?: CapturedFrame;
  appName?: string;
  windowTitle?: string;
}

export interface FoldedContextResult {
  messages: ChatMessage[];
  retainedImageCount: number;
  foldedTurnCount: number;
  estimatedTokensSaved: number;
}

export interface VisionBufferStats {
  running: boolean;
  active: boolean;
  targetFps: number;
  effectiveFps: number;
  bufferedFrames: number;
  capturedFrames: number;
  skippedUnchangedFrames: number;
  lastCaptureAtMs: number | null;
}

// ============================================================================
// Voice Activity, Barge-In & Speculative Prefill Types
// ============================================================================

export type VoiceInputMode =
  | 'push-to-talk'
  | 'vad'
  | 'wake-word'
  | 'always-on'
  | 'vad-wake-word'
  | 'smart-turn-end'
  | 'speculative-duplex';

export type VadState = 'IDLE' | 'SPEAKING' | 'TRAILING_SILENCE';

export type BargeInReason =
  | 'voice'
  | 'double-esc'
  | 'mouse-move'
  | 'keyboard-input'
  | 'emergency-hotkey'
  | 'manual';

export type FourBandLevels = [number, number, number, number];

export interface SpeculativePrefillSnapshot {
  utteranceId: string;
  startedAtMs: number;
  readyAtMs: number;
  partialTranscript: string;
  frame: CapturedFrame | null;
  a11yElements: AccessibilityElement[];
  foregroundWindow: ForegroundWindowInfo | null;
  matchedElements: AccessibilityElement[];
  /** Indicates prompt prefix should be KV-cached (`cache_prompt: true` on llama.cpp). */
  cachePrompt: true;
  warmContextSummary: string;
}

export interface UtteranceCompletedEvent {
  utteranceId: string;
  pcm16: Int16Array;
  sampleRateHz: number;
  durationMs: number;
  transcript: string;
  prefill: SpeculativePrefillSnapshot | null;
  speculative: boolean;
}

export type VadDetectorFn = (pcm16: Int16Array, sampleRateHz: number) => number;

// ============================================================================
// Safety Gate Types
// ============================================================================

export type SafetyGateVerdict = 'allow' | 'confirm' | 'block' | 'dry-run-preview';

export interface SafetyEvaluationContext {
  controlMode: ControlMode;
  settings: SkydiveSettings;
  foregroundWindow?: ForegroundWindowInfo | null;
  targetElement?: AccessibilityElement | null;
  activeElements?: AccessibilityElement[];
}

export interface SafetyEvaluationResult {
  verdict: SafetyGateVerdict;
  riskLevel: SafetyRiskLevel;
  matchedRule: string;
  title: string;
  description: string;
  targetApp?: string;
  targetElementLabel?: string;
  /** True when read-only guide lock hard-blocked a mutating OS action. */
  blockedByGuideLock?: boolean;
}

export type ExtendedSafetyDecision = 'approve' | 'deny' | 'always-allow-session' | 'always-block';

export interface SafetyGateResolution {
  requestId: string;
  decision: ExtendedSafetyDecision;
  source: 'click' | 'keyboard' | 'voice' | 'timeout';
  timedOut?: boolean;
}

export interface SafetyAuditEntry {
  id: string;
  timestampMs: number;
  action: ComputerAction;
  verdict: SafetyGateVerdict;
  riskLevel: SafetyRiskLevel;
  matchedRule: string;
  decision?: ExtendedSafetyDecision;
  source?: 'click' | 'keyboard' | 'voice' | 'timeout';
  targetApp?: string;
  targetElementLabel?: string;
}

// ============================================================================
// Orchestrator & Session Types
// ============================================================================

export type SessionPhase =
  | 'hidden'
  | 'idle'
  | 'typing'
  | 'listening'
  | 'thinking'
  | 'acting'
  | 'guiding'
  | 'confirming'
  | 'paused'
  | 'error';

export type DemoScenarioId =
  | 'guide-chart'
  | 'email-safety'
  | 'act-spreadsheet'
  | 'terminal-danger';

export interface MemoryItem {
  id: string;
  content: string;
  appName?: string;
  createdAtMs: number;
}

export interface ActionCheckpoint {
  id: string;
  timestampMs: number;
  action: ComputerAction;
  appName?: string;
  undoSupported: boolean;
}

export type DaemonEventListener = (message: DaemonToClientMessage) => void;

export interface SafetyConfirmEmitter {
  onConfirmRequest: (request: SafetyConfirmRequest) => void;
  onConfirmResolved: (requestId: string, decision: 'approve' | 'deny' | 'always-allow-session') => void;
}

// ============================================================================
// MCP & Fast-Path Tool Executor Hook Types
// ============================================================================

export interface McpServerStatus {
  id: string;
  name: string;
  transport: 'stdio' | 'http' | 'sse' | 'builtin';
  commandOrUrl?: string;
  connected: boolean;
  toolCount: number;
  error?: string;
}

export interface ExternalToolDescriptor {
  name: string;
  serverId: string;
  serverName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  riskLevel?: SafetyRiskLevel;
  category?: 'mcp' | 'shell' | 'filesystem' | 'api';
  /** If true, tool only reads data and does not mutate OS/files/external state. */
  readOnly?: boolean;
}

export interface ToolCallResult {
  ok: boolean;
  toolName: string;
  serverId?: string;
  output?: unknown;
  error?: string;
  latencyMs: number;
  blockedBySafety?: boolean;
  safetyVerdict?: SafetyGateVerdict;
  matchedRule?: string;
}

export interface McpServerRegistrationInput {
  id: string;
  name?: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  requestTimeoutMs?: number;
  autoReconnect?: boolean;
  scrubEnv?: boolean;
}

export interface ToolExecutorHook {
  listServers(): Promise<McpServerStatus[]> | McpServerStatus[];
  listTools(): Promise<ExternalToolDescriptor[]> | ExternalToolDescriptor[];
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolCallResult>;
  addServer?(config: McpServerRegistrationInput): Promise<McpServerStatus>;
  removeServer?(serverId: string): Promise<boolean>;
}

// ============================================================================
// Action Timeline & Latency Ledger Types
// ============================================================================

export interface LatencyBreakdown {
  vadMs: number;
  prefillMs: number;
  modelMs: number;
  groundMs: number;
  execMs: number;
  totalMs: number;
}

export type TimelineStepStatus =
  | 'executed'
  | 'blocked'
  | 'denied'
  | 'dry-run'
  | 'failed'
  | 'undone';

export interface TimelineUndoMetadata {
  supported: boolean;
  kind: 'hotkey' | 'dismiss-annotation' | 'custom';
  description: string;
  targetAnnotationId?: string;
  inverseAction?: ComputerAction;
  undoneAtMs?: number;
}

export interface TimelineEntry {
  id: string;
  seq: number;
  timestampMs: number;
  turnId?: string;
  taskTitle?: string;
  routineId?: string;
  toolName?: string;
  action: ComputerAction;
  mode: ControlMode;
  status: TimelineStepStatus;
  providerLabel: string;
  modelId: string;
  latency: LatencyBreakdown;
  estimatedCostUsd: number;
  safety: {
    verdict: SafetyGateVerdict;
    riskLevel: SafetyRiskLevel;
    matchedRule: string;
    decision?: ExtendedSafetyDecision;
  };
  undo?: TimelineUndoMetadata;
  appName?: string;
  summary: string;
  error?: string;
}

export interface TimelineSummary {
  totalSteps: number;
  executedCount: number;
  blockedCount: number;
  deniedCount: number;
  undoneCount: number;
  totalCostUsd: number;
  avgLatencyMs: number;
  zeroCostSteps: number;
}

export interface UndoStepResult {
  ok: boolean;
  undoneEntry: TimelineEntry | null;
  error?: string;
}

// ============================================================================
// Reusable Workflow Routine / Macro Types
// ============================================================================

export interface WorkflowRoutine {
  id: string;
  name: string;
  description: string;
  voiceTrigger: string;
  voiceTriggers?: string[];
  mode: ControlMode;
  builtIn?: boolean;
  appName?: string;
  tags?: string[];
  defaultParams?: Record<string, string>;
  actions: ComputerAction[];
  speak?: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RoutineExecutionResult {
  ok: boolean;
  routineId: string;
  routineName: string;
  mode: ControlMode;
  actionsExecuted: number;
  actionsBlocked: number;
  aborted: boolean;
  summary: string;
  error?: string;
}

