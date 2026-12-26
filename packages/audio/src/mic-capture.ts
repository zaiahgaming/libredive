/**
 * Real-Time 16 kHz PCM16 Mic Streamer, Anti-Aliased Inline Blob-URL AudioWorklet,
 * 60fps 4-Band Speech Equalizer, and Zero-Silent-Burn VAD.
 *
 * 100% browser / Electron / Vite-safe (zero node:* imports, zero external worker URLs).
 */

import { AUDIO_SAMPLE_RATES, TAKEOVER_THRESHOLDS } from '@libredive/shared';
import {
  type FourBandLevels,
  StreamingAntiAliasedResampler,
  type VadConfig,
  type VadDecision,
  VoiceActivityDetector,
  float32ToInt16,
  int16ToFloat32,
  pcm16ToBase64,
} from './pcm-utils.js';

export const MIC_WORKLET_PROCESSOR_NAME = 'libredive-mic-pcm16-processor' as const;

export type MicCaptureMode =
  | 'idle'
  | 'live-worklet'
  | 'live-script-fallback'
  | 'synthetic-demo'
  | 'stopped';

export interface MicAudioChunk {
  /** Exact 16 kHz (or targetSampleRateHz) mono PCM16 samples. */
  pcm16: Int16Array;
  /** Little-endian base64 PCM16 string ready for daemon / provider wire frames. */
  pcm16Base64: string;
  sampleRateHz: number;
  vad: VadDecision;
  timestampMs: number;
  /** True if this frame came from the pre-roll buffer immediately preceding speech onset. */
  isPreRoll: boolean;
}

export interface MicCaptureOptions {
  /** Target output sample rate. Default: 16000 Hz (LFM3-Omni-2B & Gemini Live). */
  targetSampleRateHz?: number;
  /** Chunk duration in milliseconds. Default: 20 ms (320 samples @ 16 kHz). */
  chunkDurationMs?: number;
  /** Enable zero-silent-burn VAD gating (zero frames emitted during silence). Default: true. */
  vadEnabled?: boolean;
  /** Fine-tune VAD thresholds & hangover. */
  vad?: Partial<VadConfig>;
  /** Number of pre-speech frames kept to avoid clipping the opening consonant. Default: 4 (~80ms). */
  preRollFrames?: number;
  /** Speech duration (ms) to emit onBargeIn. Default: TAKEOVER_THRESHOLDS.voiceBargeInMs (180ms). */
  bargeInMs?: number;
  /** Smooth 4-band equalizer update rate in Hz. Default: 60. */
  eqFps?: number;
  /** Fallback gracefully to gentle synthetic idle waveform if no mic is available. Default: true. */
  fallbackToSyntheticOnNoMic?: boolean;
  /** Browser MediaTrackConstraints audio flags. */
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
  /** Optional specific audioinput deviceId. */
  deviceId?: string;
  /** Callbacks */
  onAudioChunk?: (chunk: MicAudioChunk) => void;
  onLevels?: (levels: FourBandLevels, vad: VadDecision) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: (durationMs: number) => void;
  onBargeIn?: (speechDurationMs: number) => void;
  onModeChange?: (mode: MicCaptureMode) => void;
  onError?: (error: Error) => void;
}

/**
 * Generates self-contained JS source for the AudioWorkletProcessor.
 * Embeds a Blackman-windowed sinc anti-aliasing low-pass resampler so 44.1/48 kHz
 * mic streams downsample cleanly to exact 16 kHz mono Int16Array chunks with
 * zero external worker files and zero Vite/Electron path 404s.
 */
export function createMicWorkletProcessorSource(
  processorName: string = MIC_WORKLET_PROCESSOR_NAME,
): string {
  return `
class LibreDiveMicPcm16Processor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetRate = Math.max(8000, Number(opts.targetSampleRateHz) || 16000);
    this.chunkSamples = Math.max(80, Number(opts.chunkSamples) || 320);
    this.muted = Boolean(opts.muted);
    this.sourceRate = sampleRate || 48000;
    this.ratio = this.sourceRate / this.targetRate;
    this.lobes = 20;
    this.halfWidth = this.ratio > 1 ? Math.ceil(this.lobes * this.ratio) : this.lobes;
    this.fc = this.ratio > 1 ? (0.4625 / this.ratio) : 0.4625;
    this.history = new Float32Array(this.halfWidth);
    this.nextSrcPos = this.halfWidth;
    this.outAccum = new Int16Array(this.chunkSamples);
    this.outIndex = 0;

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'set-muted') {
        this.muted = Boolean(msg.muted);
      } else if (msg.type === 'reset') {
        this.history = new Float32Array(this.halfWidth);
        this.nextSrcPos = this.halfWidth;
        this.outIndex = 0;
      }
    };
  }

  _sinc(x) {
    if (Math.abs(x) < 1e-9) return 1;
    const px = Math.PI * x;
    return Math.sin(px) / px;
  }

  _blackman(u) {
    if (Math.abs(u) >= 1) return 0;
    const n = (u + 1) * 0.5;
    return 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n);
  }

  _pushTargetSample(sampleFloat) {
    const clamped = sampleFloat > 1 ? 1 : sampleFloat < -1 ? -1 : sampleFloat;
    const i16 = clamped < 0 ? Math.max(-32768, Math.round(clamped * 32768)) : Math.min(32767, Math.round(clamped * 32767));
    this.outAccum[this.outIndex++] = i16;
    if (this.outIndex >= this.chunkSamples) {
      const payload = new Int16Array(this.outAccum);
      this.outIndex = 0;
      this.port.postMessage(
        { type: 'pcm', sampleRateHz: this.targetRate, buffer: payload.buffer },
        [payload.buffer],
      );
    }
  }

  process(inputs) {
    const input = inputs && inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    const len = ch0.length;
    if (len === 0) return true;

    if (this.muted) {
      // Advance silence smoothly without burning resampling CPU
      const approxOut = Math.round(len / this.ratio);
      for (let i = 0; i < approxOut; i++) this._pushTargetSample(0);
      return true;
    }

    // Mix down to mono
    const mono = new Float32Array(len);
    if (ch1) {
      for (let i = 0; i < len; i++) mono[i] = 0.5 * (ch0[i] + ch1[i]);
    } else {
      mono.set(ch0);
    }

    if (this.sourceRate === this.targetRate) {
      for (let i = 0; i < len; i++) this._pushTargetSample(mono[i]);
      return true;
    }

    const combined = new Float32Array(this.history.length + len);
    combined.set(this.history, 0);
    combined.set(mono, this.history.length);

    const maxValid = combined.length - 1 - this.halfWidth;
    if (this.nextSrcPos > maxValid) {
      this.history = combined;
      return true;
    }

    let pos = this.nextSrcPos;
    while (pos <= maxValid) {
      const start = Math.max(0, Math.floor(pos - this.halfWidth));
      const end = Math.min(combined.length - 1, Math.ceil(pos + this.halfWidth));
      let sum = 0;
      let weightSum = 0;
      for (let j = start; j <= end; j++) {
        const d = j - pos;
        const w = this._blackman(d / this.halfWidth);
        if (w <= 0) continue;
        const h = 2 * this.fc * this._sinc(2 * this.fc * d) * w;
        sum += combined[j] * h;
        weightSum += h;
      }
      this._pushTargetSample(weightSum !== 0 ? sum / weightSum : 0);
      pos += this.ratio;
    }

    const keepFrom = Math.max(0, Math.floor(pos) - this.halfWidth);
    this.history = combined.slice(keepFrom);
    this.nextSrcPos = pos - keepFrom;
    return true;
  }
}

registerProcessor(${JSON.stringify(processorName)}, LibreDiveMicPcm16Processor);
`.trim();
}

/**
 * Creates a self-contained Blob URL for AudioWorklet `addModule()`.
 * Always revoke the returned URL via `URL.revokeObjectURL(url)` on teardown.
 */
export function createMicWorkletBlobUrl(
  processorName: string = MIC_WORKLET_PROCESSOR_NAME,
): string {
  const source = createMicWorkletProcessorSource(processorName);
  const blob = new Blob([source], { type: 'application/javascript; charset=utf-8' });
  return URL.createObjectURL(blob);
}

/**
 * Computes a gentle, organic breathing 4-band Liquid-Glass waveform [0.06..0.28]
 * used when no microphone is available (headless VM or pre-permission state).
 */
export function computeSyntheticIdleLevels(timeSec: number): FourBandLevels {
  const b0 = 0.11 + 0.07 * Math.sin(timeSec * 1.9) + 0.03 * Math.sin(timeSec * 4.3);
  const b1 = 0.15 + 0.09 * Math.sin(timeSec * 2.4 + 0.8) + 0.04 * Math.cos(timeSec * 5.1);
  const b2 = 0.14 + 0.08 * Math.sin(timeSec * 2.8 + 1.7) + 0.03 * Math.sin(timeSec * 6.2);
  const b3 = 0.09 + 0.06 * Math.sin(timeSec * 2.1 + 2.6) + 0.02 * Math.cos(timeSec * 4.7);
  const clamp = (v: number): number => Math.max(0.03, Math.min(0.35, v));
  return [clamp(b0), clamp(b1), clamp(b2), clamp(b3)];
}

export interface MicCaptureStats {
  mode: MicCaptureMode;
  muted: boolean;
  isSpeech: boolean;
  targetSampleRateHz: number;
  framesCaptured: number;
  framesTransmitted: number;
  framesSuppressedByVad: number;
  currentLevels: FourBandLevels;
}

export class MicCaptureStreamer {
  private readonly targetSampleRateHz: number;
  private readonly chunkSamples: number;
  private readonly vadEnabled: boolean;
  private readonly preRollFrames: number;
  private readonly bargeInMs: number;
  private readonly eqFps: number;
  private readonly fallbackToSyntheticOnNoMic: boolean;
  private readonly options: MicCaptureOptions;

  private readonly vad: VoiceActivityDetector;
  private preRollQueue: Int16Array[] = [];
  private externalResampler: StreamingAntiAliasedResampler | null = null;
  private externalResidue: Int16Array = new Int16Array(0);

  private mode: MicCaptureMode = 'idle';
  private muted = false;
  private bargeInFiredForUtterance = false;
  private framesCaptured = 0;
  private framesTransmitted = 0;
  private framesSuppressedByVad = 0;
  private latestLevels: FourBandLevels = [0, 0, 0, 0];
  private latestVad: VadDecision;

  // Browser Web Audio handles
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private workletBlobUrl: string | null = null;
  private eqTimerId: ReturnType<typeof setInterval> | null = null;
  private rafId: number | null = null;
  private startedAtMs = 0;

  constructor(options: MicCaptureOptions = {}) {
    this.options = options;
    this.targetSampleRateHz =
      options.targetSampleRateHz ?? AUDIO_SAMPLE_RATES.lfm3OmniInputHz;
    const chunkMs = Math.max(10, options.chunkDurationMs ?? 20);
    this.chunkSamples = Math.round((this.targetSampleRateHz * chunkMs) / 1000);
    this.vadEnabled = options.vadEnabled ?? true;
    this.preRollFrames = Math.max(0, options.preRollFrames ?? 4);
    this.bargeInMs = options.bargeInMs ?? TAKEOVER_THRESHOLDS.voiceBargeInMs;
    this.eqFps = Math.max(10, Math.min(120, options.eqFps ?? 60));
    this.fallbackToSyntheticOnNoMic = options.fallbackToSyntheticOnNoMic ?? true;

    this.vad = new VoiceActivityDetector({
      sampleRateHz: this.targetSampleRateHz,
      ...options.vad,
    });
    this.latestVad = {
      isSpeech: false,
      rawSpeechDetected: false,
      shouldTransmit: false,
      rms: 0,
      zcr: 0,
      speechBandRatio: 0,
      bands: [0, 0, 0, 0],
      hangoverRemainingMs: 0,
      speechDurationMs: 0,
      transition: 'none',
    };
  }

  private setMode(next: MicCaptureMode): void {
    if (this.mode === next) return;
    this.mode = next;
    this.options.onModeChange?.(next);
  }

  getMode(): MicCaptureMode {
    return this.mode;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.workletNode?.port.postMessage({ type: 'set-muted', muted });
    if (muted) {
      this.latestLevels = [0, 0, 0, 0];
      this.preRollQueue = [];
      this.vad.reset();
      this.bargeInFiredForUtterance = false;
    }
  }

  getStats(): MicCaptureStats {
    return {
      mode: this.mode,
      muted: this.muted,
      isSpeech: this.latestVad.isSpeech,
      targetSampleRateHz: this.targetSampleRateHz,
      framesCaptured: this.framesCaptured,
      framesTransmitted: this.framesTransmitted,
      framesSuppressedByVad: this.framesSuppressedByVad,
      currentLevels: [
        this.latestLevels[0],
        this.latestLevels[1],
        this.latestLevels[2],
        this.latestLevels[3],
      ],
    };
  }

  /**
   * Starts live microphone capture via inline Blob-URL AudioWorkletProcessor.
   * Falls back cleanly to synthetic gentle idle waveform when no mic device or
   * browser audio API is available (e.g. headless VM or ungranted permission).
   */
  async start(): Promise<MicCaptureMode> {
    if (
      this.mode === 'live-worklet' ||
      this.mode === 'live-script-fallback' ||
      this.mode === 'synthetic-demo'
    ) {
      return this.mode;
    }

    this.startedAtMs = Date.now();
    this.vad.reset();
    this.preRollQueue = [];
    this.bargeInFiredForUtterance = false;

    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const mediaDevices = nav?.mediaDevices;
    const AudioCtxCtor =
      typeof globalThis !== 'undefined'
        ? (globalThis.AudioContext ??
            (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
              .webkitAudioContext)
        : undefined;

    if (!mediaDevices?.getUserMedia || !AudioCtxCtor) {
      if (this.fallbackToSyntheticOnNoMic) {
        this.startSyntheticFallback();
        return this.mode;
      }
      const err = new Error('Microphone capture unavailable in this environment');
      this.options.onError?.(err);
      throw err;
    }

    try {
      const audioConstraints: MediaTrackConstraints = {
        channelCount: { ideal: 1 },
        echoCancellation: this.options.echoCancellation ?? true,
        noiseSuppression: this.options.noiseSuppression ?? true,
        autoGainControl: this.options.autoGainControl ?? true,
        ...(this.options.deviceId ? { deviceId: { exact: this.options.deviceId } } : {}),
      };

      this.mediaStream = await mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });

      this.audioCtx = new AudioCtxCtor();
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
      this.sourceNode = this.audioCtx.createMediaStreamSource(this.mediaStream);

      if (this.audioCtx.audioWorklet && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
        this.workletBlobUrl = createMicWorkletBlobUrl(MIC_WORKLET_PROCESSOR_NAME);
        await this.audioCtx.audioWorklet.addModule(this.workletBlobUrl);

        this.workletNode = new AudioWorkletNode(this.audioCtx, MIC_WORKLET_PROCESSOR_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
          processorOptions: {
            targetSampleRateHz: this.targetSampleRateHz,
            chunkSamples: this.chunkSamples,
            muted: this.muted,
          },
        });

        this.workletNode.port.onmessage = (event: MessageEvent) => {
          const data = event.data as { type?: string; buffer?: ArrayBuffer } | null;
          if (data?.type === 'pcm' && data.buffer instanceof ArrayBuffer) {
            this.handleTargetRatePcm16(new Int16Array(data.buffer));
          }
        };

        this.sourceNode.connect(this.workletNode);
        this.setMode('live-worklet');
      } else {
        // Legacy ScriptProcessor fallback if AudioWorklet is unavailable
        const bufferSize = 2048;
        const script = this.audioCtx.createScriptProcessor(bufferSize, 1, 1);
        const srcRate = this.audioCtx.sampleRate || 48_000;
        this.externalResampler = new StreamingAntiAliasedResampler(
          srcRate,
          this.targetSampleRateHz,
        );
        script.onaudioprocess = (ev: AudioProcessingEvent) => {
          if (this.muted) return;
          const input = ev.inputBuffer.getChannelData(0);
          this.processExternalFloat32(input, srcRate);
        };
        this.sourceNode.connect(script);
        // Connect silently to destination so ScriptProcessor ticks
        const silentGain = this.audioCtx.createGain();
        silentGain.gain.value = 0;
        script.connect(silentGain);
        silentGain.connect(this.audioCtx.destination);
        this.scriptNode = script;
        this.setMode('live-script-fallback');
      }

      this.startEqBroadcastLoop();
      return this.mode;
    } catch (rawErr) {
      this.cleanupAudioHandles();
      const err = rawErr instanceof Error ? rawErr : new Error(String(rawErr));
      if (this.fallbackToSyntheticOnNoMic) {
        this.options.onError?.(err);
        this.startSyntheticFallback();
        return this.mode;
      }
      this.options.onError?.(err);
      throw err;
    }
  }

  private startSyntheticFallback(): void {
    this.setMode('synthetic-demo');
    this.startEqBroadcastLoop();
  }

  private startEqBroadcastLoop(): void {
    this.stopEqBroadcastLoop();
    const intervalMs = Math.max(8, Math.round(1000 / this.eqFps));

    const tick = (): void => {
      if (this.mode === 'synthetic-demo') {
        const elapsedSec = (Date.now() - this.startedAtMs) / 1000;
        const levels: FourBandLevels = this.muted
          ? [0, 0, 0, 0]
          : computeSyntheticIdleLevels(elapsedSec);
        this.latestLevels = levels;
        const syntheticVad: VadDecision = {
          ...this.latestVad,
          isSpeech: false,
          rawSpeechDetected: false,
          shouldTransmit: false,
          bands: levels,
          transition: 'none',
        };
        this.options.onLevels?.(levels, syntheticVad);
      } else if (this.mode === 'live-worklet' || this.mode === 'live-script-fallback') {
        this.options.onLevels?.(
          [
            this.latestLevels[0],
            this.latestLevels[1],
            this.latestLevels[2],
            this.latestLevels[3],
          ],
          this.latestVad,
        );
      }
    };

    if (typeof requestAnimationFrame === 'function' && this.eqFps >= 55) {
      let lastEmit = 0;
      const rafLoop = (ts: number): void => {
        if (this.mode === 'stopped' || this.mode === 'idle') return;
        if (ts - lastEmit >= intervalMs - 1) {
          lastEmit = ts;
          tick();
        }
        this.rafId = requestAnimationFrame(rafLoop);
      };
      this.rafId = requestAnimationFrame(rafLoop);
    } else {
      this.eqTimerId = setInterval(tick, intervalMs);
    }
  }

  private stopEqBroadcastLoop(): void {
    if (this.eqTimerId !== null) {
      clearInterval(this.eqTimerId);
      this.eqTimerId = null;
    }
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /**
   * Feeds arbitrary-rate Float32 mono audio through the exact same anti-aliased
   * resampler, chunker, VAD, 4-band EQ, and zero-silent-burn gate.
   * Useful for deterministic testing, ScriptProcessor fallback, and demo pipelines.
   */
  processExternalFloat32(samples: Float32Array, sourceRateHz: number): VadDecision[] {
    if (samples.length === 0) return [];
    let targetFloat: Float32Array;
    if (sourceRateHz === this.targetSampleRateHz) {
      targetFloat = samples;
    } else {
      if (!this.externalResampler || this.externalResampler.fromRateHz !== sourceRateHz) {
        this.externalResampler = new StreamingAntiAliasedResampler(
          sourceRateHz,
          this.targetSampleRateHz,
        );
      }
      targetFloat = this.externalResampler.process(samples);
    }
    return this.ingestTargetPcm16Stream(float32ToInt16(targetFloat));
  }

  /** Feeds already-16kHz (or target-rate) Int16Array audio into chunking + VAD pipeline. */
  processExternalPcm16(pcm: Int16Array, sourceRateHz = this.targetSampleRateHz): VadDecision[] {
    if (sourceRateHz !== this.targetSampleRateHz) {
      return this.processExternalFloat32(int16ToFloat32(pcm), sourceRateHz);
    }
    return this.ingestTargetPcm16Stream(pcm);
  }

  private ingestTargetPcm16Stream(incoming: Int16Array): VadDecision[] {
    if (incoming.length === 0) return [];
    const combined = new Int16Array(this.externalResidue.length + incoming.length);
    combined.set(this.externalResidue, 0);
    combined.set(incoming, this.externalResidue.length);

    const decisions: VadDecision[] = [];
    let offset = 0;
    while (offset + this.chunkSamples <= combined.length) {
      const frame = combined.slice(offset, offset + this.chunkSamples);
      decisions.push(this.handleTargetRatePcm16(frame));
      offset += this.chunkSamples;
    }
    this.externalResidue = combined.slice(offset);
    return decisions;
  }

  private handleTargetRatePcm16(frame: Int16Array): VadDecision {
    this.framesCaptured++;
    const nowMs = Date.now();

    if (this.muted) {
      this.framesSuppressedByVad++;
      const silent: VadDecision = {
        isSpeech: false,
        rawSpeechDetected: false,
        shouldTransmit: false,
        rms: 0,
        zcr: 0,
        speechBandRatio: 0,
        bands: [0, 0, 0, 0],
        hangoverRemainingMs: 0,
        speechDurationMs: 0,
        transition: 'none',
      };
      this.latestVad = silent;
      this.latestLevels = [0, 0, 0, 0];
      return silent;
    }

    const prevDurationMs = this.latestVad.speechDurationMs;
    const decision = this.vad.processPcm16(frame);
    this.latestVad = decision;
    this.latestLevels = decision.bands;

    if (decision.transition === 'speech-start') {
      this.bargeInFiredForUtterance = false;
      this.options.onSpeechStart?.();

      // Flush buffered pre-roll frames before the onset frame so the first syllable is crisp
      if (this.vadEnabled && this.preRollQueue.length > 0) {
        for (const preFrame of this.preRollQueue) {
          this.emitAudioChunk(preFrame, decision, nowMs, true);
        }
        this.preRollQueue = [];
      }
    }

    if (
      decision.isSpeech &&
      !this.bargeInFiredForUtterance &&
      decision.speechDurationMs >= this.bargeInMs
    ) {
      this.bargeInFiredForUtterance = true;
      this.options.onBargeIn?.(decision.speechDurationMs);
    }

    const shouldSend = !this.vadEnabled || decision.shouldTransmit;
    if (shouldSend) {
      this.emitAudioChunk(frame, decision, nowMs, false);
    } else {
      this.framesSuppressedByVad++;
      if (this.preRollFrames > 0) {
        this.preRollQueue.push(frame);
        while (this.preRollQueue.length > this.preRollFrames) {
          this.preRollQueue.shift();
        }
      }
    }

    if (decision.transition === 'speech-end') {
      this.bargeInFiredForUtterance = false;
      this.options.onSpeechEnd?.(prevDurationMs);
    }

    return decision;
  }

  private emitAudioChunk(
    pcm16: Int16Array,
    vad: VadDecision,
    timestampMs: number,
    isPreRoll: boolean,
  ): void {
    this.framesTransmitted++;
    this.options.onAudioChunk?.({
      pcm16,
      pcm16Base64: pcm16ToBase64(pcm16),
      sampleRateHz: this.targetSampleRateHz,
      vad,
      timestampMs,
      isPreRoll,
    });
  }

  private cleanupAudioHandles(): void {
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // Ignore teardown errors
      }
      this.workletNode = null;
    }
    if (this.scriptNode) {
      try {
        this.scriptNode.onaudioprocess = null;
        this.scriptNode.disconnect();
      } catch {
        // Ignore
      }
      this.scriptNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      try {
        void this.audioCtx.close();
      } catch {
        // Ignore
      }
      this.audioCtx = null;
    }
    if (this.workletBlobUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl);
      } catch {
        // Ignore
      }
      this.workletBlobUrl = null;
    }
  }

  stop(): void {
    this.stopEqBroadcastLoop();
    this.cleanupAudioHandles();
    this.preRollQueue = [];
    this.externalResidue = new Int16Array(0);
    this.externalResampler?.reset();
    this.vad.reset();
    this.latestLevels = [0, 0, 0, 0];
    this.bargeInFiredForUtterance = false;
    this.setMode('stopped');
  }

  dispose(): void {
    this.stop();
  }
}
