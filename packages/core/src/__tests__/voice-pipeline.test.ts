import { describe, expect, it, vi } from 'vitest';
import type { AccessibilityElement, CapturedFrame, ForegroundWindowInfo } from '@libredive/shared';
import {
  computeFourBandLevels,
  VoicePipeline,
} from '../voice-pipeline.js';

function createSilentPcm16(durationMs: number, sampleRateHz = 16_000): Int16Array {
  return new Int16Array(Math.round((sampleRateHz * durationMs) / 1000));
}

function createTonePcm16(
  durationMs: number,
  frequenciesHz: number[],
  amplitude = 0.45,
  sampleRateHz = 16_000,
): Int16Array {
  const len = Math.round((sampleRateHz * durationMs) / 1000);
  const out = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    let val = 0;
    for (const freq of frequenciesHz) {
      val += Math.sin((2 * Math.PI * freq * i) / sampleRateHz);
    }
    val = (val / frequenciesHz.length) * amplitude;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(val * 32767)));
  }
  return out;
}

describe('VoicePipeline (VAD, 4-Band Equalizer, Speculative Prefill & Barge-In)', () => {
  it('enforces zero-silent-burn VAD gating and triggers utterance completion after hangoverMs', async () => {
    const completed: string[] = [];
    const pipeline = new VoicePipeline({
      mode: 'vad',
      vadThreshold: 0.45,
      minSpeechMs: 60,
      hangoverMs: 120,
      stt: {
        id: 'mock-stt',
        transcribe: async () => ({ text: 'Click Export button', latencyMs: 10 }),
      },
      onSpeechEnd: (ev) => {
        completed.push(ev.transcript);
      },
    });
    pipeline.setConnected(true);

    // 1. Feed 5 silent 30ms chunks -> MUST NOT forward any frames (zero silent burn!)
    const silence = createSilentPcm16(30);
    for (let i = 0; i < 5; i++) {
      const res = await pipeline.processAudioChunk(silence, 16_000);
      expect(res.forwarded).toBe(false);
      expect(res.vadState).toBe('IDLE');
    }
    expect(pipeline.getStats().framesSuppressedSilent).toBe(5);
    expect(pipeline.getStats().framesForwardedToBrain).toBe(0);

    // 2. Feed speech-band voiced tone chunks (4 x 30ms = 120ms >= minSpeechMs 60ms)
    const speech = createTonePcm16(30, [220, 540, 1400], 0.5);
    let sawSpeaking = false;
    for (let i = 0; i < 4; i++) {
      const res = await pipeline.processAudioChunk(speech, 16_000);
      if (res.vadState === 'SPEAKING') sawSpeaking = true;
    }
    expect(sawSpeaking).toBe(true);
    expect(pipeline.getStats().framesForwardedToBrain).toBeGreaterThan(0);

    // 3. Feed trailing silence (5 x 30ms = 150ms >= hangoverMs 120ms) -> utterance ends
    for (let i = 0; i < 5; i++) {
      await pipeline.processAudioChunk(silence, 16_000);
    }

    expect(pipeline.getVadState()).toBe('IDLE');
    expect(completed).toEqual(['Click Export button']);
  });

  it('computes real-time 4-band equalizer levels [b0, b1, b2, b3] in [0..1]', () => {
    const silentLevels = computeFourBandLevels(createSilentPcm16(32), 16_000);
    expect(silentLevels).toHaveLength(4);
    for (const v of silentLevels) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(0.1);
    }

    const lowToneLevels = computeFourBandLevels(createTonePcm16(32, [180], 0.6), 16_000);
    const highToneLevels = computeFourBandLevels(createTonePcm16(32, [3200], 0.6), 16_000);

    for (const v of [...lowToneLevels, ...highToneLevels]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    // Low band dominates low tone; high band dominates high tone
    expect(lowToneLevels[0]).toBeGreaterThan(lowToneLevels[3]);
    expect(highToneLevels[3]).toBeGreaterThan(highToneLevels[0]);
  });

  it('supports push-to-talk, wake-word, and always-on modes', async () => {
    const speech = createTonePcm16(30, [240, 600, 1500], 0.5);
    const silence = createSilentPcm16(30);

    // Push-to-talk suppresses audio until pressed
    const pttEvents: string[] = [];
    const ptt = new VoicePipeline({
      mode: 'push-to-talk',
      stt: { id: 'stt', transcribe: async () => ({ text: 'Open settings', latencyMs: 5 }) },
      onSpeechEnd: (e) => pttEvents.push(e.transcript),
    });
    expect((await ptt.processAudioChunk(speech, 16_000)).forwarded).toBe(false);
    ptt.setPushToTalkPressed(true);
    expect((await ptt.processAudioChunk(speech, 16_000)).forwarded).toBe(true);
    ptt.setPushToTalkPressed(false);
    await new Promise((r) => setTimeout(r, 15));
    expect(pttEvents).toEqual(['Open settings']);

    // Wake-word mode filters out utterances without wake word and strips prefix when present
    const wakeEvents: string[] = [];
    let nextTranscript = 'just talking to a friend';
    const wake = new VoicePipeline({
      mode: 'wake-word',
      minSpeechMs: 30,
      hangoverMs: 60,
      stt: { id: 'stt', transcribe: async () => ({ text: nextTranscript, latencyMs: 5 }) },
      onSpeechEnd: (e) => wakeEvents.push(e.transcript),
    });
    await wake.processAudioChunk(speech, 16_000);
    await wake.processAudioChunk(silence, 16_000);
    await wake.processAudioChunk(silence, 16_000);
    expect(wakeEvents).toHaveLength(0);

    nextTranscript = 'Hey Dive, highlight the chart';
    await wake.processAudioChunk(speech, 16_000);
    await wake.processAudioChunk(silence, 16_000);
    await wake.processAudioChunk(silence, 16_000);
    expect(wakeEvents).toEqual(['highlight the chart']);

    // Always-on forwards even quiet frames
    const alwaysOn = new VoicePipeline({ mode: 'always-on' });
    expect((await alwaysOn.processAudioChunk(silence, 16_000)).forwarded).toBe(true);
  });

  it('performs speech-overlapped speculative prefill with AX tree, screenshot, and cachePrompt:true', async () => {
    const sampleElements: AccessibilityElement[] = [
      {
        id: 1,
        role: 'button',
        name: 'Export Video',
        bounds: { x: 900, y: 120, width: 120, height: 36 },
        enabled: true,
      },
      {
        id: 2,
        role: 'button',
        name: 'Cancel',
        bounds: { x: 760, y: 120, width: 90, height: 36 },
        enabled: true,
      },
    ];
    const sampleFrame: CapturedFrame = {
      id: 'f-prefill',
      timestampMs: Date.now(),
      base64: 'AAAA',
      mimeType: 'image/jpeg',
      width: 1280,
      height: 720,
      logicalWidth: 1440,
      logicalHeight: 900,
      dpiScale: 1,
      dHash: '0123456789abcdef',
      diffRatio: 0.1,
      dirtyRects: [],
      redactedZones: [],
    };
    const sampleWindow: ForegroundWindowInfo = {
      pid: 100,
      windowId: 'w1',
      title: 'Timeline',
      appName: 'VideoEditor',
      isSensitive: false,
    };

    const onPrefillReady = vi.fn();
    const pipeline = new VoicePipeline({
      mode: 'speculative-duplex',
      prefillProvider: async () => ({
        frame: sampleFrame,
        a11yElements: sampleElements,
        foregroundWindow: sampleWindow,
      }),
      onSpeculativePrefillReady: onPrefillReady,
    });

    const prefill = await pipeline.feedPartialTranscript('please click the export video button');
    expect(prefill).not.toBeNull();
    expect(prefill!.cachePrompt).toBe(true);
    expect(prefill!.frame?.id).toBe('f-prefill');
    expect(prefill!.a11yElements).toHaveLength(2);
    expect(prefill!.matchedElements[0]?.name).toBe('Export Video');
    expect(onPrefillReady).toHaveBeenCalled();
  });

  it('triggers instant barge-in cancellation on sustained speech, Escx2, or mouse move', async () => {
    const reasons: string[] = [];
    const pipeline = new VoicePipeline({
      mode: 'vad',
      vadThreshold: 0.45,
      minSpeechMs: 30,
      bargeInMs: 120,
      onBargeIn: (reason) => reasons.push(reason),
    });

    const turnController = new AbortController();
    pipeline.setAssistantBusy(true, turnController);

    // Sustained speech > 120ms while assistant is busy triggers immediate barge-in
    const speech = createTonePcm16(40, [220, 600, 1400], 0.55);
    let triggered = false;
    for (let i = 0; i < 4; i++) {
      const res = await pipeline.processAudioChunk(speech, 16_000);
      if (res.bargeInTriggered) triggered = true;
    }

    expect(triggered).toBe(true);
    expect(turnController.signal.aborted).toBe(true);
    expect(reasons).toContain('voice');

    // Also verify manual hardware barge-in (Escx2 and mouse-move)
    const secondController = new AbortController();
    pipeline.setAssistantBusy(true, secondController);
    pipeline.triggerBargeIn('double-esc');
    expect(secondController.signal.aborted).toBe(true);
    expect(reasons).toContain('double-esc');

    const thirdController = new AbortController();
    pipeline.setAssistantBusy(true, thirdController);
    pipeline.triggerBargeIn('mouse-move');
    expect(thirdController.signal.aborted).toBe(true);
    expect(reasons).toContain('mouse-move');
  });
});
