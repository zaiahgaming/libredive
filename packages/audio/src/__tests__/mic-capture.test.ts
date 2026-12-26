import { describe, expect, it, vi } from 'vitest';
import {
  MIC_WORKLET_PROCESSOR_NAME,
  MicCaptureStreamer,
  StreamingAntiAliasedResampler,
  VoiceActivityDetector,
  analyzeSpeechSpectrum,
  base64ToPcm16,
  computePowerSpectrum,
  computeRmsFloat32,
  computeSyntheticIdleLevels,
  createMicWorkletProcessorSource,
  downsampleFloat32ToPcm16,
  float32ToInt16,
  int16ToFloat32,
  pcm16ToBase64,
  resampleFloat32AntiAliased,
} from '../index.js';

function makeSine(freqHz: number, sampleRateHz: number, durationSec: number, amp = 0.7): Float32Array {
  const len = Math.round(sampleRateHz * durationSec);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRateHz);
  }
  return out;
}

function makeSpeechLikeFrame(sampleRateHz: number, durationSec: number, amp = 0.35): Float32Array {
  const len = Math.round(sampleRateHz * durationSec);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRateHz;
    // Voiced vowel formants: F0=210Hz, F1=620Hz, F2=1450Hz, F3=2600Hz
    out[i] =
      amp *
      (0.35 * Math.sin(2 * Math.PI * 210 * t) +
        0.4 * Math.sin(2 * Math.PI * 620 * t) +
        0.2 * Math.sin(2 * Math.PI * 1450 * t) +
        0.05 * Math.sin(2 * Math.PI * 2600 * t));
  }
  return out;
}

function measureSineSnrDb(signal: Float32Array, targetFreqHz: number, sampleRateHz: number): number {
  // Trim edge transient (first/last 40 samples)
  const trim = 40;
  const start = trim;
  const end = signal.length - trim;
  const n = end - start;
  // Best-fit A*cos(wt) + B*sin(wt) at exact target frequency
  let sumCos = 0;
  let sumSin = 0;
  let sumCos2 = 0;
  let sumSin2 = 0;
  for (let i = start; i < end; i++) {
    const angle = (2 * Math.PI * targetFreqHz * i) / sampleRateHz;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const x = signal[i] ?? 0;
    sumCos += x * c;
    sumSin += x * s;
    sumCos2 += c * c;
    sumSin2 += s * s;
  }
  const a = sumCos / sumCos2;
  const b = sumSin / sumSin2;

  let sigPower = 0;
  let errPower = 0;
  for (let i = start; i < end; i++) {
    const angle = (2 * Math.PI * targetFreqHz * i) / sampleRateHz;
    const ideal = a * Math.cos(angle) + b * Math.sin(angle);
    const actual = signal[i] ?? 0;
    sigPower += ideal * ideal;
    const diff = actual - ideal;
    errPower += diff * diff;
  }
  if (errPower <= 1e-12 || n <= 0) return 120;
  return 10 * Math.log10(sigPower / errPower);
}

describe('Anti-aliased resampler & PCM16 codecs', () => {
  it('round-trips Int16Array <-> base64 accurately (zero Node Buffer)', () => {
    const original = new Int16Array([-32768, -12345, -1, 0, 1, 1024, 32767]);
    const b64 = pcm16ToBase64(original);
    const decoded = base64ToPcm16(b64);
    expect(Array.from(decoded)).toEqual(Array.from(original));
  });

  it('downsamples 48 kHz -> 16 kHz sine wave with exact frequency & >55 dB SNR', () => {
    const src48k = makeSine(1000, 48_000, 0.25, 0.75);
    const dst16k = resampleFloat32AntiAliased(src48k, 48_000, 16_000);

    expect(dst16k.length).toBe(4000);

    // Check peak spectral bin matches 1000 Hz
    const power = computePowerSpectrum(dst16k.subarray(500, 1524), 1024);
    let peakBin = 0;
    let peakVal = -1;
    for (let k = 1; k < power.length; k++) {
      const v = power[k] ?? 0;
      if (v > peakVal) {
        peakVal = v;
        peakBin = k;
      }
    }
    const peakFreqHz = (peakBin * 16_000) / 1024;
    expect(Math.abs(peakFreqHz - 1000)).toBeLessThan(20);

    const snrDb = measureSineSnrDb(dst16k, 1000, 16_000);
    expect(snrDb).toBeGreaterThan(55);
  });

  it('downsamples 44.1 kHz -> 16 kHz cleanly with >50 dB SNR', () => {
    const src44k = makeSine(800, 44_100, 0.25, 0.7);
    const dst16k = resampleFloat32AntiAliased(src44k, 44_100, 16_000);
    expect(dst16k.length).toBe(4000);

    const snrDb = measureSineSnrDb(dst16k, 800, 16_000);
    expect(snrDb).toBeGreaterThan(50);
  });

  it('rejects out-of-band 12 kHz tone (>8 kHz Nyquist) by >45 dB during 48kHz -> 16kHz downsampling', () => {
    const aliasTone48k = makeSine(12_000, 48_000, 0.2, 0.8);
    const dst16k = resampleFloat32AntiAliased(aliasTone48k, 48_000, 16_000);
    // Measure steady-state interior RMS (avoid boundary transients)
    const interior = dst16k.subarray(40, dst16k.length - 40);
    const inRms = computeRmsFloat32(aliasTone48k);
    const outRms = computeRmsFloat32(interior);
    const attenuationDb = 20 * Math.log10(inRms / Math.max(1e-9, outRms));
    expect(attenuationDb).toBeGreaterThan(45);
  });

  it('StreamingAntiAliasedResampler processes 128-sample Web Audio quanta with >50 dB SNR', () => {
    const src48k = makeSine(1000, 48_000, 0.2, 0.7);
    const resampler = new StreamingAntiAliasedResampler(48_000, 16_000);
    const chunks: Float32Array[] = [];
    for (let i = 0; i < src48k.length; i += 128) {
      chunks.push(resampler.process(src48k.subarray(i, Math.min(src48k.length, i + 128))));
    }
    chunks.push(resampler.flush());

    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    const joined = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      joined.set(c, offset);
      offset += c.length;
    }

    expect(joined.length).toBeGreaterThan(3100);
    const snrDb = measureSineSnrDb(joined, 1000, 16_000);
    expect(snrDb).toBeGreaterThan(50);
  });

  it('downsampleFloat32ToPcm16 outputs valid Int16Array without clipping', () => {
    const src = makeSine(500, 48_000, 0.1, 0.5);
    const pcm16 = downsampleFloat32ToPcm16(src, 48_000, 16_000);
    expect(pcm16.length).toBe(1600);
    const peak = Math.max(...Array.from(pcm16, (v) => Math.abs(v)));
    expect(peak).toBeGreaterThan(15_000);
    expect(peak).toBeLessThan(20_000);
  });

  it('preserves upper speech passband (5.5 kHz sibilants & 100-6500 Hz chirp > 80 dB SNR) with sharp 9.5 kHz stopband rejection (> 75 dB)', () => {
    // Regression test for Wave 17 passband droop fix (sincLobes 8 -> 20, cutoff 0.88 -> 0.925)
    const sibilant48k = makeSine(5500, 48_000, 0.25, 0.7);
    const sibilant16k = resampleFloat32AntiAliased(sibilant48k, 48_000, 16_000);
    expect(measureSineSnrDb(sibilant16k, 5500, 16_000)).toBeGreaterThan(80);

    // Log chirp 100 Hz -> 6500 Hz
    const dur = 0.4;
    const k = Math.log(6500 / 100) / dur;
    const synthChirp = (sr: number) => {
      const n = Math.round(sr * dur);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        out[i] = 0.65 * Math.sin((2 * Math.PI * 100 * (Math.exp(k * t) - 1)) / k);
      }
      return out;
    };
    const chirp48 = synthChirp(48_000);
    const chirpRef16 = synthChirp(16_000);
    const chirpOut16 = resampleFloat32AntiAliased(chirp48, 48_000, 16_000);
    let sigP = 0;
    let errP = 0;
    for (let i = 80; i < chirpRef16.length - 80; i++) {
      const r = chirpRef16[i] ?? 0;
      const d = (chirpOut16[i] ?? 0) - r;
      sigP += r * r;
      errP += d * d;
    }
    const chirpSnrDb = 10 * Math.log10(sigP / Math.max(1e-14, errP));
    expect(chirpSnrDb).toBeGreaterThan(80);

    // Near-Nyquist 9.5 kHz alias tone rejected by > 75 dB
    const nearAlias48 = makeSine(9500, 48_000, 0.25, 0.8);
    const nearAlias16 = resampleFloat32AntiAliased(nearAlias48, 48_000, 16_000);
    const rejDb =
      20 *
      Math.log10(
        computeRmsFloat32(nearAlias48) /
          Math.max(1e-10, computeRmsFloat32(nearAlias16.subarray(48, nearAlias16.length - 48))),
      );
    expect(rejDb).toBeGreaterThan(75);
  });
});

describe('4-band speech equalizer & Zero-silent-burn VAD', () => {
  it('separates speech energy across all 4 frequency bands [b0, b1, b2, b3]', () => {
    const low = analyzeSpeechSpectrum(makeSine(180, 16_000, 0.032, 0.6), 16_000).bands;
    const f1 = analyzeSpeechSpectrum(makeSine(600, 16_000, 0.032, 0.6), 16_000).bands;
    const f2 = analyzeSpeechSpectrum(makeSine(1700, 16_000, 0.032, 0.6), 16_000).bands;
    const air = analyzeSpeechSpectrum(makeSine(4200, 16_000, 0.032, 0.6), 16_000).bands;

    expect(low[0]).toBeGreaterThan(low[2] + 0.3);
    expect(f1[1]).toBeGreaterThan(f1[3] + 0.3);
    expect(f2[2]).toBeGreaterThan(f2[0] + 0.3);
    expect(air[3]).toBeGreaterThan(air[0] + 0.3);
  });

  it('rejects silence, sub-bass rumble, and high-frequency hiss; triggers on speech with hangover', () => {
    const vad = new VoiceActivityDetector({
      sampleRateHz: 16_000,
      onsetHoldMs: 40,
      hangoverMs: 120,
    });

    // 1. Silence: 10 frames (200ms) -> zero transmission
    const silence = new Float32Array(320);
    for (let i = 0; i < 10; i++) {
      const d = vad.processFloat32(silence);
      expect(d.shouldTransmit).toBe(false);
      expect(d.isSpeech).toBe(false);
    }

    // 2. Sub-bass 25 Hz rumble -> rejected by ZCR + speech-band ratio
    const rumble = makeSine(25, 16_000, 0.02, 0.4);
    for (let i = 0; i < 6; i++) {
      expect(vad.processFloat32(rumble).shouldTransmit).toBe(false);
    }

    // 3. Ultrasonic / high-frequency hiss (6800 Hz) -> rejected by ZCR + speech-band ratio
    const hiss = makeSine(6800, 16_000, 0.02, 0.4);
    for (let i = 0; i < 6; i++) {
      expect(vad.processFloat32(hiss).shouldTransmit).toBe(false);
    }

    // 4. Voiced speech frames (20ms each): onset after 40ms (2 frames)
    const speech = makeSpeechLikeFrame(16_000, 0.02, 0.35);
    const d1 = vad.processFloat32(speech);
    expect(d1.rawSpeechDetected).toBe(true);
    expect(d1.shouldTransmit).toBe(false); // 20ms < 40ms onset hold

    const d2 = vad.processFloat32(speech);
    expect(d2.transition).toBe('speech-start');
    expect(d2.shouldTransmit).toBe(true);
    expect(d2.isSpeech).toBe(true);

    // 5. Trailing silence enters 120ms hangover (6 frames of 20ms)
    for (let i = 0; i < 5; i++) {
      const h = vad.processFloat32(silence);
      expect(h.rawSpeechDetected).toBe(false);
      expect(h.shouldTransmit).toBe(true);
      expect(h.hangoverRemainingMs).toBeGreaterThan(0);
    }

    // 6th silent frame expires hangover -> speech-end
    const end = vad.processFloat32(silence);
    expect(end.transition).toBe('speech-end');
    expect(end.shouldTransmit).toBe(false);
    expect(end.isSpeech).toBe(false);
  });
});

describe('MicCaptureStreamer (Inline Worklet, Zero-Silent-Burn Gate & Synthetic Fallback)', () => {
  it('generates self-contained AudioWorkletProcessor source with zero external imports', () => {
    const src = createMicWorkletProcessorSource(MIC_WORKLET_PROCESSOR_NAME);
    expect(src).toContain('extends AudioWorkletProcessor');
    expect(src).toContain(`registerProcessor("${MIC_WORKLET_PROCESSOR_NAME}"`);
    expect(src).not.toContain('import ');
    expect(src).not.toContain('require(');
  });

  it('blocks silent frames completely, emits speech + pre-roll + barge-in, and downsamples 48k -> 16k', () => {
    const emitted: number[] = [];
    const onSpeechStart = vi.fn();
    const onSpeechEnd = vi.fn();
    const onBargeIn = vi.fn();

    const streamer = new MicCaptureStreamer({
      targetSampleRateHz: 16_000,
      chunkDurationMs: 20,
      preRollFrames: 2,
      bargeInMs: 120,
      vad: { onsetHoldMs: 40, hangoverMs: 80 },
      onAudioChunk: (chunk) => {
        expect(chunk.sampleRateHz).toBe(16_000);
        expect(chunk.pcm16.length).toBe(320);
        expect(chunk.pcm16Base64.length).toBeGreaterThan(0);
        emitted.push(chunk.isPreRoll ? 1 : 0);
      },
      onSpeechStart,
      onSpeechEnd,
      onBargeIn,
    });

    // Feed 200ms of 48kHz silence -> ZERO chunks emitted
    streamer.processExternalFloat32(new Float32Array(48_000 * 0.2), 48_000);
    expect(emitted.length).toBe(0);
    expect(streamer.getStats().framesTransmitted).toBe(0);
    expect(streamer.getStats().framesSuppressedByVad).toBeGreaterThan(0);

    // Feed 240ms of 48kHz speech -> triggers speech-start, pre-roll, and barge-in
    streamer.processExternalFloat32(makeSpeechLikeFrame(48_000, 0.24, 0.4), 48_000);
    expect(onSpeechStart).toHaveBeenCalledTimes(1);
    expect(onBargeIn).toHaveBeenCalledTimes(1);
    expect(emitted.filter((flag) => flag === 1).length).toBe(2); // 2 pre-roll frames
    expect(emitted.length).toBeGreaterThan(6);

    // Feed 200ms of 48kHz silence -> closes speech after hangover
    streamer.processExternalFloat32(new Float32Array(48_000 * 0.2), 48_000);
    expect(onSpeechEnd).toHaveBeenCalledTimes(1);

    // Verify float32ToInt16 / int16ToFloat32 helper sanity
    const back = int16ToFloat32(float32ToInt16(new Float32Array([0, 0.5, -0.5])));
    expect(back[1]).toBeCloseTo(0.5, 3);
    expect(back[2]).toBeCloseTo(-0.5, 3);
  });

  it('gracefully falls back to synthetic idle waveform when no mic device exists (Node / headless VM)', async () => {
    const levelUpdates: Array<[number, number, number, number]> = [];
    const chunksEmitted: number[] = [];

    const streamer = new MicCaptureStreamer({
      eqFps: 60,
      fallbackToSyntheticOnNoMic: true,
      onLevels: (levels) => levelUpdates.push(levels),
      onAudioChunk: () => chunksEmitted.push(1),
    });

    const mode = await streamer.start();
    expect(mode).toBe('synthetic-demo');

    await new Promise((resolve) => setTimeout(resolve, 65));
    streamer.stop();

    expect(levelUpdates.length).toBeGreaterThanOrEqual(2);
    for (const [b0, b1, b2, b3] of levelUpdates) {
      for (const v of [b0, b1, b2, b3]) {
        expect(v).toBeGreaterThanOrEqual(0.03);
        expect(v).toBeLessThanOrEqual(0.35);
      }
    }
    // Zero tokens burned in synthetic demo mode!
    expect(chunksEmitted.length).toBe(0);

    // Direct helper check
    const sample = computeSyntheticIdleLevels(1.23);
    expect(sample.length).toBe(4);
  });
});
