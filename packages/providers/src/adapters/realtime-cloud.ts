import {
  AUDIO_SAMPLE_RATES,
  LOCAL_PROVIDER_PORTS,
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
  validateProviderRuntimeConfig,
} from '../catalog.js';
import {
  parseJsonActionFallback,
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
  pcm16ToBase64,
  redactSecrets,
  resolveApiKey,
  waitForWsOpen,
  type UniversalWebSocket,
} from '../utils/isomorphic.js';
import { resamplePcm16 } from '../voice/pcm.js';
import { OpenAICompatAdapter } from './openai-compat.js';

// ============================================================================
// 1. OpenAI GPT-Live 1.2 Realtime WS & Responses CUA Adapter
// ============================================================================

export class OpenAIRealtimeAdapter implements RealtimeVoiceAdapter {
  readonly kind = 'openai' as const;
  private readonly config: ProviderConfig;
  private readonly queue = new AsyncEventQueue<RealtimeVoiceEvent>();
  private ws?: UniversalWebSocket;
  private closed = false;

  constructor(config?: Partial<ProviderConfig>) {
    this.config = createDefaultProviderConfig('openai', config);
  }

  async connect(opts: RealtimeConnectOptions): Promise<void> {
    this.closed = false;
    const url = this.config.wsUrl ?? 'wss://api.openai.com/v1/live/sessions';
    const apiKey = resolveApiKey(this.config);
    const headers: Record<string, string> = { ...(this.config.extraHeaders ?? {}) };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const ws = await createUniversalWebSocket(url, { headers });
    this.ws = ws;
    await waitForWsOpen(ws, this.config.timeoutMs ?? 10_000);

    ws.onMessage((data) => {
      if (typeof data === 'string') this.handleMessage(data);
    });
    ws.onError((err) => this.queue.push({ type: 'error', error: err.message }));
    ws.onClose(() => {
      if (!this.closed) {
        this.closed = true;
        this.queue.close();
      }
    });

    this.sendJson({
      type: 'session.start',
      session: {
        model: opts.model || 'gpt-live-1.2',
        instructions: opts.systemPrompt,
        audio: {
          format: { type: 'audio/pcm', rate: AUDIO_SAMPLE_RATES.openaiRealtimeInputHz },
          output: { voice: opts.voice ?? 'marin' },
        },
        ...(opts.tools && opts.tools.length > 0
          ? {
              tools: opts.tools.map((t) => ({
                type: 'function',
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
            }
          : {}),
      },
    });
  }

  sendAudioPcm(pcm16: Int16Array, sampleRateHz: number): void {
    if (!this.ws || this.closed || pcm16.length === 0) return;
    const pcm24k = resamplePcm16(pcm16, sampleRateHz, AUDIO_SAMPLE_RATES.openaiRealtimeInputHz);
    this.sendJson({
      type: 'session.input_audio.append',
      audio: pcm16ToBase64(pcm24k),
    });
  }

  sendVideoFrame(jpegBytes: Uint8Array, _width: number, _height: number): void {
    if (!this.ws || this.closed || jpegBytes.byteLength === 0) return;
    this.sendJson({
      type: 'session.input_video.frame',
      mime_type: 'image/jpeg',
      image: bytesToBase64(jpegBytes),
    });
  }

  sendText(text: string): void {
    if (!this.ws || this.closed) return;
    this.sendJson({
      type: 'session.input_text.append',
      text,
    });
  }

  sendToolResult(callId: string, name: string, result: unknown): void {
    if (!this.ws || this.closed) return;
    this.sendJson({
      type: 'session.tool_result',
      call_id: callId,
      name,
      output: typeof result === 'string' ? result : JSON.stringify(result),
    });
  }

  interruptResponse(): void {
    if (!this.ws || this.closed) return;
    this.sendJson({ type: 'session.response.cancel' });
    this.queue.push({ type: 'interrupted' });
  }

  events(): AsyncIterable<RealtimeVoiceEvent> {
    return this.queue;
  }

  async close(): Promise<void> {
    this.closed = true;
    try {
      this.sendJson({ type: 'session.close' });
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

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    switch (String(msg.type ?? '')) {
      case 'session.started':
      case 'session.created':
        this.queue.push({ type: 'session_ready' });
        break;
      case 'session.input_audio.speech_started':
      case 'input_audio_buffer.speech_started':
        this.queue.push({ type: 'speech_started' });
        break;
      case 'session.input_audio.speech_stopped':
      case 'input_audio_buffer.speech_stopped':
        this.queue.push({ type: 'speech_stopped' });
        break;
      case 'session.input_transcript.delta':
        if (typeof msg.delta === 'string') {
          this.queue.push({ type: 'input_transcript_delta', text: msg.delta });
        }
        break;
      case 'session.output_text.delta':
      case 'session.output_audio_transcript.delta':
        if (typeof msg.delta === 'string') {
          this.queue.push({ type: 'output_transcript_delta', text: msg.delta });
        }
        break;
      case 'session.output_audio.delta':
      case 'response.output_audio.delta':
        if (typeof msg.delta === 'string' || typeof msg.audio === 'string') {
          const b64 = String(msg.delta ?? msg.audio);
          this.queue.push({
            type: 'output_audio_pcm',
            pcm: base64ToPcm16(b64),
            sampleRateHz: AUDIO_SAMPLE_RATES.openaiRealtimeOutputHz,
          });
        }
        break;
      case 'session.tool_call':
      case 'response.function_call_arguments.done': {
        const name = String(msg.name ?? '');
        if (!name) break;
        const callId = String(msg.call_id ?? msg.id ?? 'openai_call_1');
        let args: Record<string, unknown> = {};
        if (typeof msg.arguments === 'string') {
          try {
            args = JSON.parse(msg.arguments) as Record<string, unknown>;
          } catch {
            args = {};
          }
        } else if (msg.arguments && typeof msg.arguments === 'object') {
          args = msg.arguments as Record<string, unknown>;
        }
        this.queue.push({ type: 'tool_call', toolCall: { id: callId, name, arguments: args } });
        break;
      }
      case 'session.response.done':
      case 'response.done':
        this.queue.push({ type: 'turn_complete' });
        break;
      case 'error': {
        const err = msg.error as { message?: string } | undefined;
        this.queue.push({ type: 'error', error: err?.message ?? 'OpenAI Live error' });
        break;
      }
      default:
        break;
    }
  }
}

/**
 * OpenAI Responses API (`/v1/responses`) Computer Use + Chat Completions fallback adapter.
 */
export class OpenAIResponsesAdapter extends OpenAICompatAdapter {
  constructor(config?: Partial<ProviderConfig>) {
    super(createDefaultProviderConfig('openai', config));
  }

  override async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    if (!params.enableNativeComputerUse) {
      yield* super.streamTurn(params);
      return;
    }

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

    const { signal, cleanup } = createTimeoutSignal(
      this.config.timeoutMs ?? 60_000,
      params.signal,
    );

    try {
      const inputItems = params.messages.map((m) => ({
        role: m.role === 'tool' ? 'user' : m.role,
        content: m.content.map((p) => {
          if (p.type === 'text') return { type: 'input_text', text: p.text };
          if (p.type === 'image') {
            return {
              type: 'input_image',
              image_url: `data:${p.mimeType};base64,${p.base64}`,
            };
          }
          if (p.type === 'tool_result') {
            return {
              type: 'input_text',
              text: typeof p.content === 'string' ? p.content : JSON.stringify(p.content),
            };
          }
          return { type: 'input_text', text: '' };
        }),
      }));

      const tools: Array<Record<string, unknown>> = [
        {
          type: 'computer_use_preview',
          display_width: params.screenContext?.screenshotWidth ?? 1280,
          display_height: params.screenContext?.screenshotHeight ?? 720,
          environment: 'desktop',
        },
      ];

      if (params.tools) {
        for (const t of params.tools) {
          tools.push({
            type: 'function',
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          });
        }
      }

      const res = await fetch(joinUrl(this.getBaseUrl(), '/responses'), {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          model: params.model,
          input: inputItems,
          tools,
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
            message: `OpenAI Responses HTTP ${res.status}${retryTag}: ${safeErr}`,
            retryable: res.status === 429 || res.status >= 500,
            statusCode: res.status,
          },
        };
        return;
      }

      const json = (await res.json()) as {
        output?: Array<{
          type?: string;
          id?: string;
          call_id?: string;
          name?: string;
          arguments?: string;
          action?: Record<string, unknown>;
          content?: Array<{ type?: string; text?: string }>;
        }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };

      for (const item of json.output ?? []) {
        if (item.type === 'message' && Array.isArray(item.content)) {
          for (const c of item.content) {
            if (c.text) yield { type: 'text_delta', text: c.text };
          }
        } else if (item.type === 'computer_call' && item.action) {
          const actionType = String(item.action.type ?? 'click');
          const translated = translateToolCallToComputerActions(
            actionType,
            item.action,
            params.screenContext,
            'screenshot-pixels',
          );
          for (const action of translated) {
            yield { type: 'computer_action', action };
          }
        } else if (item.type === 'function_call' && item.name) {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = JSON.parse(item.arguments ?? '{}') as Record<string, unknown>;
          } catch {
            parsedArgs = {};
          }
          yield {
            type: 'tool_call',
            toolCall: { id: item.call_id ?? item.id ?? 'fn_1', name: item.name, arguments: parsedArgs },
          };
          for (const action of translateToolCallToComputerActions(
            item.name,
            parsedArgs,
            params.screenContext,
            'screenshot-pixels',
          )) {
            yield { type: 'computer_action', action };
          }
        }
      }

      if (json.usage) {
        yield {
          type: 'usage',
          usage: {
            inputTokens: json.usage.input_tokens ?? 0,
            outputTokens: json.usage.output_tokens ?? 0,
          },
        };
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
}

// ============================================================================
// 2. xAI Grok Voice 3.0 Realtime WebSocket Adapter
// ============================================================================

export class GrokRealtimeAdapter implements RealtimeVoiceAdapter {
  readonly kind = 'xai-grok' as const;
  private readonly config: ProviderConfig;
  private readonly useBinaryAudio: boolean;
  private readonly queue = new AsyncEventQueue<RealtimeVoiceEvent>();
  private ws?: UniversalWebSocket;
  private closed = false;

  constructor(config?: Partial<ProviderConfig>, opts: { useBinaryAudio?: boolean } = {}) {
    this.config = createDefaultProviderConfig('xai-grok', config);
    this.useBinaryAudio = opts.useBinaryAudio ?? true;
  }

  async connect(opts: RealtimeConnectOptions): Promise<void> {
    this.closed = false;
    const baseWs = this.config.wsUrl ?? 'wss://api.grok.com/v1/realtime';
    const params = new URLSearchParams();
    params.set('model', opts.model || 'grok-voice-3.0');
    if (opts.resumeSessionId) {
      params.set('conversation_id', opts.resumeSessionId);
    }
    const url = `${baseWs}${baseWs.includes('?') ? '&' : '?'}${params.toString()}`;

    const apiKey = resolveApiKey(this.config);
    const headers: Record<string, string> = { ...(this.config.extraHeaders ?? {}) };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const ws = await createUniversalWebSocket(url, { headers });
    this.ws = ws;
    await waitForWsOpen(ws, this.config.timeoutMs ?? 10_000);

    ws.onMessage((data) => {
      if (data instanceof Uint8Array) {
        // Raw binary PCM16 24kHz audio frame (zero base64 overhead!)
        const sampleCount = Math.floor(data.byteLength / 2);
        const pcm = new Int16Array(sampleCount);
        const view = new DataView(data.buffer, data.byteOffset, sampleCount * 2);
        for (let i = 0; i < sampleCount; i++) {
          pcm[i] = view.getInt16(i * 2, true);
        }
        this.queue.push({
          type: 'output_audio_pcm',
          pcm,
          sampleRateHz: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz,
        });
        return;
      }
      this.handleJsonMessage(data);
    });

    ws.onError((err) => this.queue.push({ type: 'error', error: err.message }));
    ws.onClose(() => {
      if (!this.closed) {
        this.closed = true;
        this.queue.close();
      }
    });

    this.sendJson({
      type: 'session.update',
      session: {
        instructions: opts.systemPrompt,
        voice: opts.voice ?? 'Ara',
        resumption: { enabled: true },
        turn_detection: { type: 'server_vad' },
        audio: {
          input: {
            transport: this.useBinaryAudio ? 'binary' : 'json',
            format: { type: 'audio/pcm', rate: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz },
          },
          output: {
            transport: this.useBinaryAudio ? 'binary' : 'json',
            format: { type: 'audio/pcm', rate: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz },
          },
        },
        ...(opts.tools && opts.tools.length > 0
          ? {
              tools: opts.tools.map((t) => ({
                type: 'function',
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
            }
          : {}),
      },
    });
  }

  /**
   * Verbatim TTS alert bypassing LLM reasoning (ideal for LibreDive safety confirmation spoken prompts!).
   */
  forceMessage(text: string): void {
    if (!this.ws || this.closed) return;
    this.sendJson({ type: 'force_message', text });
  }

  sendAudioPcm(pcm16: Int16Array, sampleRateHz: number): void {
    if (!this.ws || this.closed || pcm16.length === 0) return;
    const pcm24k = resamplePcm16(pcm16, sampleRateHz, AUDIO_SAMPLE_RATES.grokVoiceDefaultHz);
    if (this.useBinaryAudio) {
      this.ws.send(new Uint8Array(pcm24k.buffer, pcm24k.byteOffset, pcm24k.byteLength));
    } else {
      this.sendJson({
        type: 'input_audio_buffer.append',
        audio: pcm16ToBase64(pcm24k),
      });
    }
  }

  sendVideoFrame(jpegBytes: Uint8Array, _width: number, _height: number): void {
    if (!this.ws || this.closed || jpegBytes.byteLength === 0) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${bytesToBase64(jpegBytes)}` }],
      },
    });
  }

  sendText(text: string): void {
    if (!this.ws || this.closed) return;
    this.sendJson({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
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
    this.sendJson({ type: 'response.cancel' });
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

  private handleJsonMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    switch (String(msg.type ?? '')) {
      case 'session.created':
      case 'session.updated':
        this.queue.push({ type: 'session_ready' });
        break;
      case 'input_audio_buffer.speech_started':
        this.queue.push({ type: 'speech_started' });
        break;
      case 'input_audio_buffer.speech_stopped':
        this.queue.push({ type: 'speech_stopped' });
        break;
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        if (typeof msg.delta === 'string') {
          this.queue.push({
            type: 'output_audio_pcm',
            pcm: base64ToPcm16(msg.delta),
            sampleRateHz: AUDIO_SAMPLE_RATES.grokVoiceDefaultHz,
          });
        }
        break;
      case 'response.output_audio_transcript.delta':
      case 'response.text.delta':
        if (typeof msg.delta === 'string') {
          this.queue.push({ type: 'output_transcript_delta', text: msg.delta });
        }
        break;
      case 'response.function_call_arguments.done': {
        const name = String(msg.name ?? '');
        if (!name) break;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(String(msg.arguments ?? '{}')) as Record<string, unknown>;
        } catch {
          args = {};
        }
        this.queue.push({
          type: 'tool_call',
          toolCall: { id: String(msg.call_id ?? 'grok_call_1'), name, arguments: args },
        });
        break;
      }
      case 'response.done':
        this.queue.push({ type: 'turn_complete' });
        break;
      case 'error': {
        const err = msg.error as { message?: string } | undefined;
        this.queue.push({ type: 'error', error: err?.message ?? 'Grok Voice error' });
        break;
      }
      default:
        break;
    }
  }
}

// ============================================================================
// 3. Enterprise & Apple Silicon MLX Adapters (Azure, AWS Bedrock, Vertex, MLX)
// ============================================================================

export class AzureOpenAIAdapter extends OpenAICompatAdapter {
  constructor(config?: Partial<ProviderConfig>) {
    super(createDefaultProviderConfig('azure-openai', config));
  }

  protected override buildHeaders(): Record<string, string> {
    const headers = super.buildHeaders();
    const apiKey = resolveApiKey(this.config);
    if (apiKey?.startsWith('eyJ')) {
      delete headers['api-key'];
      headers.Authorization = `Bearer ${apiKey}`;
    } else if (apiKey) {
      headers['api-key'] = apiKey;
      delete headers.Authorization;
    }
    return headers;
  }
}

export class AwsBedrockAdapter extends OpenAICompatAdapter {
  constructor(config?: Partial<ProviderConfig>) {
    const hasExplicitRegion = config?.region !== undefined;
    const region = hasExplicitRegion ? config.region : 'us-east-1';
    const urlRegion = region && region.trim().length > 0 ? region.trim() : '{region}';
    super(
      createDefaultProviderConfig('aws-bedrock', {
        ...config,
        region,
        baseUrl: config?.baseUrl ?? `https://bedrock-mantle.${urlRegion}.api.aws/v1`,
      }),
    );
  }
}

export class GoogleVertexAdapter extends OpenAICompatAdapter {
  constructor(config?: Partial<ProviderConfig>) {
    const hasExplicitRegion = config?.region !== undefined;
    const region = hasExplicitRegion ? config.region : 'us-central1';
    const urlRegion = region && region.trim().length > 0 ? region.trim() : '{region}';
    const project = config?.projectId ?? 'default-project';
    super(
      createDefaultProviderConfig('google-vertex', {
        ...config,
        region,
        projectId: project,
        baseUrl:
          config?.baseUrl ??
          `https://${urlRegion}-aiplatform.googleapis.com/v1/projects/${project}/locations/${urlRegion}/endpoints/openapi`,
      }),
    );
  }
}

export class MlxLocalAdapter extends OpenAICompatAdapter {
  constructor(config?: Partial<ProviderConfig>) {
    super(
      createDefaultProviderConfig('mlx', {
        baseUrl: config?.baseUrl ?? `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.mlxPrimary}/v1`,
        ...config,
      }),
    );
  }
}

// ============================================================================
// 4. WebGPU Browser LFM3-Omni Adapter (onnxruntime-web/webgpu — NOT Transformers.js!)
// ============================================================================

/**
 * Contract matching Liquid AI's `Lfm3OmniForConditionalGeneration` built on
 * `onnxruntime-web/webgpu` (`LiquidAI/LFM3-Omni-2B-ONNX` plain ONNX graphs,
 * NOT `onnxruntime-genai` and NOT Transformers.js auto-loader!).
 */
export interface Lfm3OmniForConditionalGeneration {
  readonly modelId: string;
  readonly runtimeBackend: 'onnxruntime-web/webgpu';
  generate(input: {
    prompt: string;
    images?: Array<{ base64: string; width: number; height: number }>;
    audioPcm16k?: Int16Array;
    generationMode?: 'text' | 'audio' | 'interleaved';
    maxNewTokens?: number;
    temperature?: number;
  }): AsyncIterable<{
    textDelta?: string;
    audioPcm24k?: Int16Array;
    done?: boolean;
  }>;
  dispose?(): Promise<void>;
}

export interface WebGpuLfm3OmniOptions {
  /** Optional factory that loads `onnxruntime-web/webgpu` + `Lfm3OmniForConditionalGeneration`. */
  modelFactory?: (modelId: string) => Promise<Lfm3OmniForConditionalGeneration>;
}

export class WebGpuLfm3OmniAdapter implements ModelAdapter {
  readonly config: ProviderConfig;
  private readonly modelFactory?: WebGpuLfm3OmniOptions['modelFactory'];
  private instance?: Lfm3OmniForConditionalGeneration;

  constructor(config?: Partial<ProviderConfig>, opts: WebGpuLfm3OmniOptions = {}) {
    this.config = createDefaultProviderConfig('webgpu-browser', config);
    this.modelFactory = opts.modelFactory;
  }

  static async isWebGpuAvailable(): Promise<boolean> {
    const nav = (
      globalThis as {
        navigator?: { gpu?: { requestAdapter?: () => Promise<unknown | null> } };
      }
    ).navigator;
    if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') {
      return false;
    }
    try {
      const adapter = await nav.gpu.requestAdapter();
      return Boolean(adapter);
    } catch {
      return false;
    }
  }

  async listModels(): Promise<DiscoveredModel[]> {
    return getProviderCatalogEntry('webgpu-browser').defaultModels;
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    if (this.modelFactory) {
      return { ok: true, latencyMs: Date.now() - start };
    }
    const available = await WebGpuLfm3OmniAdapter.isWebGpuAvailable();
    return available
      ? { ok: true, latencyMs: Date.now() - start }
      : {
          ok: false,
          latencyMs: Date.now() - start,
          error: 'WebGPU (navigator.gpu) is unavailable in this environment',
        };
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    try {
      if (!this.instance) {
        if (!this.modelFactory) {
          yield {
            type: 'error',
            error: {
              code: 'WEBGPU_LOADER_UNCONFIGURED',
              message:
                'WebGPU LFM3-Omni requires onnxruntime-web/webgpu Lfm3OmniForConditionalGeneration modelFactory (do not use Transformers.js auto-loader).',
              retryable: false,
            },
          };
          return;
        }
        this.instance = await this.modelFactory(params.model);
      }

      const textParts: string[] = [];
      const images: Array<{ base64: string; width: number; height: number }> = [];
      for (const m of params.messages) {
        for (const p of m.content) {
          if (p.type === 'text') textParts.push(`${m.role}: ${p.text}`);
          else if (p.type === 'image') {
            images.push({ base64: p.base64, width: p.width, height: p.height });
          }
        }
      }

      const mode: 'text' | 'audio' | 'interleaved' =
        params.responseModalities?.includes('audio') ? 'interleaved' : 'text';

      let fullText = '';
      for await (const step of this.instance.generate({
        prompt: textParts.join('\n'),
        images,
        generationMode: mode,
        maxNewTokens: params.maxTokens ?? 512,
        temperature: params.temperature ?? 0,
      })) {
        if (params.signal?.aborted) return;
        if (step.textDelta) {
          fullText += step.textDelta;
          yield { type: 'text_delta', text: step.textDelta };
        }
        if (step.audioPcm24k && step.audioPcm24k.length > 0) {
          yield {
            type: 'audio_delta',
            audioPcmBase64: pcm16ToBase64(step.audioPcm24k),
          };
        }
      }

      const actions = parseJsonActionFallback(fullText, params.screenContext, 'normalized-1000');
      for (const action of actions) {
        yield { type: 'computer_action', action };
      }

      yield { type: 'done' };
    } catch (err) {
      yield {
        type: 'error',
        error: {
          code: 'WEBGPU_INFERENCE_ERROR',
          message: err instanceof Error ? err.message : String(err),
          retryable: false,
        },
      };
    }
  }
}
