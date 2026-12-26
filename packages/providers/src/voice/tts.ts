import {
  AUDIO_SAMPLE_RATES,
  LOCAL_PROVIDER_PORTS,
  type TTSAdapter,
} from '@libredive/shared';
import {
  createTimeoutSignal,
  decodeWavToPcm16,
  joinUrl,
} from '../utils/isomorphic.js';
import { chunkPcm16, resamplePcm16 } from './pcm.js';

/**
 * Splits a streaming token/text iterator into crisp sentences for minimal TTS TTFB.
 */
export async function* splitTextIntoSentences(
  textStream: AsyncIterable<string>,
): AsyncIterable<string> {
  let buffer = '';
  for await (const chunk of textStream) {
    buffer += chunk;
    let boundary = findSentenceBoundary(buffer);
    while (boundary >= 0) {
      const sentence = buffer.slice(0, boundary + 1).trim();
      buffer = buffer.slice(boundary + 1);
      if (sentence.length > 0) {
        yield sentence;
      }
      boundary = findSentenceBoundary(buffer);
    }
  }
  const tail = buffer.trim();
  if (tail.length > 0) {
    yield tail;
  }
}

function findSentenceBoundary(text: string): number {
  const match = /[.!?\n](?:\s|$)/.exec(text);
  return match ? match.index : -1;
}

/**
 * Liquid AI LFM3-Omni-2B TTS via `llama serve` (`POST /tts` or fallback `POST /v1/audio/speech`).
 * Always outputs 24 kHz mono PCM16 chunks.
 */
export class Lfm3OmniTTS implements TTSAdapter {
  readonly id = 'lfm3-omni-tts';
  readonly outputSampleRateHz = AUDIO_SAMPLE_RATES.lfm3OmniOutputHz;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly defaultVoice: string;
  private readonly timeoutMs: number;

  constructor(
    opts: {
      baseUrl?: string;
      model?: string;
      voice?: string;
      timeoutMs?: number;
    } = {},
  ) {
    this.baseUrl = opts.baseUrl ?? `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}`;
    this.model = opts.model ?? 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M';
    this.defaultVoice = opts.voice ?? 'female';
    this.timeoutMs = opts.timeoutMs ?? 25_000;
  }

  async *synthesizeStream(
    textStream: AsyncIterable<string>,
    opts?: { voice?: string; speed?: number; signal?: AbortSignal },
  ): AsyncIterable<Int16Array> {
    const voice = opts?.voice ?? this.defaultVoice;
    for await (const sentence of splitTextIntoSentences(textStream)) {
      if (opts?.signal?.aborted) return;
      const pcm = await this.synthesizeSentence(sentence, voice, opts?.speed ?? 1.0, opts?.signal);
      for (const frame of chunkPcm16(pcm, 2400)) {
        if (opts?.signal?.aborted) return;
        yield frame;
      }
    }
  }

  async synthesizeSentence(
    text: string,
    voice = this.defaultVoice,
    speed = 1.0,
    externalSignal?: AbortSignal,
  ): Promise<Int16Array> {
    const { signal, cleanup } = createTimeoutSignal(this.timeoutMs, externalSignal);
    try {
      const rootUrl = this.baseUrl.replace(/\/v1\/?$/, '');
      let res = await fetch(joinUrl(rootUrl, '/tts'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          input: text,
          text,
          voice,
          speed,
          response_format: 'wav',
        }),
        signal,
      });

      if (res.status === 404) {
        res = await fetch(joinUrl(rootUrl, '/v1/audio/speech'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.model,
            input: text,
            voice,
            speed,
            response_format: 'wav',
          }),
          signal,
        });
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Lfm3OmniTTS failed (${res.status}): ${errText}`);
      }

      const bytes = new Uint8Array(await res.arrayBuffer());
      const decoded = decodeWavToPcm16(bytes, this.outputSampleRateHz);
      return resamplePcm16(decoded.pcm, decoded.sampleRateHz, this.outputSampleRateHz);
    } finally {
      cleanup();
    }
  }
}

export interface KokoroJsSplitterStream {
  push(text: string): void;
  close(): void;
}

export interface KokoroJsInstance {
  createTextSplitterStream?: () => KokoroJsSplitterStream;
  stream(
    splitter: KokoroJsSplitterStream,
    opts?: { voice?: string; speed?: number },
  ): AsyncIterable<{ audio?: { audio?: Float32Array; sampling_rate?: number } }>;
}

/**
 * Kokoro-82M TTS Adapter (Apache 2.0, 24 kHz natural speech).
 * Supports both:
 * 1) Local OpenAI-compatible HTTP (`Kokoro-FastAPI` / `mlx-audio` `/v1/audio/speech`)
 * 2) Browser `kokoro-js` runner — explicitly instantiating AND `.close()`ing `TextSplitterStream`
 *    (avoiding the verified hanging-iterator bug noted in NOTES.md!).
 */
export class KokoroTTS implements TTSAdapter {
  readonly id = 'kokoro-82m';
  readonly outputSampleRateHz = AUDIO_SAMPLE_RATES.kokoroTtsHz;
  private readonly baseUrl: string;
  private readonly defaultVoice: string;
  private readonly kokoroJs?: KokoroJsInstance;
  private readonly timeoutMs: number;

  constructor(
    opts: {
      baseUrl?: string;
      voice?: string;
      kokoroJs?: KokoroJsInstance;
      timeoutMs?: number;
    } = {},
  ) {
    this.baseUrl = opts.baseUrl ?? 'http://127.0.0.1:8880/v1';
    this.defaultVoice = opts.voice ?? 'af_heart';
    this.kokoroJs = opts.kokoroJs;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  async *synthesizeStream(
    textStream: AsyncIterable<string>,
    opts?: { voice?: string; speed?: number; signal?: AbortSignal },
  ): AsyncIterable<Int16Array> {
    const voice = opts?.voice ?? this.defaultVoice;
    const speed = opts?.speed ?? 1.0;

    if (this.kokoroJs && this.kokoroJs.createTextSplitterStream) {
      const splitter = this.kokoroJs.createTextSplitterStream();
      const feedPromise = (async () => {
        try {
          for await (const chunk of textStream) {
            if (opts?.signal?.aborted) break;
            splitter.push(chunk);
          }
        } finally {
          // CRITICAL: Always explicitly close TextSplitterStream to prevent hanging iterator!
          splitter.close();
        }
      })();

      for await (const segment of this.kokoroJs.stream(splitter, { voice, speed })) {
        if (opts?.signal?.aborted) break;
        const floatSamples = segment.audio?.audio;
        const sr = segment.audio?.sampling_rate ?? this.outputSampleRateHz;
        if (floatSamples && floatSamples.length > 0) {
          const pcm = float32ToPcm16(floatSamples);
          yield resamplePcm16(pcm, sr, this.outputSampleRateHz);
        }
      }
      await feedPromise;
      return;
    }

    for await (const sentence of splitTextIntoSentences(textStream)) {
      if (opts?.signal?.aborted) return;
      const { signal, cleanup } = createTimeoutSignal(this.timeoutMs, opts?.signal);
      try {
        const res = await fetch(joinUrl(this.baseUrl, '/audio/speech'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'kokoro',
            input: sentence,
            voice,
            speed,
            response_format: 'wav',
          }),
          signal,
        });
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          throw new Error(`KokoroTTS failed (${res.status}): ${body}`);
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const decoded = decodeWavToPcm16(bytes, this.outputSampleRateHz);
        const resampled = resamplePcm16(decoded.pcm, decoded.sampleRateHz, this.outputSampleRateHz);
        for (const frame of chunkPcm16(resampled, 2400)) {
          yield frame;
        }
      } finally {
        cleanup();
      }
    }
  }
}

/**
 * Pocket-TTS / Piper ultra-low-latency CPU TTS adapter (~71ms TTFB on 1 CPU core).
 */
export class PocketTTS implements TTSAdapter {
  readonly id = 'pocket-tts';
  readonly outputSampleRateHz = AUDIO_SAMPLE_RATES.kokoroTtsHz;
  private readonly baseUrl: string;
  private readonly defaultVoice: string;
  private readonly timeoutMs: number;

  constructor(opts: { baseUrl?: string; voice?: string; timeoutMs?: number } = {}) {
    this.baseUrl = opts.baseUrl ?? 'http://127.0.0.1:8001';
    this.defaultVoice = opts.voice ?? 'alba';
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  async *synthesizeStream(
    textStream: AsyncIterable<string>,
    opts?: { voice?: string; speed?: number; signal?: AbortSignal },
  ): AsyncIterable<Int16Array> {
    const voice = opts?.voice ?? this.defaultVoice;
    const speed = opts?.speed ?? 1.0;

    for await (const sentence of splitTextIntoSentences(textStream)) {
      if (opts?.signal?.aborted) return;
      const { signal, cleanup } = createTimeoutSignal(this.timeoutMs, opts?.signal);
      try {
        const res = await fetch(joinUrl(this.baseUrl, '/tts'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: sentence, voice, speed }),
          signal,
        });
        if (!res.ok) {
          const err = await res.text().catch(() => '');
          throw new Error(`PocketTTS failed (${res.status}): ${err}`);
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const decoded = decodeWavToPcm16(bytes, this.outputSampleRateHz);
        yield resamplePcm16(decoded.pcm, decoded.sampleRateHz, this.outputSampleRateHz);
      } finally {
        cleanup();
      }
    }
  }
}

interface BrowserSpeechSynthesisUtterance {
  rate: number;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
}

interface BrowserSpeechSynthesis {
  speak(utterance: BrowserSpeechSynthesisUtterance): void;
  cancel(): void;
}

/**
 * Browser Web Speech API (`window.speechSynthesis`) zero-download TTS fallback.
 * Speaks directly through browser audio output and emits a short silent PCM frame for pipeline sync.
 */
export class WebSpeechTTS implements TTSAdapter {
  readonly id = 'web-speech-tts';
  readonly outputSampleRateHz = AUDIO_SAMPLE_RATES.kokoroTtsHz;

  static isSupported(): boolean {
    const g = globalThis as {
      speechSynthesis?: BrowserSpeechSynthesis;
      SpeechSynthesisUtterance?: new (text: string) => BrowserSpeechSynthesisUtterance;
    };
    return Boolean(g.speechSynthesis && g.SpeechSynthesisUtterance);
  }

  async *synthesizeStream(
    textStream: AsyncIterable<string>,
    opts?: { voice?: string; speed?: number; signal?: AbortSignal },
  ): AsyncIterable<Int16Array> {
    const g = globalThis as {
      speechSynthesis?: BrowserSpeechSynthesis;
      SpeechSynthesisUtterance?: new (text: string) => BrowserSpeechSynthesisUtterance;
    };
    const synth = g.speechSynthesis;
    const Utterance = g.SpeechSynthesisUtterance;

    for await (const sentence of splitTextIntoSentences(textStream)) {
      if (opts?.signal?.aborted) {
        synth?.cancel();
        return;
      }
      if (synth && Utterance) {
        await new Promise<void>((resolve) => {
          const u = new Utterance(sentence);
          u.rate = opts?.speed ?? 1.0;
          u.onend = () => resolve();
          u.onerror = () => resolve();
          synth.speak(u);
        });
      }
      // Yield a lightweight sync frame (10ms silence at 24kHz)
      yield new Int16Array(240);
    }
  }
}

function float32ToPcm16(floats: Float32Array): Int16Array {
  const out = new Int16Array(floats.length);
  for (let i = 0; i < floats.length; i++) {
    const clamped = Math.max(-1, Math.min(1, floats[i] ?? 0));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}
