import { AUDIO_SAMPLE_RATES } from '@libredive/shared';

/**
 * High-quality mono PCM16 resampler supporting arbitrary sample-rate conversions
 * (most critically 48kHz/24kHz -> 16kHz for llama.cpp LFM3-Omni & Gemini Live input,
 * and 16kHz -> 24kHz for OpenAI Realtime / Grok Voice / speaker output).
 *
 * Uses a simple anti-aliasing box/triangular pre-filter when downsampling and
 * linear interpolation for exact duration preservation without clicks.
 */
export function resamplePcm16(
  input: Int16Array,
  fromRateHz: number,
  toRateHz: number,
): Int16Array {
  if (fromRateHz <= 0 || toRateHz <= 0) {
    throw new Error(`Invalid sample rates: ${fromRateHz} -> ${toRateHz}`);
  }
  if (input.length === 0) return new Int16Array(0);
  if (fromRateHz === toRateHz) {
    return new Int16Array(input);
  }

  const ratio = fromRateHz / toRateHz;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Int16Array(outputLength);

  if (ratio > 1) {
    // Downsampling: triangular window averaging around source position to prevent aliasing
    const radius = Math.max(1, Math.ceil(ratio));
    for (let i = 0; i < outputLength; i++) {
      const center = i * ratio;
      const start = Math.max(0, Math.floor(center - radius));
      const end = Math.min(input.length - 1, Math.ceil(center + radius));
      let weightedSum = 0;
      let weightTotal = 0;
      for (let j = start; j <= end; j++) {
        const dist = Math.abs(j - center);
        const weight = Math.max(0, 1 - dist / (radius + 0.0001));
        weightedSum += (input[j] ?? 0) * weight;
        weightTotal += weight;
      }
      const sample = weightTotal > 0 ? weightedSum / weightTotal : (input[Math.min(input.length - 1, Math.round(center))] ?? 0);
      output[i] = clampInt16(sample);
    }
  } else {
    // Upsampling: linear interpolation
    for (let i = 0; i < outputLength; i++) {
      const srcPos = i * ratio;
      const idx0 = Math.floor(srcPos);
      const idx1 = Math.min(input.length - 1, idx0 + 1);
      const frac = srcPos - idx0;
      const s0 = input[idx0] ?? 0;
      const s1 = input[idx1] ?? s0;
      output[i] = clampInt16(s0 + (s1 - s0) * frac);
    }
  }

  return output;
}

export function clampInt16(value: number): number {
  const rounded = Math.round(value);
  if (rounded > 32767) return 32767;
  if (rounded < -32768) return -32768;
  return rounded;
}

/**
 * Convenience helpers enforcing the verified LFM3-Omni wire contract:
 * 16 kHz mono PCM16 input, 24 kHz mono PCM16 output.
 */
export function ensureLfm3InputPcm16(pcm: Int16Array, sourceRateHz: number): Int16Array {
  return resamplePcm16(pcm, sourceRateHz, AUDIO_SAMPLE_RATES.lfm3OmniInputHz);
}

export function ensureRealtime24kPcm16(pcm: Int16Array, sourceRateHz: number): Int16Array {
  return resamplePcm16(pcm, sourceRateHz, AUDIO_SAMPLE_RATES.lfm3OmniOutputHz);
}

/**
 * Splits a PCM16 buffer into fixed-duration frames (e.g. 20ms = 320 samples at 16kHz).
 */
export function chunkPcm16(input: Int16Array, chunkSamples: number): Int16Array[] {
  if (chunkSamples <= 0) {
    throw new Error(`chunkSamples must be > 0, got ${chunkSamples}`);
  }
  if (input.length === 0) return [];
  const chunks: Int16Array[] = [];
  for (let offset = 0; offset < input.length; offset += chunkSamples) {
    chunks.push(input.subarray(offset, Math.min(input.length, offset + chunkSamples)));
  }
  return chunks;
}

/**
 * Concatenates multiple Int16Array audio frames into one contiguous buffer.
 */
export function concatPcm16(chunks: readonly Int16Array[]): Int16Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Normalized RMS amplitude in [0, 1] for energy-based VAD and barge-in detection.
 */
export function computePcm16Rms(pcm: Int16Array): number {
  if (pcm.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const norm = (pcm[i] ?? 0) / 32768;
    sumSq += norm * norm;
  }
  return Math.min(1, Math.sqrt(sumSq / pcm.length));
}

/**
 * Computes 4 normalized waveform bar levels [0..1] for the Skydive voice pill UI.
 */
export function computeVoiceLevels(pcm: Int16Array): [number, number, number, number] {
  if (pcm.length < 4) {
    const rms = computePcm16Rms(pcm);
    return [rms, rms, rms, rms];
  }
  const seg = Math.floor(pcm.length / 4);
  const b0 = Math.min(1, computePcm16Rms(pcm.subarray(0, seg)) * 2.8);
  const b1 = Math.min(1, computePcm16Rms(pcm.subarray(seg, seg * 2)) * 3.2);
  const b2 = Math.min(1, computePcm16Rms(pcm.subarray(seg * 2, seg * 3)) * 3.2);
  const b3 = Math.min(1, computePcm16Rms(pcm.subarray(seg * 3)) * 2.8);
  return [b0, b1, b2, b3];
}

/**
 * Rolling PCM16 ring buffer (e.g. 5 seconds at 16 kHz = 80,000 samples) used to
 * preserve mic audio during WebSocket reconnect / GoAway handoffs.
 */
export class Pcm16RingBuffer {
  private readonly buffer: Int16Array;
  private writeIndex = 0;
  private filled = 0;

  constructor(private readonly capacitySamples: number) {
    if (capacitySamples <= 0) {
      throw new Error(`capacitySamples must be positive, got ${capacitySamples}`);
    }
    this.buffer = new Int16Array(capacitySamples);
  }

  push(samples: Int16Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.buffer[this.writeIndex] = samples[i] ?? 0;
      this.writeIndex = (this.writeIndex + 1) % this.capacitySamples;
      if (this.filled < this.capacitySamples) {
        this.filled++;
      }
    }
  }

  drain(): Int16Array {
    if (this.filled === 0) return new Int16Array(0);
    const out = new Int16Array(this.filled);
    const start = (this.writeIndex - this.filled + this.capacitySamples) % this.capacitySamples;
    for (let i = 0; i < this.filled; i++) {
      out[i] = this.buffer[(start + i) % this.capacitySamples] ?? 0;
    }
    this.clear();
    return out;
  }

  clear(): void {
    this.writeIndex = 0;
    this.filled = 0;
  }

  get length(): number {
    return this.filled;
  }
}
