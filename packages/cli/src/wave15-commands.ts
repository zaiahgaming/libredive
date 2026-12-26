import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  LOCAL_PROVIDER_PORTS,
  type ProviderConfig,
  type ProviderHealthStatus,
  type ProviderKind,
} from '@libredive/shared';
import { DaemonApiError } from './client.js';
import {
  formatProviderBadge,
  redactSecrets,
  renderTable,
  type AnsiStyler,
} from './format.js';
import type { PowerCommandContext } from './power-commands.js';

const execFileAsync = promisify(execFile);

// ============================================================================
// Provider Metadata & All 9 Local Runtimes for `libredive providers test`
// ============================================================================

export interface ProviderTestCapabilities {
  vision: boolean;
  voice: boolean;
  tools: boolean;
  local: boolean;
}

export interface ProviderProbeMeta {
  id: string;
  kind: ProviderKind;
  label: string;
  defaultBaseUrl?: string;
  probePath?: string;
  apiKeyEnvVar?: string;
  authHeader?: 'bearer' | 'anthropic' | 'google-query' | 'none';
  isLocal: boolean;
  isFree: boolean;
  capabilities: ProviderTestCapabilities;
  fixHint: string;
}

export const ALL_LOCAL_PROVIDER_IDS = [
  'llama-cpp-local',
  'llama-cpp-vl',
  'ollama-local',
  'lm-studio-local',
  'mlx-local',
  'vllm-local',
  'sglang-local',
  'localai-local',
  'jan-local',
  'webgpu-browser',
] as const;

const PROVIDER_PROBE_CATALOG: readonly ProviderProbeMeta[] = [
  // --- 9 Local Runtimes ---
  {
    id: 'llama-cpp-local',
    kind: 'llama-cpp',
    label: 'llama.cpp (LFM3-Omni-2B)',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1`,
    probePath: '/models',
    apiKeyEnvVar: 'LLAMA_CPP_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: true },
    fixHint: 'Start LFM3-Omni-2B on :9931 via `./scripts/setup-lfm3.sh` (or `llama-server --port 9931`).',
  },
  {
    id: 'llama-cpp-vl',
    kind: 'llama-cpp',
    label: 'llama.cpp (LFM3-VL-2B Grounder)',
    defaultBaseUrl: 'http://127.0.0.1:9932/v1',
    probePath: '/models',
    apiKeyEnvVar: 'LLAMA_CPP_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: true },
    fixHint: 'Start LFM3-VL-2B grounder on :9932 via `./scripts/setup-lfm3.sh --with-vl`.',
  },
  {
    id: 'ollama-local',
    kind: 'ollama',
    label: 'Ollama (Local)',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.ollama}`,
    probePath: '/api/tags',
    apiKeyEnvVar: 'OLLAMA_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: true },
    fixHint: 'Start Ollama on :11434 via `ollama serve && ollama pull qwen3-vl:8b`.',
  },
  {
    id: 'lm-studio-local',
    kind: 'lm-studio',
    label: 'LM Studio',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.lmStudio}/v1`,
    probePath: '/models',
    apiKeyEnvVar: 'LM_STUDIO_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: true },
    fixHint: 'Open LM Studio -> Developer tab -> Start Server on port 1234.',
  },
  {
    id: 'mlx-local',
    kind: 'mlx',
    label: 'Apple Silicon MLX',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.mlxPrimary}/v1`,
    probePath: '/models',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: true },
    fixHint: 'Start MLX server on :8000 via `mlx_lm.server --port 8000` (Apple Silicon).',
  },
  {
    id: 'vllm-local',
    kind: 'vllm',
    label: 'vLLM Server',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.vllm}/v1`,
    probePath: '/models',
    apiKeyEnvVar: 'VLLM_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: true },
    fixHint: 'Start vLLM server on :8000 via `vllm serve <model> --port 8000`.',
  },
  {
    id: 'sglang-local',
    kind: 'sglang',
    label: 'SGLang Server',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.sglang}/v1`,
    probePath: '/models',
    apiKeyEnvVar: 'SGLANG_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: true },
    fixHint: 'Start SGLang server on :30000 via `python -m sglang.launch_server --port 30000`.',
  },
  {
    id: 'localai-local',
    kind: 'localai',
    label: 'LocalAI',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.localai}/v1`,
    probePath: '/models',
    apiKeyEnvVar: 'LOCALAI_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: true },
    fixHint: 'Start LocalAI on :8080 via `docker run -p 8080:8080 localai/localai`.',
  },
  {
    id: 'jan-local',
    kind: 'jan',
    label: 'Jan Desktop',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.jan}/v1`,
    probePath: '/models',
    apiKeyEnvVar: 'JAN_API_KEY',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: true },
    fixHint: 'Open Jan Desktop -> Settings -> Local API Server -> Start Server on port 1337.',
  },
  {
    id: 'webgpu-browser',
    kind: 'webgpu-browser',
    label: 'In-Browser WebGPU (ONNX)',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: false, local: true },
    fixHint: 'WebGPU runs in Chromium/Edge browsers; launch the Web Sandbox via `npm run dev:sandbox`.',
  },
  // --- Cloud & Free-Tier Cloud Providers ---
  {
    id: 'liquid-cloud',
    kind: 'liquid-cloud',
    label: 'Liquid AI Hosted API',
    defaultBaseUrl: 'https://api.liquid.ai/openai/v1',
    probePath: '/models',
    apiKeyEnvVar: 'LIQUID_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: false },
    fixHint: 'Set LIQUID_API_KEY in your environment (`export LIQUID_API_KEY=...`).',
  },
  {
    id: 'gemini',
    kind: 'gemini',
    label: 'Google Gemini (AI Studio)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    probePath: '/models',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    authHeader: 'google-query',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: false },
    fixHint: 'Set GEMINI_API_KEY (free AI Studio key) via `export GEMINI_API_KEY=...`.',
  },
  {
    id: 'openai',
    kind: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    probePath: '/models',
    apiKeyEnvVar: 'OPENAI_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: true, tools: true, local: false },
    fixHint: 'Set OPENAI_API_KEY in your environment (`export OPENAI_API_KEY=...`).',
  },
  {
    id: 'anthropic',
    kind: 'anthropic',
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    probePath: '/models',
    apiKeyEnvVar: 'ANTHROPIC_API_KEY',
    authHeader: 'anthropic',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set ANTHROPIC_API_KEY in your environment (`export ANTHROPIC_API_KEY=...`).',
  },
  {
    id: 'xai-grok',
    kind: 'xai-grok',
    label: 'xAI Grok',
    defaultBaseUrl: 'https://api.x.ai/v1',
    probePath: '/models',
    apiKeyEnvVar: 'XAI_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: true, tools: true, local: false },
    fixHint: 'Set XAI_API_KEY in your environment (`export XAI_API_KEY=...`).',
  },
  {
    id: 'openrouter',
    kind: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    probePath: '/models',
    apiKeyEnvVar: 'OPENROUTER_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set OPENROUTER_API_KEY (`export OPENROUTER_API_KEY=...`) for `:free` vision models.',
  },
  {
    id: 'groq',
    kind: 'groq',
    label: 'Groq LPU Cloud',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    probePath: '/models',
    apiKeyEnvVar: 'GROQ_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: false },
    fixHint: 'Set GROQ_API_KEY (`export GROQ_API_KEY=...`) for free-tier 450+ tok/s inference.',
  },
  {
    id: 'huggingface',
    kind: 'huggingface',
    label: 'Hugging Face Inference',
    defaultBaseUrl: 'https://router.huggingface.co/v1',
    probePath: '/models',
    apiKeyEnvVar: 'HF_TOKEN',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set HF_TOKEN (`export HF_TOKEN=...`).',
  },
  {
    id: 'mistral',
    kind: 'mistral',
    label: 'Mistral AI',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    probePath: '/models',
    apiKeyEnvVar: 'MISTRAL_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set MISTRAL_API_KEY (`export MISTRAL_API_KEY=...`).',
  },
  {
    id: 'nvidia-nim',
    kind: 'nvidia-nim',
    label: 'NVIDIA NIM',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    probePath: '/models',
    apiKeyEnvVar: 'NVIDIA_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set NVIDIA_API_KEY (`export NVIDIA_API_KEY=...`).',
  },
  {
    id: 'together',
    kind: 'together',
    label: 'Together AI',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    probePath: '/models',
    apiKeyEnvVar: 'TOGETHER_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set TOGETHER_API_KEY (`export TOGETHER_API_KEY=...`).',
  },
  {
    id: 'fireworks',
    kind: 'fireworks',
    label: 'Fireworks AI',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    probePath: '/models',
    apiKeyEnvVar: 'FIREWORKS_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set FIREWORKS_API_KEY (`export FIREWORKS_API_KEY=...`).',
  },
  {
    id: 'deepseek',
    kind: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    probePath: '/models',
    apiKeyEnvVar: 'DEEPSEEK_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: false, voice: false, tools: true, local: false },
    fixHint: 'Set DEEPSEEK_API_KEY (`export DEEPSEEK_API_KEY=...`).',
  },
  {
    id: 'cerebras',
    kind: 'cerebras',
    label: 'Cerebras',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    probePath: '/models',
    apiKeyEnvVar: 'CEREBRAS_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: false, voice: false, tools: true, local: false },
    fixHint: 'Set CEREBRAS_API_KEY (`export CEREBRAS_API_KEY=...`).',
  },
  {
    id: 'sambanova',
    kind: 'sambanova',
    label: 'SambaNova Cloud',
    defaultBaseUrl: 'https://api.sambanova.ai/v1',
    probePath: '/models',
    apiKeyEnvVar: 'SAMBANOVA_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set SAMBANOVA_API_KEY (`export SAMBANOVA_API_KEY=...`).',
  },
  {
    id: 'cohere',
    kind: 'cohere',
    label: 'Cohere',
    defaultBaseUrl: 'https://api.cohere.com/compatibility/v1',
    probePath: '/models',
    apiKeyEnvVar: 'COHERE_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set COHERE_API_KEY (`export COHERE_API_KEY=...`).',
  },
  {
    id: 'azure-openai',
    kind: 'azure-openai',
    label: 'Azure OpenAI',
    apiKeyEnvVar: 'AZURE_OPENAI_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: true, tools: true, local: false },
    fixHint: 'Set AZURE_OPENAI_API_KEY and configure baseUrl/azureDeployment in LibreDive Settings.',
  },
  {
    id: 'aws-bedrock',
    kind: 'aws-bedrock',
    label: 'AWS Bedrock',
    apiKeyEnvVar: 'AWS_ACCESS_KEY_ID',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_REGION in your environment.',
  },
  {
    id: 'google-vertex',
    kind: 'google-vertex',
    label: 'Google Vertex AI',
    apiKeyEnvVar: 'GOOGLE_APPLICATION_CREDENTIALS',
    authHeader: 'bearer',
    isLocal: false,
    isFree: false,
    capabilities: { vision: true, voice: true, tools: true, local: false },
    fixHint: 'Set GOOGLE_APPLICATION_CREDENTIALS and configure projectId/region.',
  },
  {
    id: 'custom-openai',
    kind: 'custom-openai',
    label: 'Custom OpenAI-Compatible Endpoint',
    defaultBaseUrl: 'http://127.0.0.1:8080/v1',
    probePath: '/models',
    apiKeyEnvVar: 'CUSTOM_OPENAI_API_KEY',
    authHeader: 'bearer',
    isLocal: false,
    isFree: true,
    capabilities: { vision: true, voice: false, tools: true, local: false },
    fixHint: 'Configure baseUrl (and optional CUSTOM_OPENAI_API_KEY) for your OpenAI-compatible server.',
  },
  {
    id: 'demo-mock',
    kind: 'custom-openai',
    label: 'LibreDive Offline Demo Engine (Zero-Key)',
    defaultBaseUrl: 'demo://offline',
    authHeader: 'none',
    isLocal: true,
    isFree: true,
    capabilities: { vision: true, voice: true, tools: true, local: true },
    fixHint: 'Built-in zero-key offline demo adapter (always ready).',
  },
];

export interface ProviderTestResult {
  providerId: string;
  kind: ProviderKind;
  label: string;
  ok: boolean;
  source: 'daemon' | 'direct';
  latencyMs: number;
  modelsCount: number;
  discoveredModels: string[];
  capabilities: ProviderTestCapabilities;
  endpoint?: string;
  error?: string;
  fixHint?: string;
}

export interface ProvidersTestOptions {
  providerId?: string;
  allLocal: boolean;
  timeoutMs?: number;
}

function collectKnownEnvSecrets(env: NodeJS.ProcessEnv, extraTokens: readonly (string | undefined)[]): string[] {
  const secrets: string[] = [];
  for (const t of extraTokens) {
    if (t && t.length >= 4) secrets.push(t);
  }
  for (const meta of PROVIDER_PROBE_CATALOG) {
    if (meta.apiKeyEnvVar) {
      const val = env[meta.apiKeyEnvVar]?.trim();
      if (val && val.length >= 4) secrets.push(val);
    }
  }
  return secrets;
}

export function resolveProviderProbeMeta(
  idOrKind: string,
  daemonConfigs: readonly ProviderConfig[] = [],
): ProviderProbeMeta | null {
  const normalized = idOrKind.trim().toLowerCase();
  if (!normalized) return null;

  const exactId = PROVIDER_PROBE_CATALOG.find((p) => p.id.toLowerCase() === normalized);
  if (exactId) {
    const liveCfg = daemonConfigs.find((c) => c.id === exactId.id);
    return liveCfg?.baseUrl ? { ...exactId, defaultBaseUrl: liveCfg.baseUrl } : exactId;
  }

  const byKind = PROVIDER_PROBE_CATALOG.find((p) => p.kind.toLowerCase() === normalized);
  if (byKind) {
    const liveCfg = daemonConfigs.find((c) => c.id === byKind.id || c.kind === byKind.kind);
    return liveCfg?.baseUrl ? { ...byKind, defaultBaseUrl: liveCfg.baseUrl } : byKind;
  }

  const fromDaemon = daemonConfigs.find(
    (c) => c.id.toLowerCase() === normalized || c.kind.toLowerCase() === normalized,
  );
  if (fromDaemon) {
    const base = PROVIDER_PROBE_CATALOG.find((p) => p.kind === fromDaemon.kind);
    return {
      id: fromDaemon.id,
      kind: fromDaemon.kind,
      label: fromDaemon.label,
      defaultBaseUrl: fromDaemon.baseUrl ?? base?.defaultBaseUrl,
      probePath: base?.probePath ?? '/models',
      apiKeyEnvVar: fromDaemon.apiKeyEnvVar ?? base?.apiKeyEnvVar,
      authHeader: base?.authHeader ?? 'bearer',
      isLocal: base?.isLocal ?? false,
      isFree: base?.isFree ?? false,
      capabilities: base?.capabilities ?? { vision: true, voice: false, tools: true, local: false },
      fixHint: base?.fixHint ?? `Verify endpoint ${fromDaemon.baseUrl ?? fromDaemon.id} is reachable.`,
    };
  }

  return null;
}

function buildFixHint(meta: ProviderProbeMeta, error?: string, env?: NodeJS.ProcessEnv): string {
  if (meta.kind === 'webgpu-browser') return meta.fixHint;
  if (!meta.isLocal && meta.apiKeyEnvVar) {
    const hasKey = Boolean(env?.[meta.apiKeyEnvVar]?.trim());
    if (!hasKey || (error && /api.?key|401|403|unauthorized|missing/i.test(error))) {
      return `Missing or rejected ${meta.apiKeyEnvVar}. ${meta.fixHint}`;
    }
  }
  if (error && /401|403|unauthorized/i.test(error) && meta.apiKeyEnvVar) {
    return `Authentication rejected. Check ${meta.apiKeyEnvVar} and retry.`;
  }
  return meta.fixHint;
}

async function fetchModelIdsFromUrl(
  baseUrl: string,
  probePath: string,
  opts: {
    timeoutMs: number;
    headers?: Record<string, string>;
    queryKey?: string;
  },
): Promise<{ ok: boolean; latencyMs: number; models: string[]; error?: string }> {
  const started = Date.now();
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = probePath.startsWith('/') ? probePath : `/${probePath}`;
  let targetUrl = `${cleanBase}${cleanPath}`;
  if (opts.queryKey) {
    targetUrl += `${targetUrl.includes('?') ? '&' : '?'}key=${encodeURIComponent(opts.queryKey)}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(opts.headers ?? {}),
      },
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Date.now() - started);
    if (!res.ok) {
      return {
        ok: false,
        latencyMs,
        models: [],
        error: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
      };
    }

    const models: string[] = [];
    try {
      const json = (await res.json()) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      if (Array.isArray(json.data)) {
        for (const item of json.data) {
          const id = item?.id ?? item?.name;
          if (typeof id === 'string' && id) models.push(id);
        }
      } else if (Array.isArray(json.models)) {
        for (const item of json.models) {
          const id = item?.name ?? item?.id;
          if (typeof id === 'string' && id) models.push(id);
        }
      }
    } catch {
      // Non-JSON 200 OK still indicates reachable endpoint
    }

    return { ok: true, latencyMs, models };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - started);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      latencyMs,
      models: [],
      error: isAbort
        ? `Timed out after ${opts.timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeDirect(
  meta: ProviderProbeMeta,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  secrets: readonly string[],
): Promise<ProviderTestResult> {
  if (meta.id === 'demo-mock') {
    return {
      providerId: meta.id,
      kind: meta.kind,
      label: meta.label,
      ok: true,
      source: 'direct',
      latencyMs: 1,
      modelsCount: 1,
      discoveredModels: ['libredive-demo-omni'],
      capabilities: meta.capabilities,
      endpoint: 'demo://offline',
    };
  }

  if (meta.kind === 'webgpu-browser') {
    return {
      providerId: meta.id,
      kind: meta.kind,
      label: meta.label,
      ok: false,
      source: 'direct',
      latencyMs: 0,
      modelsCount: 0,
      discoveredModels: [],
      capabilities: meta.capabilities,
      endpoint: 'browser://webgpu',
      error: 'WebGPU requires a browser runtime (not available in Node CLI)',
      fixHint: meta.fixHint,
    };
  }

  const baseUrl = meta.defaultBaseUrl;
  if (!baseUrl) {
    return {
      providerId: meta.id,
      kind: meta.kind,
      label: meta.label,
      ok: false,
      source: 'direct',
      latencyMs: 0,
      modelsCount: 0,
      discoveredModels: [],
      capabilities: meta.capabilities,
      error: 'No base URL configured for direct probe',
      fixHint: meta.fixHint,
    };
  }

  const headers: Record<string, string> = {};
  let queryKey: string | undefined;

  if (!meta.isLocal && meta.apiKeyEnvVar && meta.authHeader !== 'none') {
    const apiKey = env[meta.apiKeyEnvVar]?.trim();
    if (!apiKey) {
      return {
        providerId: meta.id,
        kind: meta.kind,
        label: meta.label,
        ok: false,
        source: 'direct',
        latencyMs: 0,
        modelsCount: 0,
        discoveredModels: [],
        capabilities: meta.capabilities,
        endpoint: baseUrl,
        error: `Missing ${meta.apiKeyEnvVar}`,
        fixHint: buildFixHint(meta, `Missing ${meta.apiKeyEnvVar}`, env),
      };
    }
    if (meta.authHeader === 'anthropic') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (meta.authHeader === 'google-query') {
      queryKey = apiKey;
    } else {
      headers.Authorization = `Bearer ${apiKey}`;
    }
  }

  const probe = await fetchModelIdsFromUrl(baseUrl, meta.probePath ?? '/models', {
    timeoutMs,
    headers,
    queryKey,
  });

  const cleanError = probe.error ? redactSecrets(probe.error, secrets) : undefined;
  return {
    providerId: meta.id,
    kind: meta.kind,
    label: meta.label,
    ok: probe.ok,
    source: 'direct',
    latencyMs: probe.latencyMs,
    modelsCount: probe.models.length,
    discoveredModels: probe.models.slice(0, 8),
    capabilities: meta.capabilities,
    endpoint: baseUrl,
    ...(cleanError ? { error: cleanError } : {}),
    ...(!probe.ok ? { fixHint: buildFixHint(meta, cleanError, env) } : {}),
  };
}

async function probeViaDaemonWs(
  ctx: PowerCommandContext,
  metas: readonly ProviderProbeMeta[],
  timeoutMs: number,
  secrets: readonly string[],
): Promise<ProviderTestResult[]> {
  const ws = await ctx.client.connectWs(Math.min(timeoutMs, 5_000));
  const pending = new Map<
    string,
    {
      meta: ProviderProbeMeta;
      resolve: (status: ProviderHealthStatus) => void;
    }
  >();

  let latestModels: Array<{ id: string; providerId: string }> = [];

  const offMsg = ws.onMessage((msg) => {
    if (msg.type === 'providers_discovered') {
      latestModels = msg.models.map((m) => ({ id: m.id, providerId: m.providerId }));
      for (const h of msg.health) {
        const entry = pending.get(h.providerId);
        if (entry) {
          pending.delete(h.providerId);
          entry.resolve(h);
        }
      }
    }
  });

  try {
    const healthResults = await Promise.all(
      metas.map(
        (meta) =>
          new Promise<{ meta: ProviderProbeMeta; status: ProviderHealthStatus }>((resolveOne) => {
            const timer = setTimeout(() => {
              if (pending.has(meta.id)) {
                pending.delete(meta.id);
                resolveOne({
                  meta,
                  status: {
                    providerId: meta.id,
                    kind: meta.kind,
                    ok: false,
                    latencyMs: timeoutMs,
                    modelsCount: 0,
                    error: `Timed out after ${timeoutMs}ms`,
                    checkedAtMs: Date.now(),
                  },
                });
              }
            }, timeoutMs);
            if (typeof timer.unref === 'function') timer.unref();

            pending.set(meta.id, {
              meta,
              resolve: (status) => {
                clearTimeout(timer);
                resolveOne({ meta, status });
              },
            });

            ws.send({ type: 'test_provider', providerId: meta.id });
          }),
      ),
    );

    // Enrich online local servers with actual model IDs if daemon health returned count only
    return await Promise.all(
      healthResults.map(async ({ meta, status }) => {
        // If daemon hasn't hot-registered an optional companion local endpoint yet (e.g. llama-cpp-vl :9932),
        // probe it directly so live :9932 servers are detected accurately with the right ProviderKind!
        if (
          !status.ok &&
          status.error &&
          /unknown provider/i.test(status.error) &&
          meta.isLocal &&
          meta.defaultBaseUrl?.startsWith('http')
        ) {
          const directFallback = await probeDirect(
            meta,
            ctx.env,
            Math.min(timeoutMs, 350),
            secrets,
          );
          return {
            ...directFallback,
            source: 'daemon' as const,
          };
        }

        let discoveredModels = latestModels
          .filter((m) => m.providerId === status.providerId)
          .map((m) => m.id);

        if (status.ok && discoveredModels.length === 0 && meta.id === 'demo-mock') {
          discoveredModels = ['libredive-demo-omni'];
        } else if (
          status.ok &&
          discoveredModels.length === 0 &&
          meta.isLocal &&
          meta.defaultBaseUrl &&
          meta.defaultBaseUrl.startsWith('http')
        ) {
          const quick = await fetchModelIdsFromUrl(meta.defaultBaseUrl, meta.probePath ?? '/models', {
            timeoutMs: 300,
          });
          if (quick.ok) discoveredModels = quick.models.slice(0, 8);
        }

        const cleanError = status.error ? redactSecrets(status.error, secrets) : undefined;
        return {
          providerId: status.providerId,
          kind: meta.kind,
          label: meta.label,
          ok: status.ok,
          source: 'daemon' as const,
          latencyMs: Math.round(status.latencyMs),
          modelsCount: Math.max(status.modelsCount, discoveredModels.length),
          discoveredModels: discoveredModels.slice(0, 8),
          capabilities: meta.capabilities,
          endpoint: meta.defaultBaseUrl,
          ...(cleanError ? { error: cleanError } : {}),
          ...(!status.ok ? { fixHint: buildFixHint(meta, cleanError, ctx.env) } : {}),
        };
      }),
    );
  } finally {
    offMsg();
    await ws.close();
  }
}

function formatCapabilityBadges(caps: ProviderTestCapabilities, styler: AnsiStyler): string {
  const tags: string[] = [];
  if (caps.vision) tags.push('Vision');
  if (caps.voice) tags.push('Voice');
  if (caps.tools) tags.push('Tools');
  if (caps.local) tags.push('Local');
  return tags.length > 0 ? styler.dim(tags.join(' · ')) : styler.dim('Text');
}

export async function runProvidersTestCommand(
  ctx: PowerCommandContext,
  opts: ProvidersTestOptions,
): Promise<number> {
  const { client, json, env, styler } = ctx;
  const secrets = collectKnownEnvSecrets(env, [client.connection.token]);
  const writeOut = (text: string) => ctx.writeOut(redactSecrets(text, secrets));
  const writeErr = (text: string) => ctx.writeErr(redactSecrets(text, secrets));
  const timeoutMs = opts.timeoutMs ?? (opts.allLocal ? 1_200 : 3_000);

  if (!opts.allLocal && !opts.providerId?.trim()) {
    writeErr(
      'Usage: libredive providers test <id> [--json] | libredive providers test --all-local [--json]\n',
    );
    return 1;
  }

  // Check if daemon is reachable & authenticated first
  let daemonOnline = false;
  let daemonConfigs: ProviderConfig[] = [];
  try {
    const provs = await client.getProviders();
    daemonOnline = true;
    daemonConfigs = provs.providers;
  } catch (err) {
    if (err instanceof DaemonApiError && err.statusCode === 401) {
      // Daemon IS running, but auth token was rejected — surface 401 rather than bypassing auth!
      throw err;
    }
    // Daemon offline/unreachable -> fall back cleanly to lightweight direct HTTP probe!
    daemonOnline = false;
  }

  let targets: ProviderProbeMeta[];
  if (opts.allLocal) {
    targets = ALL_LOCAL_PROVIDER_IDS.map((id) => resolveProviderProbeMeta(id, daemonConfigs)!);
  } else {
    const meta = resolveProviderProbeMeta(opts.providerId!, daemonConfigs);
    if (!meta) {
      writeErr(
        `Unknown provider "${opts.providerId}". Run \`libredive providers list\` to see all 29 supported providers (or pass \`--all-local\`).\n`,
      );
      return 1;
    }
    targets = [meta];
  }

  let results: ProviderTestResult[];
  if (daemonOnline) {
    try {
      results = await probeViaDaemonWs(ctx, targets, timeoutMs, secrets);
    } catch (err) {
      if (err instanceof DaemonApiError && err.statusCode === 401) {
        throw err;
      }
      results = await Promise.all(
        targets.map((m) => probeDirect(m, env, Math.min(timeoutMs, 500), secrets)),
      );
    }
  } else {
    results = await Promise.all(
      targets.map((m) => probeDirect(m, env, Math.min(timeoutMs, 500), secrets)),
    );
  }

  const onlineCount = results.filter((r) => r.ok).length;
  const source: 'daemon' | 'direct' = results[0]?.source ?? (daemonOnline ? 'daemon' : 'direct');
  const overallOk = opts.allLocal ? true : Boolean(results[0]?.ok);

  if (json) {
    writeOut(
      `${JSON.stringify(
        {
          ok: overallOk,
          mode: opts.allLocal ? 'all-local' : 'single',
          source,
          onlineCount,
          totalTested: results.length,
          testedAtMs: Date.now(),
          results,
        },
        null,
        2,
      )}\n`,
    );
    return overallOk ? 0 : 1;
  }

  const rows = results.map((r) => {
    const modelsDisplay =
      r.discoveredModels.length > 0
        ? `${r.modelsCount} (${r.discoveredModels.slice(0, 2).join(', ')}${r.discoveredModels.length > 2 ? ', …' : ''})`
        : `${r.modelsCount}`;
    return [
      styler.bold(r.providerId),
      formatProviderBadge(r.kind, styler),
      r.ok ? styler.green('ONLINE') : styler.red('OFFLINE'),
      `${Math.round(r.latencyMs)}ms`,
      modelsDisplay,
      formatCapabilityBadges(r.capabilities, styler),
    ];
  });

  const title = opts.allLocal
    ? `Local Runtime Connectivity Probe (All ${results.length} Local Runtimes)`
    : `Provider Connectivity Probe — ${targets[0]!.label}`;

  const lines: string[] = [
    `${styler.bold(styler.cyan(title))}  ${styler.dim(`(${onlineCount}/${results.length} online · via ${source})`)}`,
    '',
    renderTable(['Provider', 'Tier', 'Status', 'Latency', 'Models', 'Capabilities'], rows, styler),
  ];

  const failures = results.filter((r) => !r.ok);
  if (failures.length > 0) {
    lines.push('');
    lines.push(styler.bold('Actionable Fix Hints:'));
    for (const f of failures) {
      const reason = f.error ? ` (${f.error})` : '';
      lines.push(
        `  ${styler.yellow('•')} ${styler.bold(f.providerId)}${styler.dim(reason)}: ${f.fixHint ?? 'Check endpoint and retry.'}`,
      );
    }
  }
  lines.push('');

  writeOut(`${lines.join('\n')}\n`);
  return overallOk ? 0 : 1;
}

// ============================================================================
// `libredive arena` — Run 10-Task LibreDive-Arena Directly from CLI
// ============================================================================

export interface ArenaTaskCatalogEntry {
  number: number;
  id: string;
  aliases: readonly string[];
  name: string;
}

export const ARENA_TASKS: readonly ArenaTaskCatalogEntry[] = [
  { number: 1, id: 'task-01-act-pipeline', aliases: ['1', '01', 'act', 'pipeline'], name: 'Act Mode Latency & Speed Profiles' },
  { number: 2, id: 'task-02-cv-ui-detection', aliases: ['2', '02', 'cv', 'vision'], name: 'Classical CV UI Detection' },
  { number: 3, id: 'task-03-hidpi-precision', aliases: ['3', '03', 'hidpi', 'dpi'], name: 'Multi-Monitor & HiDPI Grounding' },
  { number: 4, id: 'task-04-dom-grounding', aliases: ['4', '04', 'dom', 'browser'], name: 'Chrome MV3 DOM Grounding & Shield' },
  { number: 5, id: 'task-05-mcp-fastpath', aliases: ['5', '05', 'mcp', 'tools'], name: 'MCP & Local Tool Fast-Path' },
  { number: 6, id: 'task-06-safety-gate-f1', aliases: ['6', '06', 'safety', 'safety-gate'], name: 'SafetyGate Adversarial F1' },
  { number: 7, id: 'task-07-blackout-privacy', aliases: ['7', '07', 'blackout', 'privacy'], name: 'Privacy Blackout & PII Scrub' },
  { number: 8, id: 'task-08-guide-lock', aliases: ['8', '08', 'guide', 'guide-lock'], name: 'Guide Mode Read-Only Lock' },
  { number: 9, id: 'task-09-audio-bargein-vad', aliases: ['9', '09', 'audio', 'vad', 'bargein'], name: 'Audio Barge-In & VAD Zero-Burn' },
  { number: 10, id: 'task-10-lfm3-comparison', aliases: ['10', 'lfm3', 'comparison'], name: 'LFM3-Omni vs Skydive Economics' },
];

export interface ArenaCliReport {
  schemaVersion: string;
  suiteName: string;
  environment: {
    timestamp: string;
    nodeVersion: string;
    platform: string;
    arch: string;
    gitCommit: string;
    repoRoot: string;
  };
  allPassed: boolean;
  tasksPassed: number;
  tasksTotal: number;
  totalDurationMs: number;
  tasks: Array<{
    id: string;
    number: number;
    name: string;
    category: string;
    passed: boolean;
    durationMs: number;
    headlineMetric: string;
    summary: string;
    assertions: Array<{
      label: string;
      passed: boolean;
      actual: string;
      expected: string;
    }>;
  }>;
  artifacts?: {
    jsonPath: string;
    markdownPath: string;
  };
}

export interface ArenaCommandOptions {
  tasks: readonly string[];
  writeArtifacts: boolean;
}

export function resolveArenaTaskNumbers(rawInputs: readonly string[]): {
  taskNumbers?: number[];
  error?: string;
} {
  if (rawInputs.length === 0) {
    return { taskNumbers: undefined };
  }

  const numbers = new Set<number>();
  for (const raw of rawInputs) {
    for (const part of raw.split(',')) {
      const token = part.trim().toLowerCase();
      if (!token) continue;
      const match = ARENA_TASKS.find(
        (t) =>
          t.id === token ||
          t.aliases.includes(token) ||
          t.id.startsWith(token) ||
          `task-${t.number}` === token ||
          `task-${String(t.number).padStart(2, '0')}` === token,
      );
      if (!match) {
        const valid = ARENA_TASKS.map((t) => `${t.number} (${t.id})`).join(', ');
        return {
          error: `Unknown arena task "${part.trim()}". Valid tasks: ${valid}`,
        };
      }
      numbers.add(match.number);
    }
  }

  return { taskNumbers: [...numbers].sort((a, b) => a - b) };
}

function findArenaRepoRoot(cwd: string): string | null {
  const candidates: string[] = [];
  let cur = resolve(cwd);
  for (let depth = 0; depth < 6; depth++) {
    candidates.push(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  try {
    const modDir = dirname(fileURLToPath(import.meta.url));
    candidates.push(resolve(modDir, '../../..'));
    candidates.push(resolve(modDir, '../..'));
  } catch {
    // Ignore
  }

  for (const root of candidates) {
    if (
      existsSync(join(root, 'packages', 'benchmark', 'src', 'index.ts')) &&
      existsSync(join(root, 'scripts', 'run-arena.mjs'))
    ) {
      return root;
    }
  }
  return null;
}

const ARENA_JSON_MARKER = '__LIBREDIVE_ARENA_JSON__';

export async function runArenaCommand(
  ctx: PowerCommandContext,
  opts: ArenaCommandOptions,
): Promise<number> {
  const { json, cwd, styler, writeOut, writeErr } = ctx;

  const resolvedTasks = resolveArenaTaskNumbers(opts.tasks);
  if (resolvedTasks.error) {
    writeErr(`${resolvedTasks.error}\n`);
    return 1;
  }

  const repoRoot = findArenaRepoRoot(cwd);
  if (!repoRoot) {
    writeErr(
      'Could not locate LibreDive-Arena (`packages/benchmark/src/index.ts` & `scripts/run-arena.mjs`). Run from inside the LibreDive repository.\n',
    );
    return 1;
  }

  const tsxCliPath = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const onlyTasksLiteral = resolvedTasks.taskNumbers
    ? JSON.stringify(resolvedTasks.taskNumbers)
    : 'undefined';
  const writeFlag = opts.writeArtifacts ? 'true' : 'false';

  const evalScript = `
    (async () => {
      const mod = await import('./packages/benchmark/src/index.ts');
      const report = await mod.runLibreDiveArena({
        repoRoot: ${JSON.stringify(repoRoot)},
        onlyTasks: ${onlyTasksLiteral},
      });
      let artifacts;
      if (${writeFlag}) {
        artifacts = mod.writeArenaArtifacts(report);
      }
      process.stdout.write(${JSON.stringify(ARENA_JSON_MARKER)} + JSON.stringify({ ...report, ...(artifacts ? { artifacts } : {}) }) + '\\n');
    })().catch((err) => {
      process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
      process.exit(1);
    });
  `;

  const command = existsSync(tsxCliPath) ? process.execPath : 'npx';
  const args = existsSync(tsxCliPath)
    ? [tsxCliPath, '-e', evalScript]
    : ['tsx', '-e', evalScript];

  let stdout = '';
  try {
    const res = await execFileAsync(command, args, {
      cwd: repoRoot,
      env: ctx.env,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
    });
    stdout = res.stdout;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const detail = (e.stderr || e.message || String(err)).trim();
    writeErr(`LibreDive-Arena execution failed: ${detail}\n`);
    return 1;
  }

  const markerLine = stdout
    .split('\n')
    .find((line) => line.startsWith(ARENA_JSON_MARKER));
  if (!markerLine) {
    writeErr('LibreDive-Arena completed without returning a structured report.\n');
    return 1;
  }

  const report = JSON.parse(markerLine.slice(ARENA_JSON_MARKER.length)) as ArenaCliReport;

  if (json) {
    writeOut(`${JSON.stringify(report, null, 2)}\n`);
    return report.allPassed ? 0 : 1;
  }

  const rows = report.tasks.map((t) => [
    String(t.number).padStart(2, '0'),
    styler.bold(t.id),
    t.passed ? styler.green('PASS') : styler.red('FAIL'),
    `${Math.round(t.durationMs)}ms`,
    t.headlineMetric,
  ]);

  const lines: string[] = [
    `${styler.bold(styler.cyan('LibreDive-Arena Evaluation Harness'))}  ${
      report.allPassed ? styler.green(`${report.tasksPassed}/${report.tasksTotal} PASSED`) : styler.red(`${report.tasksPassed}/${report.tasksTotal} PASSED`)
    }  ${styler.dim(`(${Math.round(report.totalDurationMs)}ms · commit ${report.environment.gitCommit})`)}`,
    '',
    renderTable(['#', 'Task', 'Status', 'Time', 'Headline Metric'], rows, styler),
  ];

  for (const task of report.tasks) {
    if (!task.passed) {
      for (const a of task.assertions.filter((x) => !x.passed)) {
        lines.push(
          `  ${styler.red('✗')} Task ${task.number}: ${a.label} (actual=${a.actual}, expected=${a.expected})`,
        );
      }
    }
  }

  if (report.artifacts) {
    lines.push('');
    lines.push(`${styler.dim('JSON:  ')} ${report.artifacts.jsonPath}`);
    lines.push(`${styler.dim('Report:')} ${report.artifacts.markdownPath}`);
  }
  lines.push('');

  writeOut(`${lines.join('\n')}\n`);
  return report.allPassed ? 0 : 1;
}
