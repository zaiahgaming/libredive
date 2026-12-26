import {
  AUDIO_SAMPLE_RATES,
  LOCAL_PROVIDER_PORTS,
  ProviderKindSchema,
  type DiscoveredModel,
  type ProviderCapabilities,
  type ProviderConfig,
  type ProviderKind,
} from '@libredive/shared';

export type ProviderCategory =
  | 'local'
  | 'browser'
  | 'omni-cloud'
  | 'frontier'
  | 'aggregator'
  | 'fast-cloud'
  | 'cloud'
  | 'enterprise';

export type AuthScheme =
  | 'none'
  | 'bearer'
  | 'x-api-key'
  | 'x-goog-api-key'
  | 'api-key'
  | 'aws-bedrock'
  | 'gcp-adc';

export type WireAdapterKind =
  | 'openai-compat'
  | 'ollama'
  | 'llama-cpp'
  | 'gemini'
  | 'anthropic'
  | 'realtime-cloud'
  | 'enterprise'
  | 'webgpu-browser'
  | 'chrome-ai'
  | 'codex-cli'
  | 'agy-acp';

export interface ProviderCatalogEntry {
  kind: ProviderKind;
  id: string;
  label: string;
  category: ProviderCategory;
  defaultBaseUrl?: string;
  legacyBaseUrls?: string[];
  defaultWsUrl?: string;
  authScheme: AuthScheme;
  apiKeyEnvVar?: string;
  defaultHeaders?: Record<string, string>;
  wireAdapter: WireAdapterKind;
  isFreeTier: boolean;
  freeBadge?: string;
  isLocal: boolean;
  defaultCapabilities: ProviderCapabilities;
  defaultModels: DiscoveredModel[];
}

function caps(overrides: Partial<ProviderCapabilities>): ProviderCapabilities {
  return {
    supportsAudioIn: false,
    supportsAudioOut: false,
    supportsVision: true,
    supportsVideoStream: false,
    supportsRealtimeWS: false,
    supportsWebRTC: false,
    supportsNativeComputerUse: false,
    nativeComputerUseSpec: 'none',
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportsThinking: false,
    isFree: false,
    isLocal: false,
    coordinateSpace: 'som-element-id',
    maxContextTokens: 128_000,
    maxImageEdgePx: 1568,
    maxImagesPerTurn: 8,
    requiresBase64Images: true,
    ...overrides,
  };
}

function makeModel(
  providerId: string,
  providerKind: ProviderKind,
  id: string,
  displayName: string,
  capabilities: ProviderCapabilities,
  extras?: Partial<Pick<DiscoveredModel, 'pricing' | 'tags' | 'quantization' | 'sizeBytes'>>,
): DiscoveredModel {
  return {
    id,
    displayName,
    providerId,
    providerKind,
    capabilities,
    ...extras,
  };
}

const LOCAL_FREE_BASE = caps({
  isFree: true,
  isLocal: true,
  requiresBase64Images: true,
  maxContextTokens: 32_768,
  maxImageEdgePx: 1568,
  maxImagesPerTurn: 4,
});

export const PROVIDER_CATALOG: Record<ProviderKind, ProviderCatalogEntry> = {
  'llama-cpp': {
    kind: 'llama-cpp',
    id: 'llama-cpp-local',
    label: 'llama.cpp (llama serve)',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1`,
    legacyBaseUrls: [`http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppLegacy}/v1`],
    defaultWsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1/realtime`,
    authScheme: 'none',
    apiKeyEnvVar: 'LLAMA_CPP_API_KEY',
    wireAdapter: 'llama-cpp',
    isFreeTier: true,
    freeBadge: '100% Free Local',
    isLocal: true,
    defaultCapabilities: caps({
      ...LOCAL_FREE_BASE,
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsVideoStream: true,
      supportsRealtimeWS: true,
      maxContextTokens: 32_768,
      audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
      audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
    }),
    defaultModels: [
      makeModel(
        'llama-cpp-local',
        'llama-cpp',
        'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
        'Liquid AI LFM3-Omni-2B (Q4_K_M)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: true,
          supportsVideoStream: true,
          supportsRealtimeWS: true,
          supportsThinking: false,
          maxContextTokens: 32_768,
          maxImagesPerTurn: 384,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
        }),
        {
          tags: ['recommended', 'free', 'local', 'omni', 'voice', 'vision'],
          quantization: 'Q4_K_M',
          sizeBytes: 1_400_000_000,
        },
      ),
      makeModel(
        'llama-cpp-local',
        'llama-cpp',
        'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
        'Liquid AI LFM3-VL-2B (QAD Q4_0 Grounder)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsVision: true,
          supportsThinking: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 128_000,
        }),
        {
          tags: ['free', 'local', 'grounder', 'fast', 'vision'],
          quantization: 'Q4_0',
          sizeBytes: 1_350_000_000,
        },
      ),
      makeModel(
        'llama-cpp-local',
        'llama-cpp',
        'LiquidAI/LFM3-Audio-2B-GGUF:Q4_K_M',
        'Liquid AI LFM3-Audio-2B (ASR + TTS)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsVision: false,
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsRealtimeWS: true,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
        }),
        { tags: ['free', 'local', 'voice'], quantization: 'Q4_K_M' },
      ),
    ],
  },

  ollama: {
    kind: 'ollama',
    id: 'ollama-local',
    label: 'Ollama (Local)',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.ollama}/v1`,
    authScheme: 'none',
    apiKeyEnvVar: 'OLLAMA_API_KEY',
    wireAdapter: 'ollama',
    isFreeTier: true,
    freeBadge: '100% Free Local',
    isLocal: true,
    defaultCapabilities: caps({
      ...LOCAL_FREE_BASE,
      supportsAudioOut: false,
      maxContextTokens: 65_536,
    }),
    defaultModels: [
      makeModel(
        'ollama-local',
        'ollama',
        'qwen3-vl:8b',
        'Qwen3-VL 8B (Ollama)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsVision: true,
          supportsThinking: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 128_000,
        }),
        { tags: ['recommended', 'free', 'local', 'vision', 'grounder'], sizeBytes: 6_200_000_000 },
      ),
      makeModel(
        'ollama-local',
        'ollama',
        'lfm3-omni',
        'LFM3-Omni 2B (Ollama — Text Out Only)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsAudioIn: true,
          supportsAudioOut: false, // Verified pitfall: Ollama lfm3-omni is text-out only!
          supportsVision: true,
          supportsRealtimeWS: false,
          maxContextTokens: 32_768,
        }),
        { tags: ['free', 'local', 'vision', 'text-out-only'] },
      ),
      makeModel(
        'ollama-local',
        'ollama',
        'gemma4:e4b',
        'Gemma 4 E4B (Ollama)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsAudioIn: true,
          supportsAudioOut: false,
          supportsVision: true,
          supportsThinking: true,
          maxContextTokens: 128_000,
        }),
        { tags: ['free', 'local', 'vision', 'tools'], sizeBytes: 6_600_000_000 },
      ),
      makeModel(
        'ollama-local',
        'ollama',
        'qwen3.8:27b',
        'Qwen 3.8 27B (Ollama)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsVision: true,
          supportsThinking: true,
          maxContextTokens: 128_000,
        }),
        { tags: ['free', 'local', 'vision', 'planner'], sizeBytes: 18_000_000_000 },
      ),
    ],
  },

  'lm-studio': {
    kind: 'lm-studio',
    id: 'lm-studio-local',
    label: 'LM Studio',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.lmStudio}/v1`,
    authScheme: 'none',
    apiKeyEnvVar: 'LM_STUDIO_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: '100% Free Local',
    isLocal: true,
    defaultCapabilities: caps({ ...LOCAL_FREE_BASE, supportsAudioOut: false }),
    defaultModels: [
      makeModel(
        'lm-studio-local',
        'lm-studio',
        'LiquidAI/LFM3-VL-2B-GGUF',
        'LFM3-VL-2B (LM Studio)',
        caps({ ...LOCAL_FREE_BASE, coordinateSpace: 'normalized-1000', maxContextTokens: 128_000 }),
        { tags: ['free', 'local', 'vision'] },
      ),
      makeModel(
        'lm-studio-local',
        'lm-studio',
        'LiquidAI/LFM3-Omni-2B-GGUF',
        'LFM3-Omni-2B (LM Studio — Text Out Only)',
        caps({ ...LOCAL_FREE_BASE, supportsAudioOut: false, maxContextTokens: 32_768 }),
        { tags: ['free', 'local', 'vision', 'text-out-only'] },
      ),
    ],
  },

  mlx: {
    kind: 'mlx',
    id: 'mlx-local',
    label: 'Apple Silicon MLX',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.mlxPrimary}/v1`,
    legacyBaseUrls: [`http://127.0.0.1:${LOCAL_PROVIDER_PORTS.mlxSecondary}/v1`],
    authScheme: 'none',
    wireAdapter: 'realtime-cloud',
    isFreeTier: true,
    freeBadge: '100% Free Metal',
    isLocal: true,
    defaultCapabilities: caps({
      ...LOCAL_FREE_BASE,
      supportsAudioIn: true,
      supportsAudioOut: true,
      audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
      audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
    }),
    defaultModels: [
      makeModel(
        'mlx-local',
        'mlx',
        'LiquidAI/LFM3-Omni-2B-MLX',
        'LFM3-Omni-2B (MLX 0.8.0)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVideoStream: true,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
        }),
        { tags: ['free', 'local', 'omni', 'metal'] },
      ),
      makeModel(
        'mlx-local',
        'mlx',
        'mlx-community/Holo2-4B-bf16',
        'Holo2-4B (MLX Grounder)',
        caps({ ...LOCAL_FREE_BASE, coordinateSpace: 'normalized-1000', maxContextTokens: 65_536 }),
        { tags: ['free', 'local', 'grounder', 'metal'] },
      ),
    ],
  },

  vllm: {
    kind: 'vllm',
    id: 'vllm-local',
    label: 'vLLM Server',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.vllm}/v1`,
    authScheme: 'bearer',
    apiKeyEnvVar: 'VLLM_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Self-Hosted',
    isLocal: true,
    defaultCapabilities: caps({ ...LOCAL_FREE_BASE, maxContextTokens: 128_000 }),
    defaultModels: [
      makeModel(
        'vllm-local',
        'vllm',
        'Qwen/Qwen3-VL-8B-Instruct',
        'Qwen3-VL 8B (vLLM)',
        caps({ ...LOCAL_FREE_BASE, coordinateSpace: 'normalized-1000', maxContextTokens: 128_000 }),
        { tags: ['free', 'local', 'vision'] },
      ),
      makeModel(
        'vllm-local',
        'vllm',
        'ByteDance-Seed/UI-TARS-1.5-7B',
        'UI-TARS 1.5 7B (vLLM Grounder)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'ui-tars-native',
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 65_536,
        }),
        { tags: ['free', 'local', 'grounder'] },
      ),
    ],
  },

  sglang: {
    kind: 'sglang',
    id: 'sglang-local',
    label: 'SGLang Server',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.sglang}/v1`,
    authScheme: 'bearer',
    apiKeyEnvVar: 'SGLANG_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Self-Hosted',
    isLocal: true,
    defaultCapabilities: caps({
      ...LOCAL_FREE_BASE,
      supportsAudioIn: true,
      supportsAudioOut: false, // SGLang LFM3-Omni is text-out only
      supportsVideoStream: true,
    }),
    defaultModels: [
      makeModel(
        'sglang-local',
        'sglang',
        'LiquidAI/LFM3-Omni-2B',
        'LFM3-Omni-2B (SGLang — Text Out Only)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsAudioIn: true,
          supportsAudioOut: false,
          supportsVideoStream: true,
        }),
        { tags: ['free', 'local', 'vision', 'text-out-only'] },
      ),
    ],
  },

  localai: {
    kind: 'localai',
    id: 'localai-local',
    label: 'LocalAI 5.0',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.localai}/v1`,
    defaultWsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.localai}/v1/realtime`,
    authScheme: 'bearer',
    apiKeyEnvVar: 'LOCALAI_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: '100% Free Local',
    isLocal: true,
    defaultCapabilities: caps({
      ...LOCAL_FREE_BASE,
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsRealtimeWS: true,
      audioInputSampleRateHz: 24_000,
      audioOutputSampleRateHz: 24_000,
    }),
    defaultModels: [
      makeModel(
        'localai-local',
        'localai',
        'localai-vlm',
        'LocalAI Default VLM',
        caps({
          ...LOCAL_FREE_BASE,
          supportsRealtimeWS: true,
          supportsAudioIn: true,
          supportsAudioOut: true,
        }),
        { tags: ['free', 'local'] },
      ),
    ],
  },

  jan: {
    kind: 'jan',
    id: 'jan-local',
    label: 'Jan Desktop',
    category: 'local',
    defaultBaseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.jan}/v1`,
    authScheme: 'bearer',
    apiKeyEnvVar: 'JAN_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: '100% Free Local',
    isLocal: true,
    defaultCapabilities: caps({ ...LOCAL_FREE_BASE }),
    defaultModels: [
      makeModel(
        'jan-local',
        'jan',
        'jan-local-default',
        'Jan Local Model',
        caps({ ...LOCAL_FREE_BASE }),
        { tags: ['free', 'local'] },
      ),
    ],
  },

  'webgpu-browser': {
    kind: 'webgpu-browser',
    id: 'webgpu-browser',
    label: 'In-Browser WebGPU (ONNX)',
    category: 'browser',
    authScheme: 'none',
    wireAdapter: 'webgpu-browser',
    isFreeTier: true,
    freeBadge: 'Zero-Install Browser',
    isLocal: true,
    defaultCapabilities: caps({
      ...LOCAL_FREE_BASE,
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsVideoStream: true,
      supportsToolCalling: false,
      audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
      audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
    }),
    defaultModels: [
      makeModel(
        'webgpu-browser',
        'webgpu-browser',
        'LiquidAI/LFM3-Omni-2B-ONNX:q4f16',
        'LFM3-Omni-2B WebGPU (onnxruntime-web)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: true,
          supportsVideoStream: true,
          supportsToolCalling: false,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
        }),
        { tags: ['free', 'browser', 'webgpu', 'omni'], quantization: 'q4f16', sizeBytes: 2_470_000_000 },
      ),
    ],
  },

  'chrome-ai': {
    kind: 'chrome-ai',
    id: 'chrome-ai',
    label: 'Chrome Built-in AI (Gemini Nano)',
    category: 'browser',
    defaultBaseUrl: 'chrome-ai://local',
    authScheme: 'none',
    wireAdapter: 'chrome-ai',
    isFreeTier: true,
    freeBadge: 'On-Device Free',
    isLocal: true,
    defaultCapabilities: caps({
      ...LOCAL_FREE_BASE,
      supportsAudioIn: true,
      supportsAudioOut: false,
      supportsVision: true,
      supportsVideoStream: false,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      maxContextTokens: 8_192,
      maxImagesPerTurn: 2,
    }),
    defaultModels: [
      makeModel(
        'chrome-ai',
        'chrome-ai',
        'gemini-nano',
        'Gemini Nano (Chrome Built-in Prompt API)',
        caps({
          ...LOCAL_FREE_BASE,
          supportsAudioIn: true,
          supportsAudioOut: false,
          supportsVision: true,
          supportsVideoStream: false,
          supportsToolCalling: true,
          supportsStructuredOutput: true,
          maxContextTokens: 8_192,
          maxImagesPerTurn: 2,
        }),
        { tags: ['free', 'browser', 'on-device', 'offline', 'multimodal', 'structured-output'] },
      ),
    ],
  },

  'liquid-cloud': {
    kind: 'liquid-cloud',
    id: 'liquid-cloud',
    label: 'Liquid AI Hosted API',
    category: 'omni-cloud',
    defaultBaseUrl: 'https://api.liquid.ai/openai/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'LIQUID_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free Playground',
    isLocal: false,
    defaultCapabilities: caps({
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsVideoStream: true,
      isFree: true,
      maxContextTokens: 128_000,
      audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
      audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
    }),
    defaultModels: [
      makeModel(
        'liquid-cloud',
        'liquid-cloud',
        'lfm3-omni-2b',
        'LFM3-Omni-2B (Liquid Hosted)',
        caps({
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: true,
          supportsVideoStream: true,
          maxContextTokens: 32_768,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
        }),
        { tags: ['omni', 'fast'] },
      ),
      makeModel(
        'liquid-cloud',
        'liquid-cloud',
        'lfm3-vl-2b',
        'LFM3-VL-2B (Liquid Hosted)',
        caps({ supportsVision: true, coordinateSpace: 'normalized-1000', maxContextTokens: 128_000 }),
        { tags: ['vision', 'grounder', 'fast'] },
      ),
      makeModel(
        'liquid-cloud',
        'liquid-cloud',
        'lfm3-1.7b',
        'LFM3-1.7B (Fast AX Planner)',
        caps({ supportsVision: false, maxContextTokens: 256_000 }),
        { tags: ['fast', 'planner'] },
      ),
    ],
  },

  gemini: {
    kind: 'gemini',
    id: 'gemini',
    label: 'Google Gemini (AI Studio)',
    category: 'omni-cloud',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultWsUrl:
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    authScheme: 'x-goog-api-key',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    wireAdapter: 'gemini',
    isFreeTier: true,
    freeBadge: 'Generous Free Tier',
    isLocal: false,
    defaultCapabilities: caps({
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsVideoStream: true,
      supportsRealtimeWS: true,
      supportsWebRTC: true,
      supportsNativeComputerUse: true,
      nativeComputerUseSpec: 'gemini-computer-use',
      supportsThinking: true,
      isFree: true,
      coordinateSpace: 'normalized-1000',
      maxContextTokens: 1_000_000,
      maxImageEdgePx: 2048,
      maxImagesPerTurn: 16,
      audioInputSampleRateHz: AUDIO_SAMPLE_RATES.geminiLiveInputHz,
      audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.geminiLiveOutputHz,
    }),
    defaultModels: [
      makeModel(
        'gemini',
        'gemini',
        'gemini-live-1',
        'Gemini Live 1 (Realtime Voice + Video)',
        caps({
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: true,
          supportsVideoStream: true,
          supportsRealtimeWS: true,
          supportsWebRTC: true,
          isFree: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 128_000,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.geminiLiveInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.geminiLiveOutputHz,
        }),
        { tags: ['recommended', 'free-tier', 'omni', 'realtime'] },
      ),
      makeModel(
        'gemini',
        'gemini',
        'gemini-live-duplex-1',
        'Gemini Live Duplex 1 (Full-Duplex 1 FPS Video)',
        caps({
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: true,
          supportsVideoStream: true,
          supportsRealtimeWS: true,
          supportsWebRTC: true,
          isFree: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 128_000,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.geminiLiveInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.geminiLiveOutputHz,
        }),
        { tags: ['free-tier', 'omni', 'full-duplex'] },
      ),
      makeModel(
        'gemini',
        'gemini',
        'gemini-helium',
        'Gemini Helium (1M Multimodal + Computer Use)',
        caps({
          supportsVision: true,
          supportsAudioIn: true,
          supportsVideoStream: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'gemini-computer-use',
          supportsThinking: true,
          isFree: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['recommended', 'free-tier', 'cua', 'planner'] },
      ),
      makeModel(
        'gemini',
        'gemini',
        'gemini-3.8-flash',
        'Gemini 3.8 Flash (Free Tier Fast)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'gemini-computer-use',
          isFree: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['free-tier', 'fast', 'cua'] },
      ),
      makeModel(
        'gemini',
        'gemini',
        'gemini-4-neon',
        'Gemini 4 Neon (Frontier Reasoning)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'gemini-computer-use',
          supportsThinking: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['frontier', 'cua'] },
      ),
      makeModel(
        'gemini',
        'gemini',
        'gemini-4-carbon',
        'Gemini 4 Carbon (Flagship)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'gemini-computer-use',
          supportsThinking: true,
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['frontier', 'flagship'] },
      ),
    ],
  },

  'codex-cli': {
    kind: 'codex-cli',
    id: 'codex-cli',
    label: 'OpenAI Codex CLI (Local Auth)',
    category: 'local',
    defaultBaseUrl: 'codex://local',
    authScheme: 'none',
    wireAdapter: 'codex-cli',
    isFreeTier: true,
    freeBadge: 'LOCAL AUTH',
    isLocal: true,
    defaultCapabilities: caps({
      supportsAudioIn: false,
      supportsAudioOut: false,
      supportsVision: true,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      supportsThinking: true,
      isFree: true,
      isLocal: true,
      coordinateSpace: 'screenshot-pixels',
      maxContextTokens: 200_000,
      maxImageEdgePx: 2048,
      maxImagesPerTurn: 4,
      requiresBase64Images: true,
    }),
    defaultModels: [
      makeModel(
        'codex-cli',
        'codex-cli',
        'default',
        'Codex CLI Default (Signed-in Account)',
        caps({
          supportsVision: true,
          supportsToolCalling: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 200_000,
        }),
        { tags: ['local-auth', 'codex', 'zero-key'] },
      ),
      makeModel(
        'codex-cli',
        'codex-cli',
        'gpt-5.3-codex',
        'Codex CLI — GPT-5.3 Codex',
        caps({
          supportsVision: true,
          supportsToolCalling: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 200_000,
        }),
        { tags: ['local-auth', 'codex'] },
      ),
      makeModel(
        'codex-cli',
        'codex-cli',
        'gpt-5-codex',
        'Codex CLI — GPT-5 Codex',
        caps({
          supportsVision: true,
          supportsToolCalling: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 200_000,
        }),
        { tags: ['local-auth', 'codex'] },
      ),
    ],
  },

  'agy-acp': {
    kind: 'agy-acp',
    id: 'agy-acp',
    label: 'Antigravity ACP (Local Auth)',
    category: 'local',
    defaultBaseUrl: 'agy-acp://local',
    authScheme: 'none',
    wireAdapter: 'agy-acp',
    isFreeTier: true,
    freeBadge: 'LOCAL AUTH',
    isLocal: true,
    defaultCapabilities: caps({
      supportsAudioIn: true,
      supportsAudioOut: false,
      supportsVision: true,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      supportsThinking: true,
      isFree: true,
      isLocal: true,
      coordinateSpace: 'screenshot-pixels',
      maxContextTokens: 1_000_000,
      maxImageEdgePx: 2048,
      maxImagesPerTurn: 4,
      requiresBase64Images: true,
    }),
    defaultModels: [
      makeModel(
        'agy-acp',
        'agy-acp',
        'gemini-4-hydrogen-low',
        'Antigravity ACP — Gemini 4 Hydrogen (Low / Fast)',
        caps({
          supportsAudioIn: true,
          supportsVision: true,
          supportsToolCalling: true,
          supportsThinking: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['local-auth', 'acp', 'fast', 'zero-key'] },
      ),
      makeModel(
        'agy-acp',
        'agy-acp',
        'gemini-helium-low',
        'Antigravity ACP — Gemini Helium (Low / Fast)',
        caps({
          supportsAudioIn: true,
          supportsVision: true,
          supportsToolCalling: true,
          supportsThinking: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['local-auth', 'acp', 'fast'] },
      ),
      makeModel(
        'agy-acp',
        'agy-acp',
        'gemini-4-carbon-low',
        'Antigravity ACP — Gemini 4 Carbon (Low)',
        caps({
          supportsAudioIn: true,
          supportsVision: true,
          supportsToolCalling: true,
          supportsThinking: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['local-auth', 'acp', 'frontier'] },
      ),
      makeModel(
        'agy-acp',
        'agy-acp',
        'gemini-4-neon-low',
        'Antigravity ACP — Gemini 4 Neon (Low)',
        caps({
          supportsAudioIn: true,
          supportsVision: true,
          supportsToolCalling: true,
          supportsThinking: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['local-auth', 'acp', 'flagship'] },
      ),
      makeModel(
        'agy-acp',
        'agy-acp',
        'claude-sonnet-5-5-low',
        'Antigravity ACP — Claude Sonnet 5.5 (Low)',
        caps({
          supportsVision: true,
          supportsToolCalling: true,
          supportsThinking: true,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 200_000,
        }),
        { tags: ['local-auth', 'acp', 'claude'] },
      ),
    ],
  },

  openai: {
    kind: 'openai',
    id: 'openai',
    label: 'OpenAI (GPT-Live & Responses)',
    category: 'omni-cloud',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultWsUrl: 'wss://api.openai.com/v1/live/sessions',
    authScheme: 'bearer',
    apiKeyEnvVar: 'OPENAI_API_KEY',
    wireAdapter: 'realtime-cloud',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsVideoStream: true,
      supportsRealtimeWS: true,
      supportsWebRTC: true,
      supportsNativeComputerUse: true,
      nativeComputerUseSpec: 'openai-responses-cua',
      supportsThinking: true,
      coordinateSpace: 'screenshot-pixels',
      maxContextTokens: 1_050_000,
      maxImageEdgePx: 2048,
      maxImagesPerTurn: 16,
      requiresBase64Images: false,
      audioInputSampleRateHz: AUDIO_SAMPLE_RATES.openaiRealtimeInputHz,
      audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.openaiRealtimeOutputHz,
    }),
    defaultModels: [
      makeModel(
        'openai',
        'openai',
        'gpt-live-1.2',
        'GPT-Live 1.2 (Full-Duplex Voice + Video)',
        caps({
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: true,
          supportsVideoStream: true,
          supportsRealtimeWS: true,
          supportsWebRTC: true,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.openaiRealtimeInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.openaiRealtimeOutputHz,
        }),
        { tags: ['realtime', 'omni', 'full-duplex'] },
      ),
      makeModel(
        'openai',
        'openai',
        'gpt-6.1-terra',
        'GPT-6.1 Terra (Visual & Computer Use)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'openai-responses-cua',
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_050_000,
        }),
        { pricing: { inputPerMillionUsd: 1, outputPerMillionUsd: 5 }, tags: ['cua', 'fast'] },
      ),
      makeModel(
        'openai',
        'openai',
        'gpt-6.2-sol',
        'GPT-6.2 Sol (Balanced Agentic)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'openai-responses-cua',
          supportsThinking: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_050_000,
        }),
        { pricing: { inputPerMillionUsd: 2, outputPerMillionUsd: 10 }, tags: ['frontier', 'cua'] },
      ),
      makeModel(
        'openai',
        'openai',
        'gpt-6.3-astra',
        'GPT-6.3 Astra (Flagship)',
        caps({
          supportsVision: true,
          supportsAudioIn: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'openai-responses-cua',
          supportsThinking: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_050_000,
        }),
        { pricing: { inputPerMillionUsd: 8, outputPerMillionUsd: 40 }, tags: ['flagship', 'cua'] },
      ),
      makeModel(
        'openai',
        'openai',
        'gpt-6-luna',
        'GPT-6 Luna (Ultra-Efficient)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'openai-responses-cua',
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_050_000,
        }),
        { pricing: { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.5 }, tags: ['fast', 'budget'] },
      ),
    ],
  },

  anthropic: {
    kind: 'anthropic',
    id: 'anthropic',
    label: 'Anthropic Claude',
    category: 'frontier',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    authScheme: 'x-api-key',
    apiKeyEnvVar: 'ANTHROPIC_API_KEY',
    defaultHeaders: { 'anthropic-version': '2023-06-01' },
    wireAdapter: 'anthropic',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({
      supportsVision: true,
      supportsNativeComputerUse: true,
      nativeComputerUseSpec: 'anthropic-toolset-20260801',
      supportsThinking: true,
      coordinateSpace: 'screenshot-pixels',
      maxContextTokens: 1_000_000,
      maxImageEdgePx: 2576,
      maxImagesPerTurn: 20,
      requiresBase64Images: true,
    }),
    defaultModels: [
      makeModel(
        'anthropic',
        'anthropic',
        'claude-sonnet-5-6',
        'Claude Sonnet 5.6 (Best Speed/Accuracy CUA)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'anthropic-toolset-20260801',
          supportsThinking: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_000_000,
          maxImageEdgePx: 2576,
          maxImagesPerTurn: 20,
        }),
        { tags: ['recommended', 'frontier', 'cua'] },
      ),
      makeModel(
        'anthropic',
        'anthropic',
        'claude-opus-5-6',
        'Claude Opus 5.6 (Flagship CUA)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'anthropic-toolset-20260801',
          supportsThinking: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 1_000_000,
          maxImageEdgePx: 2576,
          maxImagesPerTurn: 20,
        }),
        { tags: ['flagship', 'cua'] },
      ),
      makeModel(
        'anthropic',
        'anthropic',
        'claude-haiku-5-5',
        'Claude Haiku 5.5 (Ultra-Low-Latency)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'anthropic-toolset-20260801',
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 200_000,
          maxImageEdgePx: 2576,
          maxImagesPerTurn: 20,
        }),
        { tags: ['fast', 'cua'] },
      ),
    ],
  },

  'xai-grok': {
    kind: 'xai-grok',
    id: 'xai-grok',
    label: 'xAI Grok (Voice 3.0 & Vision)',
    category: 'omni-cloud',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultWsUrl: 'wss://api.grok.com/v1/realtime',
    authScheme: 'bearer',
    apiKeyEnvVar: 'XAI_API_KEY',
    wireAdapter: 'realtime-cloud',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsRealtimeWS: true,
      supportsWebRTC: true,
      supportsThinking: true,
      maxContextTokens: 500_000,
      audioInputSampleRateHz: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz,
      audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz,
    }),
    defaultModels: [
      makeModel(
        'xai-grok',
        'xai-grok',
        'grok-voice-3.0',
        'Grok Voice 3.0 (Full-Duplex Realtime)',
        caps({
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: false,
          supportsRealtimeWS: true,
          supportsWebRTC: true,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz,
        }),
        { pricing: { inputPerMillionUsd: 0, outputPerMillionUsd: 0, audioPerMinuteUsd: 0.08 }, tags: ['realtime', 'voice'] },
      ),
      makeModel(
        'xai-grok',
        'xai-grok',
        'grok-4.7',
        'Grok 4.7 (Vision + Reasoning)',
        caps({ supportsVision: true, supportsThinking: true, maxContextTokens: 500_000 }),
        { pricing: { inputPerMillionUsd: 2, outputPerMillionUsd: 6 }, tags: ['frontier', 'vision'] },
      ),
    ],
  },

  openrouter: {
    kind: 'openrouter',
    id: 'openrouter',
    label: 'OpenRouter (Free :free + 800 Models)',
    category: 'aggregator',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'OPENROUTER_API_KEY',
    defaultHeaders: {
      'HTTP-Referer': 'https://github.com/libredive/libredive',
      'X-Title': 'LibreDive',
    },
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free :free Models',
    isLocal: false,
    defaultCapabilities: caps({
      supportsVision: true,
      isFree: true,
      maxContextTokens: 262_144,
    }),
    defaultModels: [
      makeModel(
        'openrouter',
        'openrouter',
        'openrouter/free',
        'OpenRouter Auto Free Router',
        caps({ supportsVision: true, isFree: true, maxContextTokens: 128_000 }),
        { pricing: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }, tags: ['recommended', 'free', 'auto'] },
      ),
      makeModel(
        'openrouter',
        'openrouter',
        'google/gemma-4-31b-it:free',
        'Gemma 4 31B IT (:free Vision + Tools)',
        caps({ supportsVision: true, isFree: true, maxContextTokens: 128_000 }),
        { pricing: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }, tags: ['free', 'vision', 'tools'] },
      ),
      makeModel(
        'openrouter',
        'openrouter',
        'nvidia/nemotron-3.5-super-vl:free',
        'Nemotron 3.5 Super VL (:free)',
        caps({ supportsVision: true, isFree: true, maxContextTokens: 128_000 }),
        { pricing: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }, tags: ['free', 'vision', 'tools'] },
      ),
      makeModel(
        'openrouter',
        'openrouter',
        'google/gemma-4-26b-a4b-it:free',
        'Gemma 4 26B A4B MoE (:free)',
        caps({ supportsVision: true, isFree: true, maxContextTokens: 262_144 }),
        { pricing: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }, tags: ['free', 'vision', 'fast'] },
      ),
      makeModel(
        'openrouter',
        'openrouter',
        'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
        'Nemotron 3 Nano Omni 30B (:free)',
        caps({ supportsVision: true, supportsAudioIn: true, supportsThinking: true, isFree: true, maxContextTokens: 256_000 }),
        { pricing: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }, tags: ['free', 'omni'] },
      ),
      makeModel(
        'openrouter',
        'openrouter',
        'liquid/lfm-3-1.7b:free',
        'Liquid LFM3 1.7B (:free Fast Router)',
        caps({ supportsVision: false, isFree: true, maxContextTokens: 256_000 }),
        { pricing: { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }, tags: ['free', 'fast'] },
      ),
    ],
  },

  groq: {
    kind: 'groq',
    id: 'groq',
    label: 'Groq LPU (450-1000 tok/s Free Tier)',
    category: 'fast-cloud',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'GROQ_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free Tier 1K RPD',
    isLocal: false,
    defaultCapabilities: caps({
      supportsVision: true,
      supportsAudioIn: true,
      isFree: true,
      maxContextTokens: 131_072,
      maxImagesPerTurn: 3,
    }),
    defaultModels: [
      makeModel(
        'groq',
        'groq',
        'qwen/qwen3.8-27b',
        'Qwen 3.8 27B (450 tok/s Vision + Tools)',
        caps({ supportsVision: true, supportsThinking: true, isFree: true, maxContextTokens: 131_072, maxImagesPerTurn: 3 }),
        { tags: ['recommended', 'free-tier', 'fast', 'vision'] },
      ),
      makeModel(
        'groq',
        'groq',
        'openai/gpt-oss-120b',
        'GPT-OSS 120B (500 tok/s AX Planner)',
        caps({ supportsVision: false, isFree: true, maxContextTokens: 131_072 }),
        { tags: ['free-tier', 'fast', 'planner'] },
      ),
      makeModel(
        'groq',
        'groq',
        'openai/gpt-oss-20b',
        'GPT-OSS 20B (1,000 tok/s Instant Router)',
        caps({ supportsVision: false, isFree: true, maxContextTokens: 131_072 }),
        { tags: ['free-tier', 'ultra-fast'] },
      ),
      makeModel(
        'groq',
        'groq',
        'whisper-large-v3-turbo',
        'Whisper Large v3 Turbo (150ms STT)',
        caps({ supportsVision: false, supportsAudioIn: true, supportsToolCalling: false, isFree: true, maxContextTokens: 4096 }),
        { tags: ['free-tier', 'stt', 'fast'] },
      ),
    ],
  },

  huggingface: {
    kind: 'huggingface',
    id: 'huggingface',
    label: 'Hugging Face Router',
    category: 'aggregator',
    defaultBaseUrl: 'https://router.huggingface.co/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'HF_TOKEN',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free Credits',
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, isFree: true, maxContextTokens: 128_000 }),
    defaultModels: [
      makeModel(
        'huggingface',
        'huggingface',
        'Qwen/Qwen3-VL-8B-Instruct:fastest',
        'Qwen3-VL 8B (:fastest)',
        caps({ supportsVision: true, isFree: true, coordinateSpace: 'normalized-1000' }),
        { tags: ['free-tier', 'vision'] },
      ),
      makeModel(
        'huggingface',
        'huggingface',
        'LiquidAI/LFM3-VL-2B:fastest',
        'LFM3-VL-2B (:fastest)',
        caps({ supportsVision: true, isFree: true, coordinateSpace: 'normalized-1000' }),
        { tags: ['free-tier', 'vision', 'grounder'] },
      ),
    ],
  },

  mistral: {
    kind: 'mistral',
    id: 'mistral',
    label: 'Mistral AI',
    category: 'cloud',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'MISTRAL_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free Experiment Tier',
    isLocal: false,
    defaultCapabilities: caps({
      supportsVision: true,
      supportsAudioIn: true,
      isFree: true,
      maxImageEdgePx: 1540,
      maxContextTokens: 128_000,
    }),
    defaultModels: [
      makeModel(
        'mistral',
        'mistral',
        'mistral-large-4-0',
        'Mistral Large 4.0 (Vision)',
        caps({ supportsVision: true, isFree: true, maxImageEdgePx: 1540 }),
        { tags: ['free-tier', 'vision'] },
      ),
      makeModel(
        'mistral',
        'mistral',
        'ministral-14b-2512',
        'Ministral 14B (Fast Vision)',
        caps({ supportsVision: true, isFree: true, maxImageEdgePx: 1540 }),
        { tags: ['free-tier', 'fast', 'vision'] },
      ),
      makeModel(
        'mistral',
        'mistral',
        'voxtral-small',
        'Voxtral Small (Audio)',
        caps({ supportsVision: false, supportsAudioIn: true, isFree: true }),
        { tags: ['free-tier', 'audio'] },
      ),
    ],
  },

  'nvidia-nim': {
    kind: 'nvidia-nim',
    id: 'nvidia-nim',
    label: 'NVIDIA NIM',
    category: 'cloud',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'NVIDIA_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free 40 RPM Dev',
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, isFree: true, maxContextTokens: 128_000 }),
    defaultModels: [
      makeModel(
        'nvidia-nim',
        'nvidia-nim',
        'nvidia/nemotron-3.5-super-vl',
        'Nemotron 3.5 Super VL (NIM)',
        caps({ supportsVision: true, isFree: true }),
        { tags: ['free-tier', 'vision'] },
      ),
    ],
  },

  together: {
    kind: 'together',
    id: 'together',
    label: 'Together AI',
    category: 'cloud',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'TOGETHER_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, maxContextTokens: 128_000 }),
    defaultModels: [
      makeModel(
        'together',
        'together',
        'Qwen/Qwen3-VL-32B-Instruct',
        'Qwen3-VL 32B (Together)',
        caps({ supportsVision: true, coordinateSpace: 'normalized-1000' }),
        { tags: ['vision'] },
      ),
    ],
  },

  fireworks: {
    kind: 'fireworks',
    id: 'fireworks',
    label: 'Fireworks AI',
    category: 'cloud',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'FIREWORKS_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, maxContextTokens: 128_000 }),
    defaultModels: [
      makeModel(
        'fireworks',
        'fireworks',
        'accounts/fireworks/models/deepseek-v4p1-flash-1214',
        'DeepSeek V4.1 Flash (Fireworks Vision)',
        caps({ supportsVision: true }),
        { tags: ['vision', 'fast'] },
      ),
    ],
  },

  deepseek: {
    kind: 'deepseek',
    id: 'deepseek',
    label: 'DeepSeek',
    category: 'cloud',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'DEEPSEEK_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, supportsThinking: true, maxContextTokens: 1_000_000 }),
    defaultModels: [
      makeModel(
        'deepseek',
        'deepseek',
        'deepseek-flash',
        'DeepSeek V4.1 Flash (1M Vision)',
        caps({ supportsVision: true, maxContextTokens: 1_000_000 }),
        { tags: ['budget', 'vision'] },
      ),
      makeModel(
        'deepseek',
        'deepseek',
        'deepseek-v4-pro',
        'DeepSeek V4 Pro (1M Reasoning)',
        caps({ supportsVision: false, supportsThinking: true, maxContextTokens: 1_000_000 }),
        { tags: ['reasoning', 'planner'] },
      ),
    ],
  },

  cerebras: {
    kind: 'cerebras',
    id: 'cerebras',
    label: 'Cerebras WSE (2,000+ tok/s)',
    category: 'fast-cloud',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'CEREBRAS_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free Dev Credits',
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: false, isFree: true, maxContextTokens: 131_072 }),
    defaultModels: [
      makeModel(
        'cerebras',
        'cerebras',
        'gpt-oss-120b',
        'GPT-OSS 120B (Cerebras 2,000 tok/s AX)',
        caps({ supportsVision: false, isFree: true, maxContextTokens: 131_072 }),
        { tags: ['free-tier', 'ultra-fast', 'planner'] },
      ),
    ],
  },

  sambanova: {
    kind: 'sambanova',
    id: 'sambanova',
    label: 'SambaNova Cloud',
    category: 'fast-cloud',
    defaultBaseUrl: 'https://api.sambanova.ai/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'SAMBANOVA_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free Dev Tier',
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, isFree: true, maxContextTokens: 128_000 }),
    defaultModels: [
      makeModel(
        'sambanova',
        'sambanova',
        'gpt-oss-120b',
        'GPT-OSS 120B (SambaNova RDU)',
        caps({ supportsVision: false, isFree: true }),
        { tags: ['free-tier', 'fast'] },
      ),
    ],
  },

  cohere: {
    kind: 'cohere',
    id: 'cohere',
    label: 'Cohere v2',
    category: 'cloud',
    defaultBaseUrl: 'https://api.cohere.com/v2',
    authScheme: 'bearer',
    apiKeyEnvVar: 'CO_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Free Trial 20 RPM',
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, supportsAudioIn: true, isFree: true, maxContextTokens: 128_000 }),
    defaultModels: [
      makeModel(
        'cohere',
        'cohere',
        'command-a-vision-07-2025',
        'Command A Vision (Cohere)',
        caps({ supportsVision: true, isFree: true, maxContextTokens: 128_000 }),
        { tags: ['free-tier', 'vision'] },
      ),
      makeModel(
        'cohere',
        'cohere',
        'command-a-plus-05-2026',
        'Command A Plus',
        caps({ supportsVision: false, isFree: true, maxContextTokens: 256_000 }),
        { tags: ['free-tier', 'planner'] },
      ),
    ],
  },

  'azure-openai': {
    kind: 'azure-openai',
    id: 'azure-openai',
    label: 'Azure OpenAI / Microsoft Foundry',
    category: 'enterprise',
    defaultBaseUrl: 'https://{resource}.openai.azure.com/openai/v1',
    defaultWsUrl: 'wss://{resource}.openai.azure.com/openai/v1/realtime',
    authScheme: 'api-key',
    apiKeyEnvVar: 'AZURE_OPENAI_API_KEY',
    wireAdapter: 'enterprise',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsRealtimeWS: true,
      supportsNativeComputerUse: true,
      nativeComputerUseSpec: 'openai-responses-cua',
      coordinateSpace: 'screenshot-pixels',
      maxContextTokens: 1_050_000,
    }),
    defaultModels: [
      makeModel(
        'azure-openai',
        'azure-openai',
        'gpt-6.2-sol',
        'Azure GPT-6.2 Sol Deployment',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'openai-responses-cua',
          coordinateSpace: 'screenshot-pixels',
        }),
        { tags: ['enterprise', 'cua'] },
      ),
    ],
  },

  'aws-bedrock': {
    kind: 'aws-bedrock',
    id: 'aws-bedrock',
    label: 'AWS Bedrock (Converse & Mantle)',
    category: 'enterprise',
    defaultBaseUrl: 'https://bedrock-mantle.us-east-1.api.aws/v1',
    authScheme: 'aws-bedrock',
    apiKeyEnvVar: 'AWS_BEARER_TOKEN_BEDROCK',
    wireAdapter: 'enterprise',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({
      supportsVision: true,
      supportsNativeComputerUse: true,
      nativeComputerUseSpec: 'anthropic-toolset-20260801',
      coordinateSpace: 'screenshot-pixels',
      maxContextTokens: 1_000_000,
      maxImageEdgePx: 2576,
    }),
    defaultModels: [
      makeModel(
        'aws-bedrock',
        'aws-bedrock',
        'anthropic.claude-sonnet-5-6-v1:0',
        'Claude Sonnet 5.6 (Bedrock)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'anthropic-toolset-20260801',
          coordinateSpace: 'screenshot-pixels',
          maxImageEdgePx: 2576,
        }),
        { tags: ['enterprise', 'cua'] },
      ),
    ],
  },

  'google-vertex': {
    kind: 'google-vertex',
    id: 'google-vertex',
    label: 'Google Vertex AI',
    category: 'enterprise',
    defaultBaseUrl: 'https://us-central1-aiplatform.googleapis.com/v1',
    authScheme: 'gcp-adc',
    apiKeyEnvVar: 'GOOGLE_VERTEX_ACCESS_TOKEN',
    wireAdapter: 'enterprise',
    isFreeTier: false,
    isLocal: false,
    defaultCapabilities: caps({
      supportsAudioIn: true,
      supportsAudioOut: true,
      supportsVision: true,
      supportsVideoStream: true,
      supportsRealtimeWS: true,
      supportsNativeComputerUse: true,
      nativeComputerUseSpec: 'gemini-computer-use',
      coordinateSpace: 'normalized-1000',
      maxContextTokens: 1_000_000,
    }),
    defaultModels: [
      makeModel(
        'google-vertex',
        'google-vertex',
        'google/gemini-helium',
        'Gemini Helium (Vertex AI)',
        caps({
          supportsVision: true,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'gemini-computer-use',
          coordinateSpace: 'normalized-1000',
          maxContextTokens: 1_000_000,
        }),
        { tags: ['enterprise', 'cua'] },
      ),
    ],
  },

  'custom-openai': {
    kind: 'custom-openai',
    id: 'custom-openai',
    label: 'Custom OpenAI-Compatible Endpoint',
    category: 'cloud',
    defaultBaseUrl: 'http://127.0.0.1:8000/v1',
    authScheme: 'bearer',
    apiKeyEnvVar: 'CUSTOM_OPENAI_API_KEY',
    wireAdapter: 'openai-compat',
    isFreeTier: true,
    freeBadge: 'Bring Your URL',
    isLocal: false,
    defaultCapabilities: caps({ supportsVision: true, maxContextTokens: 128_000 }),
    defaultModels: [],
  },
};

export const ALL_PROVIDER_KINDS: readonly ProviderKind[] = ProviderKindSchema.options;

export function getProviderCatalogEntry(kind: ProviderKind): ProviderCatalogEntry {
  return PROVIDER_CATALOG[kind];
}

export function createDefaultProviderConfig(
  kind: ProviderKind,
  overrides: Partial<ProviderConfig> = {},
): ProviderConfig {
  const entry = PROVIDER_CATALOG[kind];
  const rawBaseUrl = overrides.baseUrl ?? entry.defaultBaseUrl;
  const rawWsUrl = overrides.wsUrl ?? entry.defaultWsUrl;
  return {
    id: overrides.id ?? entry.id,
    kind,
    label: overrides.label ?? entry.label,
    enabled: overrides.enabled ?? true,
    baseUrl: rawBaseUrl ? rawBaseUrl.trim().replace(/\/+$/, '') : undefined,
    wsUrl: rawWsUrl ? rawWsUrl.trim().replace(/\/+$/, '') : undefined,
    apiKeyEnvVar: overrides.apiKeyEnvVar ?? entry.apiKeyEnvVar,
    apiKey: overrides.apiKey,
    extraHeaders: {
      ...(entry.defaultHeaders ?? {}),
      ...(overrides.extraHeaders ?? {}),
    },
    region: overrides.region,
    projectId: overrides.projectId,
    azureDeployment: overrides.azureDeployment,
    timeoutMs: overrides.timeoutMs ?? (entry.isLocal ? 60_000 : 45_000),
    maxConcurrency: overrides.maxConcurrency ?? (kind === 'ollama' ? 1 : undefined),
  };
}

export type ProviderConfigValidationResult =
  | { ok: true }
  | { ok: false; code: 'MISSING_API_KEY' | 'INVALID_CONFIG'; message: string; statusCode?: number };

/**
 * Validates provider credentials and enterprise endpoint templates before sending requests:
 * - Local providers & custom-openai allow empty/missing API keys.
 * - Cloud & enterprise providers return clear actionable errors naming the exact env var / region / project.
 */
export function validateProviderRuntimeConfig(
  config: ProviderConfig,
  resolvedApiKey: string | undefined,
): ProviderConfigValidationResult {
  const entry = PROVIDER_CATALOG[config.kind];
  const baseUrl = (config.baseUrl ?? entry.defaultBaseUrl ?? '').trim();

  if (config.kind === 'azure-openai' && baseUrl.includes('{resource}')) {
    return {
      ok: false,
      code: 'INVALID_CONFIG',
      message:
        'Azure OpenAI requires a configured baseUrl (replace {resource} with your Azure Foundry resource name, e.g. https://<resource>.openai.azure.com/openai/v1).',
    };
  }

  if (config.kind === 'aws-bedrock') {
    if (baseUrl.includes('{region}') || (config.region !== undefined && config.region.trim().length === 0)) {
      return {
        ok: false,
        code: 'INVALID_CONFIG',
        message:
          'AWS Bedrock requires a valid AWS region (e.g. us-east-1) and AWS_BEARER_TOKEN_BEDROCK (or IAM credentials).',
      };
    }
    if (!resolvedApiKey) {
      return {
        ok: false,
        code: 'MISSING_API_KEY',
        statusCode: 401,
        message: `AWS Bedrock requires credentials: set ${config.apiKeyEnvVar ?? 'AWS_BEARER_TOKEN_BEDROCK'} (or configure an AWS IAM/Mantle bearer token) and region (e.g. us-east-1).`,
      };
    }
  }

  if (config.kind === 'google-vertex') {
    const usesDefaultHost = baseUrl.includes('aiplatform.googleapis.com');
    const missingProject = !config.projectId || config.projectId.trim().length === 0 || config.projectId === 'default-project';
    const missingRegion = config.region !== undefined && config.region.trim().length === 0;
    if ((usesDefaultHost && missingProject) || missingRegion || baseUrl.includes('{region}')) {
      return {
        ok: false,
        code: 'INVALID_CONFIG',
        message:
          'Google Vertex AI requires projectId, region (e.g. us-central1), and a GCP ADC OAuth2 bearer token (GOOGLE_VERTEX_ACCESS_TOKEN).',
      };
    }
    if (!resolvedApiKey) {
      return {
        ok: false,
        code: 'MISSING_API_KEY',
        statusCode: 401,
        message: `Google Vertex AI requires a GCP ADC OAuth2 bearer token: set ${config.apiKeyEnvVar ?? 'GOOGLE_VERTEX_ACCESS_TOKEN'} (with projectId and region).`,
      };
    }
  }

  // Local providers and custom-openai (which may target LAN/localhost) allow empty keys
  if (entry.isLocal || config.kind === 'custom-openai' || entry.authScheme === 'none') {
    return { ok: true };
  }

  if (!resolvedApiKey) {
    const envName = config.apiKeyEnvVar ?? entry.apiKeyEnvVar ?? 'API_KEY';
    return {
      ok: false,
      code: 'MISSING_API_KEY',
      statusCode: 401,
      message: `${entry.label} requires an API key. Provide config.apiKey or set ${envName}.`,
    };
  }

  return { ok: true };
}

export function getAllCatalogModels(): DiscoveredModel[] {
  const models: DiscoveredModel[] = [];
  for (const kind of ALL_PROVIDER_KINDS) {
    models.push(...PROVIDER_CATALOG[kind].defaultModels);
  }
  return models;
}

export function getFreeCatalogModels(): DiscoveredModel[] {
  return getAllCatalogModels().filter((m) => m.capabilities.isFree);
}

/**
 * Infers capabilities for dynamically discovered models from provider metadata + model ID heuristics.
 */
export function inferModelCapabilities(
  providerKind: ProviderKind,
  modelId: string,
  metadata?: {
    inputModalities?: string[];
    outputModalities?: string[];
    supportedParameters?: string[];
    ollamaCapabilities?: string[];
    contextLength?: number;
    isFreePrice?: boolean;
    hasVisionProjector?: boolean;
    hasAudioProjector?: boolean;
  },
): ProviderCapabilities {
  const base = { ...PROVIDER_CATALOG[providerKind].defaultCapabilities };
  const lower = modelId.toLowerCase();

  // Check exact match in static catalog first
  const exact = PROVIDER_CATALOG[providerKind].defaultModels.find(
    (m) => m.id.toLowerCase() === lower,
  );
  if (exact && !metadata) {
    return { ...exact.capabilities };
  }

  const visionHint =
    /vl|vision|omni|gemma-?4|gemma3|gemini|claude|gpt-6|gpt-4o|gpt-live|grok-4|qwen3\.8|qwen3\.5|minicpm-v|ui-tars|holo|llama4|mistral-large-4|ministral|deepseek-v4p1|deepseek-flash/.test(
      lower,
    );
  const textOnlyHint = /gpt-oss|lfm3-1\.7b|lfm-3-1\.7b|deepseek-v4-pro|llama-3\.1-8b|llama-3\.3-70b/.test(
    lower,
  );
  const omniHint = /lfm3-omni|gemini-live|gpt-live|grok-voice/.test(lower);
  const isLfm3Omni = /lfm3[-_]?omni/.test(lower);

  if (metadata?.inputModalities) {
    base.supportsVision = metadata.inputModalities.includes('image');
    base.supportsAudioIn = metadata.inputModalities.includes('audio');
    base.supportsVideoStream = metadata.inputModalities.includes('video');
  } else if (metadata?.ollamaCapabilities) {
    base.supportsVision = metadata.ollamaCapabilities.includes('vision');
    base.supportsToolCalling = metadata.ollamaCapabilities.includes('tools');
    base.supportsThinking = metadata.ollamaCapabilities.includes('thinking');
  } else {
    if (metadata?.hasVisionProjector !== undefined) {
      base.supportsVision = metadata.hasVisionProjector;
    } else if (textOnlyHint) {
      base.supportsVision = false;
    } else if (visionHint) {
      base.supportsVision = true;
    }

    if (metadata?.hasAudioProjector !== undefined) {
      base.supportsAudioIn = metadata.hasAudioProjector;
    } else if (omniHint) {
      base.supportsAudioIn = true;
    }
  }

  if (metadata?.outputModalities) {
    base.supportsAudioOut = metadata.outputModalities.includes('audio');
  }

  if (metadata?.supportedParameters) {
    base.supportsToolCalling = metadata.supportedParameters.includes('tools');
    base.supportsStructuredOutput = metadata.supportedParameters.includes('structured_outputs');
  }

  if (metadata?.contextLength && metadata.contextLength > 0) {
    base.maxContextTokens = metadata.contextLength;
  }

  // Verified runtime pitfall: Ollama, LM Studio, and SGLang do NOT output speech for LFM3-Omni!
  if (isLfm3Omni) {
    base.supportsThinking = false;
    base.maxContextTokens = Math.min(base.maxContextTokens, 32_768);
    if (providerKind === 'ollama' || providerKind === 'lm-studio' || providerKind === 'sglang') {
      base.supportsAudioOut = false;
      base.supportsRealtimeWS = false;
    } else if (providerKind === 'llama-cpp' || providerKind === 'mlx' || providerKind === 'webgpu-browser') {
      base.supportsAudioIn = true;
      base.supportsAudioOut = true;
      base.audioInputSampleRateHz = AUDIO_SAMPLE_RATES.lfm3OmniInputHz;
      base.audioOutputSampleRateHz = AUDIO_SAMPLE_RATES.lfm3OmniOutputHz;
      if (providerKind === 'llama-cpp') {
        base.supportsRealtimeWS = true;
      }
    }
  }

  if (metadata?.isFreePrice !== undefined) {
    base.isFree = metadata.isFreePrice;
  } else if (lower.endsWith(':free') || lower === 'openrouter/free') {
    base.isFree = true;
  } else if (providerKind === 'openrouter') {
    base.isFree = false;
  }

  if (/ui-tars/.test(lower)) {
    base.supportsNativeComputerUse = true;
    base.nativeComputerUseSpec = 'ui-tars-native';
    base.coordinateSpace = 'screenshot-pixels';
  } else if (/qwen3-vl|lfm3-vl|holo2/.test(lower)) {
    base.coordinateSpace = 'normalized-1000';
  }

  return base;
}
