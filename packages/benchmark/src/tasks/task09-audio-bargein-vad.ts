import {
  PcmStreamPlayer,
  VoiceActivityDetector,
  type AudioBufferLike,
  type AudioBufferSourceNodeLike,
  type AudioContextLike,
  type AudioNodeLike,
  type AudioParamLike,
  type GainNodeLike,
} from '@libredive/audio';
import { percentile, round2, round4, type ArenaTaskResult } from '../types.js';

// ============================================================================
// Lightweight Web Audio Context Mock (exact AudioContextLike contract)
// ============================================================================

class BenchAudioParam implements AudioParamLike {
  value = 1;
  setValueAtTime(v: number): AudioParamLike {
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number): AudioParamLike {
    this.value = v;
    return this;
  }
  exponentialRampToValueAtTime(v: number): AudioParamLike {
    this.value = v;
    return this;
  }
  setTargetAtTime(target: number): AudioParamLike {
    this.value = target;
    return this;
  }
  cancelScheduledValues(): AudioParamLike {
    return this;
  }
}

class BenchGainNode implements GainNodeLike {
  readonly gain = new BenchAudioParam();
  connect(dest: AudioNodeLike): AudioNodeLike {
    return dest;
  }
  disconnect(): void {}
}

class BenchSourceNode implements AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stoppedAt: number | null = null;
  connect(dest: AudioNodeLike): AudioNodeLike {
    return dest;
  }
  disconnect(): void {}
  start(when = 0): void {
    this.startedAt = when;
  }
  stop(when = 0): void {
    this.stoppedAt = when;
  }
}

class BenchAudioContext implements AudioContextLike {
  currentTime = 1.0;
  readonly sampleRate: number;
  state: AudioContextState = 'running';
  readonly destination: AudioNodeLike = {
    connect: (d) => d,
    disconnect: () => undefined,
  };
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
    return new BenchGainNode();
  }
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike {
    const chs = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      sampleRate,
      length,
      duration: length / sampleRate,
      numberOfChannels: channels,
      getChannelData: (c) => chs[c]!,
    };
  }
  createBufferSource(): AudioBufferSourceNodeLike {
    return new BenchSourceNode();
  }
}

function synthesizeSpeechFrame16k(frameIdx: number, samples = 320): Float32Array {
  const out = new Float32Array(samples);
  const sampleRate = 16_000;
  const baseSample = frameIdx * samples;
  for (let i = 0; i < samples; i += 1) {
    const t = (baseSample + i) / sampleRate;
    // Multi-formant voiced speech spectrum (300 Hz, 850 Hz, 1850 Hz)
    out[i] =
      0.16 * Math.sin(2 * Math.PI * 300 * t) +
      0.11 * Math.sin(2 * Math.PI * 850 * t) +
      0.06 * Math.sin(2 * Math.PI * 1850 * t);
  }
  return out;
}

function synthesizeAmbientSilenceFrame16k(frameIdx: number, samples = 320): Float32Array {
  const out = new Float32Array(samples);
  // Deterministic low-amplitude room tone (~ -54 dBFS, well below speech threshold)
  let seed = (frameIdx + 1) * 2654435761;
  for (let i = 0; i < samples; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    out[i] = white * 0.002;
  }
  return out;
}

export interface Task09Metrics extends Record<string, unknown> {
  readonly bargeInTrials: number;
  readonly bargeInFadeMs: number;
  readonly bargeInCallP50Ms: number;
  readonly bargeInCallP95Ms: number;
  readonly bargeInTotalCutoffP95Ms: number;
  readonly bargeInFlushedSourcesPerTrial: number;
  readonly vadSessionDurationSec: number;
  readonly vadTotalFrames: number;
  readonly vadPureSilenceFrames: number;
  readonly vadPureSilenceSuppressed: number;
  readonly vadPureSilenceSuppressionPct: number;
  readonly vadSpeechFrames: number;
  readonly vadSpeechFramesTransmitted: number;
  readonly vadSpeechRecallPct: number;
  readonly vadOverallFramesSuppressed: number;
  readonly vadOverallBandwidthSavedPct: number;
  readonly rawAudioKbPerMin: number;
  readonly vadAudioKbPerMin: number;
  readonly skydiveContinuousSilenceCreditsPerMinDefault: number;
  readonly skydiveContinuousSilenceCreditsPerMinFastest: number;
}

export async function runTask09AudioBargeinVad(): Promise<ArenaTaskResult<Task09Metrics>> {
  const t0 = performance.now();

  // --- Part A: <5ms Barge-In Cutoff Benchmark (20 trials, 12 queued 24kHz chunks each) ---
  const bargeInTrials = 20;
  const chunksPerTrial = 12;
  const speechChunk24k = new Int16Array(1920); // 80ms @ 24kHz
  for (let i = 0; i < speechChunk24k.length; i += 1) {
    speechChunk24k[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 24_000) * 12_000);
  }

  const callElapsedSamples: number[] = [];
  let bargeInFadeMs = 3;
  let allFlushedCleanly = true;

  for (let trial = 0; trial < bargeInTrials; trial += 1) {
    const ctx = new BenchAudioContext(24_000);
    const player = new PcmStreamPlayer({
      audioContext: ctx,
      defaultSampleRateHz: 24_000,
      bargeInFadeMs: 3,
    });

    for (let c = 0; c < chunksPerTrial; c += 1) {
      player.enqueuePcm16(speechChunk24k, 24_000);
    }

    const res = player.stopImmediately();
    bargeInFadeMs = res.fadeMs;
    callElapsedSamples.push(res.elapsedMs);

    const postState = player.getPlaybackState();
    if (res.flushedSources !== chunksPerTrial || postState.activeSources !== 0 || postState.isPlaying) {
      allFlushedCleanly = false;
    }
    await player.dispose();
  }

  const bargeInCallP50Ms = round4(percentile(callElapsedSamples, 50));
  const bargeInCallP95Ms = round4(percentile(callElapsedSamples, 95));
  const bargeInTotalCutoffP95Ms = round4(bargeInFadeMs + bargeInCallP95Ms);

  // --- Part B: Zero-Silent-Burn VAD over 60s Desktop Session (3,000 x 20ms frames @ 16kHz) ---
  // Pattern: 4 utterances of 2.5s each (= 10s speech, 500 frames) interspersed in 50s of ambient silence (2,500 frames)
  const vad = new VoiceActivityDetector();
  const totalFrames = 3000; // 60 seconds @ 20ms/frame
  const speechWindows: ReadonlyArray<readonly [number, number]> = [
    [250, 375],   // 5.0s - 7.5s
    [1000, 1125], // 20.0s - 22.5s
    [1750, 1875], // 35.0s - 37.5s
    [2500, 2625], // 50.0s - 52.5s
  ];

  const isSpeechFrame = (idx: number): boolean =>
    speechWindows.some(([start, end]) => idx >= start && idx < end);

  // 320ms hangover = 16 frames immediately following each utterance
  const isHangoverTailFrame = (idx: number): boolean =>
    speechWindows.some(([, end]) => idx >= end && idx < end + 16);

  let vadSpeechFrames = 0;
  let vadSpeechFramesTransmitted = 0;
  let vadPureSilenceFrames = 0;
  let vadPureSilenceSuppressed = 0;
  let vadOverallFramesSuppressed = 0;

  for (let i = 0; i < totalFrames; i += 1) {
    const speaking = isSpeechFrame(i);
    const frame = speaking
      ? synthesizeSpeechFrame16k(i, 320)
      : synthesizeAmbientSilenceFrame16k(i, 320);
    const decision = vad.processFloat32(frame);

    if (!decision.shouldTransmit) {
      vadOverallFramesSuppressed += 1;
    }

    if (speaking) {
      vadSpeechFrames += 1;
      if (decision.shouldTransmit) {
        vadSpeechFramesTransmitted += 1;
      }
    } else if (!isHangoverTailFrame(i)) {
      vadPureSilenceFrames += 1;
      if (!decision.shouldTransmit) {
        vadPureSilenceSuppressed += 1;
      }
    }
  }

  const vadPureSilenceSuppressionPct = round2(
    (vadPureSilenceSuppressed / Math.max(1, vadPureSilenceFrames)) * 100,
  );
  const vadSpeechRecallPct = round2(
    (vadSpeechFramesTransmitted / Math.max(1, vadSpeechFrames)) * 100,
  );
  const vadOverallBandwidthSavedPct = round2(
    (vadOverallFramesSuppressed / totalFrames) * 100,
  );

  // 16 kHz mono PCM16 = 32,000 bytes/sec = 1,875 KiB/min (1,920 KB/min decimal)
  const rawAudioKbPerMin = round2((16_000 * 2 * 60) / 1000);
  const vadAudioKbPerMin = round2(
    rawAudioKbPerMin * (1 - vadOverallBandwidthSavedPct / 100),
  );

  const assertions = [
    {
      label: 'PcmStreamPlayer.stopImmediately() total cutoff < 5.0 ms (3ms fade + call overhead)',
      passed: bargeInTotalCutoffP95Ms < 5.0 && allFlushedCleanly,
      actual: `p95 total=${bargeInTotalCutoffP95Ms}ms (fade=${bargeInFadeMs}ms + call=${bargeInCallP95Ms}ms), cleanFlush=${allFlushedCleanly}`,
      expected: '< 5.0ms && cleanFlush=true',
    },
    {
      label: 'VoiceActivityDetector suppresses 100% of pure silence frames (Zero-Silent-Burn)',
      passed: vadPureSilenceSuppressionPct === 100,
      actual: `${vadPureSilenceSuppressionPct}% (${vadPureSilenceSuppressed}/${vadPureSilenceFrames})`,
      expected: '100%',
    },
    {
      label: 'VoiceActivityDetector captures >= 95% of active speech frames',
      passed: vadSpeechRecallPct >= 95,
      actual: `${vadSpeechRecallPct}% (${vadSpeechFramesTransmitted}/${vadSpeechFrames})`,
      expected: '>= 95%',
    },
    {
      label: 'Session bandwidth & token burn reduced >= 75% during 60s realistic desktop session',
      passed: vadOverallBandwidthSavedPct >= 75,
      actual: `${vadOverallBandwidthSavedPct}% saved (${vadAudioKbPerMin} KB/min vs ${rawAudioKbPerMin} KB/min)`,
      expected: '>= 75% saved',
    },
  ];

  const passed = assertions.every((a) => a.passed);
  const durationMs = round2(performance.now() - t0);

  return {
    id: 'task-09-audio-bargein-vad',
    number: 9,
    name: 'Real-Time Audio <5ms Barge-In & Zero-Silent-Burn VAD',
    category: 'audio',
    packagesTested: ['@libredive/audio', '@libredive/shared'],
    passed,
    durationMs,
    headlineMetric: `Barge-in ${bargeInTotalCutoffP95Ms}ms (<5ms) · ${vadPureSilenceSuppressionPct}% silence suppressed · ${vadOverallBandwidthSavedPct}% session bandwidth/token burn saved`,
    summary: `Measured PcmStreamPlayer.stopImmediately() across 20 barge-in trials (${bargeInTotalCutoffP95Ms}ms p95 total cutoff) and VoiceActivityDetector over 3,000 × 20ms frames (60s session: ${vadPureSilenceSuppressionPct}% pure silence suppressed, ${vadSpeechRecallPct}% speech recall).`,
    metrics: {
      bargeInTrials,
      bargeInFadeMs,
      bargeInCallP50Ms,
      bargeInCallP95Ms,
      bargeInTotalCutoffP95Ms,
      bargeInFlushedSourcesPerTrial: chunksPerTrial,
      vadSessionDurationSec: 60,
      vadTotalFrames: totalFrames,
      vadPureSilenceFrames,
      vadPureSilenceSuppressed,
      vadPureSilenceSuppressionPct,
      vadSpeechFrames,
      vadSpeechFramesTransmitted,
      vadSpeechRecallPct,
      vadOverallFramesSuppressed,
      vadOverallBandwidthSavedPct,
      rawAudioKbPerMin,
      vadAudioKbPerMin,
      skydiveContinuousSilenceCreditsPerMinDefault: 50,
      skydiveContinuousSilenceCreditsPerMinFastest: 500,
    },
    assertions,
  };
}
