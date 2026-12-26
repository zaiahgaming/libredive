/**
 * Procedural Skydive Liquid-Glass UI Sound Effects (`@libredive/audio`).
 *
 * Synthesizes 7 zero-asset, zero-click tactile chimes using:
 * - Safe Master Bus: Voice -> SFX Bus -> DynamicsCompressorNode (soft limiter) -> Master Gain -> destination
 * - Exponential ADSR envelopes (floor 0.0001 = -80 dB, smooth 3–18 ms attacks, zero abrupt jumps)
 * - Gentle low-pass warmth & subtle stereo/harmonic shimmer
 * - Normalized strictly <= -12 dBFS (linear peak <= 0.251)
 * - Master `enabled`, `volume` [0..1], and `prefers-reduced-motion` / mute respect
 * - Dual engine: Live Web Audio graph + Pure-TS offline PCM renderer (`renderSfxPcm`)
 *
 * 100% browser / Electron / Vite-safe (zero node:* imports).
 */

import { float32ToInt16 } from './pcm-utils.js';

export const SFX_IDS = [
  'listenStart',
  'listenStop',
  'cloudBudSubmit',
  'actionClick',
  'guideCallout',
  'safetyConfirm',
  'emergencyStop',
] as const;

export type SfxId = (typeof SFX_IDS)[number];

/** -12 dBFS linear amplitude ceiling (~0.2511886). We target <= 0.245 for safety headroom. */
export const SFX_MAX_PEAK_LINEAR = Math.pow(10, -12 / 20); // 0.251188643150958
const TARGET_NORMALIZED_PEAK = 0.235; // -12.58 dBFS (comfortably <= -12 dBFS)
const GAIN_FLOOR = 0.0001; // -80 dB floor for click-free exponential ramps

// ============================================================================
// 1. Declarative Acoustic Patch Specifications (Shared by Live & Offline Engines)
// ============================================================================

interface TonePartialSpec {
  startSec: number;
  durationSec: number;
  attackSec: number;
  freqStartHz: number;
  freqEndHz?: number;
  gain: number;
  harmonic2Gain?: number;
  harmonic3Gain?: number;
  harmonic3Ratio?: number;
  harmonic3DecaySec?: number;
  lowpassStartHz: number;
  lowpassEndHz?: number;
  lowpassQ?: number;
  pan?: number;
}

interface NoiseLayerSpec {
  startSec: number;
  durationSec: number;
  attackSec: number;
  gain: number;
  filterType: 'bandpass' | 'lowpass';
  freqStartHz: number;
  freqMidHz?: number;
  freqEndHz: number;
  q: number;
  pan?: number;
}

export interface SfxPatchSpec {
  id: SfxId;
  description: string;
  durationSec: number;
  cooldownMs: number;
  /** Target peak amplitude at volume=1.0 (strictly <= SFX_MAX_PEAK_LINEAR). */
  targetPeak: number;
  tones: TonePartialSpec[];
  noises: NoiseLayerSpec[];
}

export const SFX_PATCHES: Record<SfxId, SfxPatchSpec> = {
  listenStart: {
    id: 'listenStart',
    description: 'Crystalline ascending dual-harmonic glass chime',
    durationSec: 0.28,
    cooldownMs: 45,
    targetPeak: 0.22,
    tones: [
      {
        startSec: 0.0,
        durationSec: 0.19,
        attackSec: 0.007,
        freqStartHz: 659.25, // E5
        gain: 0.72,
        harmonic2Gain: 0.2,
        harmonic3Gain: 0.07,
        harmonic3Ratio: 3.01, // Subtle crystal glass shimmer
        harmonic3DecaySec: 0.075,
        lowpassStartHz: 4200,
        lowpassEndHz: 2600,
        lowpassQ: 0.7,
        pan: -0.14,
      },
      {
        startSec: 0.055,
        durationSec: 0.22,
        attackSec: 0.007,
        freqStartHz: 987.77, // B5 (ascending fifth)
        gain: 0.85,
        harmonic2Gain: 0.18,
        harmonic3Gain: 0.08,
        harmonic3Ratio: 3.005,
        harmonic3DecaySec: 0.09,
        lowpassStartHz: 4600,
        lowpassEndHz: 2800,
        lowpassQ: 0.7,
        pan: 0.14,
      },
    ],
    noises: [],
  },

  listenStop: {
    id: 'listenStop',
    description: 'Velvet damped descending fifth',
    durationSec: 0.25,
    cooldownMs: 45,
    targetPeak: 0.2,
    tones: [
      {
        startSec: 0.0,
        durationSec: 0.14,
        attackSec: 0.008,
        freqStartHz: 783.99, // G5
        gain: 0.72,
        harmonic2Gain: 0.12,
        lowpassStartHz: 2400,
        lowpassEndHz: 1100,
        lowpassQ: 0.65,
        pan: 0.1,
      },
      {
        startSec: 0.06,
        durationSec: 0.185,
        attackSec: 0.009,
        freqStartHz: 523.25, // C5 (descending fifth)
        gain: 0.82,
        harmonic2Gain: 0.1,
        lowpassStartHz: 1900,
        lowpassEndHz: 850,
        lowpassQ: 0.65,
        pan: -0.1,
      },
    ],
    noises: [],
  },

  cloudBudSubmit: {
    id: 'cloudBudSubmit',
    description: 'Airy band-passed liquid whoosh',
    durationSec: 0.28,
    cooldownMs: 55,
    targetPeak: 0.21,
    tones: [
      {
        startSec: 0.01,
        durationSec: 0.23,
        attackSec: 0.025,
        freqStartHz: 440,
        freqEndHz: 880,
        gain: 0.34,
        harmonic2Gain: 0.14,
        lowpassStartHz: 2200,
        lowpassEndHz: 3200,
        lowpassQ: 0.7,
        pan: 0.06,
      },
    ],
    noises: [
      {
        startSec: 0.0,
        durationSec: 0.27,
        attackSec: 0.024,
        gain: 0.95,
        filterType: 'bandpass',
        freqStartHz: 620,
        freqMidHz: 2250,
        freqEndHz: 1200,
        q: 2.3,
        pan: -0.06,
      },
    ],
  },

  actionClick: {
    id: 'actionClick',
    description: 'Subtle 18ms soft tactile tap',
    durationSec: 0.022,
    cooldownMs: 30,
    targetPeak: 0.18,
    tones: [
      {
        startSec: 0.0,
        durationSec: 0.018,
        attackSec: 0.003,
        freqStartHz: 1420,
        freqEndHz: 540,
        gain: 0.85,
        harmonic2Gain: 0.12,
        lowpassStartHz: 3100,
        lowpassEndHz: 1500,
        lowpassQ: 0.7,
        pan: 0,
      },
    ],
    noises: [
      {
        startSec: 0.0,
        durationSec: 0.016,
        attackSec: 0.0025,
        gain: 0.35,
        filterType: 'bandpass',
        freqStartHz: 2600,
        freqEndHz: 1800,
        q: 1.8,
        pan: 0,
      },
    ],
  },

  guideCallout: {
    id: 'guideCallout',
    description: 'Delicate translucent marimba-glass ping',
    durationSec: 0.24,
    cooldownMs: 40,
    targetPeak: 0.21,
    tones: [
      {
        startSec: 0.0,
        durationSec: 0.22,
        attackSec: 0.005,
        freqStartHz: 880, // A5
        gain: 0.82,
        harmonic2Gain: 0.08,
        harmonic3Gain: 0.16,
        harmonic3Ratio: 3.98, // Marimba 4th harmonic overtone
        harmonic3DecaySec: 0.042,
        lowpassStartHz: 3800,
        lowpassEndHz: 2100,
        lowpassQ: 0.7,
        pan: 0.08,
      },
      {
        startSec: 0.0,
        durationSec: 0.18,
        attackSec: 0.006,
        freqStartHz: 440, // Warm octave undertone
        gain: 0.28,
        lowpassStartHz: 1800,
        lowpassQ: 0.7,
        pan: -0.08,
      },
    ],
    noises: [],
  },

  safetyConfirm: {
    id: 'safetyConfirm',
    description: 'Warm attentive two-note alert chord',
    durationSec: 0.34,
    cooldownMs: 60,
    targetPeak: 0.23,
    tones: [
      {
        startSec: 0.0,
        durationSec: 0.26,
        attackSec: 0.008,
        freqStartHz: 587.33, // D5
        gain: 0.72,
        harmonic2Gain: 0.18,
        lowpassStartHz: 2700,
        lowpassEndHz: 1600,
        lowpassQ: 0.75,
        pan: -0.12,
      },
      {
        startSec: 0.072,
        durationSec: 0.26,
        attackSec: 0.008,
        freqStartHz: 880.0, // A5 (warm attentive fifth)
        gain: 0.8,
        harmonic2Gain: 0.16,
        harmonic3Gain: 0.05,
        harmonic3Ratio: 3.0,
        harmonic3DecaySec: 0.09,
        lowpassStartHz: 3000,
        lowpassEndHz: 1800,
        lowpassQ: 0.75,
        pan: 0.12,
      },
    ],
    noises: [],
  },

  emergencyStop: {
    id: 'emergencyStop',
    description: 'Clean damped low percussive stop',
    durationSec: 0.18,
    cooldownMs: 0, // Never rate-limit emergency stop!
    targetPeak: 0.235,
    tones: [
      {
        startSec: 0.0,
        durationSec: 0.165,
        attackSec: 0.004,
        freqStartHz: 192,
        freqEndHz: 68,
        gain: 0.92,
        harmonic2Gain: 0.15,
        lowpassStartHz: 950,
        lowpassEndHz: 320,
        lowpassQ: 0.7,
        pan: 0,
      },
      {
        startSec: 0.0,
        durationSec: 0.09,
        attackSec: 0.004,
        freqStartHz: 136,
        freqEndHz: 72,
        gain: 0.42,
        lowpassStartHz: 700,
        lowpassQ: 0.7,
        pan: 0,
      },
    ],
    noises: [
      {
        startSec: 0.0,
        durationSec: 0.04,
        attackSec: 0.003,
        gain: 0.32,
        filterType: 'lowpass',
        freqStartHz: 680,
        freqEndHz: 240,
        q: 0.85,
        pan: 0,
      },
    ],
  },
};

// ============================================================================
// 2. Pure-TS Offline DSP Renderer (Biquad Filters + Exponential ADSR)
// ============================================================================

class BiquadFilterDsp {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  configure(
    type: 'lowpass' | 'bandpass',
    freqHz: number,
    q: number,
    sampleRateHz: number,
  ): void {
    const nyquist = sampleRateHz * 0.49;
    const f = Math.max(20, Math.min(nyquist, freqHz));
    const safeQ = Math.max(0.2, q);
    const w0 = (2 * Math.PI * f) / sampleRateHz;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * safeQ);

    let b0: number;
    let b1: number;
    let b2: number;
    const a0 = 1 + alpha;
    const a1 = -2 * cosW0;
    const a2 = 1 - alpha;

    if (type === 'lowpass') {
      b0 = (1 - cosW0) * 0.5;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) * 0.5;
    } else {
      // Constant 0 dB peak gain bandpass (Audio EQ Cookbook)
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
    }

    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  processSample(x: number): number {
    // Transposed Direct Form II
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

function createDeterministicRng(seed: number): () => number {
  let state = seed >>> 0 || 0x12345678;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  };
}

/** Smooth click-free exponential ADSR envelope (never jumps at t=0 or t=duration). */
function evalSmoothExpEnvelope(
  t: number,
  attackSec: number,
  durationSec: number,
): number {
  if (t <= 0 || t >= durationSec) return 0;
  if (t < attackSec) {
    // Raised-cosine smooth attack from 0 -> 1
    const u = t / Math.max(1e-5, attackSec);
    return 0.5 * (1 - Math.cos(Math.PI * u));
  }
  const decayDur = Math.max(1e-5, durationSec - attackSec);
  const u = (t - attackSec) / decayDur;
  // Exponential decay mapped cleanly from 1 down to 0 via (exp(-k*u) - exp(-k)) / (1 - exp(-k))
  const k = 6.2; // ~-54 dB natural acoustic decay
  const expEnd = Math.exp(-k);
  const env = (Math.exp(-k * u) - expEnd) / (1 - expEnd);
  // Extra micro-taper over the final 8% so exact endpoint derivative reaches 0 smoothly
  if (u > 0.92) {
    const tailU = (1 - u) / 0.08;
    return env * 0.5 * (1 - Math.cos(Math.PI * tailU));
  }
  return Math.max(0, env);
}

export interface RenderSfxOptions {
  sampleRateHz?: number;
  volume?: number;
}

/**
 * Pure-TS deterministic offline PCM renderer for any Skydive Liquid-Glass SFX.
 * Produces normalized Float32Array samples (strictly <= -12 dBFS at volume 1.0,
 * zero NaN/Infinity, zero clipping, click-free smooth attack & release edges).
 */
export function renderSfxPcm(id: SfxId, options: RenderSfxOptions = {}): Float32Array {
  const patch = SFX_PATCHES[id];
  const sampleRateHz = Math.max(8_000, options.sampleRateHz ?? 44_100);
  const volume = Math.max(0, Math.min(1, options.volume ?? 1));
  const totalSamples = Math.max(64, Math.ceil(patch.durationSec * sampleRateHz));
  const mix = new Float32Array(totalSamples);

  if (volume <= 0) return mix;

  // 1. Render tone layers
  for (const tone of patch.tones) {
    const startIdx = Math.max(0, Math.floor(tone.startSec * sampleRateHz));
    const layerLen = Math.min(
      totalSamples - startIdx,
      Math.ceil(tone.durationSec * sampleRateHz),
    );
    if (layerLen <= 0) continue;

    const filter = new BiquadFilterDsp();
    const q = tone.lowpassQ ?? 0.7;
    const lpStart = tone.lowpassStartHz;
    const lpEnd = tone.lowpassEndHz ?? lpStart;

    let phase1 = 0;
    let phase2 = 0;
    let phase3 = 0;
    const freqEnd = tone.freqEndHz ?? tone.freqStartHz;
    const h2Gain = tone.harmonic2Gain ?? 0;
    const h3Gain = tone.harmonic3Gain ?? 0;
    const h3Ratio = tone.harmonic3Ratio ?? 3;
    const h3Decay = tone.harmonic3DecaySec ?? tone.durationSec * 0.45;

    for (let i = 0; i < layerLen; i++) {
      const t = i / sampleRateHz;
      const frac = i / Math.max(1, layerLen - 1);

      // Exponential frequency glide when freqEnd differs from freqStart
      const freq =
        freqEnd === tone.freqStartHz
          ? tone.freqStartHz
          : tone.freqStartHz * Math.pow(freqEnd / tone.freqStartHz, frac);

      // Update biquad smoothly every 16 samples
      if ((i & 15) === 0) {
        const cutoff = lpStart * Math.pow(lpEnd / lpStart, frac);
        filter.configure('lowpass', cutoff, q, sampleRateHz);
      }

      const dPhase = (2 * Math.PI * freq) / sampleRateHz;
      phase1 += dPhase;
      phase2 += dPhase * 2;
      phase3 += dPhase * h3Ratio;

      let raw = Math.sin(phase1);
      if (h2Gain > 0) {
        raw += h2Gain * Math.sin(phase2);
      }
      if (h3Gain > 0) {
        const h3Env = Math.exp((-4.5 * t) / Math.max(0.01, h3Decay));
        raw += h3Gain * h3Env * Math.sin(phase3);
      }

      const env = evalSmoothExpEnvelope(t, tone.attackSec, tone.durationSec);
      const filtered = filter.processSample(raw) * env * tone.gain;
      const idx = startIdx + i;
      mix[idx] = (mix[idx] ?? 0) + filtered;
    }
  }

  // 2. Render filtered noise layers (liquid whoosh / tactile air / soft mute thump)
  const rng = createDeterministicRng(
    id.split('').reduce((acc, ch) => ((acc * 31) ^ ch.charCodeAt(0)) >>> 0, 0x9e3779b9),
  );

  for (const noise of patch.noises) {
    const startIdx = Math.max(0, Math.floor(noise.startSec * sampleRateHz));
    const layerLen = Math.min(
      totalSamples - startIdx,
      Math.ceil(noise.durationSec * sampleRateHz),
    );
    if (layerLen <= 0) continue;

    const filter = new BiquadFilterDsp();
    let pinkState = 0;

    for (let i = 0; i < layerLen; i++) {
      const t = i / sampleRateHz;
      const frac = i / Math.max(1, layerLen - 1);

      if ((i & 15) === 0) {
        let cutoff: number;
        if (noise.freqMidHz !== undefined) {
          if (frac < 0.45) {
            const u = frac / 0.45;
            cutoff = noise.freqStartHz * Math.pow(noise.freqMidHz / noise.freqStartHz, u);
          } else {
            const u = (frac - 0.45) / 0.55;
            cutoff = noise.freqMidHz * Math.pow(noise.freqEndHz / noise.freqMidHz, u);
          }
        } else {
          cutoff = noise.freqStartHz * Math.pow(noise.freqEndHz / noise.freqStartHz, frac);
        }
        filter.configure(noise.filterType, cutoff, noise.q, sampleRateHz);
      }

      // Gentle 1-pole pink-tinted white noise so air whoosh sounds silky, never gritty
      const white = rng();
      pinkState = 0.65 * pinkState + 0.35 * white;
      const env = evalSmoothExpEnvelope(t, noise.attackSec, noise.durationSec);
      const shaped = filter.processSample(pinkState) * env * noise.gain;
      const idx = startIdx + i;
      mix[idx] = (mix[idx] ?? 0) + shaped;
    }
  }

  // 3. Enforce guaranteed click-free micro-fade edges (2 ms) & normalize <= -12 dBFS
  const edgeFade = Math.min(Math.round(sampleRateHz * 0.002), Math.floor(totalSamples / 6));
  for (let i = 0; i < edgeFade; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, edgeFade)));
    mix[i] = (mix[i] ?? 0) * w;
    const tail = totalSamples - 1 - i;
    mix[tail] = (mix[tail] ?? 0) * w;
  }
  mix[0] = 0;
  mix[totalSamples - 1] = 0;

  let peak = 0;
  for (let i = 0; i < totalSamples; i++) {
    const a = Math.abs(mix[i] ?? 0);
    if (a > peak) peak = a;
  }

  const ceiling = Math.min(patch.targetPeak, TARGET_NORMALIZED_PEAK, SFX_MAX_PEAK_LINEAR) * volume;
  if (peak > 1e-8) {
    const scale = ceiling / peak;
    for (let i = 0; i < totalSamples; i++) {
      mix[i] = (mix[i] ?? 0) * scale;
    }
  }

  return mix;
}

/** Convenience helper returning Int16Array PCM16 for any procedural SFX. */
export function renderSfxPcm16(id: SfxId, options: RenderSfxOptions = {}): Int16Array {
  return float32ToInt16(renderSfxPcm(id, options));
}

// ============================================================================
// 3. Live Web Audio Liquid-Glass SFX Engine (Master Limiter + Mute / Reduced Motion)
// ============================================================================

export interface SkydiveSfxOptions {
  /** Master enable toggle. Default: true. */
  enabled?: boolean;
  /** Master volume in [0..1]. Default: 0.85. */
  volume?: number;
  /** Automatically respect OS/browser `prefers-reduced-motion: reduce`. Default: true. */
  respectReducedMotion?: boolean;
  /** Optional custom matchMedia function (useful for tests or non-DOM environments). */
  matchMedia?: (query: string) => { matches: boolean };
  /** Optional custom AudioContext constructor/factory. */
  createAudioContext?: () => AudioContext;
  /** Subtle ±1.5% pitch detune for organic anti-fatigue feel. Default: true. */
  organicDetune?: boolean;
}

export class SkydiveSfxEngine {
  private enabled: boolean;
  private volume: number;
  private respectReducedMotion: boolean;
  private readonly organicDetune: boolean;
  private readonly matchMediaFn?: (query: string) => { matches: boolean };
  private readonly createAudioContextFn?: () => AudioContext;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private sfxBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private lastPlayedMs = new Map<SfxId, number>();

  constructor(options: SkydiveSfxOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.volume = Math.max(0, Math.min(1, options.volume ?? 0.85));
    this.respectReducedMotion = options.respectReducedMotion ?? true;
    this.organicDetune = options.organicDetune ?? true;
    this.matchMediaFn = options.matchMedia;
    this.createAudioContextFn = options.createAudioContext;
  }

  /** Checks whether `prefers-reduced-motion: reduce` is currently active. */
  isReducedMotionActive(): boolean {
    if (!this.respectReducedMotion) return false;
    try {
      const mm =
        this.matchMediaFn ??
        (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? (q: string) => window.matchMedia(q)
          : undefined);
      return Boolean(mm?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.syncMasterGain();
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.syncMasterGain();
  }

  setRespectReducedMotion(respect: boolean): void {
    this.respectReducedMotion = respect;
    this.syncMasterGain();
  }

  /** True when sound output is effectively silenced (disabled, volume 0, or reduced-motion). */
  isEffectivelyMuted(): boolean {
    return !this.enabled || this.volume <= 0.0001 || this.isReducedMotionActive();
  }

  private syncMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const target = this.isEffectivelyMuted()
      ? GAIN_FLOOR
      : Math.max(GAIN_FLOOR, this.volume);
    try {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(target, now, 0.015);
    } catch {
      this.masterGain.gain.value = target;
    }
  }

  /** Lazily unlocks the Web Audio mixer graph on user gesture. */
  unlock(): boolean {
    if (!this.ctx) {
      let ctx: AudioContext | null = null;
      if (this.createAudioContextFn) {
        ctx = this.createAudioContextFn();
      } else {
        const AudioCtxCtor =
          typeof globalThis !== 'undefined'
            ? (globalThis.AudioContext ??
                (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
                  .webkitAudioContext)
            : undefined;
        if (!AudioCtxCtor) return false;
        ctx = new AudioCtxCtor();
      }

      this.ctx = ctx;

      // Signal chain: Voice -> SFX Bus -> Soft Limiter Compressor -> Master Gain -> destination
      this.sfxBus = ctx.createGain();
      this.sfxBus.gain.value = 1;

      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 6;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.12;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.isEffectivelyMuted()
        ? GAIN_FLOOR
        : Math.max(GAIN_FLOOR, this.volume);

      this.sfxBus.connect(this.compressor);
      this.compressor.connect(this.masterGain);
      this.masterGain.connect(ctx.destination);

      // 1-second reusable silky pink-tinted noise buffer
      const sr = ctx.sampleRate || 44_100;
      this.noiseBuffer = ctx.createBuffer(1, sr, sr);
      const data = this.noiseBuffer.getChannelData(0);
      const rng = createDeterministicRng(0x534b5944);
      let pink = 0;
      for (let i = 0; i < sr; i++) {
        pink = 0.65 * pink + 0.35 * rng();
        data[i] = pink;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return true;
  }

  private canTrigger(id: SfxId): boolean {
    const cooldown = SFX_PATCHES[id].cooldownMs;
    if (cooldown <= 0) return true;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prev = this.lastPlayedMs.get(id) ?? -Infinity;
    if (now - prev < cooldown) return false;
    this.lastPlayedMs.set(id, now);
    return true;
  }

  /**
   * Plays one of the 7 Skydive Liquid-Glass UI chimes through the safe master bus.
   * Returns `true` if scheduled, `false` if muted, rate-limited, or Web Audio unavailable.
   */
  play(id: SfxId, gainScale = 1): boolean {
    if (this.isEffectivelyMuted()) return false;
    if (!this.canTrigger(id)) return false;
    if (!this.unlock() || !this.ctx || !this.sfxBus) return false;

    const ctx = this.ctx;
    const patch = SFX_PATCHES[id];
    const baseTime = ctx.currentTime + 0.002;
    const pitchJitter = this.organicDetune ? 0.985 + Math.random() * 0.03 : 1;
    // Gain-stage strictly <= -12 dBFS ceiling
    const voiceCeiling =
      Math.min(patch.targetPeak, TARGET_NORMALIZED_PEAK, SFX_MAX_PEAK_LINEAR) *
      Math.max(0, Math.min(1, gainScale));

    // Schedule tone layers
    for (const tone of patch.tones) {
      const t0 = baseTime + tone.startSec;
      const tAtk = t0 + Math.max(0.003, tone.attackSec);
      const tEnd = t0 + tone.durationSec;
      const peakGain = Math.max(GAIN_FLOOR, voiceCeiling * tone.gain);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = tone.lowpassQ ?? 0.7;
      lp.frequency.setValueAtTime(tone.lowpassStartHz, t0);
      if (tone.lowpassEndHz && tone.lowpassEndHz !== tone.lowpassStartHz) {
        lp.frequency.exponentialRampToValueAtTime(Math.max(80, tone.lowpassEndHz), tEnd);
      }

      const envGain = ctx.createGain();
      envGain.gain.setValueAtTime(GAIN_FLOOR, t0);
      envGain.gain.linearRampToValueAtTime(peakGain, tAtk);
      envGain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, tEnd);

      // Optional subtle stereo panning
      let busInput: AudioNode = envGain;
      if (typeof ctx.createStereoPanner === 'function' && tone.pan) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, tone.pan));
        envGain.connect(panner);
        panner.connect(this.sfxBus);
      } else {
        envGain.connect(this.sfxBus);
      }
      lp.connect(busInput);

      const startOsc = (ratio: number, relGain: number, stopAt: number): void => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        const f0 = Math.max(20, tone.freqStartHz * ratio * pitchJitter);
        osc.frequency.setValueAtTime(f0, t0);
        if (tone.freqEndHz && tone.freqEndHz !== tone.freqStartHz) {
          const f1 = Math.max(20, tone.freqEndHz * ratio * pitchJitter);
          osc.frequency.exponentialRampToValueAtTime(f1, stopAt);
        }
        const partGain = ctx.createGain();
        partGain.gain.setValueAtTime(Math.max(GAIN_FLOOR, relGain), t0);
        if (stopAt < tEnd) {
          partGain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, stopAt);
        }
        osc.connect(partGain);
        partGain.connect(lp);
        osc.start(t0);
        osc.stop(stopAt + 0.008);
      };

      startOsc(1, 1, tEnd);
      if (tone.harmonic2Gain) {
        startOsc(2, tone.harmonic2Gain, tEnd);
      }
      if (tone.harmonic3Gain) {
        const h3End = Math.min(tEnd, t0 + (tone.harmonic3DecaySec ?? tone.durationSec * 0.45));
        startOsc(tone.harmonic3Ratio ?? 3, tone.harmonic3Gain, h3End);
      }
    }

    // Schedule filtered noise layers
    if (this.noiseBuffer) {
      for (const noise of patch.noises) {
        const t0 = baseTime + noise.startSec;
        const tAtk = t0 + Math.max(0.003, noise.attackSec);
        const tEnd = t0 + noise.durationSec;
        const peakGain = Math.max(GAIN_FLOOR, voiceCeiling * noise.gain);

        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;

        const filter = ctx.createBiquadFilter();
        filter.type = noise.filterType;
        filter.Q.value = noise.q;
        filter.frequency.setValueAtTime(noise.freqStartHz, t0);
        if (noise.freqMidHz !== undefined) {
          const tMid = t0 + noise.durationSec * 0.45;
          filter.frequency.exponentialRampToValueAtTime(Math.max(80, noise.freqMidHz), tMid);
        }
        filter.frequency.exponentialRampToValueAtTime(Math.max(80, noise.freqEndHz), tEnd);

        const envGain = ctx.createGain();
        envGain.gain.setValueAtTime(GAIN_FLOOR, t0);
        envGain.gain.linearRampToValueAtTime(peakGain, tAtk);
        envGain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, tEnd);

        src.connect(filter);
        filter.connect(envGain);
        if (typeof ctx.createStereoPanner === 'function' && noise.pan) {
          const panner = ctx.createStereoPanner();
          panner.pan.value = Math.max(-1, Math.min(1, noise.pan));
          envGain.connect(panner);
          panner.connect(this.sfxBus);
        } else {
          envGain.connect(this.sfxBus);
        }

        src.start(t0);
        src.stop(tEnd + 0.01);
      }
    }

    return true;
  }

  // Ergonomic named triggers matching all 7 Skydive cues
  playListenStart(): boolean {
    return this.play('listenStart');
  }
  playListenStop(): boolean {
    return this.play('listenStop');
  }
  playCloudBudSubmit(): boolean {
    return this.play('cloudBudSubmit');
  }
  playActionClick(): boolean {
    return this.play('actionClick');
  }
  playGuideCallout(): boolean {
    return this.play('guideCallout');
  }
  playSafetyConfirm(): boolean {
    return this.play('safetyConfirm');
  }
  playEmergencyStop(): boolean {
    return this.play('emergencyStop');
  }

  async dispose(): Promise<void> {
    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // Ignore
      }
      this.ctx = null;
    }
    this.masterGain = null;
    this.compressor = null;
    this.sfxBus = null;
    this.noiseBuffer = null;
    this.lastPlayedMs.clear();
  }
}
