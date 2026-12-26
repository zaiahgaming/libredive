import type {
  GroundingRequest,
  GroundingResult,
  ModelAdapter,
  ModelTarget,
  ProviderConfig,
  RealtimeVoiceAdapter,
  RouterPresetId,
  RouterProfile,
  STTAdapter,
  StreamChunk,
  StreamTurnParams,
  TTSAdapter,
} from '@libredive/shared';
import {
  createDefaultProviderConfig,
  inferModelCapabilities,
} from './catalog.js';
import { resolvePresetProfile } from './presets.js';
import { AnthropicAdapter } from './adapters/anthropic.js';
import { ChromeBuiltInAiAdapter } from './adapters/chrome-ai.js';
import { CodexCliAdapter } from './adapters/codex-cli.js';
import { AgyAcpAdapter } from './adapters/agy-acp.js';
import { DemoMockAdapter, DemoMockRealtimeAdapter } from './adapters/demo-mock.js';
import { GeminiAdapter, GeminiLiveRealtimeAdapter } from './adapters/gemini.js';
import { Lfm3OmniRealtimeAdapter, LlamaCppAdapter } from './adapters/llama-cpp.js';
import { OllamaAdapter } from './adapters/ollama.js';
import { OpenAICompatAdapter } from './adapters/openai-compat.js';
import {
  AwsBedrockAdapter,
  AzureOpenAIAdapter,
  GoogleVertexAdapter,
  GrokRealtimeAdapter,
  MlxLocalAdapter,
  OpenAIRealtimeAdapter,
  OpenAIResponsesAdapter,
  WebGpuLfm3OmniAdapter,
} from './adapters/realtime-cloud.js';
import { GrounderCascade, VisualGrounderAdapter } from './grounding/cascade.js';
import { foldDistantScreenshots, UNIVERSAL_DESKTOP_TOOLS } from './translator.js';
import { ModularVoiceCascadeAdapter } from './voice/cascade.js';
import { GroqWhisperSTT, LocalWhisperSTT, MoonshineSTT, WebSpeechSTT } from './voice/stt.js';
import { KokoroTTS, Lfm3OmniTTS, PocketTTS, WebSpeechTTS } from './voice/tts.js';
import { parseRetryAfterMs, redactSecrets } from './utils/isomorphic.js';

// ============================================================================
// 1. Per-Provider Circuit Breaker
// ============================================================================

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitRecord {
  state: CircuitState;
  failures: number;
  openedAtMs?: number;
  cooldownUntilMs?: number;
  lastError?: string;
}

export interface CircuitBreakerOptions {
  /** Number of consecutive failures before opening circuit (default 2; HTTP 429 opens immediately). */
  failureThreshold?: number;
  /** Exponential backoff schedule in ms (default [15_000, 60_000, 300_000]). */
  backoffScheduleMs?: readonly number[];
  /** Custom clock for deterministic tests. */
  now?: () => number;
}

export class ProviderCircuitBreaker {
  private readonly records = new Map<string, CircuitRecord>();
  private readonly failureThreshold: number;
  private readonly backoffScheduleMs: readonly number[];
  private readonly now: () => number;

  constructor(opts: CircuitBreakerOptions = {}) {
    this.failureThreshold = opts.failureThreshold ?? 2;
    this.backoffScheduleMs = opts.backoffScheduleMs ?? [15_000, 60_000, 300_000];
    this.now = opts.now ?? (() => Date.now());
  }

  getNow(): number {
    return this.now();
  }

  private key(providerId: string, model: string): string {
    return `${providerId}::${model}`;
  }

  canExecute(providerId: string, model: string): boolean {
    const rec = this.records.get(this.key(providerId, model));
    if (!rec || rec.state === 'CLOSED') return true;
    if (rec.state === 'OPEN') {
      if (rec.cooldownUntilMs !== undefined && this.now() >= rec.cooldownUntilMs) {
        rec.state = 'HALF_OPEN';
        return true;
      }
      return false;
    }
    return true;
  }

  recordSuccess(providerId: string, model: string): void {
    this.records.set(this.key(providerId, model), {
      state: 'CLOSED',
      failures: 0,
    });
  }

  recordFailure(
    providerId: string,
    model: string,
    opts?: { statusCode?: number; retryAfterMs?: number; message?: string },
  ): CircuitRecord {
    const k = this.key(providerId, model);
    const prev = this.records.get(k) ?? { state: 'CLOSED' as CircuitState, failures: 0 };
    const failures = prev.failures + 1;

    // HTTP 429 (Rate Limit / Free RPD Exhausted) trips OPEN immediately!
    const shouldOpen = opts?.statusCode === 429 || failures >= this.failureThreshold;
    if (shouldOpen) {
      const backoffIdx = Math.min(
        Math.max(0, failures - 1),
        this.backoffScheduleMs.length - 1,
      );
      const defaultCooldown = this.backoffScheduleMs[backoffIdx] ?? 60_000;
      const cooldownMs = opts?.retryAfterMs ?? (opts?.statusCode === 429 ? 60_000 : defaultCooldown);
      const ts = this.now();
      const updated: CircuitRecord = {
        state: 'OPEN',
        failures,
        openedAtMs: ts,
        cooldownUntilMs: ts + cooldownMs,
        lastError: opts?.message,
      };
      this.records.set(k, updated);
      return updated;
    }

    const updated: CircuitRecord = {
      state: 'CLOSED',
      failures,
      lastError: opts?.message,
    };
    this.records.set(k, updated);
    return updated;
  }

  getState(providerId: string, model: string): CircuitRecord {
    const rec = this.records.get(this.key(providerId, model));
    if (!rec) return { state: 'CLOSED', failures: 0 };
    if (rec.state === 'OPEN' && rec.cooldownUntilMs !== undefined && this.now() >= rec.cooldownUntilMs) {
      return { ...rec, state: 'HALF_OPEN' };
    }
    return { ...rec };
  }

  reset(providerId?: string, model?: string): void {
    if (providerId && model) {
      this.records.delete(this.key(providerId, model));
    } else {
      this.records.clear();
    }
  }
}

// ============================================================================
// 2. Adapter Factories (Covers all 29 ProviderKinds)
// ============================================================================

export function createModelAdapter(config: ProviderConfig): ModelAdapter {
  switch (config.kind) {
    case 'llama-cpp':
      return new LlamaCppAdapter(config);
    case 'ollama':
      return new OllamaAdapter(config);
    case 'gemini':
      return new GeminiAdapter(config);
    case 'anthropic':
      return new AnthropicAdapter(config);
    case 'openai':
      return new OpenAIResponsesAdapter(config);
    case 'azure-openai':
      return new AzureOpenAIAdapter(config);
    case 'aws-bedrock':
      return new AwsBedrockAdapter(config);
    case 'google-vertex':
      return new GoogleVertexAdapter(config);
    case 'mlx':
      return new MlxLocalAdapter(config);
    case 'webgpu-browser':
      return new WebGpuLfm3OmniAdapter(config);
    case 'chrome-ai':
      return new ChromeBuiltInAiAdapter(config);
    case 'codex-cli':
      return new CodexCliAdapter(config);
    case 'agy-acp':
      return new AgyAcpAdapter(config);
    default:
      return new OpenAICompatAdapter(config);
  }
}

export function createRealtimeVoiceAdapter(
  config: ProviderConfig,
  fallbackComponents?: {
    modelAdapter?: ModelAdapter;
    stt?: STTAdapter;
    tts?: TTSAdapter;
  },
): RealtimeVoiceAdapter {
  switch (config.kind) {
    case 'llama-cpp':
      return new Lfm3OmniRealtimeAdapter(config);
    case 'gemini':
      return new GeminiLiveRealtimeAdapter(config);
    case 'openai':
      return new OpenAIRealtimeAdapter(config);
    case 'xai-grok':
      return new GrokRealtimeAdapter(config);
    default: {
      // Automatically mount modular voice cascade for providers without native WS voice
      // (including Ollama/LM Studio/SGLang where LFM3-Omni is text-out only!)
      const modelAdapter = fallbackComponents?.modelAdapter ?? createModelAdapter(config);
      const stt = fallbackComponents?.stt ?? new MoonshineSTT();
      const tts = fallbackComponents?.tts ?? new KokoroTTS();
      return new ModularVoiceCascadeAdapter({ stt, modelAdapter, tts });
    }
  }
}

// ============================================================================
// 3. 3-Role Composable UnifiedProviderRouter
// ============================================================================

export interface FailoverEvent {
  from: ModelTarget;
  to: ModelTarget;
  reason: string;
  statusCode?: number;
}

export interface UnifiedProviderRouterOptions {
  initialPreset?: RouterPresetId | string;
  providers?: ProviderConfig[];
  adapters?: Record<string, ModelAdapter>;
  realtimeAdapters?: Record<string, RealtimeVoiceAdapter>;
  sttAdapter?: STTAdapter;
  ttsAdapter?: TTSAdapter;
  circuitBreaker?: ProviderCircuitBreaker;
  enableDemoFallback?: boolean;
  onFailover?: (event: FailoverEvent) => void;
}

export class UnifiedProviderRouter {
  private profile: RouterProfile;
  private readonly configs = new Map<string, ProviderConfig>();
  private readonly adapters = new Map<string, ModelAdapter>();
  private readonly realtimeOverrides = new Map<string, RealtimeVoiceAdapter>();
  private readonly circuitBreaker: ProviderCircuitBreaker;
  private readonly grounderCascade: GrounderCascade;
  private readonly demoAdapter: DemoMockAdapter;
  private readonly demoRealtimeAdapter: DemoMockRealtimeAdapter;
  private readonly enableDemoFallback: boolean;
  private readonly onFailover?: (event: FailoverEvent) => void;

  private sttAdapter?: STTAdapter;
  private ttsAdapter?: TTSAdapter;

  constructor(opts: UnifiedProviderRouterOptions = {}) {
    this.profile = resolvePresetProfile(opts.initialPreset ?? 'free-local-lfm3-omni');
    this.circuitBreaker = opts.circuitBreaker ?? new ProviderCircuitBreaker();
    this.grounderCascade = new GrounderCascade();
    this.demoAdapter = new DemoMockAdapter();
    this.demoRealtimeAdapter = new DemoMockRealtimeAdapter();
    this.enableDemoFallback = opts.enableDemoFallback ?? true;
    this.onFailover = opts.onFailover;
    this.sttAdapter = opts.sttAdapter;
    this.ttsAdapter = opts.ttsAdapter;

    if (opts.providers) {
      for (const cfg of opts.providers) {
        this.registerProvider(cfg);
      }
    }
    if (opts.adapters) {
      for (const [id, adapter] of Object.entries(opts.adapters)) {
        this.adapters.set(id, adapter);
        this.configs.set(id, adapter.config);
      }
    }
    if (opts.realtimeAdapters) {
      for (const [id, rt] of Object.entries(opts.realtimeAdapters)) {
        this.realtimeOverrides.set(id, rt);
      }
    }

    this.syncVisualGrounder();
  }

  getActiveProfile(): RouterProfile {
    return this.profile;
  }

  getCircuitBreaker(): ProviderCircuitBreaker {
    return this.circuitBreaker;
  }

  getGrounderCascade(): GrounderCascade {
    return this.grounderCascade;
  }

  registerProvider(config: ProviderConfig, customAdapter?: ModelAdapter): void {
    this.configs.set(config.id, config);
    this.adapters.set(config.id, customAdapter ?? createModelAdapter(config));
    this.syncVisualGrounder();
  }

  getAdapter(providerId: string): ModelAdapter | undefined {
    const existing = this.adapters.get(providerId);
    if (existing) return existing;
    if (providerId === 'demo-mock') return this.demoAdapter;
    return undefined;
  }

  listRegisteredProviders(): ProviderConfig[] {
    return [...this.configs.values()];
  }

  /**
   * Mid-session hot-switching to any of the 5 built-in presets (or shorthand aliases).
   */
  selectPreset(presetIdOrAlias: RouterPresetId | string): RouterProfile {
    this.profile = resolvePresetProfile(presetIdOrAlias);
    this.syncVisualGrounder();
    return this.profile;
  }

  /**
   * Mid-session hot-switching of Role B (Planner) without losing session state.
   */
  switchRoleB(
    providerId: string,
    model: string,
    opts?: { enableNativeComputerUse?: boolean; fallbacks?: ModelTarget[] },
  ): void {
    this.profile = {
      ...this.profile,
      id: 'custom',
      roles: {
        ...this.profile.roles,
        roleB_planner: {
          sharedWithRoleA: false,
          providerId,
          model,
          enableNativeComputerUse:
            opts?.enableNativeComputerUse ?? this.profile.roles.roleB_planner.enableNativeComputerUse,
          fallbacks: opts?.fallbacks ?? this.profile.roles.roleB_planner.fallbacks,
        },
      },
    };
  }

  /**
   * Mid-session hot-switching of Role A (Voice / Omni).
   */
  switchRoleA(patch: Partial<RouterProfile['roles']['roleA_voiceOmni']>): void {
    this.profile = {
      ...this.profile,
      id: 'custom',
      roles: {
        ...this.profile.roles,
        roleA_voiceOmni: {
          ...this.profile.roles.roleA_voiceOmni,
          ...patch,
        },
      },
    };
  }

  /**
   * Resolves Role A (`RealtimeVoiceAdapter`) according to active profile,
   * automatically falling back to modular cascade when a provider lacks native speech-out
   * (e.g., Ollama / LM Studio `lfm3-omni`), or `DemoMockRealtimeAdapter` when zero providers exist.
   */
  resolveRoleA(): RealtimeVoiceAdapter {
    const roleA = this.profile.roles.roleA_voiceOmni;
    const providerId = roleA.providerId;

    if (providerId && this.realtimeOverrides.has(providerId)) {
      return this.realtimeOverrides.get(providerId) as RealtimeVoiceAdapter;
    }

    if (roleA.mode === 'native-realtime-ws' && providerId) {
      const cfg = this.configs.get(providerId);
      if (cfg && cfg.enabled !== false) {
        const caps = inferModelCapabilities(cfg.kind, roleA.model ?? '');
        if (caps.supportsRealtimeWS && caps.supportsAudioOut) {
          return createRealtimeVoiceAdapter(cfg);
        }
        // Provider/model cannot output native speech (e.g. Ollama lfm3-omni) -> wrap with modular TTS/STT!
        return new ModularVoiceCascadeAdapter({
          stt: this.resolveSttAdapter(roleA.sttEngine),
          modelAdapter: this.getAdapter(providerId) ?? createModelAdapter(cfg),
          tts: this.resolveTtsAdapter(roleA.ttsEngine),
        });
      }
    }

    if (roleA.mode === 'modular-cascade') {
      const plannerId = this.profile.roles.roleB_planner.providerId;
      const plannerAdapter = this.getAdapter(plannerId) ?? (this.enableDemoFallback ? this.demoAdapter : undefined);
      if (plannerAdapter) {
        return new ModularVoiceCascadeAdapter({
          stt: this.resolveSttAdapter(roleA.sttEngine),
          modelAdapter: plannerAdapter,
          tts: this.resolveTtsAdapter(roleA.ttsEngine),
        });
      }
    }

    return this.demoRealtimeAdapter;
  }

  /**
   * Streams a Role B (Planner) turn with automatic capability adaptation, per-provider
   * circuit breakers, transparent failover across `fallbacks[]`, and zero-key demo fallback.
   */
  async *streamPlannerTurn(
    params: Omit<StreamTurnParams, 'model'> & {
      model?: string;
      providerId?: string;
      disableDemoFallback?: boolean;
    },
  ): AsyncIterable<StreamChunk> {
    const roleB = this.profile.roles.roleB_planner;
    const primary: ModelTarget = {
      providerId: params.providerId ?? roleB.providerId,
      model: params.model ?? roleB.model,
    };

    const candidateChain: ModelTarget[] = [
      primary,
      ...roleB.fallbacks.filter(
        (fb) => !(fb.providerId === primary.providerId && fb.model === primary.model),
      ),
    ];

    let lastErrorChunk: StreamChunk | undefined;
    let previousTarget: ModelTarget | undefined;

    for (const target of candidateChain) {
      const adapter = this.getAdapter(target.providerId);
      if (!adapter || adapter.config.enabled === false) {
        previousTarget = target;
        continue;
      }

      if (!this.circuitBreaker.canExecute(target.providerId, target.model)) {
        previousTarget = target;
        continue;
      }

      if (previousTarget && this.onFailover) {
        this.onFailover({
          from: previousTarget,
          to: target,
          reason: lastErrorChunk?.error?.message ?? 'Provider unavailable or circuit open',
          statusCode: lastErrorChunk?.error?.statusCode,
        });
      }

      const adaptedParams = this.adaptTurnParams(adapter, target.model, params);
      let yieldedOutput = false;
      let failedChunk: StreamChunk | undefined;

      for await (const chunk of adapter.streamTurn(adaptedParams)) {
        if (chunk.type === 'error') {
          failedChunk = chunk;
          break;
        }
        if (chunk.type === 'text_delta' || chunk.type === 'tool_call' || chunk.type === 'computer_action') {
          yieldedOutput = true;
        }
        yield chunk;
      }

      if (!failedChunk) {
        this.circuitBreaker.recordSuccess(target.providerId, target.model);
        return;
      }

      // Failure occurred — record in circuit breaker and attempt failover if safe
      const safeErrorMsg = failedChunk.error?.message
        ? redactSecrets(failedChunk.error.message)
        : undefined;
      const retryAfterMs = parseRetryAfterMs(safeErrorMsg, this.circuitBreaker.getNow());
      this.circuitBreaker.recordFailure(target.providerId, target.model, {
        statusCode: failedChunk.error?.statusCode,
        retryAfterMs,
        message: safeErrorMsg,
      });

      lastErrorChunk = safeErrorMsg && failedChunk.error
        ? { ...failedChunk, error: { ...failedChunk.error, message: safeErrorMsg } }
        : failedChunk;
      previousTarget = target;

      // Only fail over if retryable OR before partial user-visible output was emitted
      if (yieldedOutput && !failedChunk.error?.retryable) {
        yield lastErrorChunk;
        return;
      }
    }

    // Ultimate zero-key graceful fallback to DemoMockAdapter ONLY when explicitly enabled
    if (this.enableDemoFallback && !params.disableDemoFallback) {
      if (previousTarget && this.onFailover) {
        this.onFailover({
          from: previousTarget,
          to: { providerId: this.demoAdapter.config.id, model: 'libredive-demo-omni' },
          reason: lastErrorChunk?.error?.message ?? 'No active providers configured — using DemoMockAdapter',
          statusCode: lastErrorChunk?.error?.statusCode,
        });
      }
      for await (const chunk of this.demoAdapter.streamTurn({
        ...params,
        model: 'libredive-demo-omni',
      })) {
        yield chunk;
      }
      return;
    }

    yield (
      lastErrorChunk ?? {
        type: 'error',
        error: {
          code: 'NO_AVAILABLE_PROVIDERS',
          message: 'All configured providers failed or have open circuits.',
          retryable: false,
        },
      }
    );
  }

  /**
   * Role C Precision Grounding through the 4-tier `GrounderCascade`.
   */
  ground(req: GroundingRequest, signal?: AbortSignal): Promise<GroundingResult> {
    return this.grounderCascade.ground(req, signal);
  }

  private adaptTurnParams(
    adapter: ModelAdapter,
    model: string,
    params: Omit<StreamTurnParams, 'model'>,
  ): StreamTurnParams {
    const caps = inferModelCapabilities(adapter.config.kind, model);
    const messages =
      caps.maxContextTokens <= 32_768
        ? foldDistantScreenshots(params.messages, 2)
        : params.messages;

    const enableNativeComputerUse =
      (params.enableNativeComputerUse ?? this.profile.roles.roleB_planner.enableNativeComputerUse) &&
      caps.supportsNativeComputerUse;

    const tools =
      params.tools ??
      (!enableNativeComputerUse && caps.supportsToolCalling ? UNIVERSAL_DESKTOP_TOOLS : undefined);

    return {
      ...params,
      model,
      messages,
      tools,
      enableNativeComputerUse,
    };
  }

  private syncVisualGrounder(): void {
    const fallback = this.profile.roles.roleC_grounder.visualFallback;
    const dedicatedVl = this.getAdapter('llama-cpp-vl');

    // Auto-configure 2-Model Local Cascade when both :9931 (LFM3-Omni-2B) and :9932 (LFM3-VL-2B) are live!
    if (
      dedicatedVl &&
      dedicatedVl.config.enabled !== false &&
      (!fallback || fallback.providerId === 'llama-cpp-local' || fallback.providerId === 'llama-cpp-vl')
    ) {
      this.grounderCascade.setVisualGrounder(
        new VisualGrounderAdapter({
          adapter: dedicatedVl,
          model: fallback?.model ?? 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
        }),
      );
      return;
    }

    if (!fallback) {
      this.grounderCascade.setVisualGrounder(undefined);
      return;
    }
    const adapter = this.getAdapter(fallback.providerId);
    if (adapter) {
      this.grounderCascade.setVisualGrounder(
        new VisualGrounderAdapter({
          adapter,
          model: fallback.model,
        }),
      );
    }
  }

  private resolveSttAdapter(engine?: string): STTAdapter {
    if (this.sttAdapter) return this.sttAdapter;
    if (engine === 'groq-whisper-large-v3-turbo') {
      const groqCfg = this.configs.get('groq') ?? createDefaultProviderConfig('groq');
      return new GroqWhisperSTT({ apiKey: groqCfg.apiKey, baseUrl: groqCfg.baseUrl });
    }
    if (engine === 'local-whisper' || engine === 'faster-whisper-large-v3-turbo') {
      return new LocalWhisperSTT();
    }
    if (engine === 'web-speech-api') {
      return new WebSpeechSTT();
    }
    return new MoonshineSTT();
  }

  private resolveTtsAdapter(engine?: string): TTSAdapter {
    if (this.ttsAdapter) return this.ttsAdapter;
    if (engine === 'lfm3-omni-tts') return new Lfm3OmniTTS();
    if (engine === 'pocket-tts' || engine === 'piper-vits') return new PocketTTS();
    if (engine === 'web-speech-api') return new WebSpeechTTS();
    return new KokoroTTS();
  }
}
