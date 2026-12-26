/**
 * Adaptive Noise-Floor Calibrator & Acoustic Echo Gate (`@libredive/audio`).
 *
 * 1. `AdaptiveNoiseCalibrator`:
 *    - Measures ambient background noise floor (music, fans, HVAC, room hum) over a short
 *      400 ms calibration window (using 85th-percentile RMS so music beats are captured!).
 *    - Dynamically adapts `VoiceActivityDetector`'s speech threshold above the ambient noise
 *      floor so background music NEVER triggers runaway silent/music token burn.
 *    - Continues slow asymmetric background tracking during confirmed non-speech frames.
 *
 * 2. `AcousticEchoGate`:
 *    - Tracks active 24 kHz TTS playback windows from `PcmStreamPlayer` plus room reverb tail.
 *    - Suppresses microphone echo self-triggers by enforcing a `+9 dB` barge-in energy margin
 *      during active playback so LibreDive never interrupts itself while speaking!
 *
 * 100% browser / Electron / Vite-safe (zero node:* imports).
 */

import { AUDIO_SAMPLE_RATES } from '@libredive/shared';
import type { PcmPlaybackState } from './pcm-player.js';
import {
  DEFAULT_VAD_CONFIG,
  type VoiceActivityDetector,
  computeRmsFloat32,
  computeRmsPcm16,
  int16ToFloat32,
  linearToDbfs,
} from './pcm-utils.js';

// ============================================================================
// 1. Adaptive Noise-Floor Calibrator
// ============================================================================

export type CalibrationPhase = 'idle' | 'calibrating' | 'calibrated';

export interface AdaptiveNoiseCalibratorOptions {
  /** Input mic sample rate in Hz. Default: 16000 Hz. */
  sampleRateHz?: number;
  /** Ambient calibration window duration in ms. Default: 400 ms. */
  calibrationWindowMs?: number;
  /** Minimum speech RMS threshold floor (0..1). Default: 0.014 (~-37 dBFS). */
  minThreshold?: number;
  /** Maximum speech RMS threshold ceiling (0..1). Default: 0.30. */
  maxThreshold?: number;
  /** Margin above ambient 85th-percentile noise floor in dB. Default: 8.5 dB (~2.66x). */
  noiseMarginDb?: number;
  /** Percentile (0..1) of calibration window RMS used as ambient peak. Default: 0.85. */
  ambientPercentile?: number;
  /** Slow EMA alpha for continuous non-speech room adaptation (0..1). Default: 0.04. */
  continuousTrackAlpha?: number;
  /** Optional VoiceActivityDetector to keep automatically synced with calibrated threshold. */
  vad?: VoiceActivityDetector;
  /** Fired once initial calibration window finishes. */
  onCalibrated?: (result: CalibrationState) => void;
}

export interface CalibrationState {
  phase: CalibrationPhase;
  elapsedMs: number;
  calibrationWindowMs: number;
  /** 0..1 calibration completion ratio. */
  progress: number;
  /** Median ambient noise RMS during calibration / tracking. */
  ambientFloorRms: number;
  ambientFloorDbfs: number;
  /** 85th-percentile ambient noise RMS (captures music beat peaks). */
  ambientPeakRms: number;
  /** Dynamically adapted VAD RMS threshold. */
  recommendedThreshold: number;
  recommendedThresholdDbfs: number;
  noiseMarginDb: number;
  framesSampled: number;
}

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

function computePercentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clampedP = Math.max(0, Math.min(1, p));
  const idx = Math.min(sorted.length - 1, Math.floor(clampedP * (sorted.length - 1)));
  return sorted[idx] ?? 0;
}

export class AdaptiveNoiseCalibrator {
  private readonly sampleRateHz: number;
  private readonly calibrationWindowMs: number;
  private readonly minThreshold: number;
  private readonly maxThreshold: number;
  private readonly noiseMarginDb: number;
  private readonly noiseMarginLinear: number;
  private readonly ambientPercentile: number;
  private readonly continuousTrackAlpha: number;
  private readonly boundVad?: VoiceActivityDetector;
  private readonly onCalibrated?: (result: CalibrationState) => void;

  private phase: CalibrationPhase = 'idle';
  private elapsedMs = 0;
  private calibrationSamples: number[] = [];
  private ambientFloorRms = 0;
  private ambientPeakRms = 0;
  private recommendedThreshold: number;
  private framesSampled = 0;

  constructor(options: AdaptiveNoiseCalibratorOptions = {}) {
    this.sampleRateHz = Math.max(8_000, options.sampleRateHz ?? AUDIO_SAMPLE_RATES.lfm3OmniInputHz);
    this.calibrationWindowMs = Math.max(60, options.calibrationWindowMs ?? 400);
    this.minThreshold = Math.max(
      0.002,
      options.minThreshold ?? DEFAULT_VAD_CONFIG.rmsThreshold,
    );
    this.maxThreshold = Math.max(this.minThreshold + 0.02, options.maxThreshold ?? 0.3);
    this.noiseMarginDb = Math.max(2, options.noiseMarginDb ?? 8.5);
    this.noiseMarginLinear = dbToLinear(this.noiseMarginDb);
    this.ambientPercentile = Math.max(0.5, Math.min(0.99, options.ambientPercentile ?? 0.85));
    this.continuousTrackAlpha = Math.max(0, Math.min(0.5, options.continuousTrackAlpha ?? 0.04));
    this.boundVad = options.vad;
    this.onCalibrated = options.onCalibrated;
    this.recommendedThreshold = this.minThreshold;
  }

  /** Explicitly begins (or restarts) a 400 ms ambient noise-floor calibration window. */
  startCalibration(): void {
    this.phase = 'calibrating';
    this.elapsedMs = 0;
    this.calibrationSamples = [];
    this.framesSampled = 0;
  }

  /** Resets calibrator state back to idle and restores baseline threshold on any bound VAD. */
  reset(): void {
    this.phase = 'idle';
    this.elapsedMs = 0;
    this.calibrationSamples = [];
    this.ambientFloorRms = 0;
    this.ambientPeakRms = 0;
    this.recommendedThreshold = this.minThreshold;
    this.framesSampled = 0;
    this.boundVad?.setRmsThreshold(this.recommendedThreshold);
  }

  private clampThreshold(raw: number): number {
    return Math.max(this.minThreshold, Math.min(this.maxThreshold, raw));
  }

  /** Ingests a mono PCM16 mic frame for noise calibration or continuous background tracking. */
  ingestPcm16(pcm: Int16Array, isKnownSpeech = false): CalibrationState {
    return this.ingestFloat32(int16ToFloat32(pcm), isKnownSpeech);
  }

  /** Ingests a mono Float32 mic frame for noise calibration or continuous background tracking. */
  ingestFloat32(samples: Float32Array, isKnownSpeech = false): CalibrationState {
    if (samples.length === 0) return this.getState();

    // Auto-start calibration on the first frame if caller didn't call startCalibration() manually
    if (this.phase === 'idle') {
      this.startCalibration();
    }

    const frameMs = (samples.length / this.sampleRateHz) * 1000;
    const frameRms = computeRmsFloat32(samples);
    this.framesSampled++;

    if (this.phase === 'calibrating') {
      this.calibrationSamples.push(frameRms);
      this.elapsedMs += frameMs;

      // Provide live running estimate during calibration so threshold is immediately protective
      this.ambientFloorRms = computePercentile(this.calibrationSamples, 0.5);
      this.ambientPeakRms = computePercentile(this.calibrationSamples, this.ambientPercentile);
      this.recommendedThreshold = this.clampThreshold(
        this.ambientPeakRms * this.noiseMarginLinear,
      );
      this.boundVad?.setRmsThreshold(this.recommendedThreshold);

      if (this.elapsedMs >= this.calibrationWindowMs) {
        this.phase = 'calibrated';
        const state = this.getState();
        this.onCalibrated?.(state);
        return state;
      }

      return this.getState();
    }

    // Post-calibration continuous ambient tracking (NEVER chases active human speech!)
    if (!isKnownSpeech && this.continuousTrackAlpha > 0) {
      // Ignore sharp transient spikes far above current threshold (likely speech onset)
      const isLikelySpeechBurst = frameRms > this.recommendedThreshold * 1.15;
      if (!isLikelySpeechBurst) {
        // Slightly faster decay when music stops; gentle rise when background noise increases
        const alpha =
          frameRms > this.ambientPeakRms
            ? this.continuousTrackAlpha
            : this.continuousTrackAlpha * 0.6;
        this.ambientFloorRms =
          this.ambientFloorRms + (frameRms - this.ambientFloorRms) * alpha;
        const targetPeak = Math.max(frameRms, this.ambientFloorRms * 1.12);
        this.ambientPeakRms =
          this.ambientPeakRms + (targetPeak - this.ambientPeakRms) * alpha;
        this.recommendedThreshold = this.clampThreshold(
          this.ambientPeakRms * this.noiseMarginLinear,
        );
        this.boundVad?.setRmsThreshold(this.recommendedThreshold);
      }
    }

    return this.getState();
  }

  /** Applies the current adapted threshold to any VoiceActivityDetector instance. */
  applyToVad(vad: VoiceActivityDetector): number {
    vad.setRmsThreshold(this.recommendedThreshold);
    return this.recommendedThreshold;
  }

  getRecommendedThreshold(): number {
    return this.recommendedThreshold;
  }

  isCalibrated(): boolean {
    return this.phase === 'calibrated';
  }

  getState(): CalibrationState {
    const progress =
      this.phase === 'calibrated'
        ? 1
        : this.phase === 'idle'
          ? 0
          : Math.min(1, this.elapsedMs / this.calibrationWindowMs);
    return {
      phase: this.phase,
      elapsedMs: Math.round(this.elapsedMs * 100) / 100,
      calibrationWindowMs: this.calibrationWindowMs,
      progress,
      ambientFloorRms: this.ambientFloorRms,
      ambientFloorDbfs: linearToDbfs(this.ambientFloorRms),
      ambientPeakRms: this.ambientPeakRms,
      recommendedThreshold: this.recommendedThreshold,
      recommendedThresholdDbfs: linearToDbfs(this.recommendedThreshold),
      noiseMarginDb: this.noiseMarginDb,
      framesSampled: this.framesSampled,
    };
  }
}

// ============================================================================
// 2. Acoustic Echo Gate (24 kHz TTS Playback Tracking + +9 dB Barge-In Margin)
// ============================================================================

export interface PlaybackStateSource {
  getPlaybackState(): Pick<PcmPlaybackState, 'isPlaying' | 'bufferedMs'>;
}

export interface AcousticEchoGateOptions {
  /** Required barge-in energy margin above echo reference during playback. Default: +9 dB. */
  bargeInMarginDb?: number;
  /** Room echo/reverb decay grace window after TTS finishes. Default: 160 ms. */
  reverbTailMs?: number;
  /** Expected speaker-to-mic acoustic coupling ratio (0.05..1). Default: 0.35. */
  echoCouplingRatio?: number;
  /** Minimum sustained speech duration (ms) above +9 dB margin to confirm barge-in. Default: 60 ms. */
  minBargeInDurationMs?: number;
  /** Baseline mic speech RMS threshold when playback is idle. Default: 0.014. */
  baseMicThreshold?: number;
  /** Optional PcmStreamPlayer instance to poll active playback windows automatically. */
  player?: PlaybackStateSource;
  /** Optional deterministic clock (ms) for testing. Defaults to `Date.now`. */
  now?: () => number;
}

export interface EchoGateDecision {
  /** True if mic frame is permitted to pass to VAD/model (either playback idle OR confirmed human barge-in). */
  allowed: boolean;
  /** True if mic frame was suppressed as speaker echo leakage during active playback / reverb tail. */
  suppressedAsEcho: boolean;
  /** True when user speech exceeded the +9 dB barge-in margin cleanly during active TTS playback! */
  isBargeIn: boolean;
  /** True when TTS playback or acoustic reverb tail is currently active. */
  playbackActive: boolean;
  /** True specifically when active playback ended and we are in the post-playback reverb tail. */
  inReverbTail: boolean;
  /** Measured mic frame RMS [0..1]. */
  micRms: number;
  micDbfs: number;
  /** Estimated echo reference RMS [0..1]. */
  echoReferenceRms: number;
  /** Effective RMS threshold required for this frame to pass. */
  requiredThreshold: number;
  /** Active barge-in margin applied in dB (0 when playback idle, >= 9 dB when playing). */
  appliedMarginDb: number;
  /** Measured mic level above echo reference in dB. */
  marginOverReferenceDb: number;
  /** Accumulated ms of sustained loud speech above barge-in threshold. */
  bargeInAccumMs: number;
}

export interface EchoGateStats {
  framesEvaluated: number;
  framesSuppressedAsEcho: number;
  bargeInsDetected: number;
  activePlaybackRms: number;
  playbackActive: boolean;
  inReverbTail: boolean;
}

export class AcousticEchoGate {
  private readonly bargeInMarginDb: number;
  private readonly bargeInMarginLinear: number;
  private readonly reverbTailMs: number;
  private readonly echoCouplingRatio: number;
  private readonly minBargeInDurationMs: number;
  private readonly baseMicThreshold: number;
  private readonly player?: PlaybackStateSource;
  private readonly nowFn: () => number;

  private playbackWindowEndMs = 0;
  private lastPlaybackEndedAtMs = 0;
  private activePlaybackRms = 0;
  private bargeInAccumMs = 0;
  private bargeInTriggeredForWindow = false;
  private framesEvaluated = 0;
  private framesSuppressedAsEcho = 0;
  private bargeInsDetected = 0;

  constructor(options: AcousticEchoGateOptions = {}) {
    this.bargeInMarginDb = Math.max(3, options.bargeInMarginDb ?? 9);
    this.bargeInMarginLinear = dbToLinear(this.bargeInMarginDb);
    this.reverbTailMs = Math.max(0, options.reverbTailMs ?? 160);
    this.echoCouplingRatio = Math.max(0.05, Math.min(1, options.echoCouplingRatio ?? 0.35));
    this.minBargeInDurationMs = Math.max(0, options.minBargeInDurationMs ?? 60);
    this.baseMicThreshold = Math.max(
      0.002,
      options.baseMicThreshold ?? DEFAULT_VAD_CONFIG.rmsThreshold,
    );
    this.player = options.player;
    this.nowFn = options.now ?? (() => Date.now());
  }

  /**
   * Registers an outgoing 24 kHz (or arbitrary-rate) TTS PCM16 chunk scheduled onto `PcmStreamPlayer`.
   * Extends the active playback protection window and tracks speaker energy envelope.
   */
  notifyPlaybackChunk(
    pcm16: Int16Array,
    sampleRateHz: number = AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
    nowMs: number = this.nowFn(),
  ): void {
    if (pcm16.length === 0 || sampleRateHz <= 0) return;
    const durationMs = (pcm16.length / sampleRateHz) * 1000;
    const chunkRms = computeRmsPcm16(pcm16);

    // Extend queued window cleanly so consecutive chunks form one continuous TTS envelope
    const windowStart = Math.max(nowMs, this.playbackWindowEndMs);
    this.playbackWindowEndMs = windowStart + durationMs;
    this.lastPlaybackEndedAtMs = this.playbackWindowEndMs;

    // Fast attack, gentle release on tracked speaker output RMS
    const coeff = chunkRms > this.activePlaybackRms ? 0.65 : 0.25;
    this.activePlaybackRms =
      this.activePlaybackRms + (chunkRms - this.activePlaybackRms) * coeff;
    this.bargeInTriggeredForWindow = false;
  }

  /**
   * Syncs playback window directly from a `PcmStreamPlayer` state snapshot (e.g. `onPlaybackStateChange`).
   */
  notifyPlaybackState(
    state: Pick<PcmPlaybackState, 'isPlaying' | 'bufferedMs'>,
    playbackRms?: number,
    nowMs: number = this.nowFn(),
  ): void {
    if (state.isPlaying && state.bufferedMs > 0) {
      this.playbackWindowEndMs = Math.max(this.playbackWindowEndMs, nowMs + state.bufferedMs);
      this.lastPlaybackEndedAtMs = this.playbackWindowEndMs;
      if (playbackRms !== undefined && Number.isFinite(playbackRms)) {
        this.activePlaybackRms = Math.max(0, Math.min(1, playbackRms));
      }
      this.bargeInTriggeredForWindow = false;
    } else if (!state.isPlaying) {
      this.notifyPlaybackStopped(nowMs, false);
    }
  }

  /**
   * Marks playback stopped (e.g. after `PcmStreamPlayer.stopImmediately()`).
   * Pass `clearReverbTail = true` on instant human barge-in so user speech passes immediately.
   */
  notifyPlaybackStopped(nowMs: number = this.nowFn(), clearReverbTail = true): void {
    this.playbackWindowEndMs = Math.min(this.playbackWindowEndMs, nowMs);
    this.lastPlaybackEndedAtMs = clearReverbTail ? 0 : nowMs;
    if (clearReverbTail) {
      this.activePlaybackRms = 0;
    }
    this.bargeInAccumMs = 0;
    this.bargeInTriggeredForWindow = false;
  }

  private resolvePlaybackStatus(nowMs: number): {
    isDirectlyPlaying: boolean;
    inReverbTail: boolean;
  } {
    const playerState = this.player?.getPlaybackState();
    if (playerState?.isPlaying) {
      const playerEnd = nowMs + Math.max(0, playerState.bufferedMs);
      if (playerEnd > this.playbackWindowEndMs) {
        this.playbackWindowEndMs = playerEnd;
        this.lastPlaybackEndedAtMs = playerEnd;
      }
      return { isDirectlyPlaying: true, inReverbTail: false };
    }

    if (nowMs < this.playbackWindowEndMs) {
      return { isDirectlyPlaying: true, inReverbTail: false };
    }

    const tailEnd =
      this.lastPlaybackEndedAtMs > 0 ? this.lastPlaybackEndedAtMs + this.reverbTailMs : 0;
    if (tailEnd > 0 && nowMs < tailEnd) {
      return { isDirectlyPlaying: false, inReverbTail: true };
    }

    return { isDirectlyPlaying: false, inReverbTail: false };
  }

  isPlaybackActive(nowMs: number = this.nowFn()): boolean {
    const status = this.resolvePlaybackStatus(nowMs);
    return status.isDirectlyPlaying || status.inReverbTail;
  }

  /**
   * Evaluates an incoming 16 kHz microphone frame against the active TTS playback window.
   * During playback (or reverb tail), suppresses echo unless mic energy exceeds the echo
   * reference by at least `+9 dB` (default `bargeInMarginDb`) for `minBargeInDurationMs`.
   */
  evaluateMicFrame(
    micFrame: Float32Array | Int16Array,
    sampleRateHz: number = AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
    opts: { baseThreshold?: number; nowMs?: number } = {},
  ): EchoGateDecision {
    this.framesEvaluated++;
    const nowMs = opts.nowMs ?? this.nowFn();
    const baseThreshold = Math.max(0.002, opts.baseThreshold ?? this.baseMicThreshold);
    const micRms =
      micFrame instanceof Int16Array
        ? computeRmsPcm16(micFrame)
        : computeRmsFloat32(micFrame);
    const micDbfs = linearToDbfs(micRms);
    const frameMs =
      micFrame.length > 0 && sampleRateHz > 0
        ? (micFrame.length / sampleRateHz) * 1000
        : 0;

    const { isDirectlyPlaying, inReverbTail } = this.resolvePlaybackStatus(nowMs);
    const playbackActive = isDirectlyPlaying || inReverbTail;

    if (!playbackActive) {
      // Decay residual speaker RMS once reverb tail ends
      this.activePlaybackRms *= 0.5;
      if (this.activePlaybackRms < 1e-4) this.activePlaybackRms = 0;
      this.bargeInAccumMs = 0;
      this.bargeInTriggeredForWindow = false;
      return {
        allowed: true,
        suppressedAsEcho: false,
        isBargeIn: false,
        playbackActive: false,
        inReverbTail: false,
        micRms,
        micDbfs,
        echoReferenceRms: baseThreshold,
        requiredThreshold: baseThreshold,
        appliedMarginDb: 0,
        marginOverReferenceDb: micDbfs - linearToDbfs(baseThreshold),
        bargeInAccumMs: 0,
      };
    }

    // During reverb tail, acoustic echo decays linearly over reverbTailMs
    let coupling = this.echoCouplingRatio;
    if (inReverbTail && this.reverbTailMs > 0) {
      const tailElapsed = Math.max(0, nowMs - this.lastPlaybackEndedAtMs);
      const decayFactor = Math.max(0.25, 1 - tailElapsed / this.reverbTailMs);
      coupling *= decayFactor;
    }

    const expectedEchoRms = this.activePlaybackRms * coupling;
    const echoReferenceRms = Math.max(baseThreshold, expectedEchoRms);
    // Require strictly >= +9 dB above echo reference for true human barge-in!
    const requiredThreshold = Math.min(0.95, echoReferenceRms * this.bargeInMarginLinear);
    const marginOverReferenceDb = micDbfs - linearToDbfs(echoReferenceRms);

    if (micRms >= requiredThreshold) {
      this.bargeInAccumMs += frameMs;
      if (this.bargeInAccumMs >= this.minBargeInDurationMs) {
        if (!this.bargeInTriggeredForWindow) {
          this.bargeInTriggeredForWindow = true;
          this.bargeInsDetected++;
        }
        return {
          allowed: true,
          suppressedAsEcho: false,
          isBargeIn: true,
          playbackActive: true,
          inReverbTail,
          micRms,
          micDbfs,
          echoReferenceRms,
          requiredThreshold,
          appliedMarginDb: this.bargeInMarginDb,
          marginOverReferenceDb,
          bargeInAccumMs: this.bargeInAccumMs,
        };
      }
    } else {
      this.bargeInAccumMs = 0;
    }

    this.framesSuppressedAsEcho++;
    return {
      allowed: false,
      suppressedAsEcho: true,
      isBargeIn: false,
      playbackActive: true,
      inReverbTail,
      micRms,
      micDbfs,
      echoReferenceRms,
      requiredThreshold,
      appliedMarginDb: this.bargeInMarginDb,
      marginOverReferenceDb,
      bargeInAccumMs: this.bargeInAccumMs,
    };
  }

  getStats(nowMs: number = this.nowFn()): EchoGateStats {
    const { isDirectlyPlaying, inReverbTail } = this.resolvePlaybackStatus(nowMs);
    return {
      framesEvaluated: this.framesEvaluated,
      framesSuppressedAsEcho: this.framesSuppressedAsEcho,
      bargeInsDetected: this.bargeInsDetected,
      activePlaybackRms: this.activePlaybackRms,
      playbackActive: isDirectlyPlaying || inReverbTail,
      inReverbTail,
    };
  }

  reset(): void {
    this.playbackWindowEndMs = 0;
    this.lastPlaybackEndedAtMs = 0;
    this.activePlaybackRms = 0;
    this.bargeInAccumMs = 0;
    this.bargeInTriggeredForWindow = false;
    this.framesEvaluated = 0;
    this.framesSuppressedAsEcho = 0;
    this.bargeInsDetected = 0;
  }
}
