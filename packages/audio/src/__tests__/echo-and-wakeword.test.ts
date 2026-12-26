import { describe, expect, it, vi } from 'vitest';
import {
  AcousticEchoGate,
  AdaptiveNoiseCalibrator,
  DEFAULT_WAKE_PHRASES,
  VoiceActivityDetector,
  WakePhraseDetector,
  damerauLevenshtein,
  float32ToInt16,
  phoneticKey,
} from '../index.js';

function makeSpeechFrame(sampleRateHz: number, durationMs: number, amp: number): Float32Array {
  const len = Math.round((sampleRateHz * durationMs) / 1000);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRateHz;
    out[i] =
      amp *
      (0.35 * Math.sin(2 * Math.PI * 220 * t) +
        0.4 * Math.sin(2 * Math.PI * 640 * t) +
        0.2 * Math.sin(2 * Math.PI * 1480 * t) +
        0.05 * Math.sin(2 * Math.PI * 2600 * t));
  }
  return out;
}

function makeAmbientMusicFrame(
  sampleRateHz: number,
  durationMs: number,
  baseAmp: number,
  frameIdx: number,
): Float32Array {
  const len = Math.round((sampleRateHz * durationMs) / 1000);
  const out = new Float32Array(len);
  // Simulate musical beat modulation (peaks every 4th frame) + speech-band vocals/guitars
  const beatBoost = frameIdx % 4 === 0 ? 1.35 : 0.9;
  const amp = baseAmp * beatBoost;
  for (let i = 0; i < len; i++) {
    const t = i / sampleRateHz;
    out[i] =
      amp *
      (0.45 * Math.sin(2 * Math.PI * 130 * t) +
        0.35 * Math.sin(2 * Math.PI * 440 * t) +
        0.2 * Math.sin(2 * Math.PI * 1100 * t));
  }
  return out;
}

function makeTonePcm16(freqHz: number, sampleRateHz: number, durationMs: number, amp = 0.5): Int16Array {
  const len = Math.round((sampleRateHz * durationMs) / 1000);
  const f32 = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    f32[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRateHz);
  }
  return float32ToInt16(f32);
}

describe('AdaptiveNoiseCalibrator (400 ms window & music burn prevention)', () => {
  it('calibrates over 400 ms of background music and prevents music from triggering VAD token burn while allowing real speech', () => {
    const vad = new VoiceActivityDetector({
      sampleRateHz: 16_000,
      onsetHoldMs: 40,
      hangoverMs: 120,
    });
    const onCalibrated = vi.fn();

    const calibrator = new AdaptiveNoiseCalibrator({
      sampleRateHz: 16_000,
      calibrationWindowMs: 400,
      noiseMarginDb: 8.5,
      vad,
      onCalibrated,
    });

    expect(calibrator.getState().phase).toBe('idle');

    // Feed 20 frames × 20 ms = 400 ms of ambient background music (RMS ~0.04–0.06, above default 0.014!)
    for (let i = 0; i < 20; i++) {
      const music = makeAmbientMusicFrame(16_000, 20, 0.09, i);
      const state = calibrator.ingestFloat32(music);
      if (i < 19) {
        expect(state.phase).toBe('calibrating');
        expect(state.progress).toBeLessThan(1);
      } else {
        expect(state.phase).toBe('calibrated');
        expect(state.progress).toBe(1);
      }
    }

    expect(onCalibrated).toHaveBeenCalledTimes(1);
    const calibratedThreshold = calibrator.getRecommendedThreshold();
    expect(calibratedThreshold).toBeGreaterThan(0.08);
    expect(vad.getConfig().rmsThreshold).toBeCloseTo(calibratedThreshold, 6);

    // Continued background music for 400 ms MUST trigger ZERO VAD transmissions!
    let musicTransmissions = 0;
    for (let i = 0; i < 20; i++) {
      const music = makeAmbientMusicFrame(16_000, 20, 0.09, i);
      const decision = vad.processFloat32(music);
      if (decision.shouldTransmit) musicTransmissions++;
    }
    expect(musicTransmissions).toBe(0);

    // Direct close-mic user speech (well above background music) STILL triggers cleanly!
    const loudSpeech = makeSpeechFrame(16_000, 20, 0.72);
    vad.processFloat32(loudSpeech); // 20 ms onset
    const second = vad.processFloat32(loudSpeech); // 40 ms -> speech-start
    expect(second.transition).toBe('speech-start');
    expect(second.shouldTransmit).toBe(true);
  });

  it('keeps baseline minThreshold in quiet rooms and never chases active speech during continuous tracking', () => {
    const vad = new VoiceActivityDetector();
    const calibrator = new AdaptiveNoiseCalibrator({
      calibrationWindowMs: 400,
      minThreshold: 0.014,
      vad,
    });

    const quietRoom = new Float32Array(320).fill(0.0005);
    for (let i = 0; i < 20; i++) {
      calibrator.ingestFloat32(quietRoom);
    }
    expect(calibrator.isCalibrated()).toBe(true);
    expect(calibrator.getRecommendedThreshold()).toBeCloseTo(0.014, 5);

    // Active speech frames marked isKnownSpeech=true must NOT inflate the noise floor
    const speech = makeSpeechFrame(16_000, 20, 0.6);
    for (let i = 0; i < 15; i++) {
      calibrator.ingestFloat32(speech, true);
    }
    expect(calibrator.getRecommendedThreshold()).toBeCloseTo(0.014, 5);

    calibrator.reset();
    expect(calibrator.getState().phase).toBe('idle');
    expect(vad.getConfig().rmsThreshold).toBeCloseTo(0.014, 5);
  });
});

describe('AcousticEchoGate (24 kHz TTS window tracking & +9 dB barge-in margin)', () => {
  it('suppresses speaker echo during active 24 kHz TTS playback and requires +9 dB margin for human barge-in', () => {
    let clockMs = 1000;
    const gate = new AcousticEchoGate({
      bargeInMarginDb: 9,
      reverbTailMs: 160,
      echoCouplingRatio: 0.35,
      minBargeInDurationMs: 60,
      baseMicThreshold: 0.014,
      now: () => clockMs,
    });

    // When playback is idle, normal speech passes freely
    const normalSpeech = makeSpeechFrame(16_000, 20, 0.12);
    const idleDecision = gate.evaluateMicFrame(normalSpeech, 16_000);
    expect(idleDecision.playbackActive).toBe(false);
    expect(idleDecision.allowed).toBe(true);
    expect(idleDecision.suppressedAsEcho).toBe(false);
    expect(idleDecision.appliedMarginDb).toBe(0);

    // Schedule 200 ms of 24 kHz TTS output (RMS ≈ 0.28 -> expected echo ≈ 0.098 -> +9dB required ≈ 0.276)
    const ttsChunk = makeTonePcm16(440, 24_000, 200, 0.4);
    gate.notifyPlaybackChunk(ttsChunk, 24_000, clockMs);
    expect(gate.isPlaybackActive(clockMs)).toBe(true);

    // Speaker echo picked up by mic (RMS ≈ 0.14 — loud enough to fool naive VAD, but < +9 dB over echo ref!)
    const echoLeakage = makeSpeechFrame(16_000, 20, 0.34);
    for (let i = 0; i < 4; i++) {
      clockMs += 20;
      const d = gate.evaluateMicFrame(echoLeakage, 16_000);
      expect(d.playbackActive).toBe(true);
      expect(d.suppressedAsEcho).toBe(true);
      expect(d.allowed).toBe(false);
      expect(d.isBargeIn).toBe(false);
      expect(d.appliedMarginDb).toBe(9);
    }

    // Loud human barge-in voice exceeding +9 dB margin sustained for 60 ms (3 × 20 ms frames)
    const loudBargeIn = makeTonePcm16(500, 16_000, 20, 0.55); // RMS ≈ 0.39 > required ~0.276
    clockMs += 20;
    const b1 = gate.evaluateMicFrame(loudBargeIn, 16_000);
    expect(b1.isBargeIn).toBe(false); // 20 ms < 60 ms confirmation
    clockMs += 20;
    const b2 = gate.evaluateMicFrame(loudBargeIn, 16_000);
    expect(b2.isBargeIn).toBe(false); // 40 ms < 60 ms
    clockMs += 20;
    const b3 = gate.evaluateMicFrame(loudBargeIn, 16_000);
    expect(b3.isBargeIn).toBe(true);
    expect(b3.allowed).toBe(true);
    expect(b3.suppressedAsEcho).toBe(false);
    expect(b3.marginOverReferenceDb).toBeGreaterThanOrEqual(9);
    expect(gate.getStats().bargeInsDetected).toBe(1);
  });

  it('protects room reverb tail after playback finishes and supports direct PcmStreamPlayer polling', () => {
    let clockMs = 5000;
    let mockPlaying = true;
    const gate = new AcousticEchoGate({
      bargeInMarginDb: 9,
      reverbTailMs: 160,
      player: {
        getPlaybackState: () => ({
          isPlaying: mockPlaying,
          bufferedMs: mockPlaying ? 120 : 0,
        }),
      },
      now: () => clockMs,
    });

    // While bound player reports isPlaying=true, mic echo is gated
    const softEcho = makeTonePcm16(350, 16_000, 20, 0.04);
    expect(gate.evaluateMicFrame(softEcho, 16_000).suppressedAsEcho).toBe(true);

    // Player stops at t=5120 -> enters 160ms reverb tail until t=5280
    mockPlaying = false;
    clockMs = 5150;
    const tailDecision = gate.evaluateMicFrame(softEcho, 16_000);
    expect(tailDecision.playbackActive).toBe(true);
    expect(tailDecision.inReverbTail).toBe(true);
    expect(tailDecision.suppressedAsEcho).toBe(true);

    // After reverb tail expires (t=5350) -> full mic sensitivity restored
    clockMs = 5350;
    const afterTail = gate.evaluateMicFrame(softEcho, 16_000);
    expect(afterTail.playbackActive).toBe(false);
    expect(afterTail.inReverbTail).toBe(false);
    expect(afterTail.allowed).toBe(true);

    // Hard barge-in stop clears reverb tail immediately
    gate.notifyPlaybackChunk(makeTonePcm16(440, 24_000, 200, 0.4), 24_000, clockMs);
    expect(gate.isPlaybackActive(clockMs)).toBe(true);
    gate.notifyPlaybackStopped(clockMs, true);
    expect(gate.isPlaybackActive(clockMs)).toBe(false);
  });
});

describe('WakePhraseDetector (Fuzzy/Phonetic Matching, 10s Grace Window & Prefix Stripping)', () => {
  it('matches built-in "hey skydive" / "hey libredive" and fuzzy/phonetic variants while stripping prefix cleanly', () => {
    let clockMs = 10_000;
    const detector = new WakePhraseDetector({
      activeWindowMs: 10_000,
      now: () => clockMs,
    });

    expect(detector.getPhrases()).toEqual([...DEFAULT_WAKE_PHRASES]);

    // Exact match + preserve original capitalization & path
    const r1 = detector.match('Hey Skydive, open /Users/Alice/Clip_4K.mp4!');
    expect(r1.matched).toBe(true);
    expect(r1.shouldDispatch).toBe(true);
    expect(r1.wakePhraseDetected).toBe(true);
    expect(r1.matchedPhrase).toBe('hey skydive');
    expect(r1.command).toBe('open /Users/Alice/Clip_4K.mp4!');
    expect(r1.similarity).toBe(1);

    detector.closeActiveWindow();

    // Fuzzy phonetic split-word variant: "hay sky dive"
    const r2 = detector.match('hay sky dive — boost Vibrance to +40');
    expect(r2.matched).toBe(true);
    expect(r2.wakePhraseDetected).toBe(true);
    expect(r2.matchedPhrase).toBe('hey skydive');
    expect(r2.command).toBe('boost Vibrance to +40');

    detector.closeActiveWindow();

    // Fuzzy split-word variant: "hey libre dive"
    const r3 = detector.match('hey libre dive: check my inbox');
    expect(r3.matched).toBe(true);
    expect(r3.matchedPhrase).toBe('hey libredive');
    expect(r3.command).toBe('check my inbox');

    detector.closeActiveWindow();

    // Phonetic drift variant: "hey lee bra dive"
    const r4 = detector.match('Hey lee bra dive summarize this PDF');
    expect(r4.matched).toBe(true);
    expect(r4.matchedPhrase).toBe('hey libredive');
    expect(r4.command).toBe('summarize this PDF');

    // Low-level helper sanity checks
    expect(phoneticKey('hay sky dive')).toBe(phoneticKey('hey skydive'));
    expect(damerauLevenshtein('skdyive', 'skydive')).toBe(1);
  });

  it('rejects unrelated phrases and rival wake words with zero false positives', () => {
    const detector = new WakePhraseDetector();
    const negatives = [
      'hey google turn on the lights',
      'hey siri what time is it',
      'the sky is blue today',
      'please dive into the documentation',
      'hello world open terminal',
    ];
    for (const phrase of negatives) {
      const res = detector.match(phrase);
      expect(res.matched).toBe(false);
      expect(res.shouldDispatch).toBe(false);
      expect(res.command).toBe('');
    }
  });

  it('maintains 10s active follow-up grace window, refreshes on command, strips repeated wake prefixes, and expires cleanly', () => {
    let clockMs = 50_000;
    const detector = new WakePhraseDetector({
      activeWindowMs: 10_000,
      now: () => clockMs,
    });

    // 1. Bare wake phrase opens 10s grace window without dispatching an empty command
    const wake = detector.commitFinal('Hey Skydive');
    expect(wake.matched).toBe(true);
    expect(wake.shouldDispatch).toBe(false);
    expect(wake.command).toBe('');
    expect(wake.inActiveWindow).toBe(true);
    expect(wake.activeWindowRemainingMs).toBe(10_000);

    // 2. Follow-up 4 seconds later requires NO wake phrase and refreshes the 10s window
    clockMs += 4_000;
    const followUp = detector.commitFinal('make the highlights warmer');
    expect(followUp.matched).toBe(true);
    expect(followUp.shouldDispatch).toBe(true);
    expect(followUp.matchSource).toBe('active-window');
    expect(followUp.command).toBe('make the highlights warmer');
    expect(followUp.activeWindowRemainingMs).toBe(10_000);

    // 3. Repeating wake phrase while active window is open STILL strips prefix!
    clockMs += 3_000;
    const repeated = detector.commitFinal('Hey LibreDive, undo that last change');
    expect(repeated.wakePhraseDetected).toBe(true);
    expect(repeated.matchSource).toBe('wake-phrase');
    expect(repeated.command).toBe('undo that last change');

    // 4. After 10,001 ms of silence, window closes and background speech is ignored
    clockMs += 10_001;
    expect(detector.isActiveWindowOpen()).toBe(false);
    const expired = detector.commitFinal('just talking to my roommate');
    expect(expired.matched).toBe(false);
    expect(expired.shouldDispatch).toBe(false);
  });

  it('supports custom user wake phrases and streaming partial hypotheses', () => {
    let clockMs = 1000;
    const detector = new WakePhraseDetector({
      phrases: ['hey skydive', 'ok autopilot'],
      now: () => clockMs,
    });

    // Streaming partials do not prematurely lock in the active window until commitFinal
    expect(detector.feedPartial('ok').matched).toBe(false);
    const partialHit = detector.feedPartial('ok auto pilot open Figma');
    expect(partialHit.wakePhraseDetected).toBe(true);
    expect(partialHit.matchedPhrase).toBe('ok autopilot');
    expect(partialHit.command).toBe('open Figma');
    expect(detector.isActiveWindowOpen()).toBe(false);

    // Commit finalizes and opens grace window
    const finalHit = detector.commitFinal('ok auto pilot open Figma');
    expect(finalHit.shouldDispatch).toBe(true);
    expect(finalHit.command).toBe('open Figma');
    expect(detector.isActiveWindowOpen()).toBe(true);

    // Dynamic phrase add / remove
    expect(detector.addPhrase('yo navigator')).toBe(true);
    expect(detector.removePhrase('ok autopilot')).toBe(true);
    detector.closeActiveWindow();

    expect(detector.match('ok autopilot open Figma').matched).toBe(false);
    const customHit = detector.match('Yo Navigator, scroll down');
    expect(customHit.matched).toBe(true);
    expect(customHit.command).toBe('scroll down');
  });
});
