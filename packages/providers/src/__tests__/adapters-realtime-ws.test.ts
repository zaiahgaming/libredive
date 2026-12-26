import { WebSocketServer } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RealtimeVoiceEvent } from '@libredive/shared';
import {
  GeminiLiveRealtimeAdapter,
  GrokRealtimeAdapter,
  Lfm3OmniRealtimeAdapter,
  OpenAIRealtimeAdapter,
  base64ToPcm16,
  pcm16ToBase64,
} from '../index.js';

function nextMatchingEvent(
  iter: AsyncIterator<RealtimeVoiceEvent>,
  predicate: (ev: RealtimeVoiceEvent) => boolean,
  maxSteps = 20,
): Promise<RealtimeVoiceEvent> {
  return (async () => {
    for (let i = 0; i < maxSteps; i++) {
      const { value, done } = await iter.next();
      if (done) throw new Error('Event stream closed before matching event');
      if (predicate(value)) return value;
    }
    throw new Error('Matching event not observed within maxSteps');
  })();
}

describe('Realtime WebSocket Adapters (llama.cpp LFM3-Omni, Gemini Live, OpenAI Live, Grok Voice 3.0)', () => {
  let wss: WebSocketServer;
  let wsPort = 0;

  let llamaSessionUpdate: Record<string, unknown> = {};
  let llamaReceivedAudioSamples = 0;
  let llamaCancelled = false;

  let geminiConnections = 0;
  let geminiReceivedMimeTypes: string[] = [];
  let geminiToolResponseReceived = false;

  let grokReceivedBinaryBytes = 0;
  let grokForceMessageText = '';

  let openaiSessionStart: Record<string, unknown> = {};

  beforeAll(async () => {
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const addr = wss.address();
    if (addr && typeof addr === 'object') {
      wsPort = addr.port;
    }

    wss.on('connection', (socket, req) => {
      const url = req.url ?? '/';

      // 1. Mock llama.cpp /v1/realtime (mirrors real llama.cpp b13368 server-realtime.cpp!)
      if (url.startsWith('/llama/v1/realtime')) {
        // Real llama-server emits session.created immediately on WS open
        socket.send(JSON.stringify({ type: 'session.created' }));

        socket.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
          if (msg.type === 'session.update') {
            llamaSessionUpdate = msg.session as Record<string, unknown>;
            const outputVoice = (
              (llamaSessionUpdate.audio as { output?: { voice?: string } } | undefined)?.output
                ?.voice
            );
            if (outputVoice && outputVoice !== 'female' && outputVoice !== 'male') {
              socket.send(
                JSON.stringify({
                  type: 'error',
                  error: { message: `unknown voice "${outputVoice}"` },
                }),
              );
              return;
            }
            socket.send(JSON.stringify({ type: 'session.updated' }));
          } else if (msg.type === 'conversation.item.create') {
            const item = msg.item as { content?: Array<{ type?: string }> } | undefined;
            if (item?.content?.some((c) => c.type === 'input_image')) {
              socket.send(
                JSON.stringify({
                  type: 'error',
                  error: { message: 'conversation.item.create: unsupported content type: input_image' },
                }),
              );
            }
          } else if (msg.type === 'input_audio_buffer.append') {
            const pcm = base64ToPcm16(String(msg.audio ?? ''));
            llamaReceivedAudioSamples += pcm.length;
            // Reply with multi-chunk BPE deltas with leading spaces + split <tool_call> XML + 24kHz audio
            const replyPcm24k = new Int16Array([1000, -1000, 2000, -2000]);
            socket.send(JSON.stringify({ type: 'response.created' }));
            socket.send(JSON.stringify({ type: 'response.output_text.delta', delta: 'Clicking' }));
            socket.send(JSON.stringify({ type: 'response.output_text.delta', delta: ' Export' }));
            socket.send(JSON.stringify({ type: 'response.output_text.delta', delta: ' now.<tool_' }));
            socket.send(
              JSON.stringify({
                type: 'response.output_text.delta',
                delta: 'call><function=click></function></tool_call>',
              }),
            );
            socket.send(
              JSON.stringify({
                type: 'response.output_audio.delta',
                delta: pcm16ToBase64(replyPcm24k),
              }),
            );
            socket.send(
              JSON.stringify({
                type: 'response.function_call_arguments.done',
                call_id: 'call_lfm_1',
                name: 'click_element',
                arguments: JSON.stringify({ ref_id: 9 }),
              }),
            );
            socket.send(
              JSON.stringify({ type: 'response.done', response: { status: 'completed' } }),
            );
          } else if (msg.type === 'response.cancel') {
            llamaCancelled = true;
            // Real llama-server b13368 sends response.done with status="cancelled" (NEVER response.cancelled!)
            socket.send(
              JSON.stringify({ type: 'response.done', response: { status: 'cancelled' } }),
            );
          }
        });
        return;
      }

      // 2. Mock Gemini Live BidiGenerateContent
      if (url.startsWith('/gemini/live')) {
        geminiConnections++;
        socket.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
          if ('setup' in msg) {
            socket.send(JSON.stringify({ setupComplete: {} }));
            return;
          }
          const rt = msg.realtimeInput as
            | {
                audio?: { mimeType?: string; data?: string };
                video?: { mimeType?: string; data?: string };
              }
            | undefined;
          if (rt?.audio) {
            geminiReceivedMimeTypes.push(String(rt.audio.mimeType ?? ''));
            const outPcm24k = new Int16Array([500, -500, 1200, -1200]);
            socket.send(
              JSON.stringify({
                serverContent: {
                  outputTranscription: { text: 'Saw your screen.' },
                  modelTurn: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: 'audio/pcm;rate=24000',
                          data: pcm16ToBase64(outPcm24k),
                        },
                      },
                    ],
                  },
                  turnComplete: true,
                },
              }),
            );
          }
          if (rt?.video) {
            geminiReceivedMimeTypes.push(String(rt.video.mimeType ?? ''));
          }
          if ('toolResponse' in msg) {
            geminiToolResponseReceived = true;
          }
        });
        return;
      }

      // 3. Mock OpenAI GPT-Live 1.2
      if (url.startsWith('/openai/live')) {
        socket.on('message', (data) => {
          const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
          if (msg.type === 'session.start') {
            openaiSessionStart = msg.session as Record<string, unknown>;
            socket.send(JSON.stringify({ type: 'session.started' }));
          } else if (msg.type === 'session.input_audio.append') {
            socket.send(
              JSON.stringify({
                type: 'session.output_audio.delta',
                delta: pcm16ToBase64(new Int16Array([300, -300])),
              }),
            );
            socket.send(JSON.stringify({ type: 'session.response.done' }));
          }
        });
        return;
      }

      // 4. Mock xAI Grok Voice 3.0 (binary PCM16 + force_message)
      if (url.startsWith('/grok/realtime')) {
        socket.on('message', (data, isBinary) => {
          if (isBinary) {
            const buf = data as Buffer;
            grokReceivedBinaryBytes += buf.byteLength;
            // Echo binary 24kHz PCM16 frame back
            const reply = new Int16Array([900, -900, 450, -450]);
            socket.send(Buffer.from(reply.buffer));
            return;
          }
          const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
          if (msg.type === 'session.update') {
            socket.send(JSON.stringify({ type: 'session.updated' }));
          } else if (msg.type === 'force_message') {
            grokForceMessageText = String(msg.text ?? '');
            socket.send(
              JSON.stringify({
                type: 'response.output_audio_transcript.delta',
                delta: grokForceMessageText,
              }),
            );
          }
        });
      }
    });
  });

  afterAll(async () => {
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  it('resamples 24kHz input to 16kHz PCM16 on llama.cpp /v1/realtime and satisfies all live b13368 wire invariants', async () => {
    const adapter = new Lfm3OmniRealtimeAdapter({
      wsUrl: `ws://127.0.0.1:${wsPort}/llama/v1/realtime`,
    });
    // Pass unsupported cloud voice "alloy" -> must be omitted (P1-5) so server never errors
    await adapter.connect({
      model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
      systemPrompt: 'Respond with interleaved text and audio.',
      voice: 'alloy',
    });

    try {
      const iter = adapter.events()[Symbol.asyncIterator]();
      const ready = await nextMatchingEvent(iter, (e) => e.type === 'session_ready');
      expect(ready.type).toBe('session_ready');

      // Verify 16kHz input spec, --reasoning off, and omitted invalid voice "alloy"
      const audioCfg = llamaSessionUpdate.audio as {
        input: { format: { rate: number } };
        output: { voice?: string };
      };
      expect(audioCfg.input.format.rate).toBe(16_000);
      expect(audioCfg.output.voice).toBeUndefined();
      expect(llamaSessionUpdate.reasoning).toBe('off');

      // P0-2: sendVideoFrame caches locally instead of sending unsupported input_image over /v1/realtime
      adapter.sendVideoFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 800, 500);
      expect(adapter.getLatestVideoFrame()?.width).toBe(800);

      // Send 2400 samples at 24 kHz (100 ms) -> MUST arrive at llama-server as 1600 samples (16 kHz)!
      llamaReceivedAudioSamples = 0;
      adapter.sendAudioPcm(new Int16Array(2_400), 24_000);

      // Collect events through turn_complete and verify BPE leading spaces preserved + split XML stripped!
      let transcript = '';
      let audioEv: RealtimeVoiceEvent | undefined;
      let toolEv: RealtimeVoiceEvent | undefined;
      let readyDuplicates = 0;
      let errors = 0;
      for (let i = 0; i < 20; i++) {
        const { value, done } = await iter.next();
        if (done) break;
        if (value.type === 'session_ready') readyDuplicates++;
        if (value.type === 'error') errors++;
        if (value.type === 'output_transcript_delta' && value.text) transcript += value.text;
        if (value.type === 'output_audio_pcm') audioEv = value;
        if (value.type === 'tool_call') toolEv = value;
        if (value.type === 'turn_complete') break;
      }

      expect(readyDuplicates).toBe(0); // P1-4: no duplicate session_ready
      expect(errors).toBe(0); // P0-2 & P1-5: zero wire errors
      expect(transcript).toBe('Clicking Export now.'); // P0-1: exact spaces preserved + split <tool_call> stripped!
      expect(audioEv?.sampleRateHz).toBe(24_000);
      expect(audioEv?.pcm?.length).toBe(4);
      expect(toolEv?.toolCall).toMatchObject({
        id: 'call_lfm_1',
        name: 'click_element',
        arguments: { ref_id: 9 },
      });
      expect(llamaReceivedAudioSamples).toBe(1_600);

      // P0-3: On barge-in cancel, server sends response.done { status: 'cancelled' } -> NO spurious turn_complete!
      llamaCancelled = false;
      adapter.interruptResponse();
      const interruptedEv = await nextMatchingEvent(iter, (e) => e.type === 'interrupted');
      expect(interruptedEv.type).toBe('interrupted');
      await new Promise((r) => setTimeout(r, 40));
      expect(llamaCancelled).toBe(true);

      // Verify closing cleanly does not yield a spurious turn_complete before EOF
      await adapter.close();
      const afterCancel: RealtimeVoiceEvent[] = [];
      for (;;) {
        const { value, done } = await iter.next();
        if (done) break;
        afterCancel.push(value);
      }
      expect(afterCancel.some((e) => e.type === 'turn_complete')).toBe(false);
    } finally {
      await adapter.close();
    }
  });

  it('handles Gemini Live WS 16kHz audio, 1 FPS video, tool responses, and 120s inactivity sleep + auto-reconnect', async () => {
    geminiConnections = 0;
    geminiReceivedMimeTypes = [];
    geminiToolResponseReceived = false;

    const adapter = new GeminiLiveRealtimeAdapter(
      { wsUrl: `ws://127.0.0.1:${wsPort}/gemini/live`, apiKey: 'test_gemini_key' },
      { inactivityTimeoutMs: 80, inactivityCheckIntervalMs: 30, videoFrameIntervalMs: 1_000 },
    );
    await adapter.connect({
      model: 'gemini-live-1',
      systemPrompt: 'You see the user screen.',
      enableVideoInput: true,
    });

    const iter = adapter.events()[Symbol.asyncIterator]();
    await nextMatchingEvent(iter, (e) => e.type === 'session_ready');
    expect(geminiConnections).toBe(1);

    // Send two JPEG frames immediately -> second should be throttled by 1 FPS budget
    adapter.sendVideoFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 1280, 720);
    adapter.sendVideoFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 1280, 720);

    adapter.sendAudioPcm(new Int16Array(480), 48_000);
    const outAudio = await nextMatchingEvent(iter, (e) => e.type === 'output_audio_pcm');
    expect(outAudio.sampleRateHz).toBe(24_000);
    expect(geminiReceivedMimeTypes).toContain('audio/pcm;rate=16000');
    expect(geminiReceivedMimeTypes.filter((m) => m === 'image/jpeg')).toHaveLength(1);

    adapter.sendToolResult('fn_1', 'desktop_click', { ok: true });
    // Wait for inactivity watchdog to cleanly disconnect before 120s cutoff
    await new Promise((r) => setTimeout(r, 140));
    expect(adapter.isIdleDisconnected).toBe(true);
    expect(geminiToolResponseReceived).toBe(true);

    // Sending new audio wakes up and auto-reconnects transparently!
    adapter.sendAudioPcm(new Int16Array(320), 16_000);
    const wokeAudio = await nextMatchingEvent(iter, (e) => e.type === 'output_audio_pcm');
    expect(wokeAudio.sampleRateHz).toBe(24_000);
    expect(geminiConnections).toBe(2);

    await adapter.close();
  });

  it('handles OpenAI GPT-Live 1.2 and Grok Voice 3.0 binary PCM16 + forceMessage', async () => {
    const openai = new OpenAIRealtimeAdapter({
      wsUrl: `ws://127.0.0.1:${wsPort}/openai/live`,
      apiKey: 'sk-test',
    });
    await openai.connect({ model: 'gpt-live-1.2', systemPrompt: 'Hi' });
    const oIter = openai.events()[Symbol.asyncIterator]();
    await nextMatchingEvent(oIter, (e) => e.type === 'session_ready');
    expect(openaiSessionStart.model).toBe('gpt-live-1.2');

    openai.sendAudioPcm(new Int16Array(320), 16_000);
    const oAudio = await nextMatchingEvent(oIter, (e) => e.type === 'output_audio_pcm');
    expect(oAudio.sampleRateHz).toBe(24_000);
    await openai.close();

    const grok = new GrokRealtimeAdapter(
      { wsUrl: `ws://127.0.0.1:${wsPort}/grok/realtime`, apiKey: 'xai-test' },
      { useBinaryAudio: true },
    );
    await grok.connect({ model: 'grok-voice-3.0', systemPrompt: 'Hi' });
    const gIter = grok.events()[Symbol.asyncIterator]();
    await nextMatchingEvent(gIter, (e) => e.type === 'session_ready');

    // Send 160 samples at 16kHz -> resampled to 240 samples (480 bytes) raw binary PCM16 at 24kHz!
    grokReceivedBinaryBytes = 0;
    grok.sendAudioPcm(new Int16Array(160), 16_000);
    const gAudio = await nextMatchingEvent(gIter, (e) => e.type === 'output_audio_pcm');
    expect(gAudio.sampleRateHz).toBe(24_000);
    expect(gAudio.pcm?.length).toBe(4);
    expect(grokReceivedBinaryBytes).toBe(480);

    grok.forceMessage('Please confirm sending this email.');
    const gText = await nextMatchingEvent(gIter, (e) => e.type === 'output_transcript_delta');
    expect(gText.text).toBe('Please confirm sending this email.');
    expect(grokForceMessageText).toBe('Please confirm sending this email.');
    await grok.close();
  });
});
