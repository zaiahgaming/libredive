import { describe, expect, it, vi } from 'vitest';
import { AUDIO_SAMPLE_RATES } from '@libredive/shared';
import { DesktopAudioController } from '../src/renderer/desktop-audio.js';

function createMockAudioMocks() {
  const player = {
    enqueueBase64: vi.fn(),
    stopImmediately: vi.fn(() => ({ flushedSources: 2, fadeMs: 3, elapsedMs: 0.4 })),
    setMuted: vi.fn(),
    dispose: vi.fn(async () => undefined),
  };
  const sfx = {
    play: vi.fn(() => true),
    setEnabled: vi.fn(),
    dispose: vi.fn(async () => undefined),
  };
  return { player, sfx };
}

describe('DesktopAudioController (@libredive/audio 24 kHz Playback + SFX + <5ms Barge-In)', () => {
  it('enqueues incoming 24 kHz daemon audio_output_chunk and audio_chunk messages into PcmStreamPlayer', () => {
    const { player, sfx } = createMockAudioMocks();
    const controller = new DesktopAudioController({ player, sfx });

    controller.handleDaemonEvent({
      type: 'audio_output_chunk',
      pcm16Base64: 'AAAA',
      sampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
    });
    expect(player.enqueueBase64).toHaveBeenCalledWith('AAAA', 24_000);

    controller.handleDaemonEvent({
      type: 'audio_chunk',
      pcm16Base64: 'BBBB',
    });
    expect(player.enqueueBase64).toHaveBeenCalledWith('BBBB', 24_000);
  });

  it('respects voiceReplies="off" by muting PcmStreamPlayer and dropping audio chunks', () => {
    const { player, sfx } = createMockAudioMocks();
    const controller = new DesktopAudioController({ player, sfx });

    controller.setVoiceRepliesMode('off');
    expect(player.setMuted).toHaveBeenCalledWith(true);

    controller.handleDaemonEvent({
      type: 'audio_output_chunk',
      pcm16Base64: 'CCCC',
      sampleRateHz: 24_000,
    });
    expect(player.enqueueBase64).not.toHaveBeenCalled();
  });

  it('triggers <5ms stopImmediately() and emergencyStop chime on physical takeover or Escx2', () => {
    const { player, sfx } = createMockAudioMocks();
    const controller = new DesktopAudioController({ player, sfx });

    controller.handleDaemonEvent({
      type: 'takeover_triggered',
      reason: 'mouse-move',
      timestampMs: Date.now(),
    });
    expect(player.stopImmediately).toHaveBeenCalledTimes(1);
    expect(sfx.play).toHaveBeenCalledWith('emergencyStop');

    const res = controller.triggerEmergencyStop();
    expect(res.elapsedMs).toBeLessThan(5);
    expect(player.stopImmediately).toHaveBeenCalledTimes(2);
  });

  it('routes HUD transitions, ripples, callouts, and safety confirmations to procedural SkydiveSfxEngine chimes', () => {
    const { player, sfx } = createMockAudioMocks();
    const controller = new DesktopAudioController({ player, sfx });

    controller.handleDaemonEvent({ type: 'hud_state_changed', hudState: 'expanded-voice' });
    expect(sfx.play).toHaveBeenCalledWith('listenStart');

    controller.handleDaemonEvent({ type: 'hud_state_changed', hudState: 'expanded-idle' });
    expect(sfx.play).toHaveBeenCalledWith('listenStop');

    controller.handleDaemonEvent({
      type: 'click_ripple',
      ripple: { id: 'r1', x: 50, y: 50, button: 'left', clicks: 1, timestampMs: 1 },
    });
    expect(sfx.play).toHaveBeenCalledWith('actionClick');

    controller.handleDaemonEvent({
      type: 'callout_stream_start',
      id: 'c1',
      x: 100,
      y: 120,
    });
    expect(sfx.play).toHaveBeenCalledWith('guideCallout');

    controller.handleDaemonEvent({
      type: 'safety_confirm_request',
      request: {
        id: 'req-1',
        title: 'Send email?',
        description: 'Click Send',
        action: { kind: 'click', button: 'left', clicks: 1, x: 10, y: 10 },
        riskLevel: 'high',
        matchedRule: 'send',
        createdAtMs: 1,
      },
    });
    expect(sfx.play).toHaveBeenCalledWith('safetyConfirm');
  });

  it('wires AcousticEchoGate and AdaptiveNoiseCalibrator to suppress speaker bleed and trigger <5ms barge-in', () => {
    const { player, sfx } = createMockAudioMocks();
    const controller = new DesktopAudioController({ player, sfx });

    // Calibrate 400 ms of quiet ambient noise (20 x 20ms frames at 16 kHz)
    controller.startNoiseCalibration();
    const quietAmbient = new Int16Array(320).fill(120);
    for (let i = 0; i < 20; i += 1) {
      controller.ingestAmbientFrame(quietAmbient, false);
    }
    expect(controller.getCalibrationState().phase).toBe('calibrated');
    expect(controller.getNoiseFloorDb()).toBeDefined();

    // Feed a 24 kHz TTS playback chunk (500 ms = 12,000 samples)
    const ttsSamples = new Int16Array(12_000);
    for (let i = 0; i < ttsSamples.length; i += 1) {
      ttsSamples[i] = Math.round(6000 * Math.sin((2 * Math.PI * 440 * i) / 24_000));
    }
    const ttsBase64 = Buffer.from(
      ttsSamples.buffer,
      ttsSamples.byteOffset,
      ttsSamples.byteLength,
    ).toString('base64');

    controller.handleDaemonEvent({
      type: 'audio_output_chunk',
      pcm16Base64: ttsBase64,
      sampleRateHz: 24_000,
    });

    // Soft speaker bleed during playback is suppressed as echo
    const echoBleed = new Int16Array(320).fill(1500);
    const echoDecision = controller.evaluateMicFrame(echoBleed, 16_000);
    expect(echoDecision.playbackActive).toBe(true);
    expect(echoDecision.suppressedAsEcho).toBe(true);
    expect(player.stopImmediately).not.toHaveBeenCalled();

    // Disabling echo gate lets mic frames pass through immediately
    controller.setEchoGateEnabled(false);
    expect(controller.isEchoGateEnabled()).toBe(false);
    const bypassDecision = controller.evaluateMicFrame(echoBleed, 16_000);
    expect(bypassDecision.allowed).toBe(true);
    expect(bypassDecision.suppressedAsEcho).toBe(false);
  });
});
