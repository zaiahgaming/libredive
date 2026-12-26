import {
  AUDIO_SAMPLE_RATES,
  type ChatMessage,
  type ModelAdapter,
  type ProviderKind,
  type RealtimeConnectOptions,
  type RealtimeVoiceAdapter,
  type RealtimeVoiceEvent,
  type STTAdapter,
  type TTSAdapter,
} from '@libredive/shared';
import { AsyncEventQueue, bytesToBase64 } from '../utils/isomorphic.js';
import { computePcm16Rms, concatPcm16, resamplePcm16 } from './pcm.js';

export interface ModularVoiceCascadeOptions {
  stt: STTAdapter;
  modelAdapter: ModelAdapter;
  tts: TTSAdapter;
  vadEnergyThreshold?: number;
  silenceFramesToCommit?: number;
}

/**
 * Wraps ANY non-omni LLM (`ModelAdapter`) + modular `STTAdapter` + `TTSAdapter`
 * into a full `RealtimeVoiceAdapter` with energy-based VAD, barge-in interruption,
 * live screen-frame attachment, and sentence-streamed TTS output.
 */
export class ModularVoiceCascadeAdapter implements RealtimeVoiceAdapter {
  readonly kind: ProviderKind;
  private readonly stt: STTAdapter;
  private readonly modelAdapter: ModelAdapter;
  private readonly tts: TTSAdapter;
  private readonly vadThreshold: number;
  private readonly silenceFramesToCommit: number;

  private readonly queue = new AsyncEventQueue<RealtimeVoiceEvent>();
  private connectOpts?: RealtimeConnectOptions;
  private history: ChatMessage[] = [];
  private latestFrame?: { base64: string; width: number; height: number };

  private speechChunks: Int16Array[] = [];
  private speakingUser = false;
  private silentFrameCount = 0;
  private activeAbort?: AbortController;
  private closed = false;

  constructor(opts: ModularVoiceCascadeOptions) {
    this.stt = opts.stt;
    this.modelAdapter = opts.modelAdapter;
    this.tts = opts.tts;
    this.kind = opts.modelAdapter.config.kind;
    this.vadThreshold = opts.vadEnergyThreshold ?? 0.02;
    this.silenceFramesToCommit = opts.silenceFramesToCommit ?? 8;
  }

  async connect(opts: RealtimeConnectOptions): Promise<void> {
    this.connectOpts = opts;
    this.closed = false;
    this.history = [{ role: 'system', content: [{ type: 'text', text: opts.systemPrompt }] }];
    this.queue.push({ type: 'session_ready' });
  }

  sendAudioPcm(pcm16: Int16Array, sampleRateHz: number): void {
    if (this.closed || pcm16.length === 0) return;
    const pcm16k = resamplePcm16(pcm16, sampleRateHz, AUDIO_SAMPLE_RATES.sileroVadHz);
    const rms = computePcm16Rms(pcm16k);

    if (rms >= this.vadThreshold) {
      if (!this.speakingUser) {
        this.speakingUser = true;
        this.silentFrameCount = 0;
        // Instant barge-in: cancel in-flight LLM/TTS response
        this.interruptResponse();
        this.queue.push({ type: 'speech_started' });
      }
      this.speechChunks.push(pcm16k);
    } else if (this.speakingUser) {
      this.speechChunks.push(pcm16k);
      this.silentFrameCount++;
      if (this.silentFrameCount >= this.silenceFramesToCommit) {
        this.speakingUser = false;
        this.silentFrameCount = 0;
        const utterance = concatPcm16(this.speechChunks);
        this.speechChunks = [];
        this.queue.push({ type: 'speech_stopped' });
        void this.handleUtterance(utterance);
      }
    }
  }

  /**
   * Explicitly flushes buffered user audio (useful for push-to-talk release or deterministic tests).
   */
  async commitAudioBuffer(): Promise<void> {
    if (this.speechChunks.length === 0) return;
    this.speakingUser = false;
    this.silentFrameCount = 0;
    const utterance = concatPcm16(this.speechChunks);
    this.speechChunks = [];
    this.queue.push({ type: 'speech_stopped' });
    await this.handleUtterance(utterance);
  }

  sendVideoFrame(jpegBytes: Uint8Array, width: number, height: number): void {
    this.latestFrame = {
      base64: bytesToBase64(jpegBytes),
      width,
      height,
    };
  }

  sendText(text: string): void {
    if (this.closed) return;
    void this.runModelTurn(text);
  }

  sendToolResult(callId: string, _name: string, result: unknown): void {
    if (this.closed) return;
    this.history.push({
      role: 'tool',
      content: [
        {
          type: 'tool_result',
          toolCallId: callId,
          content: typeof result === 'string' ? result : JSON.stringify(result),
        },
      ],
    });
    void this.runModelTurn(undefined);
  }

  interruptResponse(): void {
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
      this.queue.push({ type: 'interrupted' });
    }
  }

  events(): AsyncIterable<RealtimeVoiceEvent> {
    return this.queue;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.interruptResponse();
    this.queue.close();
  }

  private async handleUtterance(pcm16k: Int16Array): Promise<void> {
    try {
      const { text } = await this.stt.transcribe(pcm16k, AUDIO_SAMPLE_RATES.sileroVadHz);
      if (!text) return;
      this.queue.push({ type: 'input_transcript_delta', text });
      await this.runModelTurn(text);
    } catch (err) {
      this.queue.push({
        type: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async runModelTurn(userText?: string): Promise<void> {
    if (!this.connectOpts) return;

    if (userText !== undefined) {
      const parts: ChatMessage['content'] = [{ type: 'text', text: userText }];
      if (this.latestFrame) {
        parts.unshift({
          type: 'image',
          base64: this.latestFrame.base64,
          mimeType: 'image/jpeg',
          width: this.latestFrame.width,
          height: this.latestFrame.height,
        });
      }
      this.history.push({ role: 'user', content: parts });
    }

    const abort = new AbortController();
    this.activeAbort = abort;

    const textChunks: string[] = [];
    const textQueue = new AsyncEventQueue<string>();

    const ttsTask = (async () => {
      try {
        for await (const pcm of this.tts.synthesizeStream(textQueue, {
          voice: this.connectOpts?.voice,
          signal: abort.signal,
        })) {
          if (abort.signal.aborted) break;
          this.queue.push({
            type: 'output_audio_pcm',
            pcm,
            sampleRateHz: this.tts.outputSampleRateHz,
          });
        }
      } catch (err) {
        if (!abort.signal.aborted) {
          this.queue.push({
            type: 'error',
            error: `TTS error: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
    })();

    try {
      for await (const chunk of this.modelAdapter.streamTurn({
        model: this.connectOpts.model,
        messages: this.history,
        tools: this.connectOpts.tools,
        signal: abort.signal,
      })) {
        if (abort.signal.aborted) break;
        if (chunk.type === 'text_delta' && chunk.text) {
          textChunks.push(chunk.text);
          textQueue.push(chunk.text);
          this.queue.push({ type: 'output_transcript_delta', text: chunk.text });
        } else if (chunk.type === 'tool_call' && chunk.toolCall) {
          this.queue.push({
            type: 'tool_call',
            toolCall: {
              id: chunk.toolCall.id,
              name: chunk.toolCall.name,
              arguments: chunk.toolCall.arguments,
            },
          });
        } else if (chunk.type === 'error' && chunk.error) {
          this.queue.push({ type: 'error', error: chunk.error.message });
        }
      }
    } catch (err) {
      if (!abort.signal.aborted) {
        this.queue.push({
          type: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      textQueue.close();
      await ttsTask;
      if (textChunks.length > 0) {
        this.history.push({
          role: 'assistant',
          content: [{ type: 'text', text: textChunks.join('') }],
        });
      }
      if (!abort.signal.aborted) {
        this.queue.push({ type: 'turn_complete' });
      }
    }
  }
}
