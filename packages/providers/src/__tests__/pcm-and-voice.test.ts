import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DemoMockAdapter,
  GroqWhisperSTT,
  KokoroTTS,
  Lfm3OmniTTS,
  LocalWhisperSTT,
  ModularVoiceCascadeAdapter,
  MoonshineSTT,
  Pcm16RingBuffer,
  PocketTTS,
  chunkPcm16,
  computePcm16Rms,
  computeVoiceLevels,
  decodeWavToPcm16,
  encodeWavFromPcm16,
  ensureLfm3InputPcm16,
  ensureRealtime24kPcm16,
  resamplePcm16,
  splitTextIntoSentences,
} from '../index.js';

function makeSineWave(freqHz: number, sampleRateHz: number, durationSec: number, amp = 16000): Int16Array {
  const len = Math.round(sampleRateHz * durationSec);
  const pcm = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRateHz) * amp);
  }
  return pcm;
}

function estimateZeroCrossingFreq(pcm: Int16Array, sampleRateHz: number): number {
  let crossings = 0;
  for (let i = 1; i < pcm.length; i++) {
    if ((pcm[i - 1] ?? 0) <= 0 && (pcm[i] ?? 0) > 0) crossings++;
  }
  return crossings / (pcm.length / sampleRateHz);
}

describe('PCM16 Resampler, WAV Codec & Modular Voice Adapters', () => {
  let server: http.Server;
  let baseUrl = '';
  let lastSttAuth = '';
  let lastTtsPath = '';

  beforeAll(async () => {
    const testWav24k = encodeWavFromPcm16(makeSineWave(440, 24_000, 0.05), 24_000, 1);

    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      if (url.endsWith('/audio/transcriptions')) {
        lastSttAuth = String(req.headers.authorization ?? '');
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const bodyStr = Buffer.concat(chunks).toString('latin1');
          const hasWav = bodyStr.includes('RIFF') && bodyStr.includes('WAVE');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              text: hasWav ? 'Export the timeline in 4K' : 'missing wav',
            }),
          );
        });
        return;
      }

      if (url === '/tts' || url.endsWith('/audio/speech')) {
        lastTtsPath = url;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'audio/wav' });
          res.end(Buffer.from(testWav24k));
        });
        return;
      }

      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('accurately resamples 24kHz <-> 16kHz and 48kHz -> 16kHz preserving pitch and duration', () => {
    const sine24k = makeSineWave(440, 24_000, 0.25);
    const down16k = ensureLfm3InputPcm16(sine24k, 24_000);
    expect(down16k.length).toBe(4_000);
    const estDownFreq = estimateZeroCrossingFreq(down16k, 16_000);
    expect(Math.abs(estDownFreq - 440)).toBeLessThan(15);

    const up24k = ensureRealtime24kPcm16(down16k, 16_000);
    expect(up24k.length).toBe(6_000);
    const estUpFreq = estimateZeroCrossingFreq(up24k, 24_000);
    expect(Math.abs(estUpFreq - 440)).toBeLessThan(15);

    const sine48k = makeSineWave(880, 48_000, 0.1);
    const downFrom48 = resamplePcm16(sine48k, 48_000, 16_000);
    expect(downFrom48.length).toBe(1_600);
    expect(Math.abs(estimateZeroCrossingFreq(downFrom48, 16_000) - 880)).toBeLessThan(25);
  });

  it('supports chunking, RMS/4-bar voice levels, WAV round-trip, and ring buffer', () => {
    const wave = makeSineWave(440, 16_000, 0.1);
    expect(chunkPcm16(wave, 320)).toHaveLength(5);
    expect(computePcm16Rms(wave)).toBeGreaterThan(0.2);

    const levels = computeVoiceLevels(wave);
    expect(levels).toHaveLength(4);
    for (const lvl of levels) {
      expect(lvl).toBeGreaterThan(0);
      expect(lvl).toBeLessThanOrEqual(1);
    }

    const wav = encodeWavFromPcm16(wave, 16_000, 1);
    const decoded = decodeWavToPcm16(wav);
    expect(decoded.sampleRateHz).toBe(16_000);
    expect(decoded.pcm.length).toBe(wave.length);
    expect(decoded.pcm[100]).toBe(wave[100]);

    const ring = new Pcm16RingBuffer(4);
    ring.push(new Int16Array([1, 2, 3]));
    ring.push(new Int16Array([4, 5, 6]));
    expect(Array.from(ring.drain())).toEqual([3, 4, 5, 6]);
    expect(ring.length).toBe(0);
  });

  it('transcribes via GroqWhisperSTT, LocalWhisperSTT, and MoonshineSTT', async () => {
    const audio24k = makeSineWave(300, 24_000, 0.05);

    const groqStt = new GroqWhisperSTT({ baseUrl: `${baseUrl}/v1`, apiKey: 'gsk_test_123' });
    const groqRes = await groqStt.transcribe(audio24k, 24_000, 'en');
    expect(groqRes.text).toBe('Export the timeline in 4K');
    expect(lastSttAuth).toBe('Bearer gsk_test_123');

    const localStt = new LocalWhisperSTT({ baseUrl: `${baseUrl}/v1` });
    const localRes = await localStt.transcribe(audio24k, 24_000);
    expect(localRes.text).toBe('Export the timeline in 4K');

    const moonshine = new MoonshineSTT({
      runner: {
        transcribePcm16: async (pcm) => `heard ${pcm.length} samples`,
      },
    });
    const mRes = await moonshine.transcribe(audio24k, 24_000);
    expect(mRes.text).toBe('heard 800 samples');

    // Streaming Moonshine transcription
    async function* audioGen() {
      yield makeSineWave(300, 16_000, 0.25);
      yield makeSineWave(300, 16_000, 0.25);
    }
    const partials: Array<{ partial: string; isFinal: boolean }> = [];
    for await (const p of moonshine.streamTranscribe(audioGen(), 16_000)) {
      partials.push(p);
    }
    expect(partials.some((p) => p.isFinal)).toBe(true);
  });

  it('synthesizes 24kHz PCM via Lfm3OmniTTS, KokoroTTS (including TextSplitterStream.close), and PocketTTS', async () => {
    async function* makeText() {
      yield 'Opening Photoshop now. ';
      yield 'Exporting PNG!';
    }

    const sentences: string[] = [];
    for await (const s of splitTextIntoSentences(makeText())) {
      sentences.push(s);
    }
    expect(sentences).toEqual(['Opening Photoshop now.', 'Exporting PNG!']);

    const lfmTts = new Lfm3OmniTTS({ baseUrl });
    const lfmFrames: Int16Array[] = [];
    for await (const frame of lfmTts.synthesizeStream(makeText())) {
      lfmFrames.push(frame);
    }
    expect(lfmFrames.length).toBeGreaterThan(0);
    expect(lastTtsPath).toBe('/tts');

    // Verify Kokoro-js explicitly instantiates and .close()s TextSplitterStream!
    const closeSpy = vi.fn();
    const pushSpy = vi.fn();
    const kokoroBrowser = new KokoroTTS({
      kokoroJs: {
        createTextSplitterStream: () => ({ push: pushSpy, close: closeSpy }),
        async *stream() {
          yield { audio: { audio: new Float32Array(240).fill(0.25), sampling_rate: 24_000 } };
        },
      },
    });
    const kokoroFrames: Int16Array[] = [];
    for await (const frame of kokoroBrowser.synthesizeStream(makeText())) {
      kokoroFrames.push(frame);
    }
    expect(pushSpy).toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(kokoroFrames[0]?.length).toBe(240);

    const pocket = new PocketTTS({ baseUrl });
    const pocketFrames: Int16Array[] = [];
    for await (const frame of pocket.synthesizeStream(makeText())) {
      pocketFrames.push(frame);
    }
    expect(pocketFrames.length).toBe(2);
  });

  it('runs ModularVoiceCascadeAdapter end-to-end with VAD trigger and TTS audio output', async () => {
    const cascade = new ModularVoiceCascadeAdapter({
      stt: new MoonshineSTT({
        runner: { transcribePcm16: async () => 'Brighten the photo in Photoshop' },
      }),
      modelAdapter: new DemoMockAdapter(),
      tts: new KokoroTTS({ baseUrl: `${baseUrl}/v1` }),
      vadEnergyThreshold: 0.05,
      silenceFramesToCommit: 2,
    });

    await cascade.connect({
      model: 'libredive-demo-omni',
      systemPrompt: 'You are LibreDive.',
    });

    const speechFrame = makeSineWave(440, 16_000, 0.02, 12000);
    const silenceFrame = new Int16Array(320);

    cascade.sendAudioPcm(speechFrame, 16_000);
    cascade.sendAudioPcm(silenceFrame, 16_000);
    cascade.sendAudioPcm(silenceFrame, 16_000);

    const receivedTypes: string[] = [];
    for await (const ev of cascade.events()) {
      receivedTypes.push(ev.type);
      if (ev.type === 'turn_complete') break;
    }

    expect(receivedTypes).toContain('session_ready');
    expect(receivedTypes).toContain('speech_started');
    expect(receivedTypes).toContain('speech_stopped');
    expect(receivedTypes).toContain('input_transcript_delta');
    expect(receivedTypes).toContain('output_transcript_delta');
    expect(receivedTypes).toContain('output_audio_pcm');
    expect(receivedTypes).toContain('turn_complete');
    await cascade.close();
  });
});
