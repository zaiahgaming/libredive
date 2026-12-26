import {
  AcousticEchoGate,
  AdaptiveNoiseCalibrator,
  base64ToPcm16,
  PcmStreamPlayer,
  SkydiveSfxEngine,
  type AcousticEchoGateOptions,
  type AdaptiveNoiseCalibratorOptions,
  type BargeInResult,
  type CalibrationState,
  type EchoGateDecision,
  type EchoGateStats,
  type PcmStreamPlayerOptions,
  type SfxId,
  type SkydiveSfxOptions,
} from '@libredive/audio';
import {
  AUDIO_SAMPLE_RATES,
  type DaemonToClientMessage,
  type HudVisualState,
  type VoiceRepliesMode,
} from '@libredive/shared';

export interface DesktopAudioControllerOptions {
  player?: Pick<PcmStreamPlayer, 'enqueueBase64' | 'stopImmediately' | 'setMuted' | 'dispose'>;
  sfx?: Pick<SkydiveSfxEngine, 'play' | 'setEnabled' | 'dispose'>;
  echoGate?: AcousticEchoGate;
  noiseCalibrator?: AdaptiveNoiseCalibrator;
  playerOptions?: PcmStreamPlayerOptions;
  sfxOptions?: SkydiveSfxOptions;
  echoGateOptions?: AcousticEchoGateOptions;
  noiseCalibratorOptions?: AdaptiveNoiseCalibratorOptions;
}

/**
 * Coordinates `@libredive/audio` `PcmStreamPlayer` (24 kHz streaming speech),
 * `SkydiveSfxEngine` (7 procedural Liquid Glass chimes), `AcousticEchoGate` (+9 dB
 * barge-in margin during active 24 kHz TTS playback), and `AdaptiveNoiseCalibrator`
 * (400 ms ambient noise floor tracker) for the Electron PillWindow.
 *
 * Guarantees sub-5 ms `stopImmediately()` barge-in cutoff on `Esc×2`, emergency hotkey,
 * human voice barge-in, and physical takeover events.
 */
export class DesktopAudioController {
  private readonly player: Pick<
    PcmStreamPlayer,
    'enqueueBase64' | 'stopImmediately' | 'setMuted' | 'dispose'
  >;
  private readonly sfx: Pick<SkydiveSfxEngine, 'play' | 'setEnabled' | 'dispose'>;
  private readonly echoGate: AcousticEchoGate;
  private readonly noiseCalibrator: AdaptiveNoiseCalibrator;

  private lastHudState: HudVisualState = 'expanded-idle';
  private voiceReplies: VoiceRepliesMode = 'confirmations-only';
  private echoGateEnabled = true;

  constructor(options: DesktopAudioControllerOptions = {}) {
    this.player =
      options.player ??
      new PcmStreamPlayer({
        defaultSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
        jitterBufferMs: 40,
        edgeFadeMs: 3,
        bargeInFadeMs: 3,
        ...options.playerOptions,
      });

    this.sfx =
      options.sfx ??
      new SkydiveSfxEngine({
        enabled: true,
        volume: 0.85,
        respectReducedMotion: true,
        ...options.sfxOptions,
      });

    this.echoGate =
      options.echoGate ??
      new AcousticEchoGate({
        bargeInMarginDb: 9,
        reverbTailMs: 160,
        ...options.echoGateOptions,
      });

    this.noiseCalibrator =
      options.noiseCalibrator ??
      new AdaptiveNoiseCalibrator({
        sampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
        calibrationWindowMs: 400,
        noiseMarginDb: 8.5,
        ...options.noiseCalibratorOptions,
      });
  }

  setVoiceRepliesMode(mode: VoiceRepliesMode): void {
    this.voiceReplies = mode;
    this.player.setMuted(mode === 'off');
  }

  setSfxEnabled(enabled: boolean): void {
    this.sfx.setEnabled(enabled);
  }

  setEchoGateEnabled(enabled: boolean): void {
    this.echoGateEnabled = enabled;
    if (!enabled) {
      this.echoGate.notifyPlaybackStopped(undefined, true);
    }
  }

  isEchoGateEnabled(): boolean {
    return this.echoGateEnabled;
  }

  startNoiseCalibration(): void {
    this.noiseCalibrator.startCalibration();
  }

  ingestAmbientFrame(
    pcm16: Int16Array | Float32Array,
    isKnownSpeech = false,
  ): CalibrationState {
    return pcm16 instanceof Int16Array
      ? this.noiseCalibrator.ingestPcm16(pcm16, isKnownSpeech)
      : this.noiseCalibrator.ingestFloat32(pcm16, isKnownSpeech);
  }

  getCalibrationState(): CalibrationState {
    return this.noiseCalibrator.getState();
  }

  getNoiseFloorDb(): number | undefined {
    const state = this.noiseCalibrator.getState();
    return Number.isFinite(state.ambientFloorDbfs) ? Math.round(state.ambientFloorDbfs) : undefined;
  }

  getEchoGateStats(): EchoGateStats {
    return this.echoGate.getStats();
  }

  /**
   * Evaluates an incoming 16 kHz microphone frame through `AdaptiveNoiseCalibrator` and
   * `AcousticEchoGate`. Suppresses speaker bleed during active 24 kHz TTS playback and
   * triggers instant `<5 ms` `bargeInStop()` when human speech exceeds the `+9 dB` margin.
   */
  evaluateMicFrame(
    micFrame: Float32Array | Int16Array,
    sampleRateHz: number = AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
    nowMs?: number,
  ): EchoGateDecision {
    const calState = this.noiseCalibrator.getState();
    if (calState.phase === 'calibrating') {
      this.ingestAmbientFrame(micFrame, false);
    }

    if (!this.echoGateEnabled) {
      this.echoGate.notifyPlaybackStopped(nowMs, true);
      return this.echoGate.evaluateMicFrame(micFrame, sampleRateHz, {
        baseThreshold: this.noiseCalibrator.getRecommendedThreshold(),
        nowMs,
      });
    }

    const decision = this.echoGate.evaluateMicFrame(micFrame, sampleRateHz, {
      baseThreshold: this.noiseCalibrator.getRecommendedThreshold(),
      nowMs,
    });

    if (decision.isBargeIn) {
      this.bargeInStop();
    } else if (!decision.playbackActive && decision.allowed) {
      // Continuously refine ambient floor on non-playback frames.
      this.ingestAmbientFrame(micFrame, false);
    }

    return decision;
  }

  playSfx(id: SfxId): boolean {
    try {
      return this.sfx.play(id);
    } catch {
      return false;
    }
  }

  /**
   * Instant <5 ms speech cutoff + emergency chime triggered on `Esc×2`,
   * emergency hotkey, or physical mouse/keyboard takeover.
   */
  triggerEmergencyStop(): BargeInResult {
    const result = this.player.stopImmediately();
    this.echoGate.notifyPlaybackStopped(undefined, true);
    this.playSfx('emergencyStop');
    return result;
  }

  /**
   * Stops active speech playback immediately (<5 ms) without playing an alarm chime
   * (e.g. when user starts speaking or submits a new prompt).
   */
  bargeInStop(): BargeInResult {
    const result = this.player.stopImmediately();
    this.echoGate.notifyPlaybackStopped(undefined, true);
    return result;
  }

  /**
   * Routes incoming daemon WebSocket/IPC events to `PcmStreamPlayer`, `AcousticEchoGate`,
   * and `SkydiveSfxEngine`.
   */
  handleDaemonEvent(
    event:
      | DaemonToClientMessage
      | { type: 'audio_chunk'; pcm16Base64: string; sampleRateHz?: number },
  ): void {
    if (event.type === 'audio_output_chunk' || event.type === 'audio_chunk') {
      if (this.voiceReplies === 'off') {
        return;
      }
      const sampleRateHz = event.sampleRateHz ?? AUDIO_SAMPLE_RATES.lfm3OmniOutputHz;
      try {
        if (this.echoGateEnabled && event.pcm16Base64) {
          const decoded = base64ToPcm16(event.pcm16Base64);
          if (decoded.length > 0) {
            this.echoGate.notifyPlaybackChunk(decoded, sampleRateHz);
          }
        }
        this.player.enqueueBase64(event.pcm16Base64, sampleRateHz);
      } catch {
        // Ignore playback errors in headless / no-audio environments.
      }
      return;
    }

    switch (event.type) {
      case 'takeover_triggered':
        this.triggerEmergencyStop();
        break;
      case 'safety_confirm_request':
        this.playSfx('safetyConfirm');
        break;
      case 'click_ripple':
        this.playSfx('actionClick');
        break;
      case 'callout_stream_start':
        this.playSfx('guideCallout');
        break;
      case 'annotation_upsert':
        if (event.annotation.kind === 'callout') {
          this.playSfx('guideCallout');
        }
        break;
      case 'hud_state_changed': {
        const prev = this.lastHudState;
        const next = event.hudState;
        this.lastHudState = next;

        const wasVoice = prev === 'expanded-voice' || prev === 'compact-listening';
        const isVoice = next === 'expanded-voice' || next === 'compact-listening';
        if (!wasVoice && isVoice) {
          this.playSfx('listenStart');
        } else if (wasVoice && !isVoice && next !== 'paused-takeover') {
          this.playSfx('listenStop');
        } else if (next === 'expanded-submitting') {
          this.playSfx('cloudBudSubmit');
        }
        break;
      }
      default:
        break;
    }
  }

  async dispose(): Promise<void> {
    this.echoGate.reset();
    this.noiseCalibrator.reset();
    await Promise.allSettled([this.player.dispose(), this.sfx.dispose()]);
  }
}
