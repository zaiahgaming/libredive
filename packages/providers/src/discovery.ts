import {
  LOCAL_PROVIDER_PORTS,
  type DiscoveredModel,
  type ProviderConfig,
  type ProviderHealthStatus,
  type ProviderKind,
  type RouterPresetId,
  type RouterProfile,
} from '@libredive/shared';
import {
  ALL_PROVIDER_KINDS,
  PROVIDER_CATALOG,
  createDefaultProviderConfig,
  inferModelCapabilities,
  type ProviderCategory,
} from './catalog.js';
import { ROUTER_PRESETS } from './presets.js';
import { OllamaAdapter } from './adapters/ollama.js';
import { LlamaCppAdapter } from './adapters/llama-cpp.js';
import { OpenAICompatAdapter } from './adapters/openai-compat.js';
import { WebGpuLfm3OmniAdapter } from './adapters/realtime-cloud.js';
import { ChromeBuiltInAiAdapter } from './adapters/chrome-ai.js';
import { createTimeoutSignal, joinUrl, redactSecrets } from './utils/isomorphic.js';

export interface LocalProbeTarget {
  kind: ProviderKind;
  id: string;
  baseUrl: string;
  wsUrl?: string;
}

export interface DiscoveryOptions {
  /** Per-probe timeout in milliseconds (default 350 ms for instant parallel discovery). */
  timeoutMs?: number;
  /** Override local probe endpoints (especially useful for testing or custom LAN ports). */
  targets?: LocalProbeTarget[];
  /** Include browser WebGPU probe (`navigator.gpu`). Default true. */
  includeWebGpu?: boolean;
  /** Include Chrome Built-in AI probe (`LanguageModel` / Gemini Nano). Default true. */
  includeChromeAi?: boolean;
  /** Also hydrate OpenRouter public `/api/v1/models` catalog (no API key needed). Default false. */
  includeOpenRouterCatalog?: boolean;
  /** OpenRouter API base URL override for testing. */
  openRouterBaseUrl?: string;
  signal?: AbortSignal;
}

export interface DiscoveryReport {
  health: ProviderHealthStatus[];
  models: DiscoveredModel[];
  detectedProviders: ProviderConfig[];
  durationMs: number;
}

export const DEFAULT_LOCAL_PROBE_TARGETS: readonly LocalProbeTarget[] = [
  {
    kind: 'llama-cpp',
    id: 'llama-cpp-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1`,
    wsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1/realtime`,
  },
  {
    kind: 'llama-cpp',
    id: 'llama-cpp-vl',
    baseUrl: 'http://127.0.0.1:9932/v1',
  },
  {
    kind: 'llama-cpp',
    id: 'llama-cpp-legacy',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppLegacy}/v1`,
    wsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppLegacy}/v1/realtime`,
  },
  {
    kind: 'ollama',
    id: 'ollama-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.ollama}/v1`,
  },
  {
    kind: 'lm-studio',
    id: 'lm-studio-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.lmStudio}/v1`,
  },
  {
    kind: 'mlx',
    id: 'mlx-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.mlxPrimary}/v1`,
  },
  {
    kind: 'vllm',
    id: 'vllm-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.vllm}/v1`,
  },
  {
    kind: 'sglang',
    id: 'sglang-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.sglang}/v1`,
  },
  {
    kind: 'localai',
    id: 'localai-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.localai}/v1`,
    wsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.localai}/v1/realtime`,
  },
  {
    kind: 'jan',
    id: 'jan-local',
    baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.jan}/v1`,
  },
];

/**
 * Parallel Local Auto-Discovery Engine (`350ms` per-probe budget):
 * Probes `llama.cpp` (`:9931` & `:8080`), `Ollama` (`:11434`), `LM Studio` (`:1234`),
 * `MLX` (`:8000`), `vLLM` (`:8000`), `SGLang` (`:30000`), `LocalAI` (`:8080`),
 * `Jan` (`:1337`), and optional browser WebGPU & OpenRouter free catalog in parallel!
 */
export class ProviderDiscoveryService {
  /** Alias for `discoverLocal()` covering local probes, WebGPU, and optional cloud catalogs. */
  discoverAll(opts: DiscoveryOptions = {}): Promise<DiscoveryReport> {
    return this.discoverLocal(opts);
  }

  async discoverLocal(opts: DiscoveryOptions = {}): Promise<DiscoveryReport> {
    const start = Date.now();
    const timeoutMs = opts.timeoutMs ?? 350;
    const targets = opts.targets ?? [...DEFAULT_LOCAL_PROBE_TARGETS];

    const probeResults = await Promise.all(
      targets.map((target) => this.probeSingleTarget(target, timeoutMs, opts.signal)),
    );

    const health: ProviderHealthStatus[] = [];
    const models: DiscoveredModel[] = [];
    const detectedProviders: ProviderConfig[] = [];
    const seenUrls = new Set<string>();

    for (const res of probeResults) {
      health.push(res.health);
      if (res.health.ok && res.config) {
        // Deduplicate shared ports (e.g. :8000 probed as both MLX and vLLM, or :8080 llama.cpp vs LocalAI)
        const dedupKey = `${res.config.kind}:${res.config.baseUrl}`;
        if (!seenUrls.has(dedupKey)) {
          seenUrls.add(dedupKey);
          detectedProviders.push(res.config);
          models.push(...res.models);
        }
      }
    }

    if (opts.includeWebGpu !== false) {
      const webGpuStart = Date.now();
      const webGpuAvailable = await WebGpuLfm3OmniAdapter.isWebGpuAvailable();
      const adapter = new WebGpuLfm3OmniAdapter();
      const webGpuModels = webGpuAvailable ? await adapter.listModels() : [];
      health.push({
        providerId: 'webgpu-browser',
        kind: 'webgpu-browser',
        ok: webGpuAvailable,
        latencyMs: Date.now() - webGpuStart,
        modelsCount: webGpuModels.length,
        error: webGpuAvailable ? undefined : 'WebGPU unavailable',
        checkedAtMs: Date.now(),
      });
      if (webGpuAvailable) {
        detectedProviders.push(adapter.config);
        models.push(...webGpuModels);
      }
    }

    if (opts.includeChromeAi !== false) {
      const chromeAiStart = Date.now();
      const probe = await ChromeBuiltInAiAdapter.probe();
      const adapter = new ChromeBuiltInAiAdapter();
      const chromeAiReady = probe.status === 'available';
      const chromeAiModels = chromeAiReady ? await adapter.listModels() : [];
      health.push({
        providerId: 'chrome-ai',
        kind: 'chrome-ai',
        ok: chromeAiReady,
        latencyMs: Date.now() - chromeAiStart,
        modelsCount: chromeAiModels.length,
        error: chromeAiReady ? undefined : probe.reason,
        checkedAtMs: Date.now(),
      });
      if (chromeAiReady) {
        detectedProviders.push(adapter.config);
        models.push(...chromeAiModels);
      }
    }

    if (opts.includeOpenRouterCatalog) {
      const orResult = await this.hydrateOpenRouterCatalog(
        opts.openRouterBaseUrl,
        Math.max(timeoutMs, 4_000),
        opts.signal,
      );
      health.push(orResult.health);
      models.push(...orResult.models);
    }

    return {
      health,
      models,
      detectedProviders,
      durationMs: Date.now() - start,
    };
  }

  /**
   * Dynamically fetches OpenRouter's public `/api/v1/models` catalog (no API key required!)
   * and partitions free `:free` vision/tool models.
   */
  async hydrateOpenRouterCatalog(
    baseUrl = 'https://openrouter.ai/api/v1',
    timeoutMs = 5_000,
    signal?: AbortSignal,
  ): Promise<{
    health: ProviderHealthStatus;
    models: DiscoveredModel[];
    freeVisionModels: DiscoveredModel[];
    freeTextModels: DiscoveredModel[];
  }> {
    const start = Date.now();
    const config = createDefaultProviderConfig('openrouter', { baseUrl, timeoutMs });
    const adapter = new OpenAICompatAdapter(config);
    try {
      const { signal: tSignal, cleanup } = createTimeoutSignal(timeoutMs, signal);
      try {
        const res = await fetch(joinUrl(baseUrl, '/models'), { signal: tSignal });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
          data?: Array<{
            id: string;
            name?: string;
            context_length?: number;
            architecture?: { input_modalities?: string[]; output_modalities?: string[] };
            pricing?: { prompt?: string | number; completion?: string | number };
            supported_parameters?: string[];
          }>;
        };
        const rawList = Array.isArray(json.data) ? json.data : [];
        const models: DiscoveredModel[] = rawList.map((raw) => {
          const promptNum = Number.parseFloat(String(raw.pricing?.prompt ?? 'NaN'));
          const compNum = Number.parseFloat(String(raw.pricing?.completion ?? 'NaN'));
          const isFreePrice =
            (Number.isFinite(promptNum) && Number.isFinite(compNum) && promptNum === 0 && compNum === 0) ||
            raw.id.endsWith(':free') ||
            raw.id === 'openrouter/free';
          const capabilities = inferModelCapabilities('openrouter', raw.id, {
            inputModalities: raw.architecture?.input_modalities,
            outputModalities: raw.architecture?.output_modalities,
            supportedParameters: raw.supported_parameters,
            contextLength: raw.context_length,
            isFreePrice,
          });
          return {
            id: raw.id,
            displayName: raw.name ?? raw.id,
            providerId: config.id,
            providerKind: 'openrouter',
            capabilities,
            pricing:
              Number.isFinite(promptNum) && Number.isFinite(compNum)
                ? {
                    inputPerMillionUsd: Number((promptNum * 1_000_000).toFixed(4)),
                    outputPerMillionUsd: Number((compNum * 1_000_000).toFixed(4)),
                  }
                : undefined,
            tags: [
              ...(capabilities.isFree ? ['free'] : []),
              ...(capabilities.supportsVision ? ['vision'] : []),
              ...(capabilities.supportsToolCalling ? ['tools'] : []),
            ],
          };
        });

        const freeVisionModels = models.filter(
          (m) => m.capabilities.isFree && m.capabilities.supportsVision,
        );
        const freeTextModels = models.filter(
          (m) => m.capabilities.isFree && !m.capabilities.supportsVision,
        );

        return {
          health: {
            providerId: adapter.config.id,
            kind: 'openrouter',
            ok: true,
            latencyMs: Date.now() - start,
            modelsCount: models.length,
            checkedAtMs: Date.now(),
          },
          models,
          freeVisionModels,
          freeTextModels,
        };
      } finally {
        cleanup();
      }
    } catch (err) {
      return {
        health: {
          providerId: adapter.config.id,
          kind: 'openrouter',
          ok: false,
          latencyMs: Date.now() - start,
          modelsCount: 0,
          error: err instanceof Error ? err.message : String(err),
          checkedAtMs: Date.now(),
        },
        models: [],
        freeVisionModels: [],
        freeTextModels: [],
      };
    }
  }

  private async probeSingleTarget(
    target: LocalProbeTarget,
    timeoutMs: number,
    externalSignal?: AbortSignal,
  ): Promise<{
    health: ProviderHealthStatus;
    models: DiscoveredModel[];
    config?: ProviderConfig;
  }> {
    const start = Date.now();
    const { signal, cleanup } = createTimeoutSignal(timeoutMs, externalSignal);

    try {
      const config = createDefaultProviderConfig(target.kind, {
        id: target.id,
        baseUrl: target.baseUrl,
        wsUrl: target.wsUrl,
        timeoutMs,
      });

      if (target.kind === 'llama-cpp') {
        const adapter = new LlamaCppAdapter(config);
        const props = await adapter.fetchProps(signal);
        if (!props) {
          throw new Error('Not a llama.cpp server (no /props)');
        }
        const models = await adapter.listModels(signal);
        return {
          health: {
            providerId: target.id,
            kind: 'llama-cpp',
            ok: true,
            latencyMs: Date.now() - start,
            modelsCount: models.length,
            checkedAtMs: Date.now(),
          },
          models,
          config,
        };
      }

      if (target.kind === 'ollama') {
        const adapter = new OllamaAdapter(config);
        const hc = await adapter.healthCheck(signal);
        if (!hc.ok) throw new Error(hc.error ?? 'Ollama unreachable');
        const models = await adapter.listModels(signal);
        return {
          health: {
            providerId: target.id,
            kind: 'ollama',
            ok: true,
            latencyMs: Date.now() - start,
            modelsCount: models.length,
            checkedAtMs: Date.now(),
          },
          models,
          config,
        };
      }

      if (target.kind === 'localai') {
        const root = target.baseUrl.replace(/\/v1\/?$/, '');
        const ready = await fetch(joinUrl(root, '/readyz'), { signal });
        if (!ready.ok) throw new Error(`LocalAI /readyz HTTP ${ready.status}`);
        const adapter = new OpenAICompatAdapter(config);
        const models = await adapter.listModels(signal);
        return {
          health: {
            providerId: target.id,
            kind: 'localai',
            ok: true,
            latencyMs: Date.now() - start,
            modelsCount: models.length,
            checkedAtMs: Date.now(),
          },
          models,
          config,
        };
      }

      // OpenAI-compatible local engines (LM Studio, MLX, vLLM, SGLang, Jan)
      const res = await fetch(joinUrl(target.baseUrl, '/models'), { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        data?: Array<{ id: string; owned_by?: string }>;
      };
      const rawList = Array.isArray(json.data) ? json.data : [];

      // Disambiguate shared port 8000 between vLLM and MLX using owned_by / model IDs
      if (target.kind === 'vllm') {
        const looksMlx = rawList.some(
          (m) => /mlx/i.test(m.id) || (m.owned_by ?? '').toLowerCase().includes('mlx'),
        );
        if (looksMlx) {
          throw new Error('Port serves MLX rather than vLLM');
        }
      } else if (target.kind === 'mlx') {
        const looksVllm = rawList.some((m) => (m.owned_by ?? '').toLowerCase() === 'vllm');
        if (looksVllm) {
          throw new Error('Port serves vLLM rather than MLX');
        }
      }

      const adapter = new OpenAICompatAdapter(config);
      const models = await adapter.listModels(signal);

      return {
        health: {
          providerId: target.id,
          kind: target.kind,
          ok: true,
          latencyMs: Date.now() - start,
          modelsCount: models.length,
          checkedAtMs: Date.now(),
        },
        models,
        config,
      };
    } catch (err) {
      return {
        health: {
          providerId: target.id,
          kind: target.kind,
          ok: false,
          latencyMs: Date.now() - start,
          modelsCount: 0,
          error: redactSecrets(err instanceof Error ? err.message : String(err)),
          checkedAtMs: Date.now(),
        },
        models: [],
      };
    } finally {
      cleanup();
    }
  }
}

// ============================================================================
// Wave 17: Zero-Leak Auto-Setup Scanner (`discoverAllProviders`)
// ============================================================================

export type RecommendedRoleTag = 'voice' | 'planner' | 'grounder' | 'omni';

export interface CloudProviderEnvStatus {
  providerId: string;
  kind: ProviderKind;
  label: string;
  category: ProviderCategory;
  envVar: string | null;
  configured: boolean;
  isFreeTier: boolean;
  recommendedRole: RecommendedRoleTag;
  estimatedMonthlyCostUsd: number;
  defaultModel: string;
}

export interface RoutingChainEntry {
  rank: number;
  providerId: string;
  kind: ProviderKind;
  model: string;
  role: RecommendedRoleTag;
  source: 'local-live' | 'browser-webgpu' | 'browser-chrome-ai' | 'cloud-env' | 'offline-demo';
  isFree: boolean;
  estimatedMonthlyCostUsd: number;
  reason: string;
}

export interface RecommendedPresetSummary {
  presetId: RouterPresetId;
  title: string;
  reason: string;
  estimatedMonthlyCostUsd: number;
  isDualLocalCascade: boolean;
  profile: RouterProfile;
}

export interface DiscoverAllProvidersOptions extends DiscoveryOptions {
  /**
   * Optional environment map (browser/Vite-safe). When omitted, safely reads
   * `globalThis.process?.env` in Node or `{}` in browser environments.
   * Raw secret values are NEVER copied, logged, or returned in the report.
   */
  env?: Record<string, string | undefined>;
}

export interface DiscoverAllProvidersReport extends DiscoveryReport {
  localHealth: ProviderHealthStatus[];
  cloudProviders: CloudProviderEnvStatus[];
  configuredCloudProviders: CloudProviderEnvStatus[];
  recommendedPreset: RecommendedPresetSummary;
  routingChain: RoutingChainEntry[];
}

const ESTIMATED_MONTHLY_CLOUD_USD: Partial<Record<ProviderKind, number>> = {
  gemini: 0,
  openrouter: 0,
  groq: 0,
  huggingface: 0,
  mistral: 0,
  'nvidia-nim': 0,
  cerebras: 0,
  sambanova: 0,
  cohere: 0,
  'liquid-cloud': 0,
  'custom-openai': 0,
  deepseek: 4,
  fireworks: 8,
  together: 10,
  'xai-grok': 15,
  openai: 18,
  anthropic: 22,
  'azure-openai': 20,
  'aws-bedrock': 22,
  'google-vertex': 15,
};

const CLOUD_PROVIDER_EXTRA_ENV_VARS: Partial<Record<ProviderKind, readonly string[]>> = {
  'aws-bedrock': ['AWS_BEARER_TOKEN_BEDROCK', 'AWS_ACCESS_KEY_ID'],
  'google-vertex': ['GOOGLE_VERTEX_ACCESS_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS'],
  'azure-openai': ['AZURE_OPENAI_API_KEY', 'AZURE_API_KEY'],
};

function readSafeEnvMap(
  explicitEnv?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  if (explicitEnv) return explicitEnv;
  const proc = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  return proc?.env ?? {};
}

function classifyRecommendedRole(kind: ProviderKind): RecommendedRoleTag {
  const entry = PROVIDER_CATALOG[kind];
  const caps = entry.defaultCapabilities;
  if (caps.supportsRealtimeWS && caps.supportsAudioIn && caps.supportsAudioOut && caps.supportsVision) {
    return 'omni';
  }
  if (caps.supportsRealtimeWS && caps.supportsAudioIn && caps.supportsAudioOut) {
    return 'voice';
  }
  if (caps.coordinateSpace === 'normalized-1000' && /vl|holo/i.test(entry.defaultModels[0]?.id ?? '')) {
    return 'grounder';
  }
  return 'planner';
}

/**
 * Inspects environment configuration across all 20 cloud & enterprise providers
 * WITHOUT EVER returning, copying, or logging any raw secret values.
 */
export function inspectCloudProviderEnv(
  explicitEnv?: Record<string, string | undefined>,
): CloudProviderEnvStatus[] {
  const env = readSafeEnvMap(explicitEnv);
  const cloudKinds = ALL_PROVIDER_KINDS.filter((kind) => !PROVIDER_CATALOG[kind].isLocal);

  return cloudKinds.map((kind) => {
    const entry = PROVIDER_CATALOG[kind];
    const primaryEnvVar = entry.apiKeyEnvVar ?? null;
    const candidateVars = CLOUD_PROVIDER_EXTRA_ENV_VARS[kind] ?? (primaryEnvVar ? [primaryEnvVar] : []);

    let configured = false;
    let matchedVar = primaryEnvVar;
    for (const varName of candidateVars) {
      const val = env[varName];
      if (typeof val === 'string' && val.trim().length > 0) {
        configured = true;
        matchedVar = varName;
        break;
      }
    }

    return {
      providerId: entry.id,
      kind,
      label: entry.label,
      category: entry.category,
      envVar: matchedVar,
      configured,
      isFreeTier: entry.isFreeTier,
      recommendedRole: classifyRecommendedRole(kind),
      estimatedMonthlyCostUsd: ESTIMATED_MONTHLY_CLOUD_USD[kind] ?? (entry.isFreeTier ? 0 : 15),
      defaultModel: entry.defaultModels[0]?.id ?? 'custom-model',
    };
  });
}

/**
 * Turnkey zero-leak auto-setup scanner:
 * 1. Probes all 9 local runtimes in parallel (350 ms default timeout, including `:9931` LFM3-Omni,
 *    `:9932` LFM3-VL, `:11434` Ollama, `:1234` LM Studio, `:8000` vLLM/MLX, `:8080` LocalAI/legacy,
 *    `:1337` Jan, `:30000` SGLang, plus optional browser WebGPU).
 * 2. Inspects all 20 cloud/enterprise provider env keys with ZERO raw secret leakage.
 * 3. Synthesizes a tailored `recommendedPreset` + ranked `routingChain` for immediate setup.
 */
export async function discoverAllProviders(
  options: DiscoverAllProvidersOptions = {},
): Promise<DiscoverAllProvidersReport> {
  const service = new ProviderDiscoveryService();
  const localReport = await service.discoverLocal({
    ...options,
    timeoutMs: options.timeoutMs ?? 350,
  });

  // Strip any accidental apiKey field from detected local configs before returning
  const sanitizedDetectedProviders: ProviderConfig[] = localReport.detectedProviders.map(
    ({ apiKey: _stripped, ...rest }) => rest,
  );

  const cloudProviders = inspectCloudProviderEnv(options.env);
  const configuredCloudProviders = cloudProviders.filter((c) => c.configured);

  const liveLlamaOmni = sanitizedDetectedProviders.find(
    (p) => p.id === 'llama-cpp-local' || p.id === 'llama-cpp-legacy',
  );
  const liveLlamaVl = sanitizedDetectedProviders.find((p) => p.id === 'llama-cpp-vl');
  const liveOllama = sanitizedDetectedProviders.find((p) => p.kind === 'ollama');
  const liveOtherLocal = sanitizedDetectedProviders.find(
    (p) =>
      p.kind !== 'webgpu-browser' &&
      p.kind !== 'chrome-ai' &&
      p.id !== 'llama-cpp-local' &&
      p.id !== 'llama-cpp-vl' &&
      p.id !== 'llama-cpp-legacy' &&
      p.kind !== 'ollama',
  );
  const liveWebGpu = sanitizedDetectedProviders.find((p) => p.kind === 'webgpu-browser');
  const liveChromeAi = sanitizedDetectedProviders.find((p) => p.kind === 'chrome-ai');

  const configuredByKind = new Map(configuredCloudProviders.map((c) => [c.kind, c]));

  // Build ranked routingChain: Live local -> WebGPU / Chrome Built-in AI -> Free cloud -> Paid BYOK -> Offline Demo
  const routingChain: RoutingChainEntry[] = [];
  const pushRoute = (entry: Omit<RoutingChainEntry, 'rank'>) => {
    routingChain.push({ rank: routingChain.length + 1, ...entry });
  };

  if (liveLlamaOmni) {
    const model =
      localReport.models.find((m) => m.providerId === liveLlamaOmni.id)?.id ??
      'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M';
    pushRoute({
      providerId: liveLlamaOmni.id,
      kind: 'llama-cpp',
      model,
      role: 'omni',
      source: 'local-live',
      isFree: true,
      estimatedMonthlyCostUsd: 0,
      reason: 'Live local llama.cpp LFM3-Omni-2B (16 kHz voice in / 24 kHz speech out + vision)',
    });
  }

  if (liveLlamaVl) {
    const model =
      localReport.models.find((m) => m.providerId === liveLlamaVl.id)?.id ??
      'LiquidAI/LFM3-VL-2B-GGUF:Q4_0';
    pushRoute({
      providerId: liveLlamaVl.id,
      kind: 'llama-cpp',
      model,
      role: 'grounder',
      source: 'local-live',
      isFree: true,
      estimatedMonthlyCostUsd: 0,
      reason: 'Live local companion LFM3-VL-2B (:9932) precision visual grounder',
    });
  }

  if (liveOllama) {
    const model =
      localReport.models.find((m) => m.providerId === liveOllama.id)?.id ?? 'qwen3-vl:8b';
    pushRoute({
      providerId: liveOllama.id,
      kind: 'ollama',
      model,
      role: 'planner',
      source: 'local-live',
      isFree: true,
      estimatedMonthlyCostUsd: 0,
      reason: 'Live local Ollama runtime ($0/mo, serialized maxConcurrency: 1)',
    });
  }

  for (const local of sanitizedDetectedProviders) {
    if (
      local.kind === 'webgpu-browser' ||
      local.kind === 'chrome-ai' ||
      local.id === liveLlamaOmni?.id ||
      local.id === liveLlamaVl?.id ||
      local.id === liveOllama?.id
    ) {
      continue;
    }
    const model =
      localReport.models.find((m) => m.providerId === local.id)?.id ??
      PROVIDER_CATALOG[local.kind].defaultModels[0]?.id ??
      'local-model';
    pushRoute({
      providerId: local.id,
      kind: local.kind,
      model,
      role: classifyRecommendedRole(local.kind),
      source: 'local-live',
      isFree: true,
      estimatedMonthlyCostUsd: 0,
      reason: `Live local ${local.label} server ($0/mo)`,
    });
  }

  if (liveChromeAi) {
    pushRoute({
      providerId: liveChromeAi.id,
      kind: 'chrome-ai',
      model: 'gemini-nano',
      role: 'planner',
      source: 'browser-chrome-ai',
      isFree: true,
      estimatedMonthlyCostUsd: 0,
      reason: 'Chrome Built-in AI (Gemini Nano via Prompt API — $0/mo, offline, zero API key)',
    });
  }

  if (liveWebGpu) {
    pushRoute({
      providerId: liveWebGpu.id,
      kind: 'webgpu-browser',
      model: 'LiquidAI/LFM3-Omni-2B-ONNX:q4f16',
      role: 'omni',
      source: 'browser-webgpu',
      isFree: true,
      estimatedMonthlyCostUsd: 0,
      reason: 'In-browser WebGPU ONNX runtime ($0/mo, zero install)',
    });
  }

  // Configured cloud providers sorted: free-tier first, then lower estimated monthly cost
  const sortedCloud = [...configuredCloudProviders].sort((a, b) => {
    if (a.isFreeTier !== b.isFreeTier) return a.isFreeTier ? -1 : 1;
    return a.estimatedMonthlyCostUsd - b.estimatedMonthlyCostUsd;
  });

  for (const cloud of sortedCloud) {
    pushRoute({
      providerId: cloud.providerId,
      kind: cloud.kind,
      model: cloud.defaultModel,
      role: cloud.recommendedRole,
      source: 'cloud-env',
      isFree: cloud.isFreeTier,
      estimatedMonthlyCostUsd: cloud.estimatedMonthlyCostUsd,
      reason: cloud.isFreeTier
        ? `${cloud.label} configured via ${cloud.envVar} ($0 free tier)`
        : `${cloud.label} configured via ${cloud.envVar} (~$${cloud.estimatedMonthlyCostUsd}/mo est. BYOK)`,
    });
  }

  // Always guarantee offline demo fallback when nothing else is live/configured
  if (routingChain.length === 0) {
    pushRoute({
      providerId: 'demo-mock',
      kind: 'custom-openai',
      model: 'libredive-demo-omni',
      role: 'omni',
      source: 'offline-demo',
      isFree: true,
      estimatedMonthlyCostUsd: 0,
      reason: 'Zero-key deterministic offline demo engine (no local servers or cloud keys detected)',
    });
  }

  // Synthesize recommendedPreset tailored to what is actually live/configured right now
  let recommendedPreset: RecommendedPresetSummary;

  if (liveLlamaOmni && liveLlamaVl) {
    const baseProfile = ROUTER_PRESETS['free-local-lfm3-omni'];
    const profile: RouterProfile = {
      ...baseProfile,
      roles: {
        ...baseProfile.roles,
        roleC_grounder: {
          ...baseProfile.roles.roleC_grounder,
          visualFallback: {
            providerId: 'llama-cpp-vl',
            model:
              localReport.models.find((m) => m.providerId === 'llama-cpp-vl')?.id ??
              'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
          },
        },
      },
    };
    recommendedPreset = {
      presetId: 'free-local-lfm3-omni',
      title: 'LFM3-Omni + LFM3-VL Local Cascade ($0/mo)',
      reason:
        'Both :9931 (LFM3-Omni-2B voice/omni) and :9932 (LFM3-VL-2B visual grounder) are live locally — 100% private 2-Model Local Cascade.',
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: true,
      profile,
    };
  } else if (liveLlamaOmni) {
    recommendedPreset = {
      presetId: 'free-local-lfm3-omni',
      title: 'LFM3-Omni Local ($0/mo)',
      reason: 'Local llama.cpp server detected — zero API keys, full voice + vision locally.',
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: false,
      profile: ROUTER_PRESETS['free-local-lfm3-omni'],
    };
  } else if (liveOllama) {
    const baseProfile = ROUTER_PRESETS['free-local-modular'];
    const ollamaModel =
      localReport.models.find((m) => m.providerId === liveOllama.id)?.id ?? 'qwen3-vl:8b';
    recommendedPreset = {
      presetId: 'free-local-modular',
      title: 'Ollama Local ($0/mo)',
      reason: `Local Ollama detected with ${ollamaModel} — paired with modular local voice.`,
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: false,
      profile: {
        ...baseProfile,
        roles: {
          ...baseProfile.roles,
          roleB_planner: {
            ...baseProfile.roles.roleB_planner,
            providerId: liveOllama.id,
            model: ollamaModel,
          },
        },
      },
    };
  } else if (liveOtherLocal) {
    const baseProfile = ROUTER_PRESETS['free-local-modular'];
    const localModel =
      localReport.models.find((m) => m.providerId === liveOtherLocal.id)?.id ??
      PROVIDER_CATALOG[liveOtherLocal.kind].defaultModels[0]?.id ??
      'local-model';
    recommendedPreset = {
      presetId: 'free-local-modular',
      title: `${liveOtherLocal.label} Local ($0/mo)`,
      reason: `Local ${liveOtherLocal.label} runtime detected — 100% free & private.`,
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: false,
      profile: {
        ...baseProfile,
        roles: {
          ...baseProfile.roles,
          roleB_planner: {
            ...baseProfile.roles.roleB_planner,
            providerId: liveOtherLocal.id,
            model: localModel,
          },
        },
      },
    };
  } else if (configuredByKind.has('gemini') || configuredByKind.has('groq')) {
    recommendedPreset = {
      presetId: 'free-cloud-turbo',
      title: 'Free Cloud Tier — Gemini Live + Groq ($0/mo)',
      reason: 'Free-tier Gemini/Groq credentials detected in environment.',
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: false,
      profile: ROUTER_PRESETS['free-cloud-turbo'],
    };
  } else if (
    configuredByKind.has('openrouter') ||
    configuredCloudProviders.some((c) => c.isFreeTier)
  ) {
    recommendedPreset = {
      presetId: 'openrouter-free',
      title: 'Free Cloud Tier — OpenRouter :free ($0/mo)',
      reason: 'Free-tier cloud aggregator credentials detected in environment.',
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: false,
      profile: ROUTER_PRESETS['openrouter-free'],
    };
  } else if (configuredCloudProviders.length > 0) {
    const primaryCloud = sortedCloud[0]!;
    recommendedPreset = {
      presetId: 'byok-frontier-hybrid',
      title: `BYOK Frontier — ${primaryCloud.label}`,
      reason: `Configured ${primaryCloud.label} credentials detected (${primaryCloud.envVar}).`,
      estimatedMonthlyCostUsd: primaryCloud.estimatedMonthlyCostUsd,
      isDualLocalCascade: false,
      profile: ROUTER_PRESETS['byok-frontier-hybrid'],
    };
  } else if (liveWebGpu) {
    recommendedPreset = {
      presetId: 'free-local-lfm3-omni',
      title: 'Browser WebGPU LFM3-Omni ($0/mo)',
      reason: 'WebGPU adapter detected with zero local servers or API keys — ready for in-browser ONNX.',
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: false,
      profile: ROUTER_PRESETS['free-local-lfm3-omni'],
    };
  } else {
    recommendedPreset = {
      presetId: 'free-local-lfm3-omni',
      title: 'Zero-Key Offline Demo Mode ($0/mo)',
      reason: 'No local runtimes or cloud API keys detected — starts cleanly in zero-key offline demo mode.',
      estimatedMonthlyCostUsd: 0,
      isDualLocalCascade: false,
      profile: ROUTER_PRESETS['free-local-lfm3-omni'],
    };
  }

  return {
    ...localReport,
    detectedProviders: sanitizedDetectedProviders,
    localHealth: localReport.health,
    cloudProviders,
    configuredCloudProviders,
    recommendedPreset,
    routingChain,
  };
}
