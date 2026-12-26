import { describe, expect, it } from 'vitest';
import {
  SFX_IDS,
  SFX_MAX_PEAK_LINEAR,
  SFX_PATCHES,
  type SfxId,
  SkydiveSfxEngine,
  computePowerSpectrum,
  computeRmsFloat32,
  linearToDbfs,
  renderSfxPcm,
  renderSfxPcm16,
} from '../index.js';

function createMockWebAudioContext() {
  const createdNodes: string[] = [];
  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime: () => undefined,
    linearRampToValueAtTime: () => undefined,
    exponentialRampToValueAtTime: (v: number) => {
      if (v <= 0) throw new RangeError('exponentialRamp target must be > 0');
    },
    setTargetAtTime: () => undefined,
    cancelScheduledValues: () => undefined,
  });

  const makeNode = (kind: string) => {
    createdNodes.push(kind);
    return {
      connect: (dest: unknown) => dest,
      disconnect: () => undefined,
    };
  };

  const ctx = {
    currentTime: 0.5,
    sampleRate: 44_100,
    state: 'running',
    destination: makeNode('destination'),
    resume: async () => undefined,
    close: async () => undefined,
    createGain: () => ({ ...makeNode('gain'), gain: makeParam(1) }),
    createDynamicsCompressor: () => ({
      ...makeNode('compressor'),
      threshold: makeParam(-14),
      knee: makeParam(18),
      ratio: makeParam(6),
      attack: makeParam(0.003),
      release: makeParam(0.12),
    }),
    createBiquadFilter: () => ({
      ...makeNode('biquad'),
      type: 'lowpass',
      frequency: makeParam(1000),
      Q: makeParam(0.7),
    }),
    createStereoPanner: () => ({
      ...makeNode('panner'),
      pan: makeParam(0),
    }),
    createOscillator: () => ({
      ...makeNode('oscillator'),
      type: 'sine',
      frequency: makeParam(440),
      start: () => undefined,
      stop: () => undefined,
    }),
    createBuffer: (_ch: number, len: number, sr: number) => {
      const data = new Float32Array(len);
      return { sampleRate: sr, length: len, getChannelData: () => data };
    },
    createBufferSource: () => ({
      ...makeNode('bufferSource'),
      buffer: null,
      start: () => undefined,
      stop: () => undefined,
    }),
  };

  return { ctx: ctx as unknown as AudioContext, createdNodes };
}

describe('Procedural Skydive Liquid-Glass SFX (All 7 offline waveforms)', () => {
  it('exposes all 7 required Liquid-Glass SFX identifiers', () => {
    expect(SFX_IDS).toEqual([
      'listenStart',
      'listenStop',
      'cloudBudSubmit',
      'actionClick',
      'guideCallout',
      'safetyConfirm',
      'emergencyStop',
    ]);
  });

  for (const id of SFX_IDS) {
    it(`renders "${id}" with non-zero RMS, zero NaN/Infinity, zero clipping <= -12 dBFS, and click-free attack/release`, () => {
      const pcm = renderSfxPcm(id as SfxId, { sampleRateHz: 44_100, volume: 1.0 });
      expect(pcm.length).toBeGreaterThan(200);

      let peak = 0;
      let maxDelta = 0;
      for (let i = 0; i < pcm.length; i++) {
        const s = pcm[i] ?? 0;
        expect(Number.isFinite(s)).toBe(true);
        const a = Math.abs(s);
        if (a > peak) peak = a;
        if (i > 0) {
          const delta = Math.abs(s - (pcm[i - 1] ?? 0));
          if (delta > maxDelta) maxDelta = delta;
        }
      }

      const rms = computeRmsFloat32(pcm);
      const peakDbfs = linearToDbfs(peak);

      // Non-zero acoustic presence
      expect(rms).toBeGreaterThan(0.01);
      // Zero clipping (<= 0.95) AND strictly normalized <= -12 dBFS!
      expect(peak).toBeLessThanOrEqual(0.95);
      expect(peak).toBeLessThanOrEqual(SFX_MAX_PEAK_LINEAR + 1e-6);
      expect(peakDbfs).toBeLessThanOrEqual(-11.99);

      // Click-free smooth attack & release edges (starts at 0, ends at 0, gentle onset & tail)
      expect(Math.abs(pcm[0] ?? 1)).toBe(0);
      expect(Math.abs(pcm[pcm.length - 1] ?? 1)).toBe(0);

      // First 0.5ms (~22 samples) should stay very quiet (smooth attack, no step click)
      const firstHalfMsPeak = Math.max(
        ...Array.from(pcm.subarray(0, 22), (v) => Math.abs(v)),
      );
      expect(firstHalfMsPeak).toBeLessThan(peak * 0.25);

      // Final 2ms (~88 samples) should smoothly decay to silence
      const tailPeak = Math.max(
        ...Array.from(pcm.subarray(pcm.length - 88), (v) => Math.abs(v)),
      );
      expect(tailPeak).toBeLessThan(peak * 0.15);

      // No harsh step discontinuities anywhere in waveform
      expect(maxDelta).toBeLessThan(0.18);

      // PCM16 export also valid & non-zero
      const pcm16 = renderSfxPcm16(id as SfxId, { sampleRateHz: 44_100, volume: 1.0 });
      expect(pcm16.length).toBe(pcm.length);
    });
  }

  it('produces distinct acoustic characters (18ms tactile click vs low percussive emergencyStop vs bright listenStart)', () => {
    const click = renderSfxPcm('actionClick', { sampleRateHz: 44_100 });
    const stop = renderSfxPcm('emergencyStop', { sampleRateHz: 44_100 });
    const start = renderSfxPcm('listenStart', { sampleRateHz: 44_100 });

    // actionClick is compact (~22ms total around 18ms body)
    expect(click.length / 44_100).toBeLessThan(0.03);
    expect(SFX_PATCHES.actionClick.tones[0]?.durationSec).toBeCloseTo(0.018, 4);

    // emergencyStop spectral centroid is much lower than crystalline listenStart
    const spectralCentroid = (samples: Float32Array): number => {
      const power = computePowerSpectrum(samples, 2048);
      let num = 0;
      let den = 0;
      for (let k = 1; k < power.length; k++) {
        const freq = (k * 44_100) / 2048;
        const p = power[k] ?? 0;
        num += freq * p;
        den += p;
      }
      return den > 0 ? num / den : 0;
    };

    expect(spectralCentroid(stop)).toBeLessThan(350);
    expect(spectralCentroid(start)).toBeGreaterThan(650);
  });

  it('scales cleanly with volume=0 producing exact silence', () => {
    const silent = renderSfxPcm('guideCallout', { volume: 0 });
    expect(computeRmsFloat32(silent)).toBe(0);
  });
});

describe('SkydiveSfxEngine (Master Bus, Mute & prefers-reduced-motion)', () => {
  it('respects master enabled, volume, and prefers-reduced-motion: reduce', () => {
    let reducedMotion = false;
    const { ctx, createdNodes } = createMockWebAudioContext();

    const engine = new SkydiveSfxEngine({
      enabled: true,
      volume: 0.8,
      respectReducedMotion: true,
      matchMedia: () => ({ matches: reducedMotion }),
      createAudioContext: () => ctx,
    });

    expect(engine.isEffectivelyMuted()).toBe(false);
    expect(engine.playListenStart()).toBe(true);
    // Verifies safe master limiter compressor is wired in Web Audio graph
    expect(createdNodes).toContain('compressor');
    expect(createdNodes).toContain('biquad');
    expect(createdNodes).toContain('oscillator');

    // Enabling prefers-reduced-motion suppresses SFX cleanly
    reducedMotion = true;
    expect(engine.isReducedMotionActive()).toBe(true);
    expect(engine.isEffectivelyMuted()).toBe(true);
    expect(engine.playGuideCallout()).toBe(false);

    // Disabling respectReducedMotion allows sound again
    engine.setRespectReducedMotion(false);
    expect(engine.isEffectivelyMuted()).toBe(false);
    expect(engine.playCloudBudSubmit()).toBe(true);

    // Master enabled=false silences everything
    engine.setEnabled(false);
    expect(engine.isEffectivelyMuted()).toBe(true);
    expect(engine.playSafetyConfirm()).toBe(false);

    // Volume 0 silences everything
    engine.setEnabled(true);
    engine.setVolume(0);
    expect(engine.isEffectivelyMuted()).toBe(true);
    expect(engine.playActionClick()).toBe(false);

    // Restoring volume allows emergencyStop (never cooldown-blocked)
    engine.setVolume(0.7);
    expect(engine.playEmergencyStop()).toBe(true);
    expect(engine.playEmergencyStop()).toBe(true);
  });
});
