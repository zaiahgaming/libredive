import {
  AUDIO_SAMPLE_RATES,
  LOCAL_PROVIDER_PORTS,
  type DiscoveredModel,
  type ProviderConfig,
  type RealtimeConnectOptions,
  type RealtimeVoiceAdapter,
  type RealtimeVoiceEvent,
  type StreamChunk,
  type StreamTurnParams,
} from '@libredive/shared';
import {
  createDefaultProviderConfig,
  inferModelCapabilities,
} from '../catalog.js';
import {
  createToolCallXmlStripper,
  foldDistantScreenshots,
  type StreamingXmlStripper,
} from '../translator.js';
import {
  AsyncEventQueue,
  base64ToPcm16,
  createTimeoutSignal,
  createUniversalWebSocket,
  decodeWavToPcm16,
  joinUrl,
  pcm16ToBase64,
  resolveApiKey,
  waitForWsOpen,
  type UniversalWebSocket,
} from '../utils/isomorphic.js';
import { resamplePcm16 } from '../voice/pcm.js';
import { OpenAICompatAdapter } from './openai-compat.js';

export interface LlamaCppServerProps {
  default_generation_settings?: {
    n_ctx?: number;
    params?: Record<string, unknown>;
  };
  modalities?: {
    vision?: boolean;
    video?: boolean;
    audio?: boolean;
  };
  voices?: string[];
  model_alias?: string;
  chat_template?: string;
}

const LLAMA_CPP_KNOWN_VOICES = new Set(['female', 'male']);

/**
 * Normalizes a requested voice name against llama.cpp LFM3-Omni's supported `/props.voices`
 * (`["female", "male"]`). Returns `undefined` for unrecognized cloud voice IDs (like `"alloy"`)
 * so `llama-server` falls back cleanly to its default voice instead of returning an error.
 */
export function normalizeLlamaCppVoice(voice?: string): 'female' | 'male' | undefined {
  if (!voice) return undefined;
  const lower = voice.trim().toLowerCase();
  if (LLAMA_CPP_KNOWN_VOICES.has(lower)) {
    return lower as 'female' | 'male';
  }
  return undefined;
}

/**
 * `llama.cpp >= v0.8.0` (`llama serve` `:9931` / legacy `llama-server` `:8080`) HTTP Adapter:
 * - Introspects `/props` & `/v1/models` for vision/audio projectors and context size.
 * - Sends `cache_prompt: true` + `stream_options: { include_usage: true }` for speculative
 *   KV-cache prefill reuse and live token/cache usage reporting.
 * - Enforces `--reasoning off` / greedy `temperature: 0` defaults and 32K distant-screenshot
 *   folding for `LFM3-Omni-2B`.
 * - Supports standalone `/tts` & `/v1/audio/speech` synthesis returning 24 kHz PCM16.
 */
export class LlamaCppAdapter extends OpenAICompatAdapter {
  constructor(config?: Partial<ProviderConfig>) {
    const fullConfig = createDefaultProviderConfig('llama-cpp', {
      baseUrl: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1`,
      wsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1/realtime`,
      ...config,
    });
    super(fullConfig, {
      extraBody: {
        cache_prompt: true,
        stream_options: { include_usage: true },
      },
    });
  }

  private getRootUrl(): string {
    return this.getBaseUrl().replace(/\/v1$/, '');
  }

  async fetchProps(signal?: AbortSignal): Promise<LlamaCppServerProps | null> {
    const { signal: timeoutSignal, cleanup } = createTimeoutSignal(
      Math.min(this.config.timeoutMs ?? 4_000, 4_000),
      signal,
    );
    try {
      const res = await fetch(joinUrl(this.getRootUrl(), '/props'), {
        headers: this.buildHeaders(),
        signal: timeoutSignal,
      });
      if (!res.ok) return null;
      return (await res.json()) as LlamaCppServerProps;
    } catch {
      return null;
    } finally {
      cleanup();
    }
  }

  override async listModels(signal?: AbortSignal): Promise<DiscoveredModel[]> {
    const [props, rawModels] = await Promise.all([
      this.fetchProps(signal),
      super.listModels(signal),
    ]);

    const hasVisionProjector = props?.modalities?.vision;
    const hasAudioProjector = props?.modalities?.audio;
    const ctxLen = props?.default_generation_settings?.n_ctx;

    if (rawModels.length === 0 && props?.model_alias) {
      return [
        {
          id: props.model_alias,
          displayName: props.model_alias,
          providerId: this.config.id,
          providerKind: 'llama-cpp',
          capabilities: inferModelCapabilities('llama-cpp', props.model_alias, {
            hasVisionProjector,
            hasAudioProjector,
            contextLength: ctxLen,
          }),
          tags: ['free', 'local'],
        },
      ];
    }

    return rawModels.map((m) => ({
      ...m,
      capabilities: inferModelCapabilities('llama-cpp', m.id, {
        hasVisionProjector: hasVisionProjector ?? m.capabilities.supportsVision,
        hasAudioProjector: hasAudioProjector ?? m.capabilities.supportsAudioIn,
        contextLength: ctxLen ?? m.capabilities.maxContextTokens,
      }),
    }));
  }

  override async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const isLfm3Omni = /lfm3[-_]?omni/i.test(params.model);
    const messages = isLfm3Omni
      ? foldDistantScreenshots(params.messages, 2)
      : params.messages;

    // LFM3-Omni-2B is non-reasoning: force reasoningEffort='none' & greedy temp=0 unless explicitly overridden
    const effectiveParams: StreamTurnParams = {
      ...params,
      messages,
      reasoningEffort: isLfm3Omni ? 'none' : params.reasoningEffort,
      temperature: params.temperature ?? (isLfm3Omni ? 0 : undefined),
    };

    const xmlStripper = isLfm3Omni ? createToolCallXmlStripper() : null;

    for await (const chunk of super.streamTurn(effectiveParams)) {
      if (chunk.type === 'text_delta' && chunk.text && xmlStripper) {
        const cleaned = xmlStripper.push(chunk.text);
        if (cleaned.length > 0) {
          yield { ...chunk, text: cleaned };
        }
      } else if (chunk.type === 'done' && xmlStripper) {
        const tail = xmlStripper.flush();
        if (tail.length > 0) {
          yield { type: 'text_delta', text: tail };
        }
        yield chunk;
      } else {
        yield chunk;
      }
    }
  }

  /**
   * Invokes `llama serve` standalone `/tts` (or `/v1/audio/speech`) returning 24 kHz mono PCM16.
   */
  async synthesizeSpeech(
    text: string,
    opts?: { voice?: string; speed?: number; signal?: AbortSignal },
  ): Promise<{ pcm: Int16Array; sampleRateHz: number }> {
    const { signal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 25_000,
      opts?.signal,
    );
    const voice = normalizeLlamaCppVoice(opts?.voice) ?? 'female';
    try {
      const rootUrl = this.getRootUrl();
      let res = await fetch(joinUrl(rootUrl, '/tts'), {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          input: text,
          text,
          voice,
          speed: opts?.speed ?? 1.0,
          response_format: 'wav',
        }),
        signal,
      });

      if (res.status === 404) {
        res = await fetch(joinUrl(rootUrl, '/v1/audio/speech'), {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify({
            model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
            input: text,
            voice,
            speed: opts?.speed ?? 1.0,
            response_format: 'wav',
          }),
          signal,
        });
      }

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`llama.cpp /tts failed (${res.status}): ${body}`);
      }

      const bytes = new Uint8Array(await res.arrayBuffer());
      const decoded = decodeWavToPcm16(bytes, AUDIO_SAMPLE_RATES.lfm3OmniOutputHz);
      const pcm = resamplePcm16(
        decoded.pcm,
        decoded.sampleRateHz,
        AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
      );
      return { pcm, sampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz };
    } finally {
      cleanup();
    }
  }
}

/**
 * `llama.cpp >= v0.8.0` `/v1/realtime` WebSocket Adapter for `LiquidAI/LFM3-Omni-2B`:
 * - CRITICAL: Automatically resamples ALL incoming mic PCM16 audio to **16,000 Hz mono PCM16**
 *   before sending `input_audio_buffer.append` (never 24 kHz!).
 * - Decodes **24,000 Hz mono PCM16** speech output chunks from LiquidCodec (`response.output_audio.delta`
 *   / `response.audio.delta`), space-preserving interleaved text transcripts, and tool calls.
 * - Verified against live `llama.cpp b13368` (`server-realtime.cpp`):
 *   - Registers WS listeners BEFORE `waitForWsOpen` and deduplicates `session_ready`.
 *   - Validates/normalizes `voice` against `['female', 'male']` (omits unknown voice names).
 *   - Handles `response.done` with `response.status === 'cancelled'` without emitting spurious `turn_complete`.
 *   - Caches `sendVideoFrame` locally instead of sending unsupported `input_image` over `/v1/realtime`
 *     (route screenshot+audio turns to HTTP `LlamaCppAdapter.streamTurn()` or call `sendScreenContextSummary()`).
 */
export class Lfm3OmniRealtimeAdapter implements RealtimeVoiceAdapter {
  readonly kind = 'llama-cpp' as const;
  private readonly config: ProviderConfig;
  private ws?: UniversalWebSocket;
  private readonly queue = new AsyncEventQueue<RealtimeVoiceEvent>();
  private readonly xmlStripper: StreamingXmlStripper = createToolCallXmlStripper();
  private latestFrame?: { jpegBytes: Uint8Array; width: number; height: number; capturedAtMs: number };
  private readyEmitted = false;
  private pendingLocalCancel = false;
  private closed = false;

  constructor(config?: Partial<ProviderConfig>) {
    this.config = createDefaultProviderConfig('llama-cpp', {
      wsUrl: `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1/realtime`,
      ...config,
    });
  }

  getLatestVideoFrame():
    | { jpegBytes: Uint8Array; width: number; height: number; capturedAtMs: number }
    | undefined {
    return this.latestFrame;
  }

  async connect(opts: RealtimeConnectOptions): Promise<void> {
    this.closed = false;
    this.readyEmitted = false;
    this.pendingLocalCancel = false;
    this.xmlStripper.reset();

    const baseWs =
      this.config.wsUrl ??
      `ws://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1/realtime`;
    const url =
      opts.model && !baseWs.includes('model=')
        ? `${baseWs}${baseWs.includes('?') ? '&' : '?'}model=${encodeURIComponent(opts.model)}`
        : baseWs;

    const apiKey = resolveApiKey(this.config);
    const headers: Record<string, string> = { ...(this.config.extraHeaders ?? {}) };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const ws = await createUniversalWebSocket(url, { headers });
    this.ws = ws;

    // P1-4: Register listeners BEFORE waitForWsOpen so +8ms session.created is never missed
    ws.onMessage((data) => {
      if (typeof data === 'string') {
        this.handleServerMessage(data);
      }
    });

    ws.onError((err) => {
      this.queue.push({ type: 'error', error: err.message });
    });

    ws.onClose(() => {
      if (!this.closed) {
        this.closed = true;
        this.queue.close();
      }
    });

    await waitForWsOpen(ws, this.config.timeoutMs ?? 10_000);

    const sanitizedTools = (opts.tools ?? []).map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters:
        t.parameters && typeof t.parameters === 'object' && t.parameters.type === 'object'
          ? t.parameters
          : { type: 'object', properties: t.parameters ?? {} },
    }));

    // P1-5: Only pass llama.cpp-supported voices ('female' | 'male'); omit unknown cloud voice names
    const validVoice = normalizeLlamaCppVoice(opts.voice);

    // Send verified llama.cpp /v1/realtime session.update payload with 16kHz input rate
    this.sendJson({
      type: 'session.update',
      session: {
        instructions: opts.systemPrompt,
        output_modalities: opts.enableAudioOutput === false ? ['text'] : ['audio', 'text'],
        reasoning: 'off',
        temperature: 0,
        audio: {
          input: {
            format: {
              type: 'audio/pcm',
              rate: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
            },
          },
          output: {
            format: {
              type: 'audio/pcm',
              rate: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
            },
            ...(validVoice ? { voice: validVoice } : {}),
          },
        },
        ...(sanitizedTools.length > 0 ? { tools: sanitizedTools, tool_choice: 'auto' } : {}),
      },
    });
  }

  sendAudioPcm(pcm16: Int16Array, sampleRateHz: number): void {
    if (!this.ws || this.closed || pcm16.length === 0) return;
    // CRITICAL WIRE REQUIREMENT: Resample any incoming sample rate to 16,000 Hz mono PCM16!
    const pcm16k = resamplePcm16(pcm16, sampleRateHz, AUDIO_SAMPLE_RATES.lfm3OmniInputHz);
    this.sendJson({
      type: 'input_audio_buffer.append',
      audio: pcm16ToBase64(pcm16k),
    });
  }

  commitAudio(): void {
    if (!this.ws || this.closed) return;
    this.sendJson({ type: 'input_audio_buffer.commit' });
    this.sendJson({ type: 'response.create' });
  }

  /**
   * P0-2: `llama.cpp` `/v1/realtime` (`server-realtime.cpp`) rejects `input_image` inside
   * `conversation.item.create` with `invalid_request_error`. We cache the latest JPEG frame
   * locally for HTTP `/v1/chat/completions` hybrid turns without spamming server errors.
   */
  sendVideoFrame(jpegBytes: Uint8Array, width: number, height: number): void {
    if (this.closed || jpegBytes.byteLength === 0) return;
    this.latestFrame = {
      jpegBytes: new Uint8Array(jpegBytes),
      width,
      height,
      capturedAtMs: Date.now(),
    };
  }

  /**
   * Injects compact OS Accessibility Tree context over `/v1/realtime` using supported `input_text`.
   */
  sendScreenContextSummary(axSummary: string): void {
    if (!this.ws || this.closed || !axSummary.trim()) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: axSummary }],
      },
    });
  }

  sendText(text: string): void {
    if (!this.ws || this.closed) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text }],
      },
    });
    this.sendJson({ type: 'response.create' });
  }

  sendToolResult(callId: string, _name: string, result: unknown): void {
    if (!this.ws || this.closed) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: typeof result === 'string' ? result : JSON.stringify(result),
      },
    });
    this.sendJson({ type: 'response.create' });
  }

  interruptResponse(): void {
    if (!this.ws || this.closed) return;
    this.pendingLocalCancel = true;
    this.xmlStripper.reset();
    this.sendJson({ type: 'response.cancel' });
    this.sendJson({ type: 'input_audio_buffer.clear' });
    this.queue.push({ type: 'interrupted' });
  }

  events(): AsyncIterable<RealtimeVoiceEvent> {
    return this.queue;
  }

  async close(): Promise<void> {
    this.closed = true;
    try {
      this.ws?.close(1000, 'client_close');
    } catch {
      // Ignore close errors
    }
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

    const type = String(msg.type ?? '');
    switch (type) {
      case 'session.created':
        // Wait for session.updated after our session.update configures tools/voice/instructions
        break;

      case 'session.updated':
        // P1-4: Deduplicate session_ready
        if (!this.readyEmitted) {
          this.readyEmitted = true;
          this.queue.push({ type: 'session_ready' });
        }
        break;

      case 'response.created':
        this.xmlStripper.reset();
        break;

      case 'input_audio_buffer.speech_started':
        this.queue.push({ type: 'speech_started' });
        break;

      case 'input_audio_buffer.speech_stopped':
        this.queue.push({ type: 'speech_stopped' });
        break;

      case 'conversation.item.input_audio_transcription.delta':
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(msg.delta ?? msg.transcript ?? '');
        if (text) this.queue.push({ type: 'input_transcript_delta', text });
        break;
      }

      case 'response.output_text.delta':
      case 'response.text.delta':
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta': {
        // P0-1: Stateful streaming XML stripper preserves all leading/trailing BPE spaces!
        const rawDelta = typeof msg.delta === 'string' ? msg.delta : '';
        const cleaned = this.xmlStripper.push(rawDelta);
        if (cleaned.length > 0) {
          this.queue.push({ type: 'output_transcript_delta', text: cleaned });
        }
        break;
      }

      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        const b64 = typeof msg.delta === 'string' ? msg.delta : '';
        if (b64) {
          this.queue.push({
            type: 'output_audio_pcm',
            pcm: base64ToPcm16(b64),
            sampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
          });
        }
        break;
      }

      case 'response.function_call_arguments.done': {
        const callId = String(msg.call_id ?? msg.item_id ?? 'call_1');
        const name = String(msg.name ?? '');
        let args: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(String(msg.arguments ?? '{}')) as unknown;
          if (parsed && typeof parsed === 'object') {
            args = parsed as Record<string, unknown>;
          }
        } catch {
          args = {};
        }
        if (name) {
          this.queue.push({ type: 'tool_call', toolCall: { id: callId, name, arguments: args } });
        }
        break;
      }

      case 'response.done': {
        // P0-3: llama-server emits response.done with response.status === "cancelled" on barge-in!
        const status = (msg.response as { status?: string } | undefined)?.status;
        if (status === 'cancelled') {
          this.xmlStripper.reset();
          if (this.pendingLocalCancel) {
            this.pendingLocalCancel = false;
          } else {
            this.queue.push({ type: 'interrupted' });
          }
          break;
        }
        this.pendingLocalCancel = false;
        const tail = this.xmlStripper.flush();
        if (tail.length > 0) {
          this.queue.push({ type: 'output_transcript_delta', text: tail });
        }
        this.queue.push({ type: 'turn_complete' });
        break;
      }

      case 'response.cancelled':
        this.xmlStripper.reset();
        if (this.pendingLocalCancel) {
          this.pendingLocalCancel = false;
        } else {
          this.queue.push({ type: 'interrupted' });
        }
        break;

      case 'error': {
        const errObj = msg.error as { message?: string } | undefined;
        this.queue.push({
          type: 'error',
          error: errObj?.message ?? String(msg.message ?? 'llama.cpp realtime error'),
        });
        break;
      }

      default:
        break;
    }
  }
}
