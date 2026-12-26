import {
  AUDIO_SAMPLE_RATES,
  type ChatMessage,
  type ContentPart,
  type DiscoveredModel,
  type ModelAdapter,
  type ProviderConfig,
  type RealtimeConnectOptions,
  type RealtimeVoiceAdapter,
  type RealtimeVoiceEvent,
  type StreamChunk,
  type StreamTurnParams,
} from '@libredive/shared';
import {
  createDefaultProviderConfig,
  getProviderCatalogEntry,
  inferModelCapabilities,
  validateProviderRuntimeConfig,
} from '../catalog.js';
import {
  translateGeminiComputerUseAction,
  translateToolCallToComputerActions,
} from '../translator.js';
import {
  AsyncEventQueue,
  base64ToPcm16,
  bytesToBase64,
  createTimeoutSignal,
  createUniversalWebSocket,
  formatRetryAfterTag,
  joinUrl,
  normalizeBaseUrl,
  pcm16ToBase64,
  readSseEvents,
  redactSecrets,
  resolveApiKey,
  waitForWsOpen,
  type UniversalWebSocket,
} from '../utils/isomorphic.js';
import { Pcm16RingBuffer, resamplePcm16 } from '../voice/pcm.js';

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: {
    id?: string;
    name: string;
    args?: Record<string, unknown>;
  };
  inlineData?: {
    mimeType?: string;
    data?: string;
  };
}

interface GeminiCandidateResponse {
  candidates?: Array<{
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  error?: { code?: number; message?: string; status?: string };
}

/**
 * Google Gemini REST & Interactions Computer Use Adapter:
 * - Native `POST /v1beta/models/{model}:streamGenerateContent?alt=sse` with `x-goog-api-key`.
 * - Interactions Computer Use (`POST /v1beta/interactions` or `computer_use` tool) returning
 *   normalized `0..1000` coordinates mapped cleanly into logical screen pixels + `intent` + `safetyDecision`.
 */
export class GeminiAdapter implements ModelAdapter {
  readonly config: ProviderConfig;

  constructor(config?: Partial<ProviderConfig>) {
    this.config = createDefaultProviderConfig('gemini', config);
  }

  private getBaseUrl(): string {
    return normalizeBaseUrl(
      this.config.baseUrl ??
        getProviderCatalogEntry('gemini').defaultBaseUrl ??
        'https://generativelanguage.googleapis.com/v1beta',
    );
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(this.config.extraHeaders ?? {}),
    };
    const apiKey = resolveApiKey(this.config);
    if (apiKey) {
      headers['x-goog-api-key'] = apiKey;
    }
    return headers;
  }

  async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 10_000,
      signal,
    );
    try {
      const res = await fetch(joinUrl(this.getBaseUrl(), '/models'), {
        headers: this.buildHeaders(),
        signal: timeoutSignal,
      });
      if (!res.ok) return getProviderCatalogEntry('gemini').defaultModels;
      const json = (await res.json()) as {
        models?: Array<{
          name: string;
          displayName?: string;
          inputTokenLimit?: number;
          supportedGenerationMethods?: string[];
        }>;
      };
      if (!Array.isArray(json.models)) {
        return getProviderCatalogEntry('gemini').defaultModels;
      }
      const usable = json.models.filter((m) => {
        if (!Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.length === 0) {
          return true;
        }
        return (
          m.supportedGenerationMethods.includes('generateContent') ||
          m.supportedGenerationMethods.includes('streamGenerateContent')
        );
      });
      const list = usable.length > 0 ? usable : json.models;
      return list.map((m) => {
        const cleanId = m.name.replace(/^models\//, '');
        return {
          id: cleanId,
          displayName: m.displayName ?? cleanId,
          providerId: this.config.id,
          providerKind: 'gemini',
          capabilities: inferModelCapabilities('gemini', cleanId, {
            contextLength: m.inputTokenLimit,
          }),
          tags: ['free-tier', 'vision'],
        };
      });
    } catch {
      return getProviderCatalogEntry('gemini').defaultModels;
    } finally {
      cleanup();
    }
  }

  async healthCheck(
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    const apiKey = resolveApiKey(this.config);
    if (!apiKey) {
      return {
        ok: false,
        latencyMs: 0,
        error: 'Missing Gemini API key. Paste your AI Studio key and click Save & Test.',
      };
    }
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(6_000, signal);
    try {
      const res = await fetch(joinUrl(this.getBaseUrl(), '/models'), {
        headers: this.buildHeaders(),
        signal: timeoutSignal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const detail = extractGeminiErrorMessage(errText, res.statusText);
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: redactSecrets(`HTTP ${res.status}: ${detail}`, [this.config.apiKey, apiKey]),
        };
      }
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: redactSecrets(err instanceof Error ? err.message : String(err), [
          this.config.apiKey,
          apiKey,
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

    const { systemInstruction, contents } = this.serializeMessages(params.messages);
    const { signal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 60_000,
      params.signal,
    );

    try {
      if (params.enableNativeComputerUse) {
        // Attempt Interactions Computer Use, but if the endpoint/model returns 400/404
        // (schema or model mismatch on free/standard keys), fall back cleanly to standard
        // :streamGenerateContent?alt=sse on the SAME real Gemini model!
        let sawOutput = false;
        let retryWithStandard = false;
        let lastError: StreamChunk | null = null;
        for await (const chunk of this.runInteractionsComputerUse(
          params,
          systemInstruction,
          contents,
          signal,
        )) {
          if (
            chunk.type === 'error' &&
            !sawOutput &&
            (chunk.error?.statusCode === 400 || chunk.error?.statusCode === 404)
          ) {
            retryWithStandard = true;
            lastError = chunk;
            break;
          }
          if (chunk.type === 'text_delta' || chunk.type === 'tool_call' || chunk.type === 'computer_action') {
            sawOutput = true;
          }
          yield chunk;
        }
        if (!retryWithStandard) {
          return;
        }
        if (!params.model) {
          if (lastError) yield lastError;
          return;
        }
      }

      const body: Record<string, unknown> = {
        contents,
        generationConfig: {
          ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
          ...(params.maxTokens !== undefined ? { maxOutputTokens: params.maxTokens } : {}),
        },
      };

      if (systemInstruction) {
        body.systemInstruction = { parts: [{ text: systemInstruction }] };
      }

      if (params.tools && params.tools.length > 0) {
        body.tools = [
          {
            functionDeclarations: params.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: sanitizeGeminiSchema(t.parameters),
            })),
          },
        ];
      }

      const modelPath = `/models/${encodeURIComponent(params.model)}:streamGenerateContent?alt=sse`;
      const res = await fetch(joinUrl(this.getBaseUrl(), modelPath), {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const retryTag = formatRetryAfterTag(res.headers.get('retry-after'));
        const detail = extractGeminiErrorMessage(errText, res.statusText);
        const safeErr = redactSecrets(detail, [
          this.config.apiKey,
          resolveApiKey(this.config),
        ]);
        yield {
          type: 'error',
          error: {
            code: res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`,
            message: `Gemini HTTP ${res.status}${retryTag}: ${safeErr}`,
            retryable: res.status === 429 || res.status >= 500,
            statusCode: res.status,
          },
        };
        return;
      }

      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream')) {
        const json = (await res.json()) as GeminiCandidateResponse;
        yield* this.emitGeminiPayload(json, params);
      } else {
        for await (const ev of readSseEvents(res.body, signal)) {
          const data = ev.data.trim();
          if (!data || data === '[DONE]') continue;
          let parsed: GeminiCandidateResponse;
          try {
            parsed = JSON.parse(data) as GeminiCandidateResponse;
          } catch {
            continue;
          }
          yield* this.emitGeminiPayload(parsed, params);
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

  private async *runInteractionsComputerUse(
    params: StreamTurnParams,
    systemInstruction: string | undefined,
    contents: Array<Record<string, unknown>>,
    signal: AbortSignal,
  ): AsyncIterable<StreamChunk> {
    const tools: Array<Record<string, unknown>> = [
      {
        type: 'computer_use',
        environment: 'desktop',
        enable_prompt_injection_detection: true,
      },
    ];
    if (params.tools && params.tools.length > 0) {
      tools.push({
        functionDeclarations: params.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      });
    }

    const res = await fetch(joinUrl(this.getBaseUrl(), '/interactions'), {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify({
        model: params.model,
        system_instruction: systemInstruction,
        input: contents,
        tools,
        generation_config: {
          ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
          ...(params.maxTokens !== undefined ? { max_output_tokens: params.maxTokens } : {}),
        },
      }),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const retryTag = formatRetryAfterTag(res.headers.get('retry-after'));
      const safeErr = redactSecrets(errText || res.statusText, [
        this.config.apiKey,
        resolveApiKey(this.config),
      ]);
      yield {
        type: 'error',
        error: {
          code: res.status === 429 ? 'RATE_LIMITED' : `HTTP_${res.status}`,
          message: `Gemini Interactions HTTP ${res.status}${retryTag}: ${safeErr}`,
          retryable: res.status === 429 || res.status >= 500,
          statusCode: res.status,
        },
      };
      return;
    }

    const payload = (await res.json()) as {
      outputs?: Array<{
        type?: string;
        text?: string;
        name?: string;
        id?: string;
        arguments?: Record<string, unknown>;
        action?: string;
        safety_decision?: 'allowed' | 'require_confirmation' | 'blocked';
      }>;
      candidates?: GeminiCandidateResponse['candidates'];
      usageMetadata?: GeminiCandidateResponse['usageMetadata'];
    };

    if (Array.isArray(payload.outputs)) {
      let callSeq = 0;
      for (const item of payload.outputs) {
        if (item.text) {
          yield { type: 'text_delta', text: item.text };
        }
        const fnName = item.name ?? item.action;
        if (fnName) {
          const args = item.arguments ?? {};
          if (item.safety_decision && !args.safety_decision) {
            args.safety_decision = item.safety_decision;
          }
          const callId = item.id ?? `gemini_cu_${++callSeq}`;
          yield { type: 'tool_call', toolCall: { id: callId, name: fnName, arguments: args } };
          const translated = translateGeminiComputerUseAction(fnName, args, params.screenContext);
          if (translated) {
            yield {
              type: 'computer_action',
              action: translated.action,
              safetyDecision: translated.safetyDecision,
            };
          }
        }
      }
    } else {
      yield* this.emitGeminiPayload(payload, params);
    }

    yield { type: 'done' };
  }

  private *emitGeminiPayload(
    payload: GeminiCandidateResponse,
    params: StreamTurnParams,
  ): Iterable<StreamChunk> {
    if (payload.error) {
      yield {
        type: 'error',
        error: {
          code: String(payload.error.status ?? payload.error.code ?? 'GEMINI_ERROR'),
          message: payload.error.message ?? 'Gemini API error',
          retryable: payload.error.code === 429 || (payload.error.code ?? 0) >= 500,
          statusCode: payload.error.code,
        },
      };
      return;
    }

    let callIdx = 0;
    const parts = payload.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      if (part.text) {
        yield {
          type: part.thought ? 'thinking_delta' : 'text_delta',
          text: part.text,
        };
      }
      if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
        yield { type: 'audio_delta', audioPcmBase64: part.inlineData.data };
      }
      if (part.functionCall) {
        const name = part.functionCall.name;
        const args = part.functionCall.args ?? {};
        const id = part.functionCall.id ?? `gemini_call_${++callIdx}`;
        yield { type: 'tool_call', toolCall: { id, name, arguments: args } };
        const cu = translateGeminiComputerUseAction(name, args, params.screenContext);
        if (cu) {
          yield {
            type: 'computer_action',
            action: cu.action,
            safetyDecision: cu.safetyDecision,
          };
        } else {
          for (const action of translateToolCallToComputerActions(
            name,
            args,
            params.screenContext,
            'normalized-1000',
          )) {
            yield { type: 'computer_action', action };
          }
        }
      }
    }

    if (payload.usageMetadata) {
      yield {
        type: 'usage',
        usage: {
          inputTokens: payload.usageMetadata.promptTokenCount ?? 0,
          outputTokens: payload.usageMetadata.candidatesTokenCount ?? 0,
          cachedInputTokens: payload.usageMetadata.cachedContentTokenCount,
        },
      };
    }
  }

  private serializeMessages(messages: readonly ChatMessage[]): {
    systemInstruction?: string;
    contents: Array<Record<string, unknown>>;
  } {
    const systemTexts: string[] = [];
    const contents: Array<Record<string, unknown>> = [];

    for (const msg of messages) {
      if (msg.role === 'system') {
        for (const p of msg.content) {
          if (p.type === 'text') systemTexts.push(p.text);
        }
        continue;
      }

      const parts: Array<Record<string, unknown>> = [];
      for (const part of msg.content) {
        if (part.type === 'text') {
          parts.push({ text: part.text });
        } else if (part.type === 'image') {
          parts.push({
            inlineData: {
              mimeType: part.mimeType,
              data: part.base64,
            },
          });
        } else if (part.type === 'audio') {
          parts.push({
            inlineData: {
              mimeType: part.format === 'pcm16' ? 'audio/pcm;rate=16000' : `audio/${part.format}`,
              data: part.base64,
            },
          });
        } else if (part.type === 'tool_call') {
          parts.push({
            functionCall: {
              name: part.name,
              args: part.arguments,
            },
          });
        } else if (part.type === 'tool_result') {
          const textVal =
            typeof part.content === 'string'
              ? part.content
              : part.content
                  .filter((c): c is Extract<ContentPart, { type: 'text' }> => c.type === 'text')
                  .map((c) => c.text)
                  .join('\n');
          parts.push({
            functionResponse: {
              name: part.toolCallId,
              response: { result: textVal, isError: Boolean(part.isError) },
            },
          });
        }
      }

      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts,
      });
    }

    return {
      systemInstruction: systemTexts.length > 0 ? systemTexts.join('\n\n') : undefined,
      contents,
    };
  }
}

function extractGeminiErrorMessage(rawText: string, fallback: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return fallback || 'Request failed';
  try {
    const parsed = JSON.parse(trimmed) as { error?: { message?: string; status?: string } };
    if (parsed?.error?.message) {
      return parsed.error.status
        ? `${parsed.error.status}: ${parsed.error.message}`
        : parsed.error.message;
    }
  } catch {
    // Non-JSON response body
  }
  return trimmed.slice(0, 320);
}

/**
 * Strips JSON Schema metadata keys rejected by Gemini REST `functionDeclarations.parameters`
 * (`additionalProperties`, `$schema`, `$id`, `default`) while preserving structure.
 */
function sanitizeGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(sanitizeGeminiSchema);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'additionalProperties' || k === '$schema' || k === '$id' || k === 'default') {
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const propsOut: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        propsOut[pk] = sanitizeGeminiSchema(pv);
      }
      out[k] = propsOut;
    } else if (k === 'items') {
      out[k] = sanitizeGeminiSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export interface GeminiLiveOptions {
  /** Idle duration before clean 1000 disconnect to beat Gemini's strict 120s 1008 timeout (default 90_000 ms). */
  inactivityTimeoutMs?: number;
  /** Interval between inactivity watchdog checks (default 15_000 ms). */
  inactivityCheckIntervalMs?: number;
  /** Minimum interval between video frames in ms (default 1_000 ms = 1 FPS). */
  videoFrameIntervalMs?: number;
}

/**
 * Google Gemini Live WebSocket (`BidiGenerateContent`) Adapter:
 * - Resamples input audio to **16 kHz mono PCM16** (`realtimeInput.audio`).
 * - Throttles screen JPEG frames to **1 FPS** (`realtimeInput.video`).
 * - Emits **24 kHz mono PCM16** audio output (`serverContent.modelTurn.parts[].inlineData`).
 * - **CRITICAL 120s Inactivity Guard:** Gemini closes with WS code `1008` after 120s of client
 *   inactivity (ping/pong does NOT reset it). We track `lastClientActivityMs`, cleanly close
 *   with code `1000` at 90s idle, buffer any new audio in a 5s ring buffer, and auto-reconnect
 *   seamlessly on the next VAD / frame / text trigger!
 */
export class GeminiLiveRealtimeAdapter implements RealtimeVoiceAdapter {
  readonly kind = 'gemini' as const;
  private readonly config: ProviderConfig;
  private readonly liveOpts: Required<GeminiLiveOptions>;
  private readonly queue = new AsyncEventQueue<RealtimeVoiceEvent>();
  private readonly reconnectRingBuffer = new Pcm16RingBuffer(AUDIO_SAMPLE_RATES.geminiLiveInputHz * 5);

  private ws?: UniversalWebSocket;
  private connectOpts?: RealtimeConnectOptions;
  private lastClientActivityMs = 0;
  private lastVideoFrameMs = 0;
  private inactivityTimer?: ReturnType<typeof setInterval>;
  private sleepingForIdle = false;
  private reconnecting?: Promise<void>;
  private closed = false;

  constructor(config?: Partial<ProviderConfig>, liveOpts: GeminiLiveOptions = {}) {
    this.config = createDefaultProviderConfig('gemini', config);
    this.liveOpts = {
      inactivityTimeoutMs: liveOpts.inactivityTimeoutMs ?? 90_000,
      inactivityCheckIntervalMs: liveOpts.inactivityCheckIntervalMs ?? 15_000,
      videoFrameIntervalMs: liveOpts.videoFrameIntervalMs ?? 1_000,
    };
  }

  get isIdleDisconnected(): boolean {
    return this.sleepingForIdle;
  }

  async connect(opts: RealtimeConnectOptions): Promise<void> {
    this.connectOpts = opts;
    this.closed = false;
    this.sleepingForIdle = false;
    await this.openSocket(opts);
    this.startInactivityWatchdog();
  }

  private async openSocket(opts: RealtimeConnectOptions): Promise<void> {
    const baseWs =
      this.config.wsUrl ??
      getProviderCatalogEntry('gemini').defaultWsUrl ??
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

    const apiKey = resolveApiKey(this.config);
    const url =
      apiKey && !baseWs.includes('key=')
        ? `${baseWs}${baseWs.includes('?') ? '&' : '?'}key=${encodeURIComponent(apiKey)}`
        : baseWs;

    const secrets = [this.config.apiKey, apiKey];
    let ws: UniversalWebSocket;
    try {
      ws = await createUniversalWebSocket(url, { headers: this.config.extraHeaders });
      this.ws = ws;
      await waitForWsOpen(ws, this.config.timeoutMs ?? 10_000);
    } catch (err) {
      throw new Error(redactSecrets(err instanceof Error ? err.message : String(err), secrets));
    }
    this.lastClientActivityMs = Date.now();

    ws.onMessage((data) => {
      if (typeof data === 'string') {
        this.handleServerMessage(data);
      }
    });

    ws.onError((err) => {
      this.queue.push({ type: 'error', error: redactSecrets(err.message, secrets) });
    });

    ws.onClose(() => {
      if (!this.closed && !this.sleepingForIdle) {
        this.ws = undefined;
      }
    });

    const modelName = opts.model.startsWith('models/') ? opts.model : `models/${opts.model}`;
    const setupPayload: Record<string, unknown> = {
      setup: {
        model: modelName,
        systemInstruction: { parts: [{ text: opts.systemPrompt }] },
        generationConfig: {
          responseModalities: ['AUDIO'],
          ...(opts.voice
            ? {
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: opts.voice } },
                },
              }
            : {}),
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        ...(opts.tools && opts.tools.length > 0
          ? {
              tools: [
                {
                  functionDeclarations: opts.tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters,
                  })),
                },
              ],
            }
          : {}),
      },
    };

    this.sendJson(setupPayload);
  }

  private startInactivityWatchdog(): void {
    this.stopInactivityWatchdog();
    this.inactivityTimer = setInterval(() => {
      if (this.closed || this.sleepingForIdle || !this.ws) return;
      const idleMs = Date.now() - this.lastClientActivityMs;
      if (idleMs >= this.liveOpts.inactivityTimeoutMs) {
        // Cleanly close (code 1000) before Gemini's 120s code-1008 cutoff; auto-reconnects on next activity
        this.sleepingForIdle = true;
        try {
          this.ws.close(1000, 'idle_keepalive_sleep');
        } catch {
          // Ignore close error
        }
        this.ws = undefined;
      }
    }, this.liveOpts.inactivityCheckIntervalMs);
  }

  private stopInactivityWatchdog(): void {
    if (this.inactivityTimer) {
      clearInterval(this.inactivityTimer);
      this.inactivityTimer = undefined;
    }
  }

  private ensureAwakeAndSend(fn: () => void): void {
    if (this.closed) return;
    if (this.ws && this.ws.readyState === 1 && !this.sleepingForIdle) {
      this.lastClientActivityMs = Date.now();
      fn();
      return;
    }

    if (!this.connectOpts) return;
    if (!this.reconnecting) {
      const opts = this.connectOpts;
      this.reconnecting = this.openSocket(opts)
        .then(() => {
          this.sleepingForIdle = false;
          const buffered = this.reconnectRingBuffer.drain();
          if (buffered.length > 0) {
            this.sendAudioPayload(buffered);
          }
          fn();
        })
        .catch((err) => {
          this.queue.push({
            type: 'error',
            error: `Gemini Live reconnect failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        })
        .finally(() => {
          this.reconnecting = undefined;
        });
    } else {
      void this.reconnecting.then(() => {
        if (this.ws && this.ws.readyState === 1) {
          this.lastClientActivityMs = Date.now();
          fn();
        }
      });
    }
  }

  sendAudioPcm(pcm16: Int16Array, sampleRateHz: number): void {
    if (this.closed || pcm16.length === 0) return;
    const pcm16k = resamplePcm16(pcm16, sampleRateHz, AUDIO_SAMPLE_RATES.geminiLiveInputHz);
    if (!this.ws || this.ws.readyState !== 1 || this.sleepingForIdle) {
      this.reconnectRingBuffer.push(pcm16k);
      this.ensureAwakeAndSend(() => {
        // Buffered audio already flushed upon reconnect
      });
      return;
    }
    this.lastClientActivityMs = Date.now();
    this.sendAudioPayload(pcm16k);
  }

  private sendAudioPayload(pcm16k: Int16Array): void {
    this.sendJson({
      realtimeInput: {
        audio: {
          mimeType: `audio/pcm;rate=${AUDIO_SAMPLE_RATES.geminiLiveInputHz}`,
          data: pcm16ToBase64(pcm16k),
        },
      },
    });
  }

  sendVideoFrame(jpegBytes: Uint8Array, _width: number, _height: number): void {
    if (this.closed || jpegBytes.byteLength === 0) return;
    const now = Date.now();
    if (now - this.lastVideoFrameMs < this.liveOpts.videoFrameIntervalMs) {
      return; // Respect 1 FPS frame budget
    }
    this.lastVideoFrameMs = now;
    const isPng =
      jpegBytes.byteLength >= 4 &&
      jpegBytes[0] === 0x89 &&
      jpegBytes[1] === 0x50 &&
      jpegBytes[2] === 0x4e &&
      jpegBytes[3] === 0x47;
    const b64 = bytesToBase64(jpegBytes);
    this.ensureAwakeAndSend(() => {
      this.sendJson({
        realtimeInput: {
          video: {
            mimeType: isPng ? 'image/png' : 'image/jpeg',
            data: b64,
          },
        },
      });
    });
  }

  sendText(text: string): void {
    this.ensureAwakeAndSend(() => {
      this.sendJson({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text }] }],
          turnComplete: true,
        },
      });
    });
  }

  sendToolResult(callId: string, name: string, result: unknown): void {
    this.ensureAwakeAndSend(() => {
      this.sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name,
              response: typeof result === 'object' && result !== null ? result : { result },
            },
          ],
        },
      });
    });
  }

  interruptResponse(): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.lastClientActivityMs = Date.now();
    this.sendJson({
      clientContent: { turnComplete: true },
    });
    this.queue.push({ type: 'interrupted' });
  }

  events(): AsyncIterable<RealtimeVoiceEvent> {
    return this.queue;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopInactivityWatchdog();
    try {
      this.ws?.close(1000, 'client_close');
    } catch {
      // Ignore close error
    }
    this.ws = undefined;
    this.queue.close();
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(payload));
  }

  private handleServerMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if ('setupComplete' in msg) {
      this.queue.push({ type: 'session_ready' });
      return;
    }

    if ('goAway' in msg) {
      this.queue.push({ type: 'go_away' });
      return;
    }

    const toolCall = msg.toolCall as
      | { functionCalls?: Array<{ id?: string; name: string; args?: Record<string, unknown> }> }
      | undefined;
    if (toolCall?.functionCalls) {
      let idx = 0;
      for (const fn of toolCall.functionCalls) {
        this.queue.push({
          type: 'tool_call',
          toolCall: {
            id: fn.id ?? `gemini_live_call_${++idx}`,
            name: fn.name,
            arguments: fn.args ?? {},
          },
        });
      }
    }

    const serverContent = msg.serverContent as
      | {
          interrupted?: boolean;
          turnComplete?: boolean;
          inputTranscription?: { text?: string };
          outputTranscription?: { text?: string };
          modelTurn?: { parts?: GeminiPart[] };
        }
      | undefined;

    if (serverContent) {
      if (serverContent.interrupted) {
        this.queue.push({ type: 'interrupted' });
      }
      if (serverContent.inputTranscription?.text) {
        this.queue.push({
          type: 'input_transcript_delta',
          text: serverContent.inputTranscription.text,
        });
      }
      if (serverContent.outputTranscription?.text) {
        this.queue.push({
          type: 'output_transcript_delta',
          text: serverContent.outputTranscription.text,
        });
      }
      if (serverContent.modelTurn?.parts) {
        for (const part of serverContent.modelTurn.parts) {
          if (part.text) {
            this.queue.push({ type: 'output_transcript_delta', text: part.text });
          }
          if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
            this.queue.push({
              type: 'output_audio_pcm',
              pcm: base64ToPcm16(part.inlineData.data),
              sampleRateHz: AUDIO_SAMPLE_RATES.geminiLiveOutputHz,
            });
          }
        }
      }
      if (serverContent.turnComplete) {
        this.queue.push({ type: 'turn_complete' });
      }
    }
  }
}
