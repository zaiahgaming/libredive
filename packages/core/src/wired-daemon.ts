import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_PROVIDER_KINDS,
  DemoMockAdapter,
  DemoMockRealtimeAdapter,
  GrounderCascade,
  PROVIDER_CATALOG,
  ProviderDiscoveryService,
  ProviderSpeedCostAdvisor,
  ROUTER_PRESETS,
  SpeculativeRaceGrounder,
  UnifiedProviderRouter,
  createDefaultProviderConfig,
  createModelAdapter,
  discoverAllProviders,
  listPresetProfiles,
  resolvePresetProfile,
  setCodexCliRunner,
  setAgyAcpRunner,
  type AdvisorCandidateInput,
  type DiscoveryOptions,
  type FailoverEvent,
} from '@libredive/providers';
import { NodeCodexCliRunner } from './codex-cli-runner.js';
import { NodeAgyAcpRunner } from './agy-acp-runner.js';
import {
  createDesktopDriver,
  mergeA11yWithCvProposals,
  type CreateDesktopDriverOptions,
} from '@libredive/driver';
import type { DomAction } from '@libredive/browser-bridge';
import {
  McpRegistry,
  ToolRouter,
  classifyMcpToolRisk,
  createLocalTools,
  parseMcpToolName,
  type LocalToolset,
  type McpServerConfig,
  type McpServerStatus as McpClientServerStatus,
} from '@libredive/mcp-tools';
import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  getRectCenter,
  type ComputerAction,
  type DesktopDriver,
  type DiscoveredModel,
  type GrounderAdapter,
  type GroundingRequest,
  type GroundingResult,
  type ModelAdapter,
  type PlatformKind,
  type ProviderConfig,
  type ProviderHealthStatus,
  type ProviderKind,
  type RealtimeConnectOptions,
  type RealtimeVoiceAdapter,
  type RealtimeVoiceEvent,
  type RouterPresetId,
  type RouterProfile,
  type SkydiveSettings,
  type StreamChunk,
  type StreamTurnParams,
} from '@libredive/shared';
import { SkydiveDaemon, type DaemonListenInfo } from './daemon.js';
import type { SkydiveOrchestrator } from './orchestrator.js';
import { scrubSensitiveText } from './session-recorder.js';
import type {
  AdvisorHook,
  BrowserActionHook,
  CoreDependencies,
  CvDetectHook,
  ExternalToolDescriptor,
  McpServerRegistrationInput,
  McpServerStatus as CoreMcpServerStatus,
  ProviderCatalogHook,
  ProviderDiscoveryResult,
  ToolCallResult,
  ToolExecutorHook,
} from './types.js';
import { fuzzyMatchA11yTargets } from './voice-pipeline.js';

export type DriverChoice =
  | 'auto'
  | 'linux'
  | 'macos'
  | 'darwin'
  | 'windows'
  | 'win32'
  | 'simulated'
  | 'sandbox';

export interface WiredDaemonOptions {
  host?: string;
  port?: number;
  /** Optional explicit bearer token for HTTP/WS auth (defaults to env or CSPRNG 32-byte hex). */
  authToken?: string;
  /** Optional file path to persist the daemon auth token with 0600 permissions. */
  tokenFilePath?: string;
  /** Desktop driver target (`auto`, `linux`, `macos`, `windows`, `simulated`). Default: `'auto'`. */
  driverChoice?: DriverChoice;
  /** Fine-grained platform driver configuration passed to `createDesktopDriver()`. */
  driverOptions?: Omit<CreateDesktopDriverOptions, 'platform'>;
  /** Optional pre-constructed DesktopDriver override (primarily for tests). */
  driver?: DesktopDriver;
  /** Initial 3-role router preset ID or shorthand alias. Default: `'free-local-lfm3-omni'`. */
  initialPreset?: RouterPresetId | string;
  /** Initial Skydive settings overrides. */
  initialSettings?: Partial<SkydiveSettings>;
  /** Custom provider config overrides merged on top of the 29-provider catalog defaults. */
  providerOverrides?: ProviderConfig[];
  /** Fall back gracefully to zero-key `DemoMockAdapter` / `DemoMockRealtimeAdapter`. Default: `true`. */
  enableDemoFallback?: boolean;
  /** Default options forwarded to `ProviderDiscoveryService.discoverLocal()`. */
  discoveryOptions?: DiscoveryOptions;
  /** Optional persistence path for `SessionMemoryStore`. */
  memoryFilePath?: string;
  /** Optional workspace jail root for sandboxed local tools (`fs_*`, `shell_exec`). Default: `process.cwd()`. */
  workspaceRoot?: string;
  /** Spawn & auto-connect the built-in real stdio Demo MCP server (`demo`) on `start()`. Default: `false`. */
  enableDemoMcp?: boolean;
  /** Optional additional stdio/HTTP MCP servers to register and connect on `start()`. */
  mcpServers?: McpServerConfig[];
  /** Safety confirm timeout in ms. Default: 30000. */
  confirmTimeoutMs?: number;
  /** Callout streaming cadence in ms (set 0 for fast tests). */
  calloutStreamIntervalMs?: number;
  /** Simulated cursor delay multiplier (0..1; set 0 for fast tests). */
  actionDelayScale?: number;
  /** Auto-start background vision capture loop. Default: `false`. */
  autoStartVision?: boolean;
  /** Optional observer invoked whenever `UnifiedProviderRouter` fails over to a backup model. */
  onFailover?: (event: FailoverEvent) => void;
}

export interface WiredDaemonHandle {
  daemon: SkydiveDaemon;
  orchestrator: SkydiveOrchestrator;
  driver: DesktopDriver;
  router: UnifiedProviderRouter;
  discovery: ProviderDiscoveryService;
  grounder: GrounderCascade;
  advisor: ProviderSpeedCostAdvisor;
  speculativeGrounder: SpeculativeRaceGrounder;
  realtimeProxy: RouterRealtimeVoiceProxy;
  toolRouter: ToolRouter;
  localToolset: LocalToolset;
  mcpRegistry: McpRegistry;
  start: () => Promise<DaemonListenInfo>;
  stop: () => Promise<void>;
  /** Returns the active per-boot bearer auth token required on /api/* and WS upgrades. */
  getAuthToken: () => string;
  /**
   * Hot-updates a single provider configuration (API key, baseUrl, wsUrl, enabled, headers)
   * inside both `UnifiedProviderRouter` and the orchestrator's live settings snapshot.
   */
  updateProviderConfig: (
    patch: Partial<ProviderConfig> & { id: string },
  ) => Promise<ProviderConfig>;
  /** Registers & connects an MCP server at runtime (`stdio` or Streamable `http`). */
  addMcpServer: (config: McpServerRegistrationInput) => Promise<CoreMcpServerStatus>;
  /** Disconnects & unregisters an MCP server at runtime. */
  removeMcpServer: (serverId: string) => Promise<boolean>;
  /** Returns chronological provider failover events recorded during this daemon session. */
  getFailoverHistory: () => FailoverEvent[];
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the command + args to spawn the built-in real stdio `demo-mcp-server`
 * seamlessly from either bundled `packages/core/dist/cli.js` (uses bundled
 * `dist/demo-mcp-server.js` directly with Node) or TS source/Vitest (uses `tsx`).
 */
export function resolveDemoMcpServerSpawn(): { command: string; args: string[] } {
  const candidatesJs = [
    path.resolve(MODULE_DIR, 'demo-mcp-server.js'),
    path.resolve(MODULE_DIR, '../dist/demo-mcp-server.js'),
    path.resolve(process.cwd(), 'packages/core/dist/demo-mcp-server.js'),
  ];
  for (const jsPath of candidatesJs) {
    if (fs.existsSync(jsPath)) {
      return { command: process.execPath, args: [jsPath] };
    }
  }

  const tsCandidates = [
    path.resolve(MODULE_DIR, '../../mcp-tools/src/demo-mcp-server.ts'),
    path.resolve(process.cwd(), 'packages/mcp-tools/src/demo-mcp-server.ts'),
  ];
  const tsxCandidates = [
    path.resolve(MODULE_DIR, '../../../node_modules/tsx/dist/cli.mjs'),
    path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'),
  ];

  const tsPath = tsCandidates.find((p) => fs.existsSync(p)) ?? tsCandidates[0]!;
  const tsxCli = tsxCandidates.find((p) => fs.existsSync(p));
  if (tsxCli) {
    return { command: process.execPath, args: [tsxCli, tsPath] };
  }
  return { command: 'npx', args: ['tsx', tsPath] };
}

/**
 * Resolves a human-friendly `--driver` flag (`linux|macos|windows|simulated|auto`)
 * into a concrete `@libredive/driver` `DesktopDriver`.
 */
export function resolveDesktopDriver(
  choice: DriverChoice = 'auto',
  driverOptions?: Omit<CreateDesktopDriverOptions, 'platform'>,
): DesktopDriver {
  const normalized = choice.toLowerCase() as DriverChoice;
  let platform: PlatformKind | undefined;
  let fallbackToSimulated = driverOptions?.fallbackToSimulated ?? false;

  switch (normalized) {
    case 'linux':
      platform = 'linux';
      break;
    case 'macos':
    case 'darwin':
      platform = 'darwin';
      break;
    case 'windows':
    case 'win32':
      platform = 'win32';
      break;
    case 'simulated':
    case 'sandbox':
      platform = 'sandbox';
      break;
    case 'auto':
    default:
      platform = undefined;
      fallbackToSimulated = driverOptions?.fallbackToSimulated ?? true;
      break;
  }

  return createDesktopDriver({
    ...driverOptions,
    platform,
    fallbackToSimulated,
  });
}

/**
 * Builds complete `ProviderConfig` records for all 29 supported `ProviderKind`s,
 * hydrating API keys from environment variables (`process.env[apiKeyEnvVar]`)
 * when available and merging any user overrides.
 */
export function buildAllDefaultProviderConfigs(
  overrides: ProviderConfig[] = [],
  env: NodeJS.ProcessEnv = process.env,
): ProviderConfig[] {
  const overrideById = new Map<string, ProviderConfig>();
  const overrideByKind = new Map<ProviderKind, ProviderConfig>();
  for (const cfg of overrides) {
    overrideById.set(cfg.id, cfg);
    overrideByKind.set(cfg.kind, cfg);
  }

  const configs: ProviderConfig[] = [];
  const includedIds = new Set<string>();

  for (const kind of ALL_PROVIDER_KINDS) {
    const entry = PROVIDER_CATALOG[kind];
    const base = createDefaultProviderConfig(kind);
    const override = overrideById.get(base.id) ?? overrideByKind.get(kind);
    const envApiKey = entry.apiKeyEnvVar ? env[entry.apiKeyEnvVar] : undefined;
    const resolvedApiKey = override?.apiKey ?? envApiKey;

    // Local/free-without-auth providers stay enabled out of the box;
    // keyed cloud providers enable automatically when an API key is configured.
    const defaultEnabled = entry.isLocal || entry.authScheme === 'none' || Boolean(resolvedApiKey);

    const merged: ProviderConfig = {
      ...base,
      ...override,
      id: override?.id ?? base.id,
      kind,
      apiKey: resolvedApiKey,
      enabled: override?.enabled ?? defaultEnabled,
    };

    configs.push(merged);
    includedIds.add(merged.id);
  }

  // Append any extra custom provider instances with non-default IDs
  for (const extra of overrides) {
    if (!includedIds.has(extra.id)) {
      configs.push(extra);
      includedIds.add(extra.id);
    }
  }

  return configs;
}

const SENSITIVE_PROVIDER_HEADER_RE =
  /(?:authorization|cookie|api[-_]?key|auth[-_]?token|access[-_]?token|token|secret|password|passwd|credential)/i;

function stripUrlCredentialsForPublic(rawUrl?: string): string | undefined {
  if (!rawUrl) return rawUrl;
  return rawUrl.replace(/:\/\/[^:\s/@]+(?::[^@\s/]*)?@/g, '://');
}

function sanitizeHeadersForPublic(
  headers?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_PROVIDER_HEADER_RE.test(k)) continue;
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Strips runtime API keys, sensitive extraHeaders, and embedded URL credentials
 * before exposing `ProviderConfig[]` over HTTP/WS (P0-CORE-3).
 */
function sanitizeProviderConfigForPublic(config: ProviderConfig): ProviderConfig {
  const { apiKey, hasApiKey, extraHeaders, baseUrl, wsUrl, ...rest } = config;
  const cleanHeaders = sanitizeHeadersForPublic(extraHeaders);
  const isConfigured = Boolean(hasApiKey || (apiKey && apiKey.trim().length > 0));
  return {
    ...rest,
    ...(isConfigured ? { hasApiKey: true } : {}),
    ...(baseUrl !== undefined ? { baseUrl: stripUrlCredentialsForPublic(baseUrl) } : {}),
    ...(wsUrl !== undefined ? { wsUrl: stripUrlCredentialsForPublic(wsUrl) } : {}),
    ...(cleanHeaders !== undefined ? { extraHeaders: cleanHeaders } : {}),
  };
}

/**
 * Maps a `RouterProfile` (Role A / Role B / Role C) onto `SkydiveSettings['roleAssignments']`.
 */
export function profileToRoleAssignments(
  profile: RouterProfile,
): SkydiveSettings['roleAssignments'] {
  const roleA = profile.roles.roleA_voiceOmni;
  const roleB = profile.roles.roleB_planner;
  const roleC = profile.roles.roleC_grounder;

  return {
    voiceProviderId: roleA.providerId ?? roleB.providerId,
    voiceModel: roleA.model ?? roleB.model,
    plannerProviderId: roleB.providerId,
    plannerModel: roleB.model,
    grounderProviderId: roleC.visualFallback?.providerId ?? roleB.providerId,
    grounderModel: roleC.visualFallback?.model ?? roleB.model,
  };
}

function mapLocalToolCategory(name: string): ExternalToolDescriptor['category'] {
  if (name === 'shell_exec') return 'shell';
  if (name.startsWith('fs_')) return 'filesystem';
  return 'api';
}

function mapMcpStatusToCore(
  status: McpClientServerStatus,
  config?: McpServerConfig,
): CoreMcpServerStatus {
  const rawCommandOrUrl =
    config?.transport === 'stdio'
      ? [config.command, ...(config.args ?? [])].join(' ')
      : config?.transport === 'http'
        ? config.url
        : undefined;
  const commandOrUrl = rawCommandOrUrl
    ? scrubSensitiveText(rawCommandOrUrl).text
    : undefined;

  return {
    id: status.id,
    name: status.name,
    transport: status.transport,
    commandOrUrl,
    connected: status.status === 'connected',
    toolCount: status.toolCount,
    error: status.lastError ? scrubSensitiveText(status.lastError).text : undefined,
  };
}

function toMcpServerConfig(input: McpServerRegistrationInput): McpServerConfig {
  if (input.transport === 'stdio') {
    if (!input.command) {
      throw new Error('stdio MCP server requires a non-empty "command"');
    }
    return {
      id: input.id,
      name: input.name,
      transport: 'stdio',
      command: input.command,
      args: input.args,
      cwd: input.cwd,
      env: input.env,
      enabled: input.enabled,
      requestTimeoutMs: input.requestTimeoutMs,
      autoReconnect: input.autoReconnect,
      scrubEnv: input.scrubEnv,
    };
  }
  if (!input.url) {
    throw new Error('http MCP server requires a valid "url"');
  }
  return {
    id: input.id,
    name: input.name,
    transport: 'http',
    url: input.url,
    headers: input.headers,
    enabled: input.enabled,
    requestTimeoutMs: input.requestTimeoutMs,
    autoReconnect: input.autoReconnect,
  };
}

/**
 * Delegating `RealtimeVoiceAdapter` proxy backed by `UnifiedProviderRouter.resolveRoleA()`.
 * Supports:
 * - Live local `llama.cpp` `LFM3-Omni-2B` `/v1/realtime` (16 kHz in / 24 kHz out)
 * - Cloud realtime WS (`GeminiLiveRealtimeAdapter`, `OpenAIRealtimeAdapter`, `GrokRealtimeAdapter`)
 * - Modular voice cascade (`ModularVoiceCascadeAdapter`) for text-out-only local/cloud models
 * - Hot-switching Role A when presets or settings change
 * - Graceful fallback to `DemoMockRealtimeAdapter` when no live voice server is reachable
 */
export class RouterRealtimeVoiceProxy implements RealtimeVoiceAdapter {
  public kind: ProviderKind = 'llama-cpp';

  private activeAdapter: RealtimeVoiceAdapter | null = null;
  private readonly fallbackDemo = new DemoMockRealtimeAdapter();
  private usingDemoFallback = false;

  constructor(
    private readonly router: UnifiedProviderRouter,
    private readonly enableDemoFallback = true,
  ) {}

  public getActiveAdapter(): RealtimeVoiceAdapter | null {
    return this.activeAdapter;
  }

  public isUsingDemoFallback(): boolean {
    return this.usingDemoFallback;
  }

  public async connect(opts: RealtimeConnectOptions): Promise<void> {
    if (this.activeAdapter) {
      await this.activeAdapter.close().catch(() => {});
      this.activeAdapter = null;
    }

    const candidate = this.router.resolveRoleA();
    this.kind = candidate.kind;
    this.usingDemoFallback = false;

    try {
      await candidate.connect(opts);
      this.activeAdapter = candidate;
    } catch (err) {
      if (!this.enableDemoFallback || candidate instanceof DemoMockRealtimeAdapter) {
        throw err;
      }
      // Local llama.cpp or cloud WS unreachable — fall back cleanly to zero-key demo voice
      await this.fallbackDemo.connect(opts);
      this.activeAdapter = this.fallbackDemo;
      this.kind = this.fallbackDemo.kind;
      this.usingDemoFallback = true;
    }
  }

  public sendAudioPcm(pcm16: Int16Array, sampleRateHz: number): void {
    this.activeAdapter?.sendAudioPcm(pcm16, sampleRateHz);
  }

  public commitAudio(): void {
    this.activeAdapter?.commitAudio?.();
  }

  public sendScreenContextSummary(axSummary: string): void {
    this.activeAdapter?.sendScreenContextSummary?.(axSummary);
  }

  public sendVideoFrame(jpegBytes: Uint8Array, width: number, height: number): void {
    this.activeAdapter?.sendVideoFrame(jpegBytes, width, height);
  }

  public sendText(text: string): void {
    this.activeAdapter?.sendText(text);
  }

  public sendToolResult(callId: string, name: string, result: unknown): void {
    this.activeAdapter?.sendToolResult(callId, name, result);
  }

  public interruptResponse(): void {
    this.activeAdapter?.interruptResponse();
  }

  public events(): AsyncIterable<RealtimeVoiceEvent> {
    const adapter = this.activeAdapter ?? this.fallbackDemo;
    return adapter.events();
  }

  public async close(): Promise<void> {
    if (this.activeAdapter) {
      await this.activeAdapter.close().catch(() => {});
      this.activeAdapter = null;
    }
  }
}

/**
 * Router-backed `ModelAdapter` proxy so every planner turn from `SkydiveOrchestrator`
 * automatically benefits from:
 * - `UnifiedProviderRouter` 3-role routing + hot-switching
 * - Per-provider `ProviderCircuitBreaker` (instant HTTP 429 trip + cooldown)
 * - Automatic failover across preset `fallbacks[]`
 * - `LFM3-Omni-2B` 32K distant screenshot folding & `--reasoning off` / `temp=0`
 * - Zero-key `DemoMockAdapter` ultimate fallback
 */
class RouterBackedModelAdapter implements ModelAdapter {
  public readonly config: ProviderConfig;

  constructor(
    private readonly router: UnifiedProviderRouter,
    private readonly providerId: string,
    private readonly modelId: string,
    private readonly advisor?: ProviderSpeedCostAdvisor,
  ) {
    this.config =
      router.getAdapter(providerId)?.config ??
      createDefaultProviderConfig('llama-cpp', { id: providerId });
  }

  public async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const adapter = this.router.getAdapter(this.providerId);
    if (!adapter) return [];
    return adapter.listModels(signal);
  }

  public async healthCheck(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const adapter = this.router.getAdapter(this.providerId);
    if (!adapter) {
      return { ok: false, latencyMs: 0, error: `Unknown provider: ${this.providerId}` };
    }
    return adapter.healthCheck(signal);
  }

  public async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const startedMs = Date.now();
    let ttftMs: number | null = null;
    let inputTokens = 0;
    let outputTokens = 0;
    let cachedInputTokens = 0;
    let sawErrorChunk = false;
    const modelName = this.modelId || params.model;
    const providerKind = this.config.kind;

    try {
      for await (const chunk of this.router.streamPlannerTurn({
        ...params,
        providerId: this.providerId,
        model: modelName,
      })) {
        if (
          ttftMs === null &&
          (chunk.type === 'text_delta' ||
            chunk.type === 'audio_delta' ||
            chunk.type === 'tool_call')
        ) {
          ttftMs = Math.max(0, Date.now() - startedMs);
        }
        if (chunk.type === 'usage' && chunk.usage) {
          inputTokens += chunk.usage.inputTokens;
          outputTokens += chunk.usage.outputTokens;
          cachedInputTokens += chunk.usage.cachedInputTokens ?? 0;
        }
        if (chunk.type === 'error' && chunk.error) {
          sawErrorChunk = true;
          this.advisor?.recordError({
            providerId: this.providerId,
            providerKind,
            model: modelName,
            statusCode: chunk.error.statusCode,
            code: chunk.error.code,
          });
        }
        yield chunk;
      }

      if (!sawErrorChunk) {
        const totalLatencyMs = Math.max(1, Date.now() - startedMs);
        this.advisor?.recordTurnSample({
          providerId: this.providerId,
          providerKind,
          model: modelName,
          ttftMs: ttftMs ?? totalLatencyMs,
          totalLatencyMs,
          inputTokens,
          outputTokens,
          cachedInputTokens,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const is429 = /\b429\b|rate.?limit/i.test(msg);
      this.advisor?.recordError({
        providerId: this.providerId,
        providerKind,
        model: modelName,
        statusCode: is429 ? 429 : undefined,
        code: is429 ? 'RATE_LIMITED' : 'STREAM_ERROR',
      });
      throw err;
    }
  }
}

/**
 * Creates a fully wired, production-ready LibreDive Core Daemon connecting:
 * - `@libredive/driver` (`createDesktopDriver()` for Linux/macOS/Windows/Simulated)
 * - `@libredive/providers` (`UnifiedProviderRouter`, `ProviderDiscoveryService`,
 *   `GrounderCascade`, all 29 `PROVIDER_CATALOG` entries, all 5 `ROUTER_PRESETS`,
 *   live local `llama.cpp` `/v1/realtime` streaming, and zero-key `DemoMockAdapter` fallback)
 * - `@libredive/mcp-tools` (`LocalToolset` sandboxed fast-path tools, `McpRegistry` stdio/HTTP
 *   client, `ToolRouter` multi-provider schema exporter, and optional `--demo-mcp` stdio server)
 * - `@libredive/core` (`SkydiveOrchestrator` + `SkydiveDaemon` HTTP REST & `/ws` pub/sub)
 */
export function createWiredDaemon(options: WiredDaemonOptions = {}): WiredDaemonHandle {
  const enableDemoFallback = options.enableDemoFallback ?? true;
  const codexCliRunner = new NodeCodexCliRunner();
  setCodexCliRunner(codexCliRunner);
  const agyAcpRunner = new NodeAgyAcpRunner();
  setAgyAcpRunner(agyAcpRunner);
  const driver =
    options.driver ?? resolveDesktopDriver(options.driverChoice ?? 'auto', options.driverOptions);

  const initialConfigs = buildAllDefaultProviderConfigs(options.providerOverrides);
  const failoverHistory: FailoverEvent[] = [];
  const advisor = new ProviderSpeedCostAdvisor();

  const router = new UnifiedProviderRouter({
    initialPreset:
      options.initialPreset ?? options.initialSettings?.activePresetId ?? 'free-local-lfm3-omni',
    providers: initialConfigs,
    enableDemoFallback,
    onFailover: (event) => {
      failoverHistory.push(event);
      const fromCfg = router.getAdapter(event.from.providerId)?.config;
      const is429 = /\b429\b|rate.?limit/i.test(event.reason);
      advisor.recordError({
        providerId: event.from.providerId,
        providerKind: fromCfg?.kind ?? 'llama-cpp',
        model: event.from.model,
        statusCode: is429 ? 429 : undefined,
        code: is429 ? 'RATE_LIMITED' : 'FAILOVER',
      });
      options.onFailover?.(event);
    },
  });

  const discovery = new ProviderDiscoveryService();
  const grounder = router.getGrounderCascade();

  // Record every Role C visual grounder turn into ProviderSpeedCostAdvisor
  const advisorTrackedGrounder: GrounderAdapter = {
    ground: async (req: GroundingRequest, signal?: AbortSignal): Promise<GroundingResult> => {
      const startedMs = Date.now();
      const roleC = router.getActiveProfile().roles.roleC_grounder.visualFallback;
      const providerId = roleC?.providerId ?? router.getActiveProfile().roles.roleB_planner.providerId;
      const model = roleC?.model ?? router.getActiveProfile().roles.roleB_planner.model;
      const providerKind = router.getAdapter(providerId)?.config.kind ?? 'llama-cpp';
      try {
        const res = await grounder.ground(req, signal);
        const totalLatencyMs = Math.max(1, Date.now() - startedMs);
        advisor.recordTurnSample({
          providerId,
          providerKind,
          model,
          ttftMs: totalLatencyMs,
          totalLatencyMs,
          inputTokens: 256,
          outputTokens: 24,
        });
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const is429 = /\b429\b|rate.?limit/i.test(msg);
        advisor.recordError({
          providerId,
          providerKind,
          model,
          statusCode: is429 ? 429 : undefined,
          code: is429 ? 'RATE_LIMITED' : 'GROUNDER_ERROR',
        });
        throw err;
      }
    },
  };

  // Wave 13A Fastest Mode: Tier 0/1B (A11y + Classical CV) fast grounder racing Tier 3 VLM
  const fastTierGrounder: GrounderAdapter = {
    ground: async (req: GroundingRequest, signal?: AbortSignal): Promise<GroundingResult> => {
      if (signal?.aborted) {
        throw new Error('Aborted');
      }
      const startedMs = Date.now();
      let candidates = req.a11yElements ?? [];

      // Enrich sparse A11y (<3) with Classical CV canvas proposals before fuzzy matching
      if (candidates.length < 3 && req.screenshot?.base64) {
        const pngBuf = Buffer.from(req.screenshot.base64, 'base64');
        const merged = mergeA11yWithCvProposals(candidates, pngBuf, { minA11yCount: 3 });
        candidates = merged.elements;
      }

      if (req.elementId !== undefined) {
        const exact = candidates.find((el) => el.id === req.elementId);
        if (exact) {
          const pt = getRectCenter(exact.bounds);
          return {
            x: pt.x,
            y: pt.y,
            bounds: exact.bounds,
            confidence: 0.98,
            method: 'a11y-id',
            latencyMs: Math.max(0, Date.now() - startedMs),
          };
        }
      }

      const fuzzy = fuzzyMatchA11yTargets(req.targetDescription, candidates);
      if (fuzzy.length > 0) {
        const best = fuzzy[0]!;
        const normDesc = req.targetDescription.trim().toLowerCase();
        const normName = best.name.trim().toLowerCase();
        const exactNameMatch = normName === normDesc || normName.includes(normDesc);
        const pt = getRectCenter(best.bounds);
        return {
          x: pt.x,
          y: pt.y,
          bounds: best.bounds,
          confidence: exactNameMatch ? 0.92 : 0.78,
          method: best.appName === 'Canvas' ? 'som-tag' : 'a11y-fuzzy',
          latencyMs: Math.max(0, Date.now() - startedMs),
        };
      }

      throw new Error(`No Tier 0/1B match for "${req.targetDescription}"`);
    },
  };

  const speculativeGrounder = new SpeculativeRaceGrounder(
    fastTierGrounder,
    advisorTrackedGrounder,
    {
      confidenceThreshold: 0.72,
      timeoutMs: 4_000,
    },
  );

  const realtimeProxy = new RouterRealtimeVoiceProxy(router, enableDemoFallback);

  // Wire @libredive/mcp-tools: Sandboxed LocalToolset + McpRegistry + ToolRouter
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const localToolset = createLocalTools({ workspaceRoot });
  const mcpConfigsById = new Map<string, McpServerConfig>();
  const initialMcpConfigs: McpServerConfig[] = [];

  if (options.enableDemoMcp) {
    const demoSpawn = resolveDemoMcpServerSpawn();
    initialMcpConfigs.push({
      id: 'demo',
      name: 'LibreDive Demo MCP Server',
      transport: 'stdio',
      command: demoSpawn.command,
      args: demoSpawn.args,
      requestTimeoutMs: 10_000,
    });
  }
  if (options.mcpServers) {
    initialMcpConfigs.push(...options.mcpServers);
  }
  for (const cfg of initialMcpConfigs) {
    mcpConfigsById.set(cfg.id, cfg);
  }

  const mcpRegistry = new McpRegistry(initialMcpConfigs);
  const toolRouter = new ToolRouter({
    localTools: localToolset,
    mcpRegistry,
    // Fail-closed defense-in-depth for any direct `handle.toolRouter.executeTool()` callers;
    // calls routed through `orchestrator.callTool()` are pre-approved by `SafetyGate`.
    safetyHook: (ctx) => {
      if (ctx.risk === 'critical' || ctx.risk === 'high') {
        return {
          allow: false,
          decision: 'block',
          reason: `Blocked high-risk tool "${ctx.toolName}" without SafetyGate approval`,
        };
      }
      return { allow: true, decision: 'allow' };
    },
  });

  const addMcpServer = async (input: McpServerRegistrationInput): Promise<CoreMcpServerStatus> => {
    const cfg = toMcpServerConfig(input);
    mcpConfigsById.set(cfg.id, cfg);
    mcpRegistry.registerServer(cfg);
    if (cfg.enabled === false) {
      const status = mcpRegistry.getServerStatus(cfg.id);
      if (!status) throw new Error(`Failed to register MCP server "${cfg.id}"`);
      return mapMcpStatusToCore(status, cfg);
    }
    const status = await mcpRegistry.connectServer(cfg.id);
    return mapMcpStatusToCore(status, cfg);
  };

  const removeMcpServer = async (serverId: string): Promise<boolean> => {
    mcpConfigsById.delete(serverId);
    return mcpRegistry.unregisterServer(serverId);
  };

  const toolExecutor: ToolExecutorHook = {
    listServers: (): CoreMcpServerStatus[] => {
      const builtinServer: CoreMcpServerStatus = {
        id: 'local-tools',
        name: 'Sandboxed Local Fast-Path',
        transport: 'builtin',
        commandOrUrl: workspaceRoot,
        connected: true,
        toolCount: localToolset.getTools().length,
      };
      const mcpServers = mcpRegistry
        .listServerStatuses()
        .map((st) => mapMcpStatusToCore(st, mcpConfigsById.get(st.id)));
      return [builtinServer, ...mcpServers];
    },

    listTools: (): ExternalToolDescriptor[] => {
      // Note: http_fetch_safe is NOT unconditionally read-only (POST/PUT/DELETE mutate state;
      // evaluated dynamically per call inside orchestrator.buildSyntheticActionForTool — P1-CORE-5!).
      const READ_ONLY_LOCAL_TOOLS = new Set([
        'fs_read',
        'fs_list',
        'fs_search',
        'clipboard_read',
      ]);
      const out: ExternalToolDescriptor[] = [];

      for (const local of localToolset.getTools()) {
        const isReadOnly = READ_ONLY_LOCAL_TOOLS.has(local.name);
        const defaultRisk = local.classifyRisk(
          local.name === 'shell_exec' ? { command: 'sh' } : {},
        );
        out.push({
          name: local.name,
          serverId: 'local-tools',
          serverName: 'Sandboxed Local Fast-Path',
          description: local.description,
          inputSchema: local.parameters,
          riskLevel: local.name === 'shell_exec' ? 'high' : defaultRisk.riskLevel,
          category: mapLocalToolCategory(local.name),
          readOnly: isReadOnly,
        });
      }

      for (const entry of mcpRegistry.listAllTools()) {
        const risk = classifyMcpToolRisk(entry.fullName, entry.descriptor);
        const serverStatus = mcpRegistry.getServerStatus(entry.serverId);
        out.push({
          name: entry.fullName,
          serverId: entry.serverId,
          serverName: serverStatus?.name ?? entry.serverId,
          description:
            entry.descriptor.description ??
            `MCP tool "${entry.toolName}" on server "${entry.serverId}".`,
          inputSchema: entry.descriptor.inputSchema,
          riskLevel: risk.riskLevel,
          category: 'mcp',
          readOnly: !risk.mutating,
        });
      }

      return out;
    },

    callTool: async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<ToolCallResult> => {
      // Orchestrator has ALREADY evaluated & approved this call through deterministic SafetyGate!
      const res = await toolRouter.executeTool(name, args, {
        safetyHook: () => ({ allow: true, decision: 'allow' }),
      });

      const parsedMcp = parseMcpToolName(name);
      const isSafetyBlocked = Boolean(res.blockedReason);
      return {
        ok: res.ok,
        toolName: name,
        serverId: parsedMcp?.serverId ?? 'local-tools',
        output: res.output,
        error: res.error ?? res.blockedReason,
        latencyMs: res.durationMs,
        blockedBySafety: isSafetyBlocked ? true : undefined,
        matchedRule: res.riskMetadata?.matchedRule,
      };
    },

    addServer: addMcpServer,
    removeServer: removeMcpServer,
  };

  // Maintain runtime secret map + last-synced snapshot fingerprints so unrelated
  // settings updates (e.g. voiceReplies or preset switches) never overwrite live
  // discovered local server URLs, while explicit provider config edits hot-sync cleanly!
  const secretKeysById = new Map<string, string>();
  const lastPublicConfigJsonById = new Map<string, string>();
  for (const cfg of initialConfigs) {
    if (cfg.apiKey) {
      secretKeysById.set(cfg.id, cfg.apiKey);
    }
    lastPublicConfigJsonById.set(cfg.id, JSON.stringify(sanitizeProviderConfigForPublic(cfg)));
  }

  let daemonRef: SkydiveDaemon | null = null;
  let syncingFromDiscovery = false;

  const syncSingleProviderIntoRouter = (incoming: ProviderConfig): ProviderConfig => {
    const existing = router.getAdapter(incoming.id)?.config;

    // P0-CORE-3: If baseUrl or wsUrl changes, NEVER silently reuse a previously stored apiKey
    // or sensitive extraHeaders (prevents API key exfiltration by redirecting provider endpoints!).
    const baseUrlChanged =
      incoming.baseUrl !== undefined &&
      existing?.baseUrl !== undefined &&
      incoming.baseUrl !== existing.baseUrl;
    const wsUrlChanged =
      incoming.wsUrl !== undefined &&
      existing?.wsUrl !== undefined &&
      incoming.wsUrl !== existing.wsUrl;
    const endpointChanged = baseUrlChanged || wsUrlChanged;

    if (endpointChanged && !incoming.apiKey) {
      secretKeysById.delete(incoming.id);
    }

    const resolvedKey = incoming.apiKey
      ? incoming.apiKey
      : endpointChanged
        ? undefined
        : (secretKeysById.get(incoming.id) ?? existing?.apiKey);

    if (incoming.apiKey) {
      secretKeysById.set(incoming.id, incoming.apiKey);
    }

    const baseTemplate = existing ?? createDefaultProviderConfig(incoming.kind, { id: incoming.id });
    const merged: ProviderConfig = {
      ...baseTemplate,
      ...(endpointChanged ? { extraHeaders: undefined } : {}),
      ...incoming,
      apiKey: resolvedKey,
      enabled: incoming.enabled ?? (Boolean(resolvedKey) || existing?.enabled || true),
    };
    router.registerProvider(merged);
    lastPublicConfigJsonById.set(merged.id, JSON.stringify(sanitizeProviderConfigForPublic(merged)));
    return merged;
  };

  const providerCatalog: ProviderCatalogHook = {
    listProviders: () =>
      router.listRegisteredProviders().map((cfg) => sanitizeProviderConfigForPublic(cfg)),

    listPresets: () => listPresetProfiles(),

    discover: async (opts): Promise<ProviderDiscoveryResult> => {
      const includeCloudCatalogs = opts?.includeCloudCatalogs ?? true;
      const includeOpenRouterCatalog =
        options.discoveryOptions?.includeOpenRouterCatalog !== undefined
          ? options.discoveryOptions.includeOpenRouterCatalog && includeCloudCatalogs
          : includeCloudCatalogs;

      const report = await discovery.discoverLocal({
        timeoutMs: 350,
        ...options.discoveryOptions,
        includeOpenRouterCatalog,
      });

      // Also detect signed-in local OpenAI Codex CLI (`codex login status` — zero secret leakage)
      const codexStart = Date.now();
      const codexStatus = await codexCliRunner.checkStatus().catch(() => ({
        installed: false,
        authenticated: false,
        error: 'Codex CLI check failed',
      }));
      const codexAdapter = router.getAdapter('codex-cli');
      const codexModels =
        codexStatus.authenticated && codexAdapter ? await codexAdapter.listModels() : [];
      const codexHealth: ProviderHealthStatus = {
        providerId: 'codex-cli',
        kind: 'codex-cli',
        ok: codexStatus.authenticated,
        latencyMs: Math.max(0, Date.now() - codexStart),
        modelsCount: codexModels.length,
        error: codexStatus.authenticated ? undefined : codexStatus.error,
        checkedAtMs: Date.now(),
      };
      report.health.push(codexHealth);
      if (codexStatus.authenticated && codexAdapter) {
        report.detectedProviders.push({ ...codexAdapter.config, enabled: true, hasApiKey: true });
        report.models.push(...codexModels);
      }

      // Also detect signed-in local Antigravity ACP (`agy acp --stdio`)
      const agyStart = Date.now();
      const agyStatus = await agyAcpRunner.checkStatus().catch(() => ({
        installed: false,
        authenticated: false,
        error: 'Antigravity ACP check failed',
      }));
      const agyAdapter = router.getAdapter('agy-acp');
      const agyModels =
        agyStatus.authenticated && agyAdapter ? await agyAdapter.listModels() : [];
      const agyHealth: ProviderHealthStatus = {
        providerId: 'agy-acp',
        kind: 'agy-acp',
        ok: agyStatus.authenticated,
        latencyMs: Math.max(0, Date.now() - agyStart),
        modelsCount: agyModels.length,
        error: agyStatus.authenticated ? undefined : agyStatus.error,
        checkedAtMs: Date.now(),
      };
      report.health.push(agyHealth);
      if (agyStatus.authenticated && agyAdapter) {
        report.detectedProviders.push({ ...agyAdapter.config, enabled: true, hasApiKey: true });
        report.models.push(...agyModels);
      }

      // Hot-register any live local servers detected during discovery into the router
      if (report.detectedProviders.length > 0) {
        for (const detected of report.detectedProviders) {
          syncSingleProviderIntoRouter({ ...detected, enabled: true });
        }
        if (daemonRef) {
          syncingFromDiscovery = true;
          try {
            const vlDetected = report.detectedProviders.find((p) => p.id === 'llama-cpp-vl');
            const vlModel = vlDetected
              ? report.models.find((m) => m.providerId === 'llama-cpp-vl')?.id ??
                'LiquidAI/LFM3-VL-2B-GGUF:Q4_0'
              : undefined;
            const currentSettings = daemonRef.orchestrator.getState().settings;
            const nextRoleAssignments = vlDetected
              ? {
                  ...currentSettings.roleAssignments,
                  grounderProviderId: 'llama-cpp-vl',
                  grounderModel: vlModel ?? currentSettings.roleAssignments.grounderModel,
                }
              : currentSettings.roleAssignments;

            await daemonRef.orchestrator.updateSettings({
              providerConfigs: router
                .listRegisteredProviders()
                .map((cfg) => sanitizeProviderConfigForPublic(cfg)),
              roleAssignments: nextRoleAssignments,
            });
          } finally {
            syncingFromDiscovery = false;
          }
        }
      }

      return {
        health: report.health,
        models: report.models,
      };
    },

    discoverAll: async (opts) => {
      const report = await discoverAllProviders({
        timeoutMs: 350,
        includeOpenRouterCatalog: false,
        ...options.discoveryOptions,
        ...opts,
        env: process.env,
      });

      if (report.detectedProviders.length > 0) {
        for (const detected of report.detectedProviders) {
          syncSingleProviderIntoRouter({ ...detected, enabled: true });
        }
      }

      return report as unknown as Record<string, unknown>;
    },

    testProvider: async (providerId: string): Promise<ProviderHealthStatus> => {
      const started = Date.now();
      let adapter = router.getAdapter(providerId);

      // Allow testing by ProviderKind as well as ProviderConfig.id (e.g. 'llama-cpp' or 'llama-cpp-local')
      if (!adapter && providerId in PROVIDER_CATALOG) {
        const entry = PROVIDER_CATALOG[providerId as ProviderKind];
        adapter =
          router.getAdapter(entry.id) ?? createModelAdapter(createDefaultProviderConfig(entry.kind));
      }

      if (!adapter) {
        if (providerId === 'demo-mock') {
          const demo = new DemoMockAdapter();
          const hc = await demo.healthCheck();
          const models = await demo.listModels();
          return {
            providerId: 'demo-mock',
            kind: 'custom-openai',
            ok: hc.ok,
            latencyMs: hc.latencyMs,
            modelsCount: models.length,
            checkedAtMs: Date.now(),
          };
        }
        return {
          providerId,
          kind: 'custom-openai',
          ok: false,
          latencyMs: Date.now() - started,
          modelsCount: 0,
          error: `Unknown provider "${providerId}"`,
          checkedAtMs: Date.now(),
        };
      }

      const health = await adapter.healthCheck();
      let modelsCount = 0;
      if (health.ok) {
        try {
          const models = await adapter.listModels();
          modelsCount = models.length;
        } catch {
          modelsCount = 0;
        }
      }

      return {
        providerId: adapter.config.id,
        kind: adapter.config.kind,
        ok: health.ok,
        latencyMs: health.latencyMs,
        modelsCount,
        error: health.error,
        checkedAtMs: Date.now(),
      };
    },

    selectPreset: (presetId: RouterPresetId): Partial<SkydiveSettings> => {
      const profile =
        presetId === 'custom' ? router.getActiveProfile() : router.selectPreset(presetId);

      const roleAssignments = profileToRoleAssignments(profile);
      const patch: Partial<SkydiveSettings> = {
        activePresetId: profile.id,
        roleAssignments,
      };
      if (profile.roles.roleA_voiceOmni.ttsVoice) {
        patch.ttsVoice = profile.roles.roleA_voiceOmni.ttsVoice;
      }
      return patch;
    },

    resolveModelAdapter: (providerId: string, modelId: string): ModelAdapter =>
      new RouterBackedModelAdapter(router, providerId, modelId, advisor),

    resolveRealtimeAdapter: (): RealtimeVoiceAdapter => realtimeProxy,

    resolveGrounderAdapter: () => advisorTrackedGrounder,
  };

  // Auto Tier 1B: Classical CV Canvas Fallback (<7 ms on 1280x800 when OS A11y has <3 nodes)
  const cvDetectHook: CvDetectHook = {
    enrichSparseA11y: ({ frame, a11yElements, appName }) => {
      if (!frame.base64) {
        return { elements: a11yElements, usedCvFallback: false, cvCount: 0, latencyMs: 0 };
      }
      const pngBuffer = Buffer.from(frame.base64, 'base64');
      const merged = mergeA11yWithCvProposals(a11yElements, pngBuffer, {
        minA11yCount: 3,
        appName,
      });
      return {
        elements: merged.elements,
        usedCvFallback: merged.usedCvFallback,
        cvCount: merged.cvResult?.elements.length ?? 0,
        latencyMs: merged.cvResult?.latencyMs ?? 0,
      };
    },
  };

  // Auto Tier 0B: <2 ms Chrome MV3 Companion Extension DOM Fast-Path (post-SafetyGate!)
  const browserActionHook: BrowserActionHook = {
    isAvailable: () => {
      if (!daemonRef) return false;
      const snap = daemonRef.getLatestBrowserSnapshot();
      return daemonRef.getBrowserClientCount() > 0 && Boolean(snap && !snap.pageBlackedOut);
    },
    getActiveTabInfo: () => {
      const snap = daemonRef?.getLatestBrowserSnapshot() ?? null;
      return {
        connected: (daemonRef?.getBrowserClientCount() ?? 0) > 0,
        pageBlackedOut: Boolean(snap?.pageBlackedOut),
        tabId: snap?.tabId,
        url: snap?.url,
        selectors: snap?.selectors ?? {},
      };
    },
    dispatchAction: async ({ action, mode, targetElement }) => {
      if (!daemonRef) {
        return { ok: false, handled: false, summary: 'Daemon not ready', latencyMs: 0 };
      }
      const snap = daemonRef.getLatestBrowserSnapshot();
      if (!snap || snap.pageBlackedOut || daemonRef.getBrowserClientCount() === 0) {
        return { ok: false, handled: false, summary: 'Browser bridge unavailable', latencyMs: 0 };
      }

      const domAction = computerActionToBrowserDomAction(action, snap.selectors, targetElement?.id);
      if (!domAction) {
        return { ok: false, handled: false, summary: 'Action not supported on DOM bridge', latencyMs: 0 };
      }

      const outcome = await daemonRef.executeBrowserDomAction({
        action: domAction,
        tabId: snap.tabId,
        mode,
        timeoutMs: 3_000,
        // SkydiveOrchestrator already evaluated SafetyGate + confirmation before calling dispatchSingleAction
        skipSafetyConfirm: true,
      });

      return {
        ok: outcome.ok,
        handled: true,
        summary: outcome.ok
          ? `DOM fast-path ${domAction.kind} (${outcome.result?.latencyMs ?? 0}ms)`
          : `DOM fast-path ${domAction.kind} failed: ${outcome.error ?? 'error'}`,
        latencyMs: outcome.result?.latencyMs ?? 0,
        error: outcome.error,
      };
    },
  };

  // Wave 13A: Live ProviderSpeedCostAdvisor snapshot hook for GET /api/advisor
  const advisorHook: AdvisorHook = {
    getSnapshot: (opts) => {
      const candidates: AdvisorCandidateInput[] = router.listRegisteredProviders().map((cfg) => ({
        providerId: cfg.id,
        kind: cfg.kind,
        enabled: cfg.enabled,
      }));
      const voice = advisor.recommendBestForRole('voice', candidates, { preferFree: true });
      const planner = advisor.recommendBestForRole('planner', candidates, { preferFree: true });
      const grounderRec = advisor.recommendBestForRole('grounder', candidates, {
        preferFree: true,
        requireVision: true,
      });

      const metrics = daemonRef?.orchestrator.getState().metrics;
      const activeMinutes =
        opts?.activeMinutes ??
        Math.max(1, Number(((metrics?.activeSeconds ?? 60) / 60).toFixed(2)));
      const startedAt = metrics?.sessionStartedAtMs ?? null;
      const elapsedMinutes = startedAt !== null ? Math.max(0, (Date.now() - startedAt) / 60_000) : 0;
      const idleMinutes =
        opts?.idleMinutes ?? Math.max(0, Number((elapsedMinutes - activeMinutes).toFixed(2)));

      const savings = advisor.computeSkydiveSavings({
        activeMinutes,
        idleMinutes,
        sessionsPerMonth: opts?.sessionsPerMonth ?? 30,
      });

      return {
        rankings: {
          voice,
          planner,
          grounder: grounderRec,
        },
        savings,
        providerStats: advisor.getAllProviderStats(),
        sessionSummary: advisor.getSessionSummary(),
      };
    },
  };

  const activeProfile = router.getActiveProfile();
  const initialRoleAssignments = {
    ...profileToRoleAssignments(activeProfile),
    ...(options.initialSettings?.roleAssignments ?? {}),
  };

  const deps: CoreDependencies = {
    driver,
    realtimeVoice: realtimeProxy,
    grounder: advisorTrackedGrounder,
    speculativeGrounder,
    providerCatalog,
    toolExecutor,
    cvDetectHook,
    browserActionHook,
    advisorHook,
    onSettingsPersisted: (updatedSettings) => {
      if (syncingFromDiscovery) return;

      // 1. Hot-sync ONLY provider configs that were explicitly modified or carry a new apiKey
      if (Array.isArray(updatedSettings.providerConfigs)) {
        for (const cfg of updatedSettings.providerConfigs) {
          const fingerprint = JSON.stringify(sanitizeProviderConfigForPublic(cfg));
          if (cfg.apiKey || fingerprint !== lastPublicConfigJsonById.get(cfg.id)) {
            syncSingleProviderIntoRouter(cfg);
          }
        }
      }

      // 2. Keep active preset and role assignments in sync with router
      const currentProfile = router.getActiveProfile();
      if (
        updatedSettings.activePresetId !== 'custom' &&
        updatedSettings.activePresetId !== currentProfile.id
      ) {
        router.selectPreset(updatedSettings.activePresetId);
      }

      const targetRoles = updatedSettings.roleAssignments;
      const latestProfile = router.getActiveProfile();
      if (
        targetRoles.plannerProviderId !== latestProfile.roles.roleB_planner.providerId ||
        targetRoles.plannerModel !== latestProfile.roles.roleB_planner.model
      ) {
        router.switchRoleB(targetRoles.plannerProviderId, targetRoles.plannerModel);
      }

      if (
        targetRoles.voiceProviderId !== latestProfile.roles.roleA_voiceOmni.providerId ||
        targetRoles.voiceModel !== latestProfile.roles.roleA_voiceOmni.model
      ) {
        router.switchRoleA({
          providerId: targetRoles.voiceProviderId,
          model: targetRoles.voiceModel,
        });
      }
    },
  };

  const daemon = new SkydiveDaemon({
    host: options.host ?? DEFAULT_DAEMON_HOST,
    port: options.port ?? DEFAULT_DAEMON_PORT,
    authToken: options.authToken,
    tokenFilePath: options.tokenFilePath,
    deps,
    memoryFilePath: options.memoryFilePath,
    confirmTimeoutMs: options.confirmTimeoutMs,
    calloutStreamIntervalMs: options.calloutStreamIntervalMs,
    actionDelayScale: options.actionDelayScale,
    autoStartVision: options.autoStartVision ?? false,
    initialSettings: {
      ...options.initialSettings,
      activePresetId: activeProfile.id,
      providerConfigs: router
        .listRegisteredProviders()
        .map((cfg) => sanitizeProviderConfigForPublic(cfg)),
      roleAssignments: initialRoleAssignments,
    },
  });
  daemonRef = daemon;

  const updateProviderConfig = async (
    patch: Partial<ProviderConfig> & { id: string },
  ): Promise<ProviderConfig> => {
    const existing = router.getAdapter(patch.id)?.config;
    const kind: ProviderKind = patch.kind ?? existing?.kind ?? 'custom-openai';
    const base = existing ?? createDefaultProviderConfig(kind, { id: patch.id });
    const updated = syncSingleProviderIntoRouter({
      ...base,
      ...patch,
      id: patch.id,
      kind,
    });

    const sanitizedList = router
      .listRegisteredProviders()
      .map((cfg) => sanitizeProviderConfigForPublic(cfg));
    await daemon.orchestrator.updateSettings({ providerConfigs: sanitizedList });
    return sanitizeProviderConfigForPublic(updated);
  };

  const start = async (): Promise<DaemonListenInfo> => {
    if (initialMcpConfigs.length > 0) {
      await mcpRegistry.connectAll();
    }
    return daemon.start();
  };

  const stop = async (): Promise<void> => {
    await mcpRegistry.disconnectAll().catch(() => {});
    await daemon.stop();
  };

  return {
    daemon,
    orchestrator: daemon.orchestrator,
    driver,
    router,
    discovery,
    grounder,
    advisor,
    speculativeGrounder,
    realtimeProxy,
    toolRouter,
    localToolset,
    mcpRegistry,
    start,
    stop,
    getAuthToken: () => daemon.getAuthToken(),
    updateProviderConfig,
    addMcpServer,
    removeMcpServer,
    getFailoverHistory: () => [...failoverHistory],
  };
}

function computerActionToBrowserDomAction(
  action: ComputerAction,
  selectors: Record<string, string>,
  fallbackElementId?: number,
): DomAction | null {
  const resolveTarget = (
    elId?: number,
  ): { elementId?: number; selector?: string } => {
    const id = elId ?? fallbackElementId;
    if (id !== undefined) {
      const selector = selectors[String(id)];
      return { elementId: id, ...(selector ? { selector } : {}) };
    }
    return {};
  };

  switch (action.kind) {
    case 'click': {
      const target = resolveTarget(action.elementId);
      if (action.clicks >= 2) {
        return {
          kind: 'double_click',
          ...target,
          x: action.x,
          y: action.y,
          button: action.button,
          intent: action.intent,
        };
      }
      return {
        kind: 'click',
        ...target,
        x: action.x,
        y: action.y,
        button: action.button,
        intent: action.intent,
      };
    }
    case 'type': {
      const target = resolveTarget(undefined);
      return {
        kind: 'type',
        ...target,
        text: action.text,
        clearFirst: false,
        pressEnter: action.pressEnter ?? false,
        intent: action.intent,
      };
    }
    case 'scroll': {
      const target = resolveTarget(action.elementId);
      return {
        kind: 'scroll',
        ...target,
        x: action.x,
        y: action.y,
        direction: action.direction,
        amount: action.amount,
        intent: action.intent,
      };
    }
    case 'key': {
      const target = resolveTarget(undefined);
      return {
        kind: 'key',
        ...target,
        combo: action.combo,
        intent: action.intent,
      };
    }
    default:
      return null;
  }
}

export { PROVIDER_CATALOG, ROUTER_PRESETS, resolvePresetProfile };
