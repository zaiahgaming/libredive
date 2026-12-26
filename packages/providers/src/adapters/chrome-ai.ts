import {
  type DiscoveredModel,
  type ModelAdapter,
  type ProviderConfig,
  type StreamChunk,
  type StreamTurnParams,
  type ToolDefinition,
} from '@libredive/shared';
import { createDefaultProviderConfig, getProviderCatalogEntry } from '../catalog.js';

// ============================================================================
// Chrome Built-in AI — Prompt API (`LanguageModel`) Ambient Types
// Zero `node:*` imports: 100% browser, Vite, and Chrome Extension safe.
// Spec: https://developer.chrome.com/docs/ai/prompt-api
// ============================================================================

export type ChromeLanguageModelAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable';

export interface ChromeLanguageModelExpectedIO {
  type: 'text' | 'image' | 'audio';
  languages?: string[];
}

export interface ChromeLanguageModelPromptContentPart {
  type: 'text' | 'image' | 'audio';
  value: string | Blob | ArrayBuffer | ArrayBufferView | unknown;
}

export interface ChromeLanguageModelPromptMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChromeLanguageModelPromptContentPart[];
}

export interface ChromeLanguageModelDownloadMonitor {
  addEventListener(
    type: 'downloadprogress',
    listener: (event: { loaded?: number; total?: number }) => void,
  ): void;
}

export interface ChromeLanguageModelCreateOptions {
  expectedInputs?: ChromeLanguageModelExpectedIO[];
  expectedOutputs?: ChromeLanguageModelExpectedIO[];
  initialPrompts?: ChromeLanguageModelPromptMessage[];
  samplingMode?: 'most-predictable' | 'balanced' | 'most-creative';
  temperature?: number;
  topK?: number;
  signal?: AbortSignal;
  monitor?: (monitor: ChromeLanguageModelDownloadMonitor) => void;
}

export interface ChromeLanguageModelPromptOptions {
  responseConstraint?: Record<string, unknown> | RegExp;
  omitResponseConstraintInput?: boolean;
  signal?: AbortSignal;
}

export interface ChromeLanguageModelSession {
  prompt(
    input: string | ChromeLanguageModelPromptMessage[],
    options?: ChromeLanguageModelPromptOptions,
  ): Promise<string>;
  promptStreaming?(
    input: string | ChromeLanguageModelPromptMessage[],
    options?: ChromeLanguageModelPromptOptions,
  ): ReadableStream<string> | AsyncIterable<string>;
  destroy(): void;
  contextUsage?: number;
  contextWindow?: number;
}

export interface ChromeLanguageModelStatic {
  availability(options?: {
    expectedInputs?: ChromeLanguageModelExpectedIO[];
    expectedOutputs?: ChromeLanguageModelExpectedIO[];
    samplingMode?: 'most-predictable' | 'balanced' | 'most-creative';
  }): Promise<ChromeLanguageModelAvailability | string>;
  create(options?: ChromeLanguageModelCreateOptions): Promise<ChromeLanguageModelSession>;
}

export interface ChromeAiProbeResult {
  apiPresent: boolean;
  status: ChromeLanguageModelAvailability;
  supportsImage: boolean;
  supportsAudio: boolean;
  reason?: string;
}

export interface ChromeBuiltInAiOptions {
  /** Override globalThis.LanguageModel for unit tests or polyfills. */
  languageModel?: ChromeLanguageModelStatic | null;
  /** Optional download progress callback (0..1) during one-time Gemini Nano model download. */
  onDownloadProgress?: (fraction: number) => void;
  /** Preferred BCP-47 languages (default: `['en']`). */
  languages?: string[];
  /** Optional JSON Schema or RegExp passed as `responseConstraint` when no tools schema applies. */
  responseConstraint?: Record<string, unknown> | RegExp;
}

export function getChromeLanguageModelGlobal(): ChromeLanguageModelStatic | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = (globalThis as unknown as { LanguageModel?: unknown }).LanguageModel;
  if (
    candidate &&
    typeof candidate === 'object' &&
    typeof (candidate as { availability?: unknown }).availability === 'function' &&
    typeof (candidate as { create?: unknown }).create === 'function'
  ) {
    return candidate as ChromeLanguageModelStatic;
  }
  return null;
}

function normalizeAvailability(raw: string): ChromeLanguageModelAvailability {
  switch (raw) {
    case 'available':
    case 'readily':
      return 'available';
    case 'downloadable':
    case 'after-download':
      return 'downloadable';
    case 'downloading':
      return 'downloading';
    default:
      return 'unavailable';
  }
}

/**
 * Safely probes Chrome Built-in AI (Gemini Nano) via `LanguageModel.availability()`.
 * Checks text first, then optional multimodal image and audio support.
 */
export async function probeChromeAiAvailability(opts?: {
  languageModel?: ChromeLanguageModelStatic | null;
  languages?: string[];
}): Promise<ChromeAiProbeResult> {
  const lm = opts?.languageModel !== undefined ? opts.languageModel : getChromeLanguageModelGlobal();
  if (!lm) {
    return {
      apiPresent: false,
      status: 'unavailable',
      supportsImage: false,
      supportsAudio: false,
      reason:
        'Chrome Built-in AI (Prompt API `LanguageModel`) is not exposed in this runtime. Use desktop Chrome 148+ or Chrome Extensions (check chrome://on-device-internals).',
    };
  }

  const languages = opts?.languages?.length ? opts.languages : ['en'];
  const expectedOutputs: ChromeLanguageModelExpectedIO[] = [{ type: 'text', languages }];

  try {
    const rawText = await lm.availability({
      expectedInputs: [{ type: 'text', languages }],
      expectedOutputs,
    });
    const status = normalizeAvailability(String(rawText));
    if (status === 'unavailable') {
      return {
        apiPresent: true,
        status: 'unavailable',
        supportsImage: false,
        supportsAudio: false,
        reason:
          'Gemini Nano on-device model is unavailable on this device (check disk space, GPU/OS support, and chrome://on-device-internals).',
      };
    }

    let supportsImage = false;
    let supportsAudio = false;
    try {
      const rawImg = await lm.availability({
        expectedInputs: [{ type: 'text', languages }, { type: 'image' }],
        expectedOutputs,
      });
      supportsImage = normalizeAvailability(String(rawImg)) !== 'unavailable';
    } catch {
      supportsImage = false;
    }

    try {
      const rawAudio = await lm.availability({
        expectedInputs: [{ type: 'text', languages }, { type: 'audio' }],
        expectedOutputs,
      });
      supportsAudio = normalizeAvailability(String(rawAudio)) !== 'unavailable';
    } catch {
      supportsAudio = false;
    }

    const reason =
      status === 'downloadable'
        ? 'Gemini Nano is ready to download locally (100% free, one-time download triggered by your click).'
        : status === 'downloading'
          ? 'Gemini Nano is currently downloading on-device…'
          : undefined;

    return { apiPresent: true, status, supportsImage, supportsAudio, reason };
  } catch (err) {
    return {
      apiPresent: true,
      status: 'unavailable',
      supportsImage: false,
      supportsAudio: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

function base64ToBlob(base64: string, mimeType: string): Blob | null {
  try {
    const cleaned = base64.replace(/^data:[^;]+;base64,/, '').trim();
    if (!cleaned || typeof atob !== 'function') return null;
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  } catch {
    return null;
  }
}

function audioFormatToMime(format: 'wav' | 'pcm16' | 'mp3' | 'flac'): string {
  switch (format) {
    case 'mp3':
      return 'audio/mpeg';
    case 'flac':
      return 'audio/flac';
    case 'pcm16':
      return 'audio/pcm';
    default:
      return 'audio/wav';
  }
}

function buildToolCallResponseConstraint(tools: ToolDefinition[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      text: { type: 'string' },
      toolCall: {
        type: ['object', 'null'],
        properties: {
          name: { type: 'string', enum: tools.map((t) => t.name) },
          argumentsJson: { type: 'string' },
        },
        required: ['name', 'argumentsJson'],
        additionalProperties: false,
      },
    },
    required: ['text'],
    additionalProperties: false,
  };
}

function formatMessagesForPromptApi(
  params: StreamTurnParams,
  enableImage: boolean,
  enableAudio: boolean,
): {
  initialPrompts: ChromeLanguageModelPromptMessage[];
  userInput: string | ChromeLanguageModelPromptMessage[];
} {
  const initialPrompts: ChromeLanguageModelPromptMessage[] = [];
  const msgs = params.messages ?? [];

  // Pull system messages first so Gemini Nano keeps instructions pinned at the top.
  for (const m of msgs) {
    if (m.role !== 'system') continue;
    const text = m.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
      .trim();
    if (text) {
      initialPrompts.push({ role: 'system', content: text });
    }
  }

  if (params.tools && params.tools.length > 0) {
    const toolSummary = params.tools
      .map((t) => `- ${t.name}: ${t.description} (parameters: ${JSON.stringify(t.parameters)})`)
      .join('\n');
    initialPrompts.push({
      role: 'system',
      content: `Respond strictly matching the JSON schema. Set "text" to a concise reply. If calling a tool, set "toolCall" with name and argumentsJson:\n${toolSummary}`,
    });
  }

  const nonSystem = msgs.filter((m) => m.role !== 'system');
  const lastMsg = nonSystem.length > 0 ? nonSystem[nonSystem.length - 1] : null;
  const history = nonSystem.length > 1 ? nonSystem.slice(0, -1) : [];

  for (const m of history) {
    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user';
    const textParts = m.content
      .map((p) => {
        if (p.type === 'text') return p.text;
        if (p.type === 'tool_result') {
          return typeof p.content === 'string'
            ? p.content
            : p.content
                .filter((cp): cp is { type: 'text'; text: string } => cp.type === 'text')
                .map((cp) => cp.text)
                .join('\n');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .trim();
    if (textParts) {
      initialPrompts.push({ role, content: textParts });
    }
  }

  if (!lastMsg) {
    return { initialPrompts, userInput: '' };
  }

  const contentParts: ChromeLanguageModelPromptContentPart[] = [];
  let hasBinaryPart = false;
  for (const part of lastMsg.content) {
    if (part.type === 'text') {
      if (part.text.trim()) {
        contentParts.push({ type: 'text', value: part.text });
      }
    } else if (part.type === 'image' && enableImage) {
      const blob = base64ToBlob(part.base64, part.mimeType || 'image/png');
      if (blob) {
        contentParts.push({ type: 'image', value: blob });
        hasBinaryPart = true;
      }
    } else if (part.type === 'audio' && enableAudio) {
      const blob = base64ToBlob(part.base64, audioFormatToMime(part.format));
      if (blob) {
        contentParts.push({ type: 'audio', value: blob });
        hasBinaryPart = true;
      }
    }
  }

  if (!hasBinaryPart) {
    const plain = contentParts
      .filter((p) => p.type === 'text')
      .map((p) => String(p.value))
      .join('\n');
    return { initialPrompts, userInput: plain };
  }

  return {
    initialPrompts,
    userInput: [{ role: 'user', content: contentParts }],
  };
}

async function* iteratePromptStream(
  stream: ReadableStream<string> | AsyncIterable<string>,
): AsyncIterable<string> {
  if (typeof (stream as ReadableStream<string>).getReader === 'function') {
    const reader = (stream as ReadableStream<string>).getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (typeof value === 'string') yield value;
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }
  for await (const chunk of stream as AsyncIterable<string>) {
    if (typeof chunk === 'string') yield chunk;
  }
}

/**
 * Chrome Built-in AI Adapter (`chrome-ai` — Gemini Nano):
 * Runs 100% locally inside Chrome via the Prompt API (`LanguageModel`).
 * - $0 / zero API key / works offline
 * - Supports text, image, and audio inputs when device hardware qualifies
 * - Supports structured JSON-schema output (`responseConstraint`)
 * - Always frees GPU/RAM with `session.destroy()` in `finally`
 */
export class ChromeBuiltInAiAdapter implements ModelAdapter {
  readonly config: ProviderConfig;
  private readonly lmOverride?: ChromeLanguageModelStatic | null;
  private readonly onDownloadProgress?: (fraction: number) => void;
  private readonly languages: string[];
  private readonly responseConstraint?: Record<string, unknown> | RegExp;

  constructor(config?: Partial<ProviderConfig>, opts?: ChromeBuiltInAiOptions) {
    this.config = createDefaultProviderConfig('chrome-ai', config);
    this.lmOverride = opts?.languageModel;
    this.onDownloadProgress = opts?.onDownloadProgress;
    this.languages = opts?.languages?.length ? opts.languages : ['en'];
    this.responseConstraint = opts?.responseConstraint;
  }

  static async probe(opts?: {
    languageModel?: ChromeLanguageModelStatic | null;
    languages?: string[];
  }): Promise<ChromeAiProbeResult> {
    return probeChromeAiAvailability(opts);
  }

  static async isAvailable(): Promise<boolean> {
    const result = await probeChromeAiAvailability();
    return result.status === 'available';
  }

  private getLanguageModel(): ChromeLanguageModelStatic | null {
    return this.lmOverride !== undefined ? this.lmOverride : getChromeLanguageModelGlobal();
  }

  async listModels(): Promise<DiscoveredModel[]> {
    const probe = await probeChromeAiAvailability({
      languageModel: this.getLanguageModel(),
      languages: this.languages,
    });
    return getProviderCatalogEntry('chrome-ai').defaultModels.map((m) => ({
      ...m,
      providerId: this.config.id,
      capabilities: {
        ...m.capabilities,
        supportsVision: probe.apiPresent ? probe.supportsImage : m.capabilities.supportsVision,
        supportsAudioIn: probe.apiPresent ? probe.supportsAudio : m.capabilities.supportsAudioIn,
      },
    }));
  }

  async healthCheck(
    _signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    const probe = await probeChromeAiAvailability({
      languageModel: this.getLanguageModel(),
      languages: this.languages,
    });
    return {
      ok: probe.status === 'available',
      latencyMs: Date.now() - start,
      error: probe.status === 'available' ? undefined : probe.reason,
    };
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const lm = this.getLanguageModel();
    const probe = await probeChromeAiAvailability({
      languageModel: lm,
      languages: this.languages,
    });

    if (!lm || probe.status === 'unavailable') {
      yield {
        type: 'error',
        error: {
          code: 'CHROME_AI_UNAVAILABLE',
          message:
            probe.reason ??
            'Chrome Built-in AI (Gemini Nano / `LanguageModel`) is unavailable in this browser.',
          retryable: false,
        },
      };
      return;
    }

    const wantsImage = params.messages.some((m) => m.content.some((p) => p.type === 'image'));
    const wantsAudio = params.messages.some((m) => m.content.some((p) => p.type === 'audio'));
    const enableImage = wantsImage && probe.supportsImage;
    const enableAudio = wantsAudio && probe.supportsAudio;

    const expectedInputs: ChromeLanguageModelExpectedIO[] = [
      { type: 'text', languages: this.languages },
    ];
    if (enableImage) expectedInputs.push({ type: 'image' });
    if (enableAudio) expectedInputs.push({ type: 'audio' });
    const expectedOutputs: ChromeLanguageModelExpectedIO[] = [
      { type: 'text', languages: this.languages },
    ];

    const { initialPrompts, userInput } = formatMessagesForPromptApi(
      params,
      enableImage,
      enableAudio,
    );

    const hasTools = Boolean(params.tools && params.tools.length > 0);
    const responseConstraint = hasTools
      ? buildToolCallResponseConstraint(params.tools!)
      : this.responseConstraint;

    let session: ChromeLanguageModelSession | null = null;
    try {
      session = await lm.create({
        expectedInputs,
        expectedOutputs,
        initialPrompts: initialPrompts.length > 0 ? initialPrompts : undefined,
        monitor: this.onDownloadProgress
          ? (m) => {
              m.addEventListener('downloadprogress', (e) => {
                if (typeof e.loaded === 'number') {
                  this.onDownloadProgress?.(e.loaded);
                }
              });
            }
          : undefined,
      });

      const promptOpts: ChromeLanguageModelPromptOptions = {};
      if (responseConstraint) promptOpts.responseConstraint = responseConstraint;
      if (params.signal) promptOpts.signal = params.signal;

      let fullText = '';
      if (typeof session.promptStreaming === 'function') {
        const stream = session.promptStreaming(userInput, promptOpts);
        let prev = '';
        for await (const chunk of iteratePromptStream(stream)) {
          // Handle both standard delta chunks and legacy cumulative chunks safely.
          let delta = chunk;
          if (prev.length > 0 && chunk.startsWith(prev)) {
            delta = chunk.slice(prev.length);
            prev = chunk;
          } else {
            prev += chunk;
          }
          if (delta) {
            fullText += delta;
            if (!hasTools) {
              yield { type: 'text_delta', text: delta };
            }
          }
        }
      } else {
        const reply = await session.prompt(userInput, promptOpts);
        fullText = typeof reply === 'string' ? reply : String(reply ?? '');
        if (!hasTools && fullText) {
          yield { type: 'text_delta', text: fullText };
        }
      }

      if (hasTools) {
        try {
          const parsed = JSON.parse(fullText) as {
            text?: string;
            toolCall?: { name?: string; argumentsJson?: string } | null;
          };
          if (typeof parsed.text === 'string' && parsed.text.length > 0) {
            yield { type: 'text_delta', text: parsed.text };
          }
          if (parsed.toolCall?.name) {
            let parsedArgs: Record<string, unknown> = {};
            if (
              typeof parsed.toolCall.argumentsJson === 'string' &&
              parsed.toolCall.argumentsJson.trim()
            ) {
              parsedArgs = JSON.parse(parsed.toolCall.argumentsJson) as Record<string, unknown>;
            }
            yield {
              type: 'tool_call',
              toolCall: {
                id: `chrome-ai-${Date.now()}`,
                name: parsed.toolCall.name,
                arguments: parsedArgs,
              },
            };
          }
        } catch {
          if (fullText) {
            yield { type: 'text_delta', text: fullText };
          }
        }
      }

      yield { type: 'done' };
    } catch (err) {
      const domName =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name?: unknown }).name)
          : '';
      if (domName === 'AbortError') {
        yield { type: 'done' };
        return;
      }
      const message =
        domName === 'NotAllowedError'
          ? 'Gemini Nano download requires a direct user click (button press) to start. Click "Save & Use" or "Test" in Settings.'
          : err instanceof Error
            ? err.message
            : String(err);
      yield {
        type: 'error',
        error: {
          code:
            domName === 'NotAllowedError' ? 'CHROME_AI_USER_GESTURE_REQUIRED' : 'CHROME_AI_ERROR',
          message,
          retryable: domName === 'NotAllowedError',
        },
      };
    } finally {
      try {
        session?.destroy();
      } catch {
        // Ignore cleanup failures on destroyed sessions
      }
    }
  }
}
