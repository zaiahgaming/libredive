import { z } from 'zod';
import type { AccessibilityElement, ComputerAction, CoordinateSpace, Rect } from './actions.js';
import { CoordinateSpaceSchema } from './actions.js';

// ============================================================================
// 1. Provider & Model Capability Descriptors (32 Built-In Provider Kinds)
// ============================================================================

export const ProviderKindSchema = z.enum([
  'llama-cpp',
  'ollama',
  'lm-studio',
  'mlx',
  'vllm',
  'sglang',
  'localai',
  'jan',
  'webgpu-browser',
  'chrome-ai',
  'liquid-cloud',
  'gemini',
  'openai',
  'codex-cli',
  'agy-acp',
  'anthropic',
  'xai-grok',
  'openrouter',
  'groq',
  'huggingface',
  'mistral',
  'nvidia-nim',
  'together',
  'fireworks',
  'deepseek',
  'cerebras',
  'sambanova',
  'cohere',
  'azure-openai',
  'aws-bedrock',
  'google-vertex',
  'custom-openai',
]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

export const NativeComputerUseSpecSchema = z.enum([
  'anthropic-toolset-20260801',
  'anthropic-20251124',
  'gemini-computer-use',
  'openai-responses-cua',
  'ui-tars-native',
  'none',
]);
export type NativeComputerUseSpec = z.infer<typeof NativeComputerUseSpecSchema>;

export const ProviderCapabilitiesSchema = z.object({
  supportsAudioIn: z.boolean(),
  supportsAudioOut: z.boolean(),
  supportsVision: z.boolean(),
  supportsVideoStream: z.boolean(),
  supportsRealtimeWS: z.boolean(),
  supportsWebRTC: z.boolean(),
  supportsNativeComputerUse: z.boolean(),
  nativeComputerUseSpec: NativeComputerUseSpecSchema,
  supportsToolCalling: z.boolean(),
  supportsStructuredOutput: z.boolean(),
  supportsThinking: z.boolean(),
  isFree: z.boolean(),
  isLocal: z.boolean(),
  coordinateSpace: CoordinateSpaceSchema,
  maxContextTokens: z.number().int().positive(),
  maxImageEdgePx: z.number().int().positive(),
  maxImagesPerTurn: z.number().int().positive(),
  requiresBase64Images: z.boolean(),
  audioInputSampleRateHz: z.number().int().positive().optional(),
  audioOutputSampleRateHz: z.number().int().positive().optional(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilitiesSchema>;

export const ModelPricingSchema = z.object({
  inputPerMillionUsd: z.number().nonnegative(),
  outputPerMillionUsd: z.number().nonnegative(),
  audioPerMinuteUsd: z.number().nonnegative().optional(),
});
export type ModelPricing = z.infer<typeof ModelPricingSchema>;

export const DiscoveredModelSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  providerId: z.string().min(1),
  providerKind: ProviderKindSchema,
  capabilities: ProviderCapabilitiesSchema,
  pricing: ModelPricingSchema.optional(),
  tags: z.array(z.string()).optional(),
  quantization: z.string().optional(),
  sizeBytes: z.number().nonnegative().optional(),
});
export type DiscoveredModel = z.infer<typeof DiscoveredModelSchema>;

export const ProviderConfigSchema = z.object({
  id: z.string().min(1),
  kind: ProviderKindSchema,
  label: z.string().min(1),
  enabled: z.boolean().default(true),
  baseUrl: z.string().optional(),
  wsUrl: z.string().optional(),
  apiKeyEnvVar: z.string().optional(),
  /** Runtime-only resolved secret; never write to git or plaintext telemetry. */
  apiKey: z.string().optional(),
  /** Non-secret indicator that an API key or local CLI auth session is stored/configured. */
  hasApiKey: z.boolean().optional(),
  extraHeaders: z.record(z.string()).optional(),
  region: z.string().optional(),
  projectId: z.string().optional(),
  azureDeployment: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  maxConcurrency: z.number().int().positive().optional(),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const ProviderHealthStatusSchema = z.object({
  providerId: z.string(),
  kind: ProviderKindSchema,
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  modelsCount: z.number().int().nonnegative(),
  error: z.string().optional(),
  checkedAtMs: z.number().int(),
});
export type ProviderHealthStatus = z.infer<typeof ProviderHealthStatusSchema>;

// ============================================================================
// 2. Router Presets & 3-Role Composable Profile Contracts
// ============================================================================

export const RouterPresetIdSchema = z.enum([
  'free-local-lfm3-omni',
  'free-local-modular',
  'free-cloud-turbo',
  'openrouter-free',
  'byok-frontier-hybrid',
  'custom',
]);
export type RouterPresetId = z.infer<typeof RouterPresetIdSchema>;

export const VoiceRoleModeSchema = z.enum([
  'native-realtime-ws',
  'modular-cascade',
  'text-only',
]);
export type VoiceRoleMode = z.infer<typeof VoiceRoleModeSchema>;

export const ModelTargetSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
});
export type ModelTarget = z.infer<typeof ModelTargetSchema>;

export const RouterProfileSchema = z.object({
  id: RouterPresetIdSchema,
  name: z.string().min(1),
  description: z.string(),
  requiresApiKey: z.boolean(),
  freeCloudTier: z.boolean().optional(),
  roles: z.object({
    roleA_voiceOmni: z.object({
      mode: VoiceRoleModeSchema,
      providerId: z.string().optional(),
      model: z.string().optional(),
      wsUrl: z.string().optional(),
      vad: z.string().optional(),
      sttEngine: z.string().optional(),
      ttsEngine: z.string().optional(),
      ttsVoice: z.string().optional(),
      extraArgs: z.array(z.string()).optional(),
    }),
    roleB_planner: z.object({
      sharedWithRoleA: z.boolean().optional(),
      providerId: z.string().min(1),
      model: z.string().min(1),
      enableNativeComputerUse: z.boolean().optional(),
      fallbacks: z.array(ModelTargetSchema).default([]),
    }),
    roleC_grounder: z.object({
      tiers: z.array(z.string()).min(1),
      visualFallback: ModelTargetSchema.optional(),
    }),
  }),
});
export type RouterProfile = z.infer<typeof RouterProfileSchema>;

// ============================================================================
// 3. Canonical Multimodal Messages & Streaming Adapter Interfaces
// ============================================================================

export type ContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      base64: string;
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
      width: number;
      height: number;
    }
  | {
      type: 'audio';
      base64: string;
      format: 'wav' | 'pcm16' | 'mp3' | 'flac';
      sampleRateHz: number;
    }
  | {
      type: 'tool_call';
      id: string;
      name: string;
      arguments: Record<string, unknown>;
      toolsetName?: string;
    }
  | {
      type: 'tool_result';
      toolCallId: string;
      content: string | ContentPart[];
      isError?: boolean;
      toolsetName?: string;
    };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: ContentPart[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  strict?: boolean;
}

export type SafetyDecisionVerdict = 'allowed' | 'require_confirmation' | 'blocked';

export interface StreamChunk {
  type:
    | 'text_delta'
    | 'thinking_delta'
    | 'tool_call'
    | 'computer_action'
    | 'audio_delta'
    | 'usage'
    | 'done'
    | 'error';
  text?: string;
  toolCall?: {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    toolsetName?: string;
  };
  action?: ComputerAction;
  safetyDecision?: SafetyDecisionVerdict;
  audioPcmBase64?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cachedInputTokens?: number;
  };
  error?: {
    code: string;
    message: string;
    retryable: boolean;
    statusCode?: number;
  };
}

export interface StreamTurnParams {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  enableNativeComputerUse?: boolean;
  screenContext?: {
    width: number;
    height: number;
    screenshotWidth: number;
    screenshotHeight: number;
  };
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
  responseModalities?: Array<'text' | 'audio'>;
  signal?: AbortSignal;
}

/** Role B (and non-WS Role A): Streaming Multimodal LLM Adapter */
export interface ModelAdapter {
  readonly config: ProviderConfig;
  listModels(signal?: AbortSignal): Promise<DiscoveredModel[]>;
  healthCheck(signal?: AbortSignal): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk>;
}

/** Role A (Native Realtime/Omni): Bidirectional Audio + Video + Tool Session */
export interface RealtimeVoiceEvent {
  type:
    | 'session_ready'
    | 'speech_started'
    | 'speech_stopped'
    | 'input_transcript_delta'
    | 'output_transcript_delta'
    | 'output_audio_pcm'
    | 'tool_call'
    | 'turn_complete'
    | 'interrupted'
    | 'go_away'
    | 'error';
  pcm?: Int16Array;
  sampleRateHz?: number;
  text?: string;
  toolCall?: { id: string; name: string; arguments: Record<string, unknown> };
  error?: string;
}

export interface RealtimeConnectOptions {
  model: string;
  systemPrompt: string;
  voice?: string;
  tools?: ToolDefinition[];
  enableVideoInput?: boolean;
  enableAudioOutput?: boolean;
  resumeSessionId?: string;
}

export interface RealtimeVoiceAdapter {
  readonly kind: ProviderKind;
  connect(opts: RealtimeConnectOptions): Promise<void>;
  sendAudioPcm(pcm16: Int16Array, sampleRateHz: number): void;
  commitAudio?(): void;
  sendScreenContextSummary?(axSummary: string): void;
  sendVideoFrame(jpegBytes: Uint8Array, width: number, height: number): void;
  sendText(text: string): void;
  sendToolResult(callId: string, name: string, result: unknown): void;
  interruptResponse(): void;
  events(): AsyncIterable<RealtimeVoiceEvent>;
  close(): Promise<void>;
}

/** Modular Role A Building Blocks (for pairing with ANY LLM) */
export interface STTAdapter {
  readonly id: string;
  transcribe(
    pcm16: Int16Array,
    sampleRateHz: number,
    languageHint?: string,
  ): Promise<{ text: string; latencyMs: number }>;
  streamTranscribe?(
    pcmStream: AsyncIterable<Int16Array>,
    sampleRateHz: number,
  ): AsyncIterable<{ partial: string; isFinal: boolean }>;
}

export interface TTSAdapter {
  readonly id: string;
  readonly outputSampleRateHz: number;
  synthesizeStream(
    textStream: AsyncIterable<string>,
    opts?: { voice?: string; speed?: number; signal?: AbortSignal },
  ): AsyncIterable<Int16Array>;
}

/** Role C: Precision GUI Grounder */
export interface GroundingRequest {
  targetDescription: string;
  elementId?: number;
  rawCoords?: { x: number; y: number; space: CoordinateSpace };
  screenshot: { base64: string; width: number; height: number };
  logicalScreen: { width: number; height: number; dpiScale: number };
  a11yElements: AccessibilityElement[];
}

export interface GroundingResult {
  x: number;
  y: number;
  bounds?: Rect;
  confidence: number;
  method: 'a11y-id' | 'a11y-fuzzy' | 'som-tag' | 'native-cua' | 'visual-grounder';
  latencyMs: number;
}

export interface GrounderAdapter {
  ground(req: GroundingRequest, signal?: AbortSignal): Promise<GroundingResult>;
}
