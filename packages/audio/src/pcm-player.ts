/**
 * Zero-Glitch 24 kHz (and arbitrary sample-rate) Streaming Speech Playback Ring Buffer.
 *
 * Features:
 * - Configurable jitter-buffer lead time (default 40 ms) to prevent hardware underruns
 * - Click-free 3 ms raised-cosine (Hann) micro-fade edges with zero-ripple crossfade overlap
 * - Sub-5 ms barge-in cutoff (`stopImmediately()`): 3 ms exponential ramp + immediate source flush
 * - Injectable Web Audio context abstraction for 100% browser safety AND deterministic Vitest coverage
 */

import { AUDIO_SAMPLE_RATES } from '@libredive/shared';
import { base64ToPcm16, int16ToFloat32 } from './pcm-utils.js';

// ============================================================================
// Minimal Browser-Compatible Web Audio Interfaces (Allows Pure-TS Test Mocks)
// ============================================================================

export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): AudioParamLike;
  linearRampToValueAtTime(value: number, endTime: number): AudioParamLike;
  exponentialRampToValueAtTime(value: number, endTime: number): AudioParamLike;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): AudioParamLike;
  cancelScheduledValues(cancelTime: number): AudioParamLike;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): AudioNodeLike;
  disconnect(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface AudioBufferLike {
  readonly sampleRate: number;
  readonly length: number;
  readonly duration: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  onended: (() => void) | null;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state: AudioContextState | string;
  readonly destination: AudioNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
  createGain(): GainNodeLike;
  createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): AudioBufferLike;
  createBufferSource(): AudioBufferSourceNodeLike;
}

// ============================================================================
// Pure-TS Click-Free Micro-Fade Helper
// ============================================================================

/**
 * Applies raised-cosine (Hann) micro-fade edges to a Float32 PCM buffer in-place.
 * Because `0.5*(1 - cos(pi*u)) + 0.5*(1 + cos(pi*u)) === 1`, overlapping consecutive
 * chunks by `fadeMs` sums to unity (0 dB amplitude ripple) while eliminating clicks
 * at stream starts, stops, underruns, and TTS sentence boundaries.
 */
export function applyMicroFadeEdges(
  samples: Float32Array,
  sampleRateHz: number,
  fadeMs = 3,
): Float32Array {
  const len = samples.length;
  if (len < 4 || fadeMs <= 0 || sampleRateHz <= 0) return samples;

  const requestedSamples = Math.round((sampleRateHz * fadeMs) / 1000);
  const fadeSamples = Math.min(requestedSamples, Math.floor(len / 4));
  if (fadeSamples < 1) return samples;

  const denom = Math.max(1, fadeSamples - 1);
  for (let i = 0; i < fadeSamples; i++) {
    // Raised-cosine fade-in: 0 at i=0 -> 1 at i=fadeSamples-1
    const u = i / denom;
    const gainIn = 0.5 * (1 - Math.cos(Math.PI * u));
    samples[i] = (samples[i] ?? 0) * gainIn + 0;

    // Exact complementary fade-out: 1 at len-fadeSamples -> 0 at len-1
    // Guarantees fadeIn[i] + fadeOut[len - fadeSamples + i] === 1.0 identically!
    const gainOut = 0.5 * (1 + Math.cos(Math.PI * u));
    const outIdx = len - fadeSamples + i;
    samples[outIdx] = (samples[outIdx] ?? 0) * gainOut + 0;
  }

  return samples;
}

// ============================================================================
// Streaming Speech Playback Ring Buffer
// ============================================================================

export interface PcmStreamPlayerOptions {
  /** Default sample rate when enqueueing chunks without an explicit rate. Default: 24000 Hz. */
  defaultSampleRateHz?: number;
  /** Jitter-buffer lead time before starting a new burst. Default: 40 ms. */
  jitterBufferMs?: number;
  /** Click-free micro-fade duration at chunk edges. Default: 3 ms. */
  edgeFadeMs?: number;
  /** Barge-in exponential fade-out duration. Must stay < 5 ms. Default: 3 ms. */
  bargeInFadeMs?: number;
  /** Initial output volume [0..1]. Default: 1.0. */
  volume?: number;
  /** Initial muted state. Default: false. */
  muted?: boolean;
  /** Optional custom or mocked AudioContext instance/factory. */
  audioContext?: AudioContextLike;
  createAudioContext?: (sampleRateHz: number) => AudioContextLike;
  /** Optional callback fired whenever playback transitions between idle and playing. */
  onPlaybackStateChange?: (state: PcmPlaybackState) => void;
}

export interface PcmPlaybackState {
  isPlaying: boolean;
  bufferedMs: number;
  chunksPlayed: number;
  totalSamples: number;
  activeSources: number;
  sampleRateHz: number;
  volume: number;
  muted: boolean;
}

export interface BargeInResult {
  flushedSources: number;
  fadeMs: number;
  elapsedMs: number;
}

interface ScheduledSourceEntry {
  source: AudioBufferSourceNodeLike;
  generationId: number;
  startTime: number;
  endTime: number;
  samples: number;
}

const GAIN_EPSILON = 0.0001; // -80 dB floor for click-free exponentialRampToValueAtTime

export class PcmStreamPlayer {
  private readonly defaultSampleRateHz: number;
  private readonly jitterBufferSec: number;
  private readonly edgeFadeMs: number;
  private readonly bargeInFadeMs: number;
  private readonly options: PcmStreamPlayerOptions;

  private ctx: AudioContextLike | null = null;
  private masterGain: GainNodeLike | null = null;
  private generationGain: GainNodeLike | null = null;
  private generationId = 0;

  private activeSources = new Set<ScheduledSourceEntry>();
  private nextPlayTime = 0;
  private lastSampleRateHz: number;
  private chunksPlayed = 0;
  private totalSamples = 0;
  private volume: number;
  private muted: boolean;
  private wasPlaying = false;

  constructor(options: PcmStreamPlayerOptions = {}) {
    this.options = options;
    this.defaultSampleRateHz =
      options.defaultSampleRateHz ?? AUDIO_SAMPLE_RATES.lfm3OmniOutputHz;
    this.lastSampleRateHz = this.defaultSampleRateHz;
    this.jitterBufferSec = Math.max(0, (options.jitterBufferMs ?? 40) / 1000);
    this.edgeFadeMs = Math.max(0, Math.min(10, options.edgeFadeMs ?? 3));
    this.bargeInFadeMs = Math.max(1, Math.min(4.5, options.bargeInFadeMs ?? 3));
    this.volume = Math.max(0, Math.min(1, options.volume ?? 1));
    this.muted = options.muted ?? false;

    if (options.audioContext) {
      this.attachContext(options.audioContext);
    }
  }

  private attachContext(ctx: AudioContextLike): void {
    this.ctx = ctx;
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.muted ? GAIN_EPSILON : Math.max(GAIN_EPSILON, this.volume);
    this.masterGain.connect(ctx.destination);
    this.generationGain = this.createFreshGenerationGain();
  }

  private createFreshGenerationGain(): GainNodeLike {
    if (!this.ctx || !this.masterGain) {
      throw new Error('AudioContext not initialized');
    }
    const g = this.ctx.createGain();
    g.gain.value = 1;
    g.connect(this.masterGain);
    return g;
  }

  private ensureContext(): AudioContextLike | null {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    }

    if (this.options.createAudioContext) {
      const ctx = this.options.createAudioContext(this.defaultSampleRateHz);
      this.attachContext(ctx);
      return ctx;
    }

    const AudioCtxCtor =
      typeof globalThis !== 'undefined'
        ? (globalThis.AudioContext ??
            (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext)
        : undefined;

    if (!AudioCtxCtor) {
      return null;
    }

    const ctx = new AudioCtxCtor({ sampleRate: this.defaultSampleRateHz }) as unknown as AudioContextLike;
    this.attachContext(ctx);
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    return ctx;
  }

  /** Lazily unlocks / resumes the AudioContext on first user gesture. */
  async unlock(): Promise<boolean> {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return true;
  }

  /** Decodes base64 PCM16 and schedules it for zero-glitch streaming playback. */
  enqueueBase64(pcm16Base64: string, sampleRateHz = this.defaultSampleRateHz): boolean {
    if (!pcm16Base64) return false;
    const pcm16 = base64ToPcm16(pcm16Base64);
    return this.enqueuePcm16(pcm16, sampleRateHz);
  }

  /** Schedules a mono Int16Array PCM16 chunk at 24 kHz (or any arbitrary sample rate). */
  enqueuePcm16(pcm16: Int16Array, sampleRateHz = this.defaultSampleRateHz): boolean {
    if (pcm16.length === 0) return false;
    if (sampleRateHz <= 0) {
      throw new Error(`Invalid playback sampleRateHz: ${sampleRateHz}`);
    }

    const ctx = this.ensureContext();
    if (!ctx || !this.generationGain) return false;

    this.lastSampleRateHz = sampleRateHz;

    const floatSamples = int16ToFloat32(pcm16);
    applyMicroFadeEdges(floatSamples, sampleRateHz, this.edgeFadeMs);

    const buffer = ctx.createBuffer(1, floatSamples.length, sampleRateHz);
    buffer.getChannelData(0).set(floatSamples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.generationGain);

    const now = ctx.currentTime;
    const fadeSec =
      floatSamples.length >= 4
        ? Math.min(
            this.edgeFadeMs / 1000,
            Math.floor(floatSamples.length / 4) / sampleRateHz,
          )
        : 0;

    let startTime: number;
    if (this.nextPlayTime <= now + 0.002) {
      // Starting from idle or after underrun -> apply jitter-buffer lead time (default 40 ms)
      startTime = now + this.jitterBufferSec;
    } else {
      // Contiguous stream -> overlap by raised-cosine micro-fade window for 0dB seamless splice
      startTime = Math.max(now, this.nextPlayTime - fadeSec);
    }

    const durationSec = floatSamples.length / sampleRateHz;
    const endTime = startTime + durationSec;
    this.nextPlayTime = endTime;

    const entry: ScheduledSourceEntry = {
      source,
      generationId: this.generationId,
      startTime,
      endTime,
      samples: floatSamples.length,
    };

    this.activeSources.add(entry);
    this.chunksPlayed++;
    this.totalSamples += floatSamples.length;

    source.onended = () => {
      this.activeSources.delete(entry);
      try {
        source.disconnect();
      } catch {
        // Ignore already disconnected node
      }
      this.notifyIfStateChanged();
    };

    source.start(startTime);
    this.notifyIfStateChanged();
    return true;
  }

  /**
   * Instant `< 5 ms` barge-in cutoff:
   * Immediately ramps the active voice generation down exponentially over `3 ms`
   * to `-80 dB` (click-free!), schedules hard stops on all queued sources, clears
   * the playback queue, and readies a clean fresh generation for the next utterance.
   */
  stopImmediately(): BargeInResult {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const flushedSources = this.activeSources.size;

    if (!this.ctx || !this.generationGain) {
      this.activeSources.clear();
      this.nextPlayTime = 0;
      this.notifyIfStateChanged();
      const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return { flushedSources, fadeMs: this.bargeInFadeMs, elapsedMs: Math.max(0, t1 - t0) };
    }

    const now = this.ctx.currentTime;
    const fadeSec = this.bargeInFadeMs / 1000; // 3 ms default (< 5 ms contract!)
    const stopAt = now + fadeSec + 0.0005;

    // 1. Ramp out the retiring generation cleanly in 3 ms
    const retiringGain = this.generationGain;
    try {
      retiringGain.gain.cancelScheduledValues(now);
      retiringGain.gain.setValueAtTime(
        Math.max(GAIN_EPSILON, retiringGain.gain.value),
        now,
      );
      retiringGain.gain.exponentialRampToValueAtTime(GAIN_EPSILON, now + fadeSec);
    } catch {
      // Fallback if mock/browser rejects ramp
      retiringGain.gain.value = GAIN_EPSILON;
    }

    // 2. Stop every queued / playing AudioBufferSourceNode & detach from active set
    const toStop = Array.from(this.activeSources);
    this.activeSources.clear();
    for (const entry of toStop) {
      entry.source.onended = null;
      try {
        entry.source.stop(stopAt);
      } catch {
        // Ignore if source already ended
      }
    }

    // 3. Immediately rotate to a clean generation so next response can start right away
    this.generationId++;
    this.generationGain = this.createFreshGenerationGain();
    this.nextPlayTime = 0;

    this.notifyIfStateChanged();
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      flushedSources,
      fadeMs: this.bargeInFadeMs,
      elapsedMs: Math.max(0, t1 - t0),
    };
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.applyMasterGain();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.muted ? GAIN_EPSILON : Math.max(GAIN_EPSILON, this.volume);
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(target, now, 0.015);
    } catch {
      this.masterGain.gain.value = target;
    }
  }

  getPlaybackState(): PcmPlaybackState {
    const now = this.ctx?.currentTime ?? 0;
    const remainingSec = Math.max(0, this.nextPlayTime - now);
    const bufferedMs = this.activeSources.size > 0 ? Math.round(remainingSec * 1000 * 100) / 100 : 0;
    const isPlaying = this.activeSources.size > 0 && remainingSec > 0.0005;

    return {
      isPlaying,
      bufferedMs,
      chunksPlayed: this.chunksPlayed,
      totalSamples: this.totalSamples,
      activeSources: this.activeSources.size,
      sampleRateHz: this.lastSampleRateHz,
      volume: this.volume,
      muted: this.muted,
    };
  }

  private notifyIfStateChanged(): void {
    const state = this.getPlaybackState();
    if (state.isPlaying !== this.wasPlaying) {
      this.wasPlaying = state.isPlaying;
      this.options.onPlaybackStateChange?.(state);
    }
  }

  async dispose(): Promise<void> {
    this.stopImmediately();
    if (this.ctx && !this.options.audioContext) {
      try {
        await this.ctx.close();
      } catch {
        // Ignore
      }
    }
    this.ctx = null;
    this.masterGain = null;
    this.generationGain = null;
  }
}
