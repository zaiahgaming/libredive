/**
 * @libredive/providers — Multi-Provider & LFM3-Omni 3-Role Composable Router.
 * 100% browser/Vite safe (zero top-level Node built-ins; lazy-loads `ws` only in Node).
 */

export type {
  AccessibilityElement,
  ChatMessage,
  ComputerAction,
  ContentPart,
  CoordinateSpace,
  DiscoveredModel,
  GrounderAdapter,
  GroundingRequest,
  GroundingResult,
  ModelAdapter,
  ModelTarget,
  NativeComputerUseSpec,
  ProviderCapabilities,
  ProviderConfig,
  ProviderHealthStatus,
  ProviderKind,
  RealtimeConnectOptions,
  RealtimeVoiceAdapter,
  RealtimeVoiceEvent,
  RouterPresetId,
  RouterProfile,
  SafetyDecisionVerdict,
  STTAdapter,
  StreamChunk,
  StreamTurnParams,
  ToolDefinition,
  TTSAdapter,
} from '@libredive/shared';

export const PROVIDERS_PACKAGE_VERSION = '0.1.0';

// 1. Declarative 29-Provider Catalog & 5 Preset Profiles
export {
  ALL_PROVIDER_KINDS,
  PROVIDER_CATALOG,
  createDefaultProviderConfig,
  getAllCatalogModels,
  getFreeCatalogModels,
  getProviderCatalogEntry,
  inferModelCapabilities,
  validateProviderRuntimeConfig,
  type AuthScheme,
  type ProviderCatalogEntry,
  type ProviderCategory,
  type ProviderConfigValidationResult,
  type WireAdapterKind,
} from './catalog.js';

export {
  PRESET_ALIASES,
  ROUTER_PRESETS,
  listPresetProfiles,
  resolvePresetProfile,
} from './presets.js';

// 2. Cross-Provider Action Translator & Context Helpers
export {
  UNIVERSAL_DESKTOP_TOOLS,
  createToolCallXmlStripper,
  foldDistantScreenshots,
  formatAccessibilityElementsForPrompt,
  parseJsonActionFallback,
  stripToolCallXml,
  translateAnthropicComputerToolUse,
  translateGeminiComputerUseAction,
  translateToolCallToComputerActions,
  type ScreenContext,
  type StreamingXmlStripper,
} from './translator.js';

// 3. Core Wire Adapters + Zero-Key Demo Adapter
export {
  OpenAICompatAdapter,
  type OpenAICompatExtraOptions,
} from './adapters/openai-compat.js';
export { OllamaAdapter } from './adapters/ollama.js';
export {
  Lfm3OmniRealtimeAdapter,
  LlamaCppAdapter,
  normalizeLlamaCppVoice,
  type LlamaCppServerProps,
} from './adapters/llama-cpp.js';
export {
  GeminiAdapter,
  GeminiLiveRealtimeAdapter,
  type GeminiLiveOptions,
} from './adapters/gemini.js';
export {
  ANTHROPIC_MAX_LONG_EDGE_PX,
  AnthropicAdapter,
  computeAnthropicScaledDimensions,
} from './adapters/anthropic.js';
export {
  AwsBedrockAdapter,
  AzureOpenAIAdapter,
  GoogleVertexAdapter,
  GrokRealtimeAdapter,
  MlxLocalAdapter,
  OpenAIRealtimeAdapter,
  OpenAIResponsesAdapter,
  WebGpuLfm3OmniAdapter,
  type Lfm3OmniForConditionalGeneration,
  type WebGpuLfm3OmniOptions,
} from './adapters/realtime-cloud.js';
export {
  CodexCliAdapter,
  getCodexCliRunner,
  setCodexCliRunner,
  type CodexCliRunner,
  type CodexCliStatus,
} from './adapters/codex-cli.js';
export {
  AgyAcpAdapter,
  getAgyAcpRunner,
  setAgyAcpRunner,
  type AgyAcpRunner,
  type AgyAcpStatus,
} from './adapters/agy-acp.js';
export {
  ChromeBuiltInAiAdapter,
  getChromeLanguageModelGlobal,
  probeChromeAiAvailability,
  type ChromeAiProbeResult,
  type ChromeBuiltInAiOptions,
  type ChromeLanguageModelAvailability,
  type ChromeLanguageModelCreateOptions,
  type ChromeLanguageModelDownloadMonitor,
  type ChromeLanguageModelExpectedIO,
  type ChromeLanguageModelPromptContentPart,
  type ChromeLanguageModelPromptMessage,
  type ChromeLanguageModelPromptOptions,
  type ChromeLanguageModelSession,
  type ChromeLanguageModelStatic,
} from './adapters/chrome-ai.js';
export { DemoMockAdapter, DemoMockRealtimeAdapter } from './adapters/demo-mock.js';

// 4. Audio/Voice Modular Adapters & PCM16 Resampler
export {
  Pcm16RingBuffer,
  chunkPcm16,
  clampInt16,
  computePcm16Rms,
  computeVoiceLevels,
  concatPcm16,
  ensureLfm3InputPcm16,
  ensureRealtime24kPcm16,
  resamplePcm16,
} from './voice/pcm.js';
export {
  GroqWhisperSTT,
  LocalWhisperSTT,
  MoonshineSTT,
  OpenAICompatWhisperSTT,
  WebSpeechSTT,
  type MoonshineRunner,
  type MoonshineSttOptions,
  type WhisperHttpSttOptions,
} from './voice/stt.js';
export {
  KokoroTTS,
  Lfm3OmniTTS,
  PocketTTS,
  WebSpeechTTS,
  splitTextIntoSentences,
  type KokoroJsInstance,
  type KokoroJsSplitterStream,
} from './voice/tts.js';
export {
  ModularVoiceCascadeAdapter,
  type ModularVoiceCascadeOptions,
} from './voice/cascade.js';

// 5. Role C Precision Grounding Cascade & Set-of-Mark
export {
  GrounderCascade,
  VisualGrounderAdapter,
  computeRoiCropBox,
  parseVisualCoordinates,
  type GrounderCascadeOptions,
  type RoiCropFunction,
  type VisualGrounderModelFamily,
  type VisualGrounderOptions,
} from './grounding/cascade.js';
export {
  buildSomMap,
  extractSomBadgeId,
  renderSomSvgOverlay,
  type SomBadge,
} from './grounding/som.js';
export {
  SpeculativeRaceGrounder,
  speculativeGroundRace,
  type SpeculativeGroundRaceOptions,
  type SpeculativeGroundRaceOutcome,
  type SpeculativeRaceBranch,
} from './grounding/speculative-race.js';

// 6. Parallel Local Auto-Discovery & Cloud Catalog Hydration
export {
  DEFAULT_LOCAL_PROBE_TARGETS,
  ProviderDiscoveryService,
  discoverAllProviders,
  inspectCloudProviderEnv,
  type CloudProviderEnvStatus,
  type DiscoverAllProvidersOptions,
  type DiscoverAllProvidersReport,
  type DiscoveryOptions,
  type DiscoveryReport,
  type LocalProbeTarget,
  type RecommendedPresetSummary,
  type RecommendedRoleTag,
  type RoutingChainEntry,
} from './discovery.js';

// 7. 3-Role Composable UnifiedProviderRouter, Circuit Breaker & Cost/Speed Advisor
export {
  ProviderCircuitBreaker,
  UnifiedProviderRouter,
  createModelAdapter,
  createRealtimeVoiceAdapter,
  type CircuitBreakerOptions,
  type CircuitRecord,
  type CircuitState,
  type FailoverEvent,
  type UnifiedProviderRouterOptions,
} from './router.js';
export {
  ProviderSpeedCostAdvisor,
  type AdvisorCandidateInput,
  type AdvisorRole,
  type ProviderErrorSample,
  type ProviderRuntimeStats,
  type ProviderSpeedCostAdvisorOptions,
  type ProviderTurnSample,
  type RankedProviderRecommendation,
  type RecommendRoleOptions,
  type SkydiveSavingsInput,
  type SkydiveSavingsReport,
  type SkydiveTierComparison,
} from './advisor.js';

// 8. Isomorphic Binary/WAV/SSE & Safety Helpers (useful for core daemon & web sandbox)
export {
  AsyncEventQueue,
  AsyncSemaphore,
  base64ToBytes,
  base64ToPcm16,
  bytesToBase64,
  decodeWavToPcm16,
  encodeWavFromPcm16,
  formatRetryAfterTag,
  parseRetryAfterMs,
  pcm16ToBase64,
  redactSecrets,
} from './utils/isomorphic.js';
