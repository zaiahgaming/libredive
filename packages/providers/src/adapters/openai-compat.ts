import type {
  ChatMessage,
  ContentPart,
  DiscoveredModel,
  ModelAdapter,
  ProviderConfig,
  StreamChunk,
  StreamTurnParams,
} from '@libredive/shared';
import {
  getProviderCatalogEntry,
  inferModelCapabilities,
  validateProviderRuntimeConfig,
} from '../catalog.js';
import {
  foldDistantScreenshots,
  parseJsonActionFallback,
  translateToolCallToComputerActions,
} from '../translator.js';
import {
  createTimeoutSignal,
  formatRetryAfterTag,
  joinUrl,
  normalizeBaseUrl,
  readNdjsonLines,
  readSseEvents,
  redactSecrets,
  resolveApiKey,
} from '../utils/isomorphic.js';

export interface OpenAICompatExtraOptions {
  /** Extra body fields merged into `/chat/completions` (e.g., `cache_prompt: true` or OpenRouter `models: [...]`). */
  extraBody?: Record<string, unknown>;
  /** Force JSON-action parsing fallback even if tools were supplied. */
  enableJsonActionFallback?: boolean;
}

interface RawOpenAIModel {
  id: string;
  name?: string;
  owned_by?: string;
  context_length?: number;
  max_context_length?: number;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
  };
  pricing?: {
    prompt?: string | number;
    completion?: string | number;
  };
  supported_parameters?: string[];
  quantization?: string;
}

interface OpenAIStreamDelta {
  type?: string;
  index?: number;
  delta?: {
    message?: {
      content?: { text?: string };
      tool_calls?: {
        id?: string;
        function?: { name?: string; arguments?: string };
      };
    };
  };
  message?: {
    content?: string | Array<{ type?: string; text?: string }>;
    tool_calls?: Array<{
      id?: string;
      function?: { name?: string; arguments?: string | Record<string, unknown> };
    }>;
  };
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      audio?: { data?: string; transcript?: string };
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  error?: { message?: string; code?: string | number };
}

/**
 * Single unified OpenAI-compatible wire adapter handling 18+ providers via declarative
 * `ProviderConfig` (OpenRouter with `/models` + `:free` hydration, Groq with exact IDs,
 * Hugging Face Router, Together, Fireworks, DeepSeek, Mistral, Cerebras, SambaNova,
 * NVIDIA NIM, Liquid AI Hosted, LM Studio, vLLM, SGLang, LocalAI, Jan, Cohere, Custom URL).
 */
export class OpenAICompatAdapter implements ModelAdapter {
  readonly config: ProviderConfig;
  protected readonly extraOptions: OpenAICompatExtraOptions;

  constructor(config: ProviderConfig, extraOptions: OpenAICompatExtraOptions = {}) {
    this.config = config;
    this.extraOptions = extraOptions;
  }

  protected getBaseUrl(): string {
    const entry = getProviderCatalogEntry(this.config.kind);
    return normalizeBaseUrl(
      this.config.baseUrl ?? entry.defaultBaseUrl ?? 'http://127.0.0.1:8000/v1',
    );
  }

  protected buildHeaders(): Record<string, string> {
    const entry = getProviderCatalogEntry(this.config.kind);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(entry.defaultHeaders ?? {}),
      ...(this.config.extraHeaders ?? {}),
    };

    const apiKey = resolveApiKey(this.config);
    const hasExplicitAuth = Boolean(headers.Authorization || headers.authorization);
    if (apiKey) {
      if (entry.authScheme === 'api-key') {
        if (!headers['api-key']) headers['api-key'] = apiKey;
      } else if (entry.authScheme === 'x-api-key') {
        if (!headers['x-api-key']) headers['x-api-key'] = apiKey;
      } else if (entry.authScheme === 'x-goog-api-key') {
        if (!headers['x-goog-api-key']) headers['x-goog-api-key'] = apiKey;
      } else if (!hasExplicitAuth) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
    } else if (this.config.kind === 'ollama' && !hasExplicitAuth) {
      headers.Authorization = 'Bearer ollama';
    }

    return headers;
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const baseUrl = this.getBaseUrl();
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 12_000,
      signal,
    );

    try {
      // LM Studio native v0 endpoint exposes richer loaded/VLM metadata
      if (this.config.kind === 'lm-studio') {
        const root = baseUrl.replace(/\/v1\/?$/, '');
        const v0Res = await fetch(joinUrl(root, '/api/v0/models'), {
          headers: this.buildHeaders(),
          signal: timeoutSignal,
        }).catch(() => null);
        if (v0Res?.ok) {
          const v0Json = (await v0Res.json()) as {
            data?: Array<{
              id: string;
              type?: string;
              max_context_length?: number;
              quantization?: string;
              state?: string;
            }>;
          };
          if (Array.isArray(v0Json.data)) {
            return v0Json.data.map((m) => ({
              id: m.id,
              displayName: m.id,
              providerId: this.config.id,
              providerKind: this.config.kind,
              capabilities: inferModelCapabilities(this.config.kind, m.id, {
                hasVisionProjector: m.type === 'vlm',
                contextLength: m.max_context_length,
              }),
              quantization: m.quantization,
              tags: m.state === 'loaded' ? ['loaded', 'local', 'free'] : ['local', 'free'],
            }));
          }
        }
      }

      const res = await fetch(joinUrl(baseUrl, '/models'), {
        headers: this.buildHeaders(),
        signal: timeoutSignal,
      });
      if (!res.ok) {
        return getProviderCatalogEntry(this.config.kind).defaultModels;
      }

      const payload = (await res.json()) as { data?: RawOpenAIModel[]; models?: RawOpenAIModel[] };
      const list = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.models)
          ? payload.models
          : [];

      return list.map((raw) => this.mapRawModel(raw));
    } catch {
      return getProviderCatalogEntry(this.config.kind).defaultModels;
    } finally {
      cleanup();
    }
  }

  protected mapRawModel(raw: RawOpenAIModel): DiscoveredModel {
    const promptPrice = parsePricePerToken(raw.pricing?.prompt);
    const completionPrice = parsePricePerToken(raw.pricing?.completion);
    const isFreePrice =
      (promptPrice !== undefined && completionPrice !== undefined && promptPrice === 0 && completionPrice === 0) ||
      raw.id.endsWith(':free') ||
      raw.id === 'openrouter/free';

    const capabilities = inferModelCapabilities(this.config.kind, raw.id, {
      inputModalities: raw.architecture?.input_modalities,
      outputModalities: raw.architecture?.output_modalities,
      supportedParameters: raw.supported_parameters,
      contextLength: raw.context_length ?? raw.max_context_length,
      isFreePrice,
    });

    const tags: string[] = [];
    if (capabilities.isFree) tags.push('free');
    if (capabilities.isLocal) tags.push('local');
    if (capabilities.supportsVision) tags.push('vision');
    if (capabilities.supportsToolCalling) tags.push('tools');
    if (capabilities.supportsAudioIn && capabilities.supportsAudioOut) tags.push('omni');

    const pricing =
      promptPrice !== undefined && completionPrice !== undefined
        ? {
            inputPerMillionUsd: Number((promptPrice * 1_000_000).toFixed(4)),
            outputPerMillionUsd: Number((completionPrice * 1_000_000).toFixed(4)),
          }
        : undefined;

    return {
      id: raw.id,
      displayName: raw.name ?? raw.id,
      providerId: this.config.id,
      providerKind: this.config.kind,
      capabilities,
      pricing,
      quantization: raw.quantization,
      tags,
    };
  }

  async healthCheck(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(
      Math.min(this.config.timeoutMs ?? 5_000, 5_000),
      signal,
    );
    try {
      const res = await fetch(joinUrl(this.getBaseUrl(), '/models'), {
        headers: this.buildHeaders(),
        signal: timeoutSignal,
      });
      if (!res.ok) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: `HTTP ${res.status} ${res.statusText}`,
        };
      }
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: redactSecrets(err instanceof Error ? err.message : String(err), [
          this.config.apiKey,
          resolveApiKey(this.config),
        ]),
      };
    } finally {
      cleanup();
    }
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const validation = validateProviderRuntimeConfig(this.config, resolveApiKey(this.config));
    if (!validation.ok) {
      yield {
        type: 'error',
        error: {
          code: validation.code,
          message: validation.message,
          retryable: false,
          statusCode: validation.statusCode,
        },
      };
      return;
    }

    const caps = inferModelCapabilities(this.config.kind, params.model);
    const preparedMessages =
      caps.maxContextTokens <= 32_768
        ? foldDistantScreenshots(params.messages, 2)
        : params.messages;

    const maxImages = this.config.kind === 'groq' ? 3 : caps.maxImagesPerTurn;
    const wireMessages = this.serializeMessages(preparedMessages, caps.supportsVision, maxImages);

    const endpoint =
      this.config.kind === 'cohere'
        ? joinUrl(this.getBaseUrl(), '/chat')
        : joinUrl(this.getBaseUrl(), '/chat/completions');

    const supportsStreamUsage =
      this.config.kind !== 'cohere' && this.config.kind !== 'mistral';

    const body: Record<string, unknown> = {
      model: params.model,
      messages: wireMessages,
      stream: true,
      ...(supportsStreamUsage ? { stream_options: { include_usage: true } } : {}),
      ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
      ...(params.maxTokens !== undefined ? { max_tokens: params.maxTokens } : {}),
      ...(this.extraOptions.extraBody ?? {}),
    };

    if (params.tools && params.tools.length > 0 && caps.supportsToolCalling) {
      body.tools = params.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
          ...(t.strict !== undefined ? { strict: t.strict } : {}),
        },
      }));
      body.tool_choice = 'auto';
    }

    if (params.reasoningEffort && params.reasoningEffort !== 'none' && caps.supportsThinking) {
      body.reasoning_effort = params.reasoningEffort;
    }

    if (params.responseModalities && params.responseModalities.includes('audio')) {
      body.modalities = params.responseModalities;
    }

    const { signal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 60_000,
      params.signal,
    );

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const retryTag = formatRetryAfterTag(res.headers.get('retry-after'));
        const safeErrBody = redactSecrets(errBody || res.statusText, [
          this.config.apiKey,
          resolveApiKey(this.config),
        ]);
        const message = `HTTP ${res.status}${retryTag}: ${safeErrBody}`;
        yield {
          type: 'error',
          error: {
            code: res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`,
            message,
            retryable: res.status === 429 || res.status >= 500,
            statusCode: res.status,
          },
        };
        return;
      }

      const contentType = res.headers.get('content-type') ?? '';
      let accumulatedText = '';
      let emittedToolCalls = 0;

      if (contentType.includes('ndjson')) {
        // Streaming NDJSON (Ollama native `/api/chat` or NDJSON-framed OpenAI-compat gateways)
        for await (const line of readNdjsonLines(res.body, signal)) {
          let parsed: OpenAIStreamDelta;
          try {
            parsed = JSON.parse(line) as OpenAIStreamDelta;
          } catch {
            continue;
          }

          if (parsed.error) {
            yield {
              type: 'error',
              error: {
                code: String(parsed.error.code ?? 'STREAM_ERROR'),
                message: redactSecrets(parsed.error.message ?? 'Provider stream error', [
                  this.config.apiKey,
                  resolveApiKey(this.config),
                ]),
                retryable: true,
              },
            };
            return;
          }

          const deltaContent =
            parsed.choices?.[0]?.delta?.content ??
            (typeof parsed.message?.content === 'string' ? parsed.message.content : undefined);
          if (deltaContent) {
            accumulatedText += deltaContent;
            yield { type: 'text_delta', text: deltaContent };
          }

          const ndjCalls = parsed.message?.tool_calls;
          if (ndjCalls) {
            for (const tc of ndjCalls) {
              const name = tc.function?.name ?? 'unknown';
              const rawArgs = tc.function?.arguments;
              const parsedArgs =
                rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
                  ? rawArgs
                  : safeJsonParseObject(typeof rawArgs === 'string' ? rawArgs : '{}');
              const id = tc.id ?? `ndj_call_${++emittedToolCalls}`;
              emittedToolCalls++;
              yield { type: 'tool_call', toolCall: { id, name, arguments: parsedArgs } };
              for (const action of translateToolCallToComputerActions(
                name,
                parsedArgs,
                params.screenContext,
                caps.coordinateSpace,
              )) {
                yield { type: 'computer_action', action };
              }
            }
          }

          if (parsed.usage) {
            yield {
              type: 'usage',
              usage: {
                inputTokens: parsed.usage.prompt_tokens ?? 0,
                outputTokens: parsed.usage.completion_tokens ?? 0,
                cachedInputTokens: parsed.usage.prompt_tokens_details?.cached_tokens,
              },
            };
          }
        }
      } else if (!contentType.includes('text/event-stream')) {
        // Non-streaming JSON fallback response (supports OpenAI choices[] and Cohere v2 message.content[])
        const data = (await res.json()) as OpenAIStreamDelta;
        const msg = data.choices?.[0]?.message;
        if (msg?.content) {
          accumulatedText += msg.content;
          yield { type: 'text_delta', text: msg.content };
        } else if (typeof data.message?.content === 'string' && data.message.content.length > 0) {
          accumulatedText += data.message.content;
          yield { type: 'text_delta', text: data.message.content };
        } else if (Array.isArray(data.message?.content)) {
          const cohereText = data.message.content
            .map((part) => part.text ?? '')
            .join('');
          if (cohereText) {
            accumulatedText += cohereText;
            yield { type: 'text_delta', text: cohereText };
          }
        }

        const toolCalls = msg?.tool_calls ?? data.message?.tool_calls;
        if (toolCalls) {
          for (const tc of toolCalls) {
            const name = tc.function?.name ?? 'unknown';
            const rawArgs = tc.function?.arguments;
            const parsedArgs =
              rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
                ? rawArgs
                : safeJsonParseObject(typeof rawArgs === 'string' ? rawArgs : '{}');
            const id = tc.id ?? `call_${++emittedToolCalls}`;
            emittedToolCalls++;
            yield { type: 'tool_call', toolCall: { id, name, arguments: parsedArgs } };
            for (const action of translateToolCallToComputerActions(
              name,
              parsedArgs,
              params.screenContext,
              caps.coordinateSpace,
            )) {
              yield { type: 'computer_action', action };
            }
          }
        }
        if (data.usage) {
          yield {
            type: 'usage',
            usage: {
              inputTokens: data.usage.prompt_tokens ?? 0,
              outputTokens: data.usage.completion_tokens ?? 0,
              cachedInputTokens: data.usage.prompt_tokens_details?.cached_tokens,
            },
          };
        }
      } else {
        // Incremental SSE tool-call accumulator
        const toolCallBuilders = new Map<
          number,
          { id: string; name: string; rawArgs: string }
        >();

        for await (const ev of readSseEvents(res.body, signal)) {
          const rawData = ev.data.trim();
          if (!rawData || rawData === '[DONE]') continue;

          let parsed: OpenAIStreamDelta;
          try {
            parsed = JSON.parse(rawData) as OpenAIStreamDelta;
          } catch {
            continue;
          }

          if (parsed.error) {
            yield {
              type: 'error',
              error: {
                code: String(parsed.error.code ?? 'STREAM_ERROR'),
                message: redactSecrets(parsed.error.message ?? 'Provider stream error', [
                  this.config.apiKey,
                  resolveApiKey(this.config),
                ]),
                retryable: true,
              },
            };
            return;
          }

          if (parsed.usage) {
            yield {
              type: 'usage',
              usage: {
                inputTokens: parsed.usage.prompt_tokens ?? 0,
                outputTokens: parsed.usage.completion_tokens ?? 0,
                cachedInputTokens: parsed.usage.prompt_tokens_details?.cached_tokens,
              },
            };
          }

          // Cohere v2 SSE `content-delta` shape
          if (parsed.type === 'content-delta' && parsed.delta?.message?.content?.text) {
            const cText = parsed.delta.message.content.text;
            accumulatedText += cText;
            yield { type: 'text_delta', text: cText };
            continue;
          }

          // Cohere v2 SSE `tool-call-start` & `tool-call-delta` split JSON tool-call deltas
          if (
            (parsed.type === 'tool-call-start' || parsed.type === 'tool-call-delta') &&
            parsed.delta?.message?.tool_calls
          ) {
            const idx = parsed.index ?? 0;
            const ctc = parsed.delta.message.tool_calls;
            const existing = toolCallBuilders.get(idx) ?? {
              id: ctc.id ?? `cohere_call_${idx + 1}`,
              name: '',
              rawArgs: '',
            };
            if (ctc.id) existing.id = ctc.id;
            if (ctc.function?.name) existing.name += ctc.function.name;
            if (ctc.function?.arguments) existing.rawArgs += ctc.function.arguments;
            toolCallBuilders.set(idx, existing);
            continue;
          }

          const choice = parsed.choices?.[0];
          const delta = choice?.delta;
          if (!delta) continue;

          if (delta.reasoning_content) {
            yield { type: 'thinking_delta', text: delta.reasoning_content };
          }

          if (delta.content) {
            accumulatedText += delta.content;
            yield { type: 'text_delta', text: delta.content };
          }

          if (delta.audio?.data) {
            yield { type: 'audio_delta', audioPcmBase64: delta.audio.data };
          }
          if (delta.audio?.transcript) {
            accumulatedText += delta.audio.transcript;
            yield { type: 'text_delta', text: delta.audio.transcript };
          }

          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              const existing = toolCallBuilders.get(idx) ?? {
                id: tc.id ?? `call_${idx + 1}`,
                name: '',
                rawArgs: '',
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.name += tc.function.name;
              if (tc.function?.arguments) existing.rawArgs += tc.function.arguments;
              toolCallBuilders.set(idx, existing);
            }
          }
        }

        // Flush assembled tool calls
        for (const [, tc] of [...toolCallBuilders.entries()].sort((a, b) => a[0] - b[0])) {
          if (!tc.name) continue;
          emittedToolCalls++;
          const parsedArgs = safeJsonParseObject(tc.rawArgs);
          yield {
            type: 'tool_call',
            toolCall: { id: tc.id, name: tc.name, arguments: parsedArgs },
          };
          for (const action of translateToolCallToComputerActions(
            tc.name,
            parsedArgs,
            params.screenContext,
            caps.coordinateSpace,
          )) {
            yield { type: 'computer_action', action };
          }
        }
      }

      // JSON-action fallback for non-tool-calling / small GGUF / text-only models
      if (
        emittedToolCalls === 0 &&
        accumulatedText.length > 0 &&
        (this.extraOptions.enableJsonActionFallback !== false || !caps.supportsToolCalling)
      ) {
        const fallbackActions = parseJsonActionFallback(
          accumulatedText,
          params.screenContext,
          caps.coordinateSpace,
        );
        for (const action of fallbackActions) {
          yield { type: 'computer_action', action };
        }
      }

      yield { type: 'done' };
    } catch (err) {
      if (params.signal?.aborted) return;
      yield {
        type: 'error',
        error: {
          code: 'NETWORK_ERROR',
          message: redactSecrets(err instanceof Error ? err.message : String(err), [
            this.config.apiKey,
            resolveApiKey(this.config),
          ]),
          retryable: true,
        },
      };
    } finally {
      cleanup();
    }
  }

  protected serializeMessages(
    messages: readonly ChatMessage[],
    supportsVision: boolean,
    maxImages: number,
  ): Array<Record<string, unknown>> {
    let remainingImages = maxImages;
    const out: Array<Record<string, unknown>> = [];

    for (const msg of messages) {
      if (msg.role === 'tool') {
        for (const part of msg.content) {
          if (part.type === 'tool_result') {
            const textContent =
              typeof part.content === 'string'
                ? part.content
                : part.content
                    .filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text')
                    .map((p) => p.text)
                    .join('\n');
            out.push({
              role: 'tool',
              tool_call_id: part.toolCallId,
              content: textContent,
            });
          }
        }
        continue;
      }

      if (msg.role === 'assistant') {
        const textParts = msg.content
          .filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text')
          .map((p) => p.text)
          .join('');
        const toolCalls = msg.content
          .filter((p): p is Extract<ContentPart, { type: 'tool_call' }> => p.type === 'tool_call')
          .map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          }));
        const entry: Record<string, unknown> = {
          role: 'assistant',
          content: textParts || null,
        };
        if (toolCalls.length > 0) entry.tool_calls = toolCalls;
        out.push(entry);
        continue;
      }

      // System or User message
      const contentArray: Array<Record<string, unknown>> = [];
      let hasNonText = false;

      for (const part of msg.content) {
        if (part.type === 'text') {
          contentArray.push({ type: 'text', text: part.text });
        } else if (part.type === 'image') {
          if (supportsVision && remainingImages > 0) {
            remainingImages--;
            hasNonText = true;
            contentArray.push({
              type: 'image_url',
              image_url: {
                url: `data:${part.mimeType};base64,${part.base64}`,
                detail: 'high',
              },
            });
          } else {
            contentArray.push({
              type: 'text',
              text: `[Screen image ${part.width}x${part.height} omitted — use Accessibility Tree elements]`,
            });
          }
        } else if (part.type === 'audio') {
          hasNonText = true;
          contentArray.push({
            type: 'input_audio',
            input_audio: {
              data: part.base64,
              format: part.format === 'pcm16' ? 'wav' : part.format,
            },
          });
        }
      }

      if (!hasNonText && contentArray.length === 1 && contentArray[0]?.type === 'text') {
        out.push({ role: msg.role, content: contentArray[0].text });
      } else {
        out.push({ role: msg.role, content: contentArray });
      }
    }

    return out;
  }
}

function safeJsonParseObject(raw: string): Record<string, unknown> {
  if (!raw || raw.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { raw };
  }
}

function parsePricePerToken(val: string | number | undefined): number | undefined {
  if (val === undefined) return undefined;
  const num = typeof val === 'number' ? val : Number.parseFloat(val);
  return Number.isFinite(num) ? num : undefined;
}
