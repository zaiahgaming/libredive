/**
 * Browser/Electron/Vite-safe PCM16 & DSP utilities (ZERO node:* imports).
 *
 * Provides:
 * - RFC 4648 Base64 <-> Int16Array (little-endian PCM16) codecs
 * - Blackman-windowed sinc anti-aliased downsampler (48kHz / 44.1kHz -> 16kHz)
 * - Streaming stateful anti-aliased resampler for continuous AudioWorklet frames
 * - Radix-2 FFT magnitude spectrum & 4-band speech equalizer [b0, b1, b2, b3]
 * - Zero-silent-burn VoiceActivityDetector (RMS + ZCR + speech-band ratio + hangover)
 */

export type FourBandLevels = [number, number, number, number];

// ============================================================================
// 1. Sample Conversions & Pure-TS Base64 Codecs (Zero Node Buffer Dependency)
// ============================================================================

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_DECODE_TABLE = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i++) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function clampInt16(value: number): number {
  const rounded = Math.round(value);
  if (rounded > 32767) return 32767;
  if (rounded < -32768) return -32768;
  return rounded;
}

export function float32ToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = input[i] ?? 0;
    const clamped = s > 1 ? 1 : s < -1 ? -1 : s;
    out[i] = clamped < 0 ? clampInt16(clamped * 32768) : clampInt16(clamped * 32767);
  }
  return out;
}

export function int16ToFloat32(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = input[i] ?? 0;
    out[i] = s < 0 ? s / 32768 : s / 32767;
  }
  return out;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  const parts: string[] = [];
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_ALPHABET[(triple >> 18) & 0x3f] ?? '',
      BASE64_ALPHABET[(triple >> 12) & 0x3f] ?? '',
      hasB1 ? (BASE64_ALPHABET[(triple >> 6) & 0x3f] ?? '') : '=',
      hasB2 ? (BASE64_ALPHABET[triple & 0x3f] ?? '') : '=',
    );
  }
  return parts.join('');
}

export function base64ToUint8(base64: string): Uint8Array {
  const cleaned = base64.replace(/[\r\n\s]/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);

  let padding = 0;
  if (cleaned.endsWith('==')) padding = 2;
  else if (cleaned.endsWith('=')) padding = 1;

  const byteLen = Math.floor((cleaned.length * 3) / 4) - padding;
  const out = new Uint8Array(Math.max(0, byteLen));
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);

    const v0 = c0 < 128 ? (BASE64_DECODE_TABLE[c0] ?? 0) : 0;
    const v1 = c1 < 128 ? (BASE64_DECODE_TABLE[c1] ?? 0) : 0;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (BASE64_DECODE_TABLE[c2] ?? 0) : 0;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (BASE64_DECODE_TABLE[c3] ?? 0) : 0;

    const triple = ((v0 & 0x3f) << 18) | ((v1 & 0x3f) << 12) | ((v2 & 0x3f) << 6) | (v3 & 0x3f);
    if (outIdx < out.length) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < out.length) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < out.length) out[outIdx++] = triple & 0xff;
  }

  return out;
}

/** Encodes mono Int16Array PCM16 as little-endian base64 for daemon / provider wire transfer. */
export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] ?? 0;
    bytes[i * 2] = v & 0xff;
    bytes[i * 2 + 1] = (v >> 8) & 0xff;
  }
  return uint8ToBase64(bytes);
}

/** Decodes little-endian base64 PCM16 bytes into a mono Int16Array. */
export function base64ToPcm16(base64: string): Int16Array {
  const bytes = base64ToUint8(base64);
  const sampleCount = Math.floor(bytes.length / 2);
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    const lo = bytes[i * 2] ?? 0;
    const hi = bytes[i * 2 + 1] ?? 0;
    const u16 = lo | (hi << 8);
    out[i] = u16 >= 0x8000 ? u16 - 0x10000 : u16;
  }
  return out;
}

// ============================================================================
// 2. Anti-Aliased Windowed-Sinc Resampler (48kHz / 44.1kHz -> 16kHz & arbitrary)
// ============================================================================

function sinc(x: number): number {
  if (Math.abs(x) < 1e-9) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function blackmanWindow(u: number): number {
  if (Math.abs(u) >= 1) return 0;
  // u in [-1, 1] -> mapped to [0, 2*pi]
  const n = (u + 1) * 0.5;
  return 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n);
}

export interface ResampleOptions {
  /** Number of target-side sinc lobes on each side (higher = sharper transition band). Default: 20. */
  sincLobes?: number;
  /** Cutoff fraction of target Nyquist (0..1). Default: 0.925 (7400Hz for 16kHz). */
  cutoffFraction?: number;
}

/**
 * High-precision Blackman-windowed sinc resampler.
 * When downsampling (e.g., 48000 Hz or 44100 Hz -> 16000 Hz), applies a sharp anti-aliasing
 * low-pass FIR kernel (20 target-side lobes, 7400 Hz -6 dB cutoff) so frequencies above 8 kHz
 * are rejected (>65–95 dB) while full speech passband (100–6500 Hz) preserves phase and SNR (>60 dB).
 */
export function resampleFloat32AntiAliased(
  input: Float32Array,
  fromRateHz: number,
  toRateHz: number,
  options: ResampleOptions = {},
): Float32Array {
  if (fromRateHz <= 0 || toRateHz <= 0) {
    throw new Error(`Invalid sample rates: ${fromRateHz} -> ${toRateHz}`);
  }
  if (input.length === 0) return new Float32Array(0);
  if (fromRateHz === toRateHz) return new Float32Array(input);

  const ratio = fromRateHz / toRateHz;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outputLength);

  const lobes = Math.max(4, options.sincLobes ?? 20);
  const cutoffFraction = Math.min(0.96, Math.max(0.5, options.cutoffFraction ?? 0.925));

  if (ratio > 1) {
    // Downsampling: Blackman-windowed sinc low-pass filter
    const fc = (0.5 * cutoffFraction) / ratio; // cycles per source sample
    const halfWidth = Math.ceil(lobes * ratio);

    for (let i = 0; i < outputLength; i++) {
      const center = i * ratio;
      const start = Math.max(0, Math.floor(center - halfWidth));
      const end = Math.min(input.length - 1, Math.ceil(center + halfWidth));

      let sum = 0;
      let weightSum = 0;
      for (let j = start; j <= end; j++) {
        const d = j - center;
        const w = blackmanWindow(d / halfWidth);
        if (w <= 0) continue;
        const h = 2 * fc * sinc(2 * fc * d) * w;
        sum += (input[j] ?? 0) * h;
        weightSum += h;
      }
      out[i] = weightSum !== 0 ? sum / weightSum : (input[Math.min(input.length - 1, Math.round(center))] ?? 0);
    }
  } else {
    // Upsampling: Blackman-windowed sinc interpolation
    const halfWidth = lobes;
    const fc = 0.5 * cutoffFraction;
    for (let i = 0; i < outputLength; i++) {
      const center = i * ratio;
      const start = Math.max(0, Math.floor(center - halfWidth));
      const end = Math.min(input.length - 1, Math.ceil(center + halfWidth));
      let sum = 0;
      let weightSum = 0;
      for (let j = start; j <= end; j++) {
        const d = j - center;
        const w = blackmanWindow(d / halfWidth);
        if (w <= 0) continue;
        const h = 2 * fc * sinc(2 * fc * d) * w;
        sum += (input[j] ?? 0) * h;
        weightSum += h;
      }
      out[i] = weightSum !== 0 ? sum / weightSum : (input[Math.min(input.length - 1, Math.round(center))] ?? 0);
    }
  }

  return out;
}

export function downsampleFloat32ToPcm16(
  input: Float32Array,
  fromRateHz: number,
  toRateHz = 16_000,
  options?: ResampleOptions,
): Int16Array {
  const resampled = resampleFloat32AntiAliased(input, fromRateHz, toRateHz, options);
  return float32ToInt16(resampled);
}

/**
 * Stateful streaming windowed-sinc resampler for chunked real-time mic capture
 * (e.g. 128-sample Web Audio render quanta -> continuous phase-locked 16 kHz PCM16).
 */
export class StreamingAntiAliasedResampler {
  private readonly ratio: number;
  private readonly halfWidth: number;
  private readonly fc: number;
  private history: Float32Array;
  private nextSrcPos: number;

  constructor(
    public readonly fromRateHz: number,
    public readonly toRateHz: number,
    options: ResampleOptions = {},
  ) {
    if (fromRateHz <= 0 || toRateHz <= 0) {
      throw new Error(`Invalid sample rates: ${fromRateHz} -> ${toRateHz}`);
    }
    this.ratio = fromRateHz / toRateHz;
    const lobes = Math.max(4, options.sincLobes ?? 20);
    const cutoffFraction = Math.min(0.96, Math.max(0.5, options.cutoffFraction ?? 0.925));
    this.halfWidth = this.ratio > 1 ? Math.ceil(lobes * this.ratio) : lobes;
    this.fc = this.ratio > 1 ? (0.5 * cutoffFraction) / this.ratio : 0.5 * cutoffFraction;
    // Prime left padding with zeros so output starts with exact phase alignment
    this.history = new Float32Array(this.halfWidth);
    this.nextSrcPos = this.halfWidth;
  }

  /** Pushes a new block of source-rate Float32 samples and returns produced target-rate Float32 samples. */
  process(chunk: Float32Array): Float32Array {
    if (chunk.length === 0) return new Float32Array(0);
    if (this.fromRateHz === this.toRateHz) {
      return new Float32Array(chunk);
    }

    const combined = new Float32Array(this.history.length + chunk.length);
    combined.set(this.history, 0);
    combined.set(chunk, this.history.length);

    const maxValidCenter = combined.length - 1 - this.halfWidth;
    if (this.nextSrcPos > maxValidCenter) {
      this.history = combined;
      return new Float32Array(0);
    }

    const outCount = Math.floor((maxValidCenter - this.nextSrcPos) / this.ratio) + 1;
    const out = new Float32Array(outCount);

    let pos = this.nextSrcPos;
    for (let i = 0; i < outCount; i++) {
      const start = Math.max(0, Math.floor(pos - this.halfWidth));
      const end = Math.min(combined.length - 1, Math.ceil(pos + this.halfWidth));
      let sum = 0;
      let weightSum = 0;
      for (let j = start; j <= end; j++) {
        const d = j - pos;
        const w = blackmanWindow(d / this.halfWidth);
        if (w <= 0) continue;
        const h = 2 * this.fc * sinc(2 * this.fc * d) * w;
        sum += (combined[j] ?? 0) * h;
        weightSum += h;
      }
      out[i] = weightSum !== 0 ? sum / weightSum : 0;
      pos += this.ratio;
    }

    // Retain only the needed left-hand history window
    const keepFrom = Math.max(0, Math.floor(pos) - this.halfWidth);
    this.history = combined.slice(keepFrom);
    this.nextSrcPos = pos - keepFrom;
    return out;
  }

  /** Flushes trailing buffered samples (zero-padded right tail) at stream end. */
  flush(): Float32Array {
    if (this.fromRateHz === this.toRateHz) return new Float32Array(0);
    return this.process(new Float32Array(this.halfWidth));
  }

  reset(): void {
    this.history = new Float32Array(this.halfWidth);
    this.nextSrcPos = this.halfWidth;
  }
}

// ============================================================================
// 3. Spectral Analysis (Radix-2 FFT), 4-Band Speech Equalizer & Zero-Silent-Burn VAD
// ============================================================================

export function computeRmsFloat32(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples.length);
}

export function computeRmsPcm16(pcm: Int16Array): number {
  if (pcm.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const s = (pcm[i] ?? 0) / 32768;
    sumSq += s * s;
  }
  return Math.min(1, Math.sqrt(sumSq / pcm.length));
}

export function linearToDbfs(amplitude: number): number {
  if (amplitude <= 1e-8) return -160;
  return 20 * Math.log10(amplitude);
}

/** Zero-Crossing Rate in [0, 1]. */
export function computeZcr(samples: Float32Array): number {
  if (samples.length < 2) return 0;
  let crossings = 0;
  let prev = samples[0] ?? 0;
  for (let i = 1; i < samples.length; i++) {
    const cur = samples[i] ?? 0;
    if ((prev >= 0 && cur < 0) || (prev < 0 && cur >= 0)) {
      crossings++;
    }
    prev = cur;
  }
  return crossings / (samples.length - 1);
}

/**
 * Pure-TS in-place radix-2 Cooley-Tukey FFT returning single-sided power spectrum
 * (length = fftSize / 2 + 1) after Hann windowing.
 */
export function computePowerSpectrum(samples: Float32Array, fftSize = 256): Float32Array {
  const n = 1 << Math.round(Math.log2(Math.max(32, fftSize)));
  const re = new Float32Array(n);
  const im = new Float32Array(n);

  const copyLen = Math.min(samples.length, n);
  const offset = samples.length > n ? samples.length - n : 0;
  for (let i = 0; i < copyLen; i++) {
    // Hann window prevents spectral leakage
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, copyLen - 1)));
    re[i] = (samples[offset + i] ?? 0) * w;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tmpRe = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = tmpRe;
    }
  }

  // Butterfly passes
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const uRe = re[i + k] ?? 0;
        const uIm = im[i + k] ?? 0;
        const vRe0 = re[i + k + half] ?? 0;
        const vIm0 = im[i + k + half] ?? 0;
        const vRe = vRe0 * wRe - vIm0 * wIm;
        const vIm = vRe0 * wIm + vIm0 * wRe;

        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  const bins = (n >> 1) + 1;
  const power = new Float32Array(bins);
  const invN2 = 1 / (n * n);
  for (let k = 0; k < bins; k++) {
    const r = re[k] ?? 0;
    const m = im[k] ?? 0;
    power[k] = (r * r + m * m) * invN2;
  }
  return power;
}

function sumBandPower(
  power: Float32Array,
  sampleRateHz: number,
  fftSize: number,
  minHz: number,
  maxHz: number,
): number {
  const binHz = sampleRateHz / fftSize;
  const startBin = Math.max(1, Math.floor(minHz / binHz));
  const endBin = Math.min(power.length - 1, Math.ceil(maxHz / binHz));
  let total = 0;
  for (let b = startBin; b <= endBin; b++) {
    total += power[b] ?? 0;
  }
  return total;
}

export interface SpectralSpeechAnalysis {
  bands: FourBandLevels;
  speechBandRatio: number;
}

/**
 * Computes 4 perceptually scaled speech equalizer bands [0..1] for the Skydive voice pill
 * PLUS the speech-band energy ratio (250–3500 Hz vs total 60–7500 Hz) for VAD.
 *
 * Bands:
 * - b0: 85 – 320 Hz   (vocal fundamental / warmth)
 * - b1: 320 – 950 Hz  (first formant F1)
 * - b2: 950 – 2600 Hz (second formant F2 / clarity)
 * - b3: 2600 – 6500 Hz (consonants / sibilance / air)
 */
export function analyzeSpeechSpectrum(
  samples: Float32Array,
  sampleRateHz = 16_000,
  fftSize = 256,
): SpectralSpeechAnalysis {
  const power = computePowerSpectrum(samples, fftSize);

  const p0 = sumBandPower(power, sampleRateHz, fftSize, 85, 320);
  const p1 = sumBandPower(power, sampleRateHz, fftSize, 320, 950);
  const p2 = sumBandPower(power, sampleRateHz, fftSize, 950, 2600);
  const p3 = sumBandPower(power, sampleRateHz, fftSize, 2600, Math.min(6500, sampleRateHz * 0.48));

  const speechPower = sumBandPower(power, sampleRateHz, fftSize, 250, 3500);
  const totalPower = sumBandPower(power, sampleRateHz, fftSize, 60, Math.min(7600, sampleRateHz * 0.49));
  const speechBandRatio = totalPower > 1e-12 ? Math.min(1, speechPower / totalPower) : 0;

  // Map band RMS power logarithmically into [0, 1] (-54 dB floor -> -6 dB ceiling)
  const scaleBand = (p: number, gainBoost: number): number => {
    const mag = Math.sqrt(Math.max(0, p)) * gainBoost;
    if (mag <= 1e-6) return 0;
    const db = 20 * Math.log10(mag);
    const normalized = (db + 54) / 48;
    return Math.max(0, Math.min(1, normalized));
  };

  return {
    bands: [
      scaleBand(p0, 3.2),
      scaleBand(p1, 3.6),
      scaleBand(p2, 4.0),
      scaleBand(p3, 4.8),
    ],
    speechBandRatio,
  };
}

// ============================================================================
// 4. Zero-Silent-Burn Voice Activity Detector (RMS + ZCR + Speech Band + Hangover)
// ============================================================================

export interface VadConfig {
  /** Sample rate of incoming frames. Default: 16000 Hz. */
  sampleRateHz: number;
  /** Minimum RMS amplitude (0..1) to count as speech. Default: 0.014 (~-37 dBFS). */
  rmsThreshold: number;
  /** Minimum Zero-Crossing Rate (rejects DC offset / sub-bass rumble). Default: 0.01. */
  minZcr: number;
  /** Maximum Zero-Crossing Rate (rejects high-frequency hiss / fan static). Default: 0.45. */
  maxZcr: number;
  /** Minimum ratio of energy in 250–3500 Hz speech band. Default: 0.35. */
  minSpeechBandRatio: number;
  /** Continuous speech onset ms before opening transmit gate. Default: 40 ms. */
  onsetHoldMs: number;
  /** Hangover duration (ms) kept open after speech drops so trailing syllables aren't clipped. Default: 320 ms. */
  hangoverMs: number;
  /** Smooth 4-band EQ attack coefficient (0..1, higher = faster rise). Default: 0.48. */
  eqAttack: number;
  /** Smooth 4-band EQ release coefficient (0..1, higher = faster fall). Default: 0.20. */
  eqRelease: number;
}

export const DEFAULT_VAD_CONFIG: VadConfig = {
  sampleRateHz: 16_000,
  rmsThreshold: 0.014,
  minZcr: 0.01,
  maxZcr: 0.45,
  minSpeechBandRatio: 0.35,
  onsetHoldMs: 40,
  hangoverMs: 320,
  eqAttack: 0.48,
  eqRelease: 0.20,
};

export interface VadDecision {
  /** True while actively speaking OR inside hangover tail. */
  isSpeech: boolean;
  /** True only if this specific frame met RMS + ZCR + speech-band criteria. */
  rawSpeechDetected: boolean;
  /** Zero-silent-burn transmission gate: true iff audio should be sent to model. */
  shouldTransmit: boolean;
  /** Normalized RMS amplitude [0..1]. */
  rms: number;
  /** Zero-crossing rate [0..1]. */
  zcr: number;
  /** Ratio of 250–3500 Hz speech energy to total energy [0..1]. */
  speechBandRatio: number;
  /** Smoothed 4-band equalizer levels [b0, b1, b2, b3] in [0..1]. */
  bands: FourBandLevels;
  /** Remaining hangover ms (0 when active speech or silent). */
  hangoverRemainingMs: number;
  /** Continuous active speech duration in ms (for barge-in triggers). */
  speechDurationMs: number;
  /** Edge transitions for event callbacks. */
  transition: 'none' | 'speech-start' | 'speech-end';
}

export class VoiceActivityDetector {
  private readonly config: VadConfig;
  private isSpeechActive = false;
  private onsetAccumMs = 0;
  private hangoverRemainingMs = 0;
  private speechDurationMs = 0;
  private smoothedBands: FourBandLevels = [0, 0, 0, 0];

  constructor(overrides: Partial<VadConfig> = {}) {
    this.config = { ...DEFAULT_VAD_CONFIG, ...overrides };
  }

  getConfig(): Readonly<VadConfig> {
    return this.config;
  }

  /** Dynamically updates the RMS speech threshold (e.g. from AdaptiveNoiseCalibrator). */
  setRmsThreshold(rmsThreshold: number): void {
    if (!Number.isFinite(rmsThreshold)) return;
    this.config.rmsThreshold = Math.max(0.001, Math.min(0.95, rmsThreshold));
  }

  /** Dynamically patches VAD configuration fields without resetting speech state. */
  updateConfig(patch: Partial<VadConfig>): void {
    if (patch.rmsThreshold !== undefined) {
      this.setRmsThreshold(patch.rmsThreshold);
    }
    if (patch.minZcr !== undefined) this.config.minZcr = patch.minZcr;
    if (patch.maxZcr !== undefined) this.config.maxZcr = patch.maxZcr;
    if (patch.minSpeechBandRatio !== undefined) {
      this.config.minSpeechBandRatio = patch.minSpeechBandRatio;
    }
    if (patch.onsetHoldMs !== undefined) this.config.onsetHoldMs = patch.onsetHoldMs;
    if (patch.hangoverMs !== undefined) this.config.hangoverMs = patch.hangoverMs;
    if (patch.eqAttack !== undefined) this.config.eqAttack = patch.eqAttack;
    if (patch.eqRelease !== undefined) this.config.eqRelease = patch.eqRelease;
  }

  reset(): void {
    this.isSpeechActive = false;
    this.onsetAccumMs = 0;
    this.hangoverRemainingMs = 0;
    this.speechDurationMs = 0;
    this.smoothedBands = [0, 0, 0, 0];
  }

  processPcm16(pcm: Int16Array): VadDecision {
    return this.processFloat32(int16ToFloat32(pcm));
  }

  processFloat32(samples: Float32Array): VadDecision {
    const frameMs =
      samples.length > 0 ? (samples.length / this.config.sampleRateHz) * 1000 : 0;
    const rms = computeRmsFloat32(samples);
    const zcr = computeZcr(samples);
    const { bands: rawBands, speechBandRatio } = analyzeSpeechSpectrum(
      samples,
      this.config.sampleRateHz,
    );

    // Smooth 4-band EQ with asymmetric attack/release ballistics
    for (let i = 0; i < 4; i++) {
      const target = rawBands[i] ?? 0;
      const current = this.smoothedBands[i] ?? 0;
      const coeff = target > current ? this.config.eqAttack : this.config.eqRelease;
      this.smoothedBands[i] = current + (target - current) * coeff;
    }

    const rawSpeechDetected =
      rms >= this.config.rmsThreshold &&
      zcr >= this.config.minZcr &&
      zcr <= this.config.maxZcr &&
      speechBandRatio >= this.config.minSpeechBandRatio;

    let transition: 'none' | 'speech-start' | 'speech-end' = 'none';

    if (rawSpeechDetected) {
      if (!this.isSpeechActive) {
        this.onsetAccumMs += frameMs;
        if (this.onsetAccumMs >= this.config.onsetHoldMs) {
          this.isSpeechActive = true;
          this.speechDurationMs = this.onsetAccumMs;
          this.hangoverRemainingMs = this.config.hangoverMs;
          transition = 'speech-start';
        }
      } else {
        this.speechDurationMs += frameMs;
        this.hangoverRemainingMs = this.config.hangoverMs;
      }
    } else {
      this.onsetAccumMs = 0;
      if (this.isSpeechActive) {
        this.hangoverRemainingMs = Math.max(0, this.hangoverRemainingMs - frameMs);
        if (this.hangoverRemainingMs <= 0) {
          this.isSpeechActive = false;
          this.speechDurationMs = 0;
          transition = 'speech-end';
        }
      }
    }

    const bandsCopy: FourBandLevels = [
      this.smoothedBands[0],
      this.smoothedBands[1],
      this.smoothedBands[2],
      this.smoothedBands[3],
    ];

    return {
      isSpeech: this.isSpeechActive,
      rawSpeechDetected,
      shouldTransmit: this.isSpeechActive,
      rms,
      zcr,
      speechBandRatio,
      bands: bandsCopy,
      hangoverRemainingMs: this.hangoverRemainingMs,
      speechDurationMs: this.speechDurationMs,
      transition,
    };
  }
}
