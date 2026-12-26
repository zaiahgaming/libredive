import { describe, expect, it } from 'vitest';
import {
  type AudioBufferLike,
  type AudioBufferSourceNodeLike,
  type AudioContextLike,
  type AudioNodeLike,
  type AudioParamLike,
  type GainNodeLike,
  PcmStreamPlayer,
  applyMicroFadeEdges,
  pcm16ToBase64,
} from '../index.js';

interface RecordedRamp {
  kind: 'setValue' | 'linear' | 'exponential' | 'setTarget' | 'cancel';
  value?: number;
  time: number;
}

class MockAudioParam implements AudioParamLike {
  value = 1;
  events: RecordedRamp[] = [];

  setValueAtTime(value: number, startTime: number): AudioParamLike {
    this.value = value;
    this.events.push({ kind: 'setValue', value, time: startTime });
    return this;
  }
  linearRampToValueAtTime(value: number, endTime: number): AudioParamLike {
    this.value = value;
    this.events.push({ kind: 'linear', value, time: endTime });
    return this;
  }
  exponentialRampToValueAtTime(value: number, endTime: number): AudioParamLike {
    if (value <= 0) {
      throw new RangeError('exponentialRampToValueAtTime target must be strictly positive');
    }
    this.value = value;
    this.events.push({ kind: 'exponential', value, time: endTime });
    return this;
  }
  setTargetAtTime(target: number, startTime: number, _timeConstant: number): AudioParamLike {
    this.value = target;
    this.events.push({ kind: 'setTarget', value: target, time: startTime });
    return this;
  }
  cancelScheduledValues(cancelTime: number): AudioParamLike {
    this.events.push({ kind: 'cancel', time: cancelTime });
    return this;
  }
}

class MockGainNode implements GainNodeLike {
  readonly gain = new MockAudioParam();
  connectedTo: AudioNodeLike[] = [];
  connect(dest: AudioNodeLike): AudioNodeLike {
    this.connectedTo.push(dest);
    return dest;
  }
  disconnect(): void {
    this.connectedTo = [];
  }
}

class MockBufferSource implements AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  disconnected = false;

  connect(dest: AudioNodeLike): AudioNodeLike {
    return dest;
  }
  disconnect(): void {
    this.disconnected = true;
  }
  start(when = 0): void {
    this.startedAt = when;
  }
  stop(when = 0): void {
    this.stoppedAt = when;
  }
}

class MockAudioContext implements AudioContextLike {
  currentTime = 1.0;
  readonly sampleRate: number;
  state: AudioContextState = 'running';
  readonly destination: AudioNodeLike = {
    connect: (d) => d,
    disconnect: () => undefined,
  };

  gains: MockGainNode[] = [];
  sources: MockBufferSource[] = [];

  constructor(sampleRate = 24_000) {
    this.sampleRate = sampleRate;
  }

  async resume(): Promise<void> {
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.state = 'closed';
  }
  createGain(): GainNodeLike {
    const g = new MockGainNode();
    this.gains.push(g);
    return g;
  }
  createBuffer(
    numberOfChannels: number,
    length: number,
    sampleRate: number,
  ): AudioBufferLike {
    const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return {
      sampleRate,
      length,
      duration: length / sampleRate,
      numberOfChannels,
      getChannelData: (c) => channels[c] ?? new Float32Array(length),
    };
  }
  createBufferSource(): AudioBufferSourceNodeLike {
    const s = new MockBufferSource();
    this.sources.push(s);
    return s;
  }
}

function makePcm16Tone(freqHz: number, sampleRateHz: number, durationMs: number): Int16Array {
  const count = Math.round((sampleRateHz * durationMs) / 1000);
  const pcm = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    pcm[i] = Math.round(16_000 * Math.sin((2 * Math.PI * freqHz * i) / sampleRateHz));
  }
  return pcm;
}

describe('applyMicroFadeEdges', () => {
  it('applies click-free 3ms raised-cosine fade-in & fade-out starting and ending at zero', () => {
    const sr = 24_000;
    const ones = new Float32Array(2400).fill(1.0); // 100ms DC signal
    applyMicroFadeEdges(ones, sr, 3);

    expect(ones[0]).toBe(0);
    expect(ones[ones.length - 1]).toBe(0);
    // Midpoint stays untouched at 1.0
    expect(ones[1200]).toBe(1.0);
    // Raised-cosine sum symmetry check across the 3ms (72-sample) window
    const fadeLen = Math.round((sr * 3) / 1000);
    for (let i = 0; i < fadeLen; i++) {
      const fadeIn = ones[i] ?? 0;
      const fadeOut = ones[ones.length - fadeLen + i] ?? 0;
      expect(fadeIn + fadeOut).toBeCloseTo(1.0, 2);
    }
  });
});

describe('PcmStreamPlayer (24kHz jitter buffer & <5ms barge-in cutoff)', () => {
  it('schedules 24 kHz chunks with 40ms jitter lead time and seamless 3ms crossfade overlap', () => {
    const ctx = new MockAudioContext(24_000);
    const player = new PcmStreamPlayer({
      audioContext: ctx,
      defaultSampleRateHz: 24_000,
      jitterBufferMs: 40,
      edgeFadeMs: 3,
    });

    const chunk1 = makePcm16Tone(440, 24_000, 100); // 2400 samples = 0.1s
    const chunk2 = makePcm16Tone(440, 24_000, 100);

    expect(player.enqueuePcm16(chunk1, 24_000)).toBe(true);
    expect(player.enqueueBase64(pcm16ToBase64(chunk2), 24_000)).toBe(true);

    expect(ctx.sources.length).toBe(2);
    // Chunk 1 starts at currentTime (1.0) + 40ms jitter buffer = 1.04s
    expect(ctx.sources[0]?.startedAt).toBeCloseTo(1.04, 5);
    // Chunk 2 overlaps chunk 1 tail by 3ms raised-cosine crossfade -> 1.14 - 0.003 = 1.137s
    expect(ctx.sources[1]?.startedAt).toBeCloseTo(1.137, 5);

    // Verify micro-faded buffer edges are click-free
    const buf0 = ctx.sources[0]?.buffer?.getChannelData(0);
    expect(buf0?.[0]).toBe(0);
    expect(buf0?.[(buf0?.length ?? 1) - 1]).toBe(0);

    const state = player.getPlaybackState();
    expect(state.isPlaying).toBe(true);
    expect(state.chunksPlayed).toBe(2);
    expect(state.totalSamples).toBe(4800);
    expect(state.activeSources).toBe(2);
    expect(state.bufferedMs).toBeCloseTo(237, 0); // 1.237 - 1.0 = 237ms

    // Simulate both sources finishing
    ctx.currentTime = 1.3;
    ctx.sources[0]?.onended?.();
    ctx.sources[1]?.onended?.();

    const finished = player.getPlaybackState();
    expect(finished.isPlaying).toBe(false);
    expect(finished.bufferedMs).toBe(0);
    expect(finished.activeSources).toBe(0);
  });

  it('supports arbitrary sample rates (16 kHz / 48 kHz) alongside 24 kHz', () => {
    const ctx = new MockAudioContext(24_000);
    const player = new PcmStreamPlayer({ audioContext: ctx });

    const chunk16k = makePcm16Tone(300, 16_000, 50);
    player.enqueuePcm16(chunk16k, 16_000);
    expect(ctx.sources[0]?.buffer?.sampleRate).toBe(16_000);
    expect(player.getPlaybackState().sampleRateHz).toBe(16_000);
  });

  it('executes <5ms barge-in stopImmediately(): 3ms exponential ramp, flushes all queued sources, and resets cleanly', () => {
    const ctx = new MockAudioContext(24_000);
    const player = new PcmStreamPlayer({
      audioContext: ctx,
      jitterBufferMs: 40,
      bargeInFadeMs: 3,
    });

    // Queue 4 chunks (400ms)
    for (let i = 0; i < 4; i++) {
      player.enqueuePcm16(makePcm16Tone(520, 24_000, 100), 24_000);
    }
    expect(player.getPlaybackState().activeSources).toBe(4);
    expect(player.getPlaybackState().isPlaying).toBe(true);

    // Advance time mid-utterance and trigger barge-in
    ctx.currentTime = 1.12;
    const retiringGenGain = ctx.gains[1]; // gains[0]=masterGain, gains[1]=initial generationGain
    const result = player.stopImmediately();

    expect(result.flushedSources).toBe(4);
    expect(result.fadeMs).toBe(3);
    expect(result.fadeMs).toBeLessThan(5);
    expect(result.elapsedMs).toBeLessThan(5);

    // Check retiring generationGain used a click-free 3ms exponential ramp to 0.0001
    const expRamp = retiringGenGain?.gain.events.find((e) => e.kind === 'exponential');
    expect(expRamp).toBeDefined();
    expect(expRamp?.value).toBeCloseTo(0.0001, 5);
    expect((expRamp?.time ?? 0) - 1.12).toBeCloseTo(0.003, 5);

    // Every previously queued source was scheduled to stop within <5ms
    for (const src of ctx.sources) {
      expect(src.stoppedAt).not.toBeNull();
      expect((src.stoppedAt ?? 0) - 1.12).toBeLessThan(0.005);
    }

    // State immediately reports idle & zero buffered audio
    const after = player.getPlaybackState();
    expect(after.isPlaying).toBe(false);
    expect(after.bufferedMs).toBe(0);
    expect(after.activeSources).toBe(0);

    // Fresh generation gain allocated so new speech plays immediately at full gain
    expect(ctx.gains.length).toBe(3);
    expect(ctx.gains[2]?.gain.value).toBe(1);
    player.enqueuePcm16(makePcm16Tone(660, 24_000, 80), 24_000);
    expect(player.getPlaybackState().isPlaying).toBe(true);
    expect(player.getPlaybackState().activeSources).toBe(1);
  });
});
