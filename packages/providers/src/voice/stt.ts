import { AUDIO_SAMPLE_RATES, type STTAdapter } from '@libredive/shared';
import {
  createTimeoutSignal,
  encodeWavFromPcm16,
  joinUrl,
  redactSecrets,
  resolveEnvVar,
} from '../utils/isomorphic.js';
import { concatPcm16, resamplePcm16 } from './pcm.js';

export interface WhisperHttpSttOptions {
  id?: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  apiKeyEnvVar?: string;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
}

/**
 * Shared multipart/form-data Whisper transcription client for both Groq Cloud
 * (`whisper-large-v3-turbo`) and local OpenAI-compatible servers (`whisper.cpp`,
 * `faster-whisper`, `mlx-audio`, `LocalAI`).
 */
export class OpenAICompatWhisperSTT implements STTAdapter {
  readonly id: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey?: string;
  private readonly apiKeyEnvVar?: string;
  private readonly timeoutMs: number;
  private readonly extraHeaders: Record<string, string>;

  constructor(opts: WhisperHttpSttOptions) {
    this.id = opts.id ?? `whisper-${opts.model}`;
    this.baseUrl = opts.baseUrl;
    this.model = opts.model;
    this.apiKey = opts.apiKey;
    this.apiKeyEnvVar = opts.apiKeyEnvVar;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.extraHeaders = opts.extraHeaders ?? {};
  }

  async transcribe(
    pcm16: Int16Array,
    sampleRateHz: number,
    languageHint?: string,
  ): Promise<{ text: string; latencyMs: number }> {
    const start = Date.now();
    const resampled = resamplePcm16(pcm16, sampleRateHz, AUDIO_SAMPLE_RATES.sileroVadHz);
    const wavBytes = encodeWavFromPcm16(resampled, AUDIO_SAMPLE_RATES.sileroVadHz, 1);

    const form = new FormData();
    const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
    form.append('file', blob, 'speech.wav');
    form.append('model', this.model);
    form.append('response_format', 'json');
    if (languageHint) {
      form.append('language', languageHint);
    }

    const headers: Record<string, string> = { ...this.extraHeaders };
    const key = this.apiKey ?? resolveEnvVar(this.apiKeyEnvVar);
    if (key) {
      headers.Authorization = `Bearer ${key}`;
    }

    const { signal, cleanup } = createTimeoutSignal(this.timeoutMs);
    try {
      const res = await fetch(joinUrl(this.baseUrl, '/audio/transcriptions'), {
        method: 'POST',
        headers,
        body: form,
        signal,
      });
      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(
          `Whisper STT failed (${res.status}): ${redactSecrets(bodyText, [this.apiKey, key])}`,
        );
      }
      const data = (await res.json()) as { text?: string };
      return {
        text: (data.text ?? '').trim(),
        latencyMs: Date.now() - start,
      };
    } finally {
      cleanup();
    }
  }
}

/**
 * Groq LPU ultra-fast Whisper Large v3 Turbo (~150 ms latency, generous free tier).
 */
export class GroqWhisperSTT extends OpenAICompatWhisperSTT {
  constructor(opts: { apiKey?: string; baseUrl?: string; model?: string; timeoutMs?: number } = {}) {
    super({
      id: 'groq-whisper-large-v3-turbo',
      baseUrl: opts.baseUrl ?? 'https://api.groq.com/openai/v1',
      model: opts.model ?? 'whisper-large-v3-turbo',
      apiKey: opts.apiKey,
      apiKeyEnvVar: 'GROQ_API_KEY',
      timeoutMs: opts.timeoutMs ?? 15_000,
    });
  }
}

/**
 * Local OpenAI-compatible Whisper server (`whisper.cpp`, `faster-whisper`, `mlx-audio`, `LocalAI`).
 */
export class LocalWhisperSTT extends OpenAICompatWhisperSTT {
  constructor(
    opts: { baseUrl?: string; model?: string; apiKey?: string; timeoutMs?: number } = {},
  ) {
    super({
      id: 'local-whisper-stt',
      baseUrl: opts.baseUrl ?? 'http://127.0.0.1:8000/v1',
      model: opts.model ?? 'whisper-large-v3-turbo',
      apiKey: opts.apiKey,
      timeoutMs: opts.timeoutMs ?? 30_000,
    });
  }
}

export interface MoonshineRunner {
  transcribePcm16(pcm16k: Int16Array, languageHint?: string): Promise<string>;
}

export interface MoonshineSttOptions {
  baseUrl?: string;
  model?: string;
  runner?: MoonshineRunner;
  timeoutMs?: number;
}

/**
 * Moonshine v2 streaming ergodic STT adapter.
 * Supports either an in-process ONNX/WASM `runner` or a local Moonshine HTTP endpoint
 * (`POST /transcribe` or OpenAI-compat `/v1/audio/transcriptions`), plus incremental streaming!
 */
export class MoonshineSTT implements STTAdapter {
  readonly id = 'moonshine-v2';
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly runner?: MoonshineRunner;
  private readonly timeoutMs: number;

  constructor(opts: MoonshineSttOptions = {}) {
    this.baseUrl = opts.baseUrl ?? 'http://127.0.0.1:8000/v1';
    this.model = opts.model ?? 'moonshine-v2-base';
    this.runner = opts.runner;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async transcribe(
    pcm16: Int16Array,
    sampleRateHz: number,
    languageHint?: string,
  ): Promise<{ text: string; latencyMs: number }> {
    const start = Date.now();
    const pcm16k = resamplePcm16(pcm16, sampleRateHz, AUDIO_SAMPLE_RATES.moonshineSttHz);

    if (this.runner) {
      const text = await this.runner.transcribePcm16(pcm16k, languageHint);
      return { text: text.trim(), latencyMs: Date.now() - start };
    }

    const wavBytes = encodeWavFromPcm16(pcm16k, AUDIO_SAMPLE_RATES.moonshineSttHz, 1);
    const form = new FormData();
    form.append('file', new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' }), 'moonshine.wav');
    form.append('model', this.model);
    if (languageHint) form.append('language', languageHint);

    const { signal, cleanup } = createTimeoutSignal(this.timeoutMs);
    try {
      const res = await fetch(joinUrl(this.baseUrl, '/audio/transcriptions'), {
        method: 'POST',
        body: form,
        signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Moonshine STT failed (${res.status}): ${body}`);
      }
      const json = (await res.json()) as { text?: string };
      return { text: (json.text ?? '').trim(), latencyMs: Date.now() - start };
    } finally {
      cleanup();
    }
  }

  async *streamTranscribe(
    pcmStream: AsyncIterable<Int16Array>,
    sampleRateHz: number,
  ): AsyncIterable<{ partial: string; isFinal: boolean }> {
    const accumulated: Int16Array[] = [];
    let samplesSincePartial = 0;
    const partialStride = Math.max(1, Math.round(sampleRateHz * 0.4));

    for await (const chunk of pcmStream) {
      accumulated.push(chunk);
      samplesSincePartial += chunk.length;
      if (samplesSincePartial >= partialStride) {
        samplesSincePartial = 0;
        const merged = concatPcm16(accumulated);
        const { text } = await this.transcribe(merged, sampleRateHz);
        if (text) {
          yield { partial: text, isFinal: false };
        }
      }
    }

    if (accumulated.length > 0) {
      const merged = concatPcm16(accumulated);
      const { text } = await this.transcribe(merged, sampleRateHz);
      yield { partial: text, isFinal: true };
    }
  }
}

interface BrowserSpeechRecognitionEvent {
  results: ArrayLike<{
    isFinal: boolean;
    0?: { transcript?: string };
  }>;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

/**
 * Zero-download browser Web Speech API STT fallback.
 * Uses `SpeechRecognition` / `webkitSpeechRecognition` in browsers.
 */
export class WebSpeechSTT implements STTAdapter {
  readonly id = 'web-speech-stt';

  static isSupported(): boolean {
    const g = globalThis as {
      SpeechRecognition?: unknown;
      webkitSpeechRecognition?: unknown;
    };
    return typeof g.SpeechRecognition === 'function' || typeof g.webkitSpeechRecognition === 'function';
  }

  async transcribe(
    _pcm16: Int16Array,
    _sampleRateHz: number,
    languageHint = 'en-US',
  ): Promise<{ text: string; latencyMs: number }> {
    const start = Date.now();
    const g = globalThis as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const Ctor = g.SpeechRecognition ?? g.webkitSpeechRecognition;
    if (!Ctor) {
      throw new Error('WebSpeechSTT is only available in browser environments with SpeechRecognition');
    }

    const text = await new Promise<string>((resolve, reject) => {
      const recognition = new Ctor();
      recognition.lang = languageHint;
      recognition.interimResults = false;
      recognition.continuous = false;
      let transcript = '';

      recognition.onresult = (ev) => {
        for (let i = 0; i < ev.results.length; i++) {
          const item = ev.results[i];
          if (item?.[0]?.transcript) {
            transcript += item[0].transcript;
          }
        }
      };
      recognition.onerror = (ev) => {
        reject(new Error(`WebSpeechSTT error: ${ev.error ?? 'unknown'}`));
      };
      recognition.onend = () => {
        resolve(transcript.trim());
      };
      recognition.start();
    });

    return { text, latencyMs: Date.now() - start };
  }
}
