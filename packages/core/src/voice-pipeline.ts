import { randomUUID } from 'node:crypto';
import type {
  AccessibilityElement,
  CapturedFrame,
  ForegroundWindowInfo,
  STTAdapter,
} from '@libredive/shared';
import { AUDIO_SAMPLE_RATES, TAKEOVER_THRESHOLDS } from '@libredive/shared';
import type {
  BargeInReason,
  FourBandLevels,
  SpeculativePrefillSnapshot,
  UtteranceCompletedEvent,
  VadDetectorFn,
  VadState,
  VoiceInputMode,
} from './types.js';

export interface VoicePipelineConfig {
  mode?: VoiceInputMode;
  /** Probability threshold [0..1] for speech activation. Default: 0.55. */
  vadThreshold?: number;
  /** Minimum speech duration (ms) before entering SPEAKING state. Default: 96 ms. */
  minSpeechMs?: number;
  /** Trailing silence hangover (ms) before ending utterance. Default: 320 ms. */
  hangoverMs?: number;
  /** Speech duration (ms) while assistant is busy to trigger barge-in. Default: 180 ms. */
  bargeInMs?: number;
  /** Wake phrases used in wake-word / vad-wake-word modes. */
  wakeWords?: string[];
  /** Custom Silero/ONNX VAD probability hook; falls back to RMS + spectral voice estimator. */
  vadDetector?: VadDetectorFn;
  /** Optional STT adapter for local/cloud transcription on utterance end. */
  stt?: STTAdapter;
  /** Prefill callback to fetch live AX tree + latest diffed screenshot while user speaks. */
  prefillProvider?: () => Promise<{
    frame: CapturedFrame | null;
    a11yElements: AccessibilityElement[];
    foregroundWindow: ForegroundWindowInfo | null;
  }>;
  /** Optional callback to warm KV cache (`cache_prompt: true`) as soon as prefill is ready. */
  onSpeculativePrefillReady?: (snapshot: SpeculativePrefillSnapshot) => void | Promise<void>;
  onLevels?: (levels: FourBandLevels) => void;
  onSpeechStart?: (utteranceId: string) => void;
  onSpeechEnd?: (event: UtteranceCompletedEvent) => void;
  onPartialTranscript?: (utteranceId: string, partial: string) => void;
  onBargeIn?: (reason: BargeInReason, detail?: string) => void;
}

const DEFAULT_WAKE_WORDS = ['hey dive', 'hey skydive', 'ok dive', 'libredive'];
const QUIET_FLOOR: FourBandLevels = [0.04, 0.06, 0.05, 0.03];
const MUTED_LEVELS: FourBandLevels = [0, 0, 0, 0];

/**
 * Decodes base64 little-endian PCM16 bytes into an Int16Array.
 */
export function decodePcm16Base64(base64: string): Int16Array {
  const buf = Buffer.from(base64, 'base64');
  const sampleCount = Math.floor(buf.byteLength / 2);
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

/**
 * Encodes an Int16Array into base64 little-endian PCM16 bytes.
 */
export function encodePcm16Base64(pcm16: Int16Array): string {
  const buf = Buffer.allocUnsafe(pcm16.length * 2);
  for (let i = 0; i < pcm16.length; i++) {
    buf.writeInt16LE(pcm16[i] ?? 0, i * 2);
  }
  return buf.toString('base64');
}

/**
 * Linearly resamples mono PCM16 audio (e.g. 24 kHz or 48 kHz mic input -> 16 kHz for LFM3-Omni).
 */
export function resamplePcm16(
  pcm16: Int16Array,
  fromRateHz: number,
  toRateHz: number,
): Int16Array {
  if (fromRateHz === toRateHz || pcm16.length === 0) return pcm16;
  const ratio = fromRateHz / toRateHz;
  const outLength = Math.max(1, Math.round(pcm16.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(pcm16.length - 1, Math.floor(srcPos));
    const idx1 = Math.min(pcm16.length - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const s0 = pcm16[idx0] ?? 0;
    const s1 = pcm16[idx1] ?? 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac)));
  }
  return out;
}

/**
 * Computes normalized RMS energy [0..1] of a PCM16 frame.
 */
export function computePcm16Rms(pcm16: Int16Array): number {
  if (pcm16.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm16.length; i++) {
    const sample = (pcm16[i] ?? 0) / 32768;
    sumSq += sample * sample;
  }
  return Math.min(1, Math.sqrt(sumSq / pcm16.length));
}

/**
 * Goertzel single-frequency normalized magnitude estimator [0..1] on PCM16 audio.
 */
function goertzelBandMagnitude(
  pcm16: Int16Array,
  sampleRateHz: number,
  targetFreqHz: number,
): number {
  const n = pcm16.length;
  if (n === 0 || targetFreqHz >= sampleRateHz / 2) return 0;

  const omega = (2 * Math.PI * targetFreqHz) / sampleRateHz;
  const coeff = 2 * Math.cos(omega);
  let sPrev = 0;
  let sPrev2 = 0;

  for (let i = 0; i < n; i++) {
    const x = (pcm16[i] ?? 0) / 32768;
    const s = x + coeff * sPrev - sPrev2;
    sPrev2 = sPrev;
    sPrev = s;
  }

  const power = Math.max(0, sPrev2 * sPrev2 + sPrev * sPrev - coeff * sPrev * sPrev2);
  // Normalize by frame length and apply gentle perceptual log-compression
  const magnitude = Math.sqrt(power) / (n * 0.5);
  return Math.min(1, Math.pow(magnitude * 2.2, 0.75));
}

/**
 * Computes real-time 4-band audio equalizer levels [b0, b1, b2, b3] in [0..1]
 * spanning speech fundamentals & formants (180 Hz, 520 Hz, 1350 Hz, 3200 Hz)
 * blended with RMS envelope so the UI pill 4-bar waveform responds vividly.
 */
export function computeFourBandLevels(
  pcm16: Int16Array,
  sampleRateHz: number = AUDIO_SAMPLE_RATES.sileroVadHz,
): FourBandLevels {
  if (pcm16.length === 0) return [0, 0, 0, 0];
  const rms = computePcm16Rms(pcm16);
  if (rms < 0.002) {
    return [0.02, 0.03, 0.02, 0.01];
  }

  const bandFreqs = [180, 520, 1350, 3200] as const;
  const rmsBoost = Math.min(1, rms * 2.8);

  const bands = bandFreqs.map((freq) => {
    const spectral = goertzelBandMagnitude(pcm16, sampleRateHz, freq);
    // Blend spectral band selectivity (70%) + overall RMS body (30%)
    const combined = spectral * 0.72 + rmsBoost * 0.28;
    return Number(Math.max(0, Math.min(1, combined)).toFixed(4));
  });

  return [bands[0] ?? 0, bands[1] ?? 0, bands[2] ?? 0, bands[3] ?? 0];
}

/**
 * Default zero-dependency RMS + voice-band spectral probability estimator [0..1]
 * compatible with Silero VAD v6 probability thresholds.
 */
export function defaultVoiceActivityProbability(
  pcm16: Int16Array,
  sampleRateHz: number = AUDIO_SAMPLE_RATES.sileroVadHz,
): number {
  if (pcm16.length === 0) return 0;
  const rms = computePcm16Rms(pcm16);
  // Ignore quiet room/fan noise (< -36 dBFS) while still catching quick words like "stop".
  if (rms < 0.015) return 0;

  // Voice energy concentrates in 180-3200 Hz; evaluate speech band energy + ZCR sanity
  const levels = computeFourBandLevels(pcm16, sampleRateHz);
  const speechBandAvg = (levels[0] + levels[1] + levels[2] + levels[3]) / 4;

  let zeroCrossings = 0;
  for (let i = 1; i < pcm16.length; i++) {
    const prev = pcm16[i - 1] ?? 0;
    const curr = pcm16[i] ?? 0;
    if ((prev >= 0 && curr < 0) || (prev < 0 && curr >= 0)) {
      zeroCrossings++;
    }
  }
  const zcr = zeroCrossings / pcm16.length;
  // Pure high-frequency hiss has very high ZCR (> 0.45); penalize slightly
  const zcrFactor = zcr > 0.48 ? 0.55 : 1.0;

  // Smooth sigmoid-like mapping around rms ~ 0.035
  const energyScore = Math.min(1, (rms / 0.06) * 0.7 + speechBandAvg * 0.5);
  return Math.max(0, Math.min(1, energyScore * zcrFactor));
}

/**
 * Fuzzy-matches partial spoken words against the active Accessibility Tree so
 * speculative prefill highlights likely UI targets before the user finishes speaking.
 */
export function fuzzyMatchA11yTargets(
  partialTranscript: string,
  elements: AccessibilityElement[],
): AccessibilityElement[] {
  const tokens = partialTranscript
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  if (tokens.length === 0 || elements.length === 0) return [];

  const scored: Array<{ el: AccessibilityElement; score: number }> = [];
  for (const el of elements) {
    const haystack = `${el.name} ${el.role} ${el.appName ?? ''}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (haystack.includes(token)) {
        score += el.name.toLowerCase().includes(token) ? 2 : 1;
      }
    }
    if (score > 0) {
      scored.push({ el, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 5).map((s) => s.el);
}

/**
 * Full-Duplex Voice Activity, 4-Band Equalizer, Speculative Prefill & Barge-In Pipeline.
 */
export class VoicePipeline {
  private mode: VoiceInputMode;
  private vadThreshold: number;
  private minSpeechMs: number;
  private hangoverMs: number;
  private bargeInMs: number;
  private wakeWords: string[];
  private vadDetector: VadDetectorFn;
  private stt?: STTAdapter;
  private prefillProvider?: VoicePipelineConfig['prefillProvider'];
  private onSpeculativePrefillReady?: VoicePipelineConfig['onSpeculativePrefillReady'];
  private onLevels?: VoicePipelineConfig['onLevels'];
  private onSpeechStart?: VoicePipelineConfig['onSpeechStart'];
  private onSpeechEnd?: VoicePipelineConfig['onSpeechEnd'];
  private onPartialTranscript?: VoicePipelineConfig['onPartialTranscript'];
  private onBargeIn?: VoicePipelineConfig['onBargeIn'];

  private connected = false;
  private muted = false;
  private pttPressed = false;
  private assistantBusy = false;
  private vadState: VadState = 'IDLE';

  private speechAccumMs = 0;
  private silenceAccumMs = 0;
  private bargeInAccumMs = 0;
  private bargeInFiredForCurrentUtterance = false;

  private activeUtteranceId: string | null = null;
  private utteranceChunks: Int16Array[] = [];
  private utteranceDurationMs = 0;
  private utteranceSampleRateHz: number = AUDIO_SAMPLE_RATES.lfm3OmniInputHz;
  private currentPartialTranscript = '';
  private latestLevels: FourBandLevels = [...QUIET_FLOOR];

  private activePrefill: SpeculativePrefillSnapshot | null = null;
  private inFlightPrefill: Promise<SpeculativePrefillSnapshot | null> | null = null;
  private activeTurnAbortController: AbortController | null = null;

  // Telemetry & zero-silent-burn counters
  private framesProcessed = 0;
  private framesSuppressedSilent = 0;
  private framesForwardedToBrain = 0;
  private bargeInCount = 0;
  private speculativePrefillCount = 0;
  private lastClientActivityMs = Date.now();

  constructor(config: VoicePipelineConfig = {}) {
    this.mode = config.mode ?? 'smart-turn-end';
    this.vadThreshold = config.vadThreshold ?? 0.55;
    this.minSpeechMs = config.minSpeechMs ?? 96;
    this.hangoverMs = config.hangoverMs ?? 320;
    this.bargeInMs = config.bargeInMs ?? TAKEOVER_THRESHOLDS.voiceBargeInMs;
    this.wakeWords = (config.wakeWords ?? DEFAULT_WAKE_WORDS).map((w) => w.toLowerCase());
    this.vadDetector = config.vadDetector ?? defaultVoiceActivityProbability;
    this.stt = config.stt;
    this.prefillProvider = config.prefillProvider;
    this.onSpeculativePrefillReady = config.onSpeculativePrefillReady;
    this.onLevels = config.onLevels;
    this.onSpeechStart = config.onSpeechStart;
    this.onSpeechEnd = config.onSpeechEnd;
    this.onPartialTranscript = config.onPartialTranscript;
    this.onBargeIn = config.onBargeIn;
  }

  public setMode(mode: VoiceInputMode): void {
    this.mode = mode;
  }

  public getMode(): VoiceInputMode {
    return this.mode;
  }

  public setHangoverMs(ms: number): void {
    this.hangoverMs = Math.max(100, Math.min(2000, ms));
  }

  public setConnected(connected: boolean): void {
    this.connected = connected;
    if (!connected) {
      this.resetUtteranceState();
      this.latestLevels = [...QUIET_FLOOR];
      this.onLevels?.(this.latestLevels);
    } else {
      this.lastClientActivityMs = Date.now();
    }
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.latestLevels = [...MUTED_LEVELS];
      this.onLevels?.(this.latestLevels);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setAssistantBusy(busy: boolean, abortController?: AbortController): void {
    this.assistantBusy = busy;
    if (abortController) {
      this.activeTurnAbortController = abortController;
    } else if (!busy) {
      this.activeTurnAbortController = null;
    }
    if (!busy) {
      this.bargeInAccumMs = 0;
      this.bargeInFiredForCurrentUtterance = false;
    }
  }

  public setPushToTalkPressed(pressed: boolean): void {
    const wasPressed = this.pttPressed;
    this.pttPressed = pressed;
    if (pressed && !wasPressed) {
      this.lastClientActivityMs = Date.now();
      if (this.assistantBusy) {
        this.triggerBargeIn('voice', 'Push-to-talk pressed while assistant busy');
      }
      this.beginUtterance();
    } else if (!pressed && wasPressed && this.activeUtteranceId) {
      void this.finalizeUtterance(false);
    }
  }

  public getVadState(): VadState {
    return this.vadState;
  }

  public getLatestLevels(): FourBandLevels {
    return [...this.latestLevels];
  }

  public getActivePrefill(): SpeculativePrefillSnapshot | null {
    return this.activePrefill;
  }

  public getIdleDurationMs(nowMs = Date.now()): number {
    return Math.max(0, nowMs - this.lastClientActivityMs);
  }

  public getStats() {
    return {
      mode: this.mode,
      connected: this.connected,
      muted: this.muted,
      vadState: this.vadState,
      framesProcessed: this.framesProcessed,
      framesSuppressedSilent: this.framesSuppressedSilent,
      framesForwardedToBrain: this.framesForwardedToBrain,
      bargeInCount: this.bargeInCount,
      speculativePrefillCount: this.speculativePrefillCount,
      lastClientActivityMs: this.lastClientActivityMs,
    };
  }

  /**
   * Immediately aborts any in-flight assistant speech/planning/action execution.
   * Triggered by voice barge-in (>180ms speech), Escx2, physical mouse movement, or manual stop.
   */
  public triggerBargeIn(reason: BargeInReason, detail?: string): void {
    this.bargeInCount++;
    if (this.activeTurnAbortController && !this.activeTurnAbortController.signal.aborted) {
      this.activeTurnAbortController.abort(new Error(`Barge-in: ${reason}`));
    }
    this.assistantBusy = false;
    this.bargeInAccumMs = 0;
    this.onBargeIn?.(reason, detail);
  }

  /**
   * Feeds a partial transcript delta (e.g. from streaming Moonshine v2 / Realtime WS)
   * while the user is still speaking, updating speculative prefill target hints.
   */
  public async feedPartialTranscript(partial: string): Promise<SpeculativePrefillSnapshot | null> {
    this.lastClientActivityMs = Date.now();
    if (!this.activeUtteranceId) {
      this.beginUtterance();
    }
    this.currentPartialTranscript = partial;
    const utteranceId = this.activeUtteranceId!;
    this.onPartialTranscript?.(utteranceId, partial);

    // Ensure speculative prefill has run or update matched AX targets with new partial words
    const prefill = await this.ensureSpeculativePrefill(utteranceId, partial);
    if (prefill) {
      prefill.partialTranscript = partial;
      prefill.matchedElements = fuzzyMatchA11yTargets(partial, prefill.a11yElements);
    }

    // In speculative-duplex mode, if a complete actionable clause appears mid-utterance,
    // allow early speculative dispatch once prefill is warm.
    if (this.mode === 'speculative-duplex' && prefill && partial.trim().split(/\s+/).length >= 4) {
      await this.onSpeculativePrefillReady?.(prefill);
    }

    return prefill;
  }

  /**
   * Processes one incoming mono PCM16 audio chunk (e.g. 20-32 ms frame at 16 kHz).
   * Enforces zero-silent-burn gating and computes 4-band equalizer levels.
   */
  public async processAudioChunk(
    rawPcm16: Int16Array,
    sampleRateHz: number = AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
  ): Promise<{
    levels: FourBandLevels;
    vadProbability: number;
    vadState: VadState;
    forwarded: boolean;
    bargeInTriggered: boolean;
  }> {
    this.framesProcessed++;

    if (this.muted || rawPcm16.length === 0) {
      this.framesSuppressedSilent++;
      this.latestLevels = [...MUTED_LEVELS];
      this.onLevels?.(this.latestLevels);
      return {
        levels: this.getLatestLevels(),
        vadProbability: 0,
        vadState: this.vadState,
        forwarded: false,
        bargeInTriggered: false,
      };
    }

    // Normalize audio to 16 kHz mono PCM16 for LFM3-Omni / Silero VAD consistency
    const pcm16 =
      sampleRateHz === AUDIO_SAMPLE_RATES.lfm3OmniInputHz
        ? rawPcm16
        : resamplePcm16(rawPcm16, sampleRateHz, AUDIO_SAMPLE_RATES.lfm3OmniInputHz);
    const effectiveRate = AUDIO_SAMPLE_RATES.lfm3OmniInputHz;
    const chunkDurationMs = (pcm16.length / effectiveRate) * 1000;

    // Always compute 4-band equalizer levels for smooth HUD animation
    const rawLevels = computeFourBandLevels(pcm16, effectiveRate);
    this.latestLevels = [
      Number((this.latestLevels[0] * 0.25 + rawLevels[0] * 0.75).toFixed(4)),
      Number((this.latestLevels[1] * 0.25 + rawLevels[1] * 0.75).toFixed(4)),
      Number((this.latestLevels[2] * 0.25 + rawLevels[2] * 0.75).toFixed(4)),
      Number((this.latestLevels[3] * 0.25 + rawLevels[3] * 0.75).toFixed(4)),
    ];
    this.onLevels?.(this.getLatestLevels());

    const vadProbability = this.vadDetector(pcm16, effectiveRate);
    const isSpeechFrame = vadProbability >= this.vadThreshold;
    let bargeInTriggered = false;

    // Mode 1: Push-to-Talk — zero burn unless key is held
    if (this.mode === 'push-to-talk') {
      if (!this.pttPressed) {
        this.framesSuppressedSilent++;
        return {
          levels: this.getLatestLevels(),
          vadProbability,
          vadState: 'IDLE',
          forwarded: false,
          bargeInTriggered: false,
        };
      }
      this.appendUtteranceAudio(pcm16, chunkDurationMs);
      return {
        levels: this.getLatestLevels(),
        vadProbability,
        vadState: 'SPEAKING',
        forwarded: true,
        bargeInTriggered: false,
      };
    }

    // Mode 2: Always-On — forwards all non-muted frames while still tracking barge-in
    if (this.mode === 'always-on') {
      if (!this.activeUtteranceId) {
        this.beginUtterance();
      }
      this.lastClientActivityMs = Date.now();
      if (isSpeechFrame && this.assistantBusy) {
        this.bargeInAccumMs += chunkDurationMs;
        if (this.bargeInAccumMs >= this.bargeInMs && !this.bargeInFiredForCurrentUtterance) {
          this.bargeInFiredForCurrentUtterance = true;
          this.triggerBargeIn('voice', `Speech detected for ${Math.round(this.bargeInAccumMs)}ms`);
          bargeInTriggered = true;
        }
      }
      this.appendUtteranceAudio(pcm16, chunkDurationMs);
      return {
        levels: this.getLatestLevels(),
        vadProbability,
        vadState: isSpeechFrame ? 'SPEAKING' : 'TRAILING_SILENCE',
        forwarded: true,
        bargeInTriggered,
      };
    }

    // Modes 3-6: Zero-silent-burn VAD modes (vad, wake-word, vad-wake-word, smart-turn-end, speculative-duplex)
    if (isSpeechFrame) {
      this.lastClientActivityMs = Date.now();
      this.silenceAccumMs = 0;
      this.speechAccumMs += chunkDurationMs;

      if (this.assistantBusy) {
        this.bargeInAccumMs += chunkDurationMs;
        if (this.bargeInAccumMs >= this.bargeInMs && !this.bargeInFiredForCurrentUtterance) {
          this.bargeInFiredForCurrentUtterance = true;
          this.triggerBargeIn(
            'voice',
            `User voice barge-in (${Math.round(this.bargeInAccumMs)}ms)`,
          );
          bargeInTriggered = true;
        }
      }

      if (this.vadState === 'IDLE') {
        if (this.speechAccumMs >= this.minSpeechMs) {
          this.vadState = 'SPEAKING';
          this.beginUtterance();
          this.appendUtteranceAudio(pcm16, chunkDurationMs);
          return {
            levels: this.getLatestLevels(),
            vadProbability,
            vadState: this.vadState,
            forwarded: true,
            bargeInTriggered,
          };
        }
        // Still below minSpeechMs onset gate — buffer nothing yet, zero silent burn
        this.framesSuppressedSilent++;
        return {
          levels: this.getLatestLevels(),
          vadProbability,
          vadState: 'IDLE',
          forwarded: false,
          bargeInTriggered,
        };
      }

      // Already SPEAKING or recovering from TRAILING_SILENCE
      this.vadState = 'SPEAKING';
      this.appendUtteranceAudio(pcm16, chunkDurationMs);
      return {
        levels: this.getLatestLevels(),
        vadProbability,
        vadState: this.vadState,
        forwarded: true,
        bargeInTriggered,
      };
    }

    // Non-speech frame
    this.speechAccumMs = 0;
    this.bargeInAccumMs = 0;

    if (this.vadState === 'IDLE') {
      // Zero silent burn: drop frame completely
      this.framesSuppressedSilent++;
      return {
        levels: this.getLatestLevels(),
        vadProbability,
        vadState: 'IDLE',
        forwarded: false,
        bargeInTriggered: false,
      };
    }

    // Transition SPEAKING -> TRAILING_SILENCE until hangoverMs elapses
    this.vadState = 'TRAILING_SILENCE';
    this.silenceAccumMs += chunkDurationMs;
    this.appendUtteranceAudio(pcm16, chunkDurationMs);

    if (this.silenceAccumMs >= this.hangoverMs) {
      await this.finalizeUtterance(false);
    }

    return {
      levels: this.getLatestLevels(),
      vadProbability,
      vadState: this.vadState,
      forwarded: true,
      bargeInTriggered: false,
    };
  }

  /**
   * Forces completion of the current active utterance (useful in tests or manual submit).
   */
  public async flushUtterance(): Promise<UtteranceCompletedEvent | null> {
    if (!this.activeUtteranceId) return null;
    return this.finalizeUtterance(false);
  }

  private beginUtterance(): void {
    const utteranceId = `utt-${randomUUID().slice(0, 8)}`;
    this.activeUtteranceId = utteranceId;
    this.utteranceChunks = [];
    this.utteranceDurationMs = 0;
    this.currentPartialTranscript = '';
    this.activePrefill = null;
    this.inFlightPrefill = null;
    this.bargeInFiredForCurrentUtterance = false;
    this.vadState = 'SPEAKING';

    this.onSpeechStart?.(utteranceId);
    // Kick off speech-overlapped speculative prefill immediately in the background!
    void this.ensureSpeculativePrefill(utteranceId, '');
  }

  private appendUtteranceAudio(pcm16: Int16Array, durationMs: number): void {
    this.utteranceChunks.push(pcm16);
    this.utteranceDurationMs += durationMs;
    this.framesForwardedToBrain++;
  }

  private async ensureSpeculativePrefill(
    utteranceId: string,
    partialTranscript: string,
  ): Promise<SpeculativePrefillSnapshot | null> {
    if (this.activePrefill && this.activePrefill.utteranceId === utteranceId) {
      return this.activePrefill;
    }
    if (this.inFlightPrefill) {
      return this.inFlightPrefill;
    }
    if (!this.prefillProvider) {
      return null;
    }

    const startedAtMs = Date.now();
    this.inFlightPrefill = (async () => {
      try {
        const ctx = await this.prefillProvider!();
        const readyAtMs = Date.now();
        const matchedElements = fuzzyMatchA11yTargets(partialTranscript, ctx.a11yElements);
        const snapshot: SpeculativePrefillSnapshot = {
          utteranceId,
          startedAtMs,
          readyAtMs,
          partialTranscript,
          frame: ctx.frame,
          a11yElements: ctx.a11yElements,
          foregroundWindow: ctx.foregroundWindow,
          matchedElements,
          cachePrompt: true,
          warmContextSummary: ctx.foregroundWindow
            ? `${ctx.foregroundWindow.appName} (${ctx.a11yElements.length} AX elements)`
            : `${ctx.a11yElements.length} AX elements`,
        };
        if (this.activeUtteranceId === utteranceId) {
          this.activePrefill = snapshot;
          this.speculativePrefillCount++;
          await this.onSpeculativePrefillReady?.(snapshot);
        }
        return snapshot;
      } catch {
        return null;
      } finally {
        this.inFlightPrefill = null;
      }
    })();

    return this.inFlightPrefill;
  }

  private async finalizeUtterance(speculative: boolean): Promise<UtteranceCompletedEvent | null> {
    const utteranceId = this.activeUtteranceId;
    if (!utteranceId) return null;

    const mergedPcm = concatInt16Arrays(this.utteranceChunks);
    const durationMs = Math.round(this.utteranceDurationMs);
    const sampleRateHz = this.utteranceSampleRateHz;
    let transcript = this.currentPartialTranscript.trim();
    const prefill = this.inFlightPrefill ? await this.inFlightPrefill : this.activePrefill;

    // Reset state before awaiting optional STT so new speech isn't blocked
    this.resetUtteranceState();

    if (!transcript && this.stt && mergedPcm.length > 0) {
      try {
        const res = await this.stt.transcribe(mergedPcm, sampleRateHz);
        transcript = res.text.trim();
      } catch {
        // Leave transcript empty if STT fails; caller can handle raw PCM
      }
    }

    // Wake-word gate: in wake-word / vad-wake-word modes, require a wake phrase
    if (this.mode === 'wake-word' || this.mode === 'vad-wake-word') {
      const normalized = transcript.toLowerCase();
      const matchedWake = this.wakeWords.find((w) => normalized.includes(w));
      if (!matchedWake) {
        return null;
      }
      // Strip wake word prefix so downstream prompt is clean
      const idx = normalized.indexOf(matchedWake);
      const stripped = transcript.slice(idx + matchedWake.length).replace(/^[\s,.:;-]+/, '').trim();
      transcript = stripped || transcript;
    }

    const event: UtteranceCompletedEvent = {
      utteranceId,
      pcm16: mergedPcm,
      sampleRateHz,
      durationMs,
      transcript,
      prefill: prefill ?? null,
      speculative,
    };

    this.onSpeechEnd?.(event);
    return event;
  }

  private resetUtteranceState(): void {
    this.vadState = 'IDLE';
    this.speechAccumMs = 0;
    this.silenceAccumMs = 0;
    this.bargeInAccumMs = 0;
    this.activeUtteranceId = null;
    this.utteranceChunks = [];
    this.utteranceDurationMs = 0;
    this.currentPartialTranscript = '';
    this.activePrefill = null;
    this.inFlightPrefill = null;
  }
}

function concatInt16Arrays(chunks: Int16Array[]): Int16Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}
