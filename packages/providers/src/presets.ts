import {
  LOCAL_PROVIDER_PORTS,
  type RouterPresetId,
  type RouterProfile,
} from '@libredive/shared';

export const ROUTER_PRESETS: Record<Exclude<RouterPresetId, 'custom'>, RouterProfile> = {
  'free-local-lfm3-omni': {
    id: 'free-local-lfm3-omni',
    name: '100% Free Local — LFM3-Omni-2B (Private, Zero API Keys)',
    description:
      'Single 2.17B on-device omni model via llama.cpp handling 16kHz voice in, 24kHz speech out, screen vision, and tool calls locally with Accessibility Tree + SoM grounding.',
    requiresApiKey: false,
    freeCloudTier: false,
    roles: {
      roleA_voiceOmni: {
        mode: 'native-realtime-ws',
        providerId: 'llama-cpp-local',
        model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
        wsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1/realtime`,
        vad: 'silero-vad-v6',
        extraArgs: ['--reasoning', 'off', '--temp', '0'],
      },
      roleB_planner: {
        sharedWithRoleA: true,
        providerId: 'llama-cpp-local',
        model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
        enableNativeComputerUse: false,
        fallbacks: [
          { providerId: 'ollama-local', model: 'qwen3-vl:8b' },
          { providerId: 'webgpu-browser', model: 'LiquidAI/LFM3-Omni-2B-ONNX:q4f16' },
        ],
      },
      roleC_grounder: {
        tiers: ['a11y-tree', 'som-overlay', 'visual-grounder'],
        visualFallback: {
          providerId: 'llama-cpp-local',
          model: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0',
        },
      },
    },
  },

  'free-local-modular': {
    id: 'free-local-modular',
    name: '100% Free Local Modular — Ollama / MLX + Moonshine + Kokoro',
    description:
      'Best local intelligence on 16–32 GB RAM laptops using Qwen3-VL / Gemma 4 with ultra-fast on-device Moonshine v2 STT and Kokoro-82M TTS.',
    requiresApiKey: false,
    freeCloudTier: false,
    roles: {
      roleA_voiceOmni: {
        mode: 'modular-cascade',
        vad: 'silero-vad-v6',
        sttEngine: 'moonshine-v2',
        ttsEngine: 'kokoro-82m',
        ttsVoice: 'af_heart',
      },
      roleB_planner: {
        sharedWithRoleA: false,
        providerId: 'ollama-local',
        model: 'qwen3-vl:8b',
        enableNativeComputerUse: false,
        fallbacks: [
          { providerId: 'ollama-local', model: 'gemma4:e4b' },
          { providerId: 'llama-cpp-local', model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M' },
        ],
      },
      roleC_grounder: {
        tiers: ['a11y-tree', 'som-overlay', 'visual-grounder'],
        visualFallback: {
          providerId: 'vllm-local',
          model: 'ByteDance-Seed/UI-TARS-1.5-7B',
        },
      },
    },
  },

  'free-cloud-turbo': {
    id: 'free-cloud-turbo',
    name: 'Free Cloud Turbo — Gemini Live + Groq',
    description:
      'Sub-second full-duplex voice & live 1 FPS vision via Google AI Studio free tier, paired with Gemini Helium Computer Use and Groq 450 tok/s fallback.',
    requiresApiKey: true,
    freeCloudTier: true,
    roles: {
      roleA_voiceOmni: {
        mode: 'native-realtime-ws',
        providerId: 'gemini',
        model: 'gemini-live-1',
        sttEngine: 'groq-whisper-large-v3-turbo',
        ttsEngine: 'kokoro-82m',
      },
      roleB_planner: {
        sharedWithRoleA: false,
        providerId: 'gemini',
        model: 'gemini-helium',
        enableNativeComputerUse: true,
        fallbacks: [
          { providerId: 'gemini', model: 'gemini-3.8-flash' },
          { providerId: 'groq', model: 'qwen/qwen3.8-27b' },
          { providerId: 'openrouter', model: 'google/gemma-4-31b-it:free' },
        ],
      },
      roleC_grounder: {
        tiers: ['native-cua', 'a11y-tree', 'som-overlay'],
      },
    },
  },

  'openrouter-free': {
    id: 'openrouter-free',
    name: 'OpenRouter Zero-Cost — Auto Free Vision Router',
    description:
      'Zero-cost cloud vision + tool calling across Gemma 4 31B and Nemotron 3.5 Super VL on OpenRouter, paired with local/browser voice.',
    requiresApiKey: true,
    freeCloudTier: true,
    roles: {
      roleA_voiceOmni: {
        mode: 'modular-cascade',
        vad: 'silero-vad-v6',
        sttEngine: 'moonshine-v2',
        ttsEngine: 'kokoro-82m',
      },
      roleB_planner: {
        sharedWithRoleA: false,
        providerId: 'openrouter',
        model: 'google/gemma-4-31b-it:free',
        enableNativeComputerUse: false,
        fallbacks: [
          { providerId: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' },
          { providerId: 'openrouter', model: 'google/gemma-4-26b-a4b-it:free' },
          { providerId: 'openrouter', model: 'openrouter/free' },
        ],
      },
      roleC_grounder: {
        tiers: ['a11y-tree', 'som-overlay'],
      },
    },
  },

  'byok-frontier-hybrid': {
    id: 'byok-frontier-hybrid',
    name: 'Ultra Accuracy Hybrid / BYOK Frontier',
    description:
      'Best-in-class Skydive accuracy: ultra-low-latency live voice (GPT-Live 1.2 / Gemini Live 1 / Grok Voice 3.0) delegating desktop control to Claude Sonnet 5.6 native Computer Use.',
    requiresApiKey: true,
    freeCloudTier: false,
    roles: {
      roleA_voiceOmni: {
        mode: 'native-realtime-ws',
        providerId: 'openai',
        model: 'gpt-live-1.2',
      },
      roleB_planner: {
        sharedWithRoleA: false,
        providerId: 'anthropic',
        model: 'claude-sonnet-5-6',
        enableNativeComputerUse: true,
        fallbacks: [
          { providerId: 'openai', model: 'gpt-6.1-terra' },
          { providerId: 'gemini', model: 'gemini-4-neon' },
          { providerId: 'xai-grok', model: 'grok-4.7' },
        ],
      },
      roleC_grounder: {
        tiers: ['native-cua', 'a11y-tree', 'som-overlay', 'visual-grounder'],
        visualFallback: {
          providerId: 'vllm-local',
          model: 'ByteDance-Seed/UI-TARS-1.5-7B',
        },
      },
    },
  },
};

export const PRESET_ALIASES: Record<string, Exclude<RouterPresetId, 'custom'>> = {
  'free-local-lfm3': 'free-local-lfm3-omni',
  'free-local-lfm3-omni': 'free-local-lfm3-omni',
  'free-local-modular': 'free-local-modular',
  'free-cloud-turbo': 'free-cloud-turbo',
  'openrouter-free': 'openrouter-free',
  'ultra-accuracy-hybrid': 'byok-frontier-hybrid',
  'byok-frontier': 'byok-frontier-hybrid',
  'byok-frontier-hybrid': 'byok-frontier-hybrid',
};

export function resolvePresetProfile(idOrAlias: string): RouterProfile {
  const canonical = PRESET_ALIASES[idOrAlias];
  if (!canonical) {
    return ROUTER_PRESETS['free-local-lfm3-omni'];
  }
  return ROUTER_PRESETS[canonical];
}

export function listPresetProfiles(): RouterProfile[] {
  return Object.values(ROUTER_PRESETS);
}
