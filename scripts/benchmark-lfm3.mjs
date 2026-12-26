#!/usr/bin/env node
/**
 * LibreDive — Live End-to-End LFM3-Omni-2B Benchmark & Wire-Protocol Audit (Round 2)
 *
 * Run with:
 *   npx tsx scripts/benchmark-lfm3.mjs
 *
 * Prerequisites:
 *   ./scripts/setup-lfm3.sh   (starts real llama-server on http://127.0.0.1:9931)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LlamaCppAdapter,
  Lfm3OmniRealtimeAdapter,
  ProviderDiscoveryService,
  UNIVERSAL_DESKTOP_TOOLS,
  computePcm16Rms,
  decodeWavToPcm16,
  formatAccessibilityElementsForPrompt,
} from '@libredive/providers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const QA_DIR = path.join(REPO_ROOT, 'qa', 'lfm3');
const BASE_HTTP = process.env.LLAMA_HTTP_URL ?? 'http://127.0.0.1:9931';
const BASE_V1 = `${BASE_HTTP}/v1`;
const BASE_WS = `${BASE_HTTP.replace(/^http/, 'ws')}/v1/realtime`;
const MODEL_ID = process.env.LFM3_MODEL_ID ?? 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M';

fs.mkdirSync(QA_DIR, { recursive: true });

function nowMs() {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

function round(n, digits = 2) {
  return Number(n.toFixed(digits));
}

const SAMPLE_AX_ELEMENTS = [
  {
    id: 1,
    role: 'button',
    name: 'Cancel',
    bounds: { x: 480, y: 388, width: 90, height: 36 },
    enabled: true,
    focused: false,
    isSensitive: false,
  },
  {
    id: 2,
    role: 'button',
    name: 'Save',
    bounds: { x: 586, y: 388, width: 106, height: 36 },
    enabled: true,
    focused: false,
    isSensitive: false,
  },
];

async function ensureServerHealthy() {
  const res = await fetch(`${BASE_HTTP}/health`);
  if (!res.ok) {
    throw new Error(`llama-server not healthy at ${BASE_HTTP}/health (HTTP ${res.status})`);
  }
  const health = await res.json();
  const props = await (await fetch(`${BASE_HTTP}/props`)).json();
  const models = await (await fetch(`${BASE_V1}/models`)).json();
  return {
    health,
    propsSummary: {
      build_info: props.build_info,
      model_alias: props.model_alias,
      model_ftype: props.model_ftype,
      n_ctx: props.default_generation_settings?.n_ctx,
      total_slots: props.total_slots,
      modalities: props.modalities,
      voices: props.voices,
      chat_format: props.default_generation_settings?.params?.chat_format,
      chat_template_caps: props.chat_template_caps,
      reasoning_format: props.default_generation_settings?.params?.reasoning_format,
      temperature: props.default_generation_settings?.params?.temperature,
    },
    rawModels: models,
  };
}

// ============================================================================
// TEST 1: Auto-Discovery via ProviderDiscoveryService.discoverAll()
// ============================================================================
async function runTest1Discovery() {
  console.log('\n[Test 1] Running ProviderDiscoveryService.discoverAll({ timeoutMs: 350 })...');
  const discovery = new ProviderDiscoveryService();
  const report = await discovery.discoverAll({
    timeoutMs: 350,
    includeWebGpu: false,
    includeOpenRouterCatalog: false,
  });

  const llamaHealth = report.health.find((h) => h.providerId === 'llama-cpp-local');
  const llamaModels = report.models.filter((m) => m.providerId === 'llama-cpp-local');
  const lfm3 = llamaModels.find((m) => /lfm3[-_]?omni/i.test(m.id));

  const passed =
    Boolean(llamaHealth?.ok) &&
    (llamaHealth?.latencyMs ?? 9999) < 350 &&
    Boolean(lfm3) &&
    Boolean(lfm3?.capabilities.supportsVision) &&
    Boolean(lfm3?.capabilities.supportsAudioIn) &&
    Boolean(lfm3?.capabilities.supportsAudioOut) &&
    Boolean(lfm3?.capabilities.supportsRealtimeWS);

  console.log(
    `  -> status=${passed ? 'PASS' : 'FAIL'} | totalDuration=${report.durationMs}ms | llamaLatency=${llamaHealth?.latencyMs}ms | models=${llamaModels.map((m) => m.id).join(', ')}`,
  );

  return {
    passed,
    totalDurationMs: report.durationMs,
    llamaHealth,
    discoveredModels: llamaModels,
  };
}

// ============================================================================
// TEST 2: Live Vision + Action Planning + Streaming Usage + Spacing + TTS
// ============================================================================
async function runTest2VisionAndHttp() {
  console.log('\n[Test 2] Running live Vision + AX Tool Calling + OCR Spacing + SSE Usage + TTS via LlamaCppAdapter...');
  const adapter = new LlamaCppAdapter({
    id: 'llama-cpp-local',
    baseUrl: BASE_V1,
    wsUrl: BASE_WS,
    timeoutMs: 90_000,
  });

  const screenshotPath = path.join(QA_DIR, 'test-desktop.png');
  const pngBytes = fs.readFileSync(screenshotPath);
  const pngBase64 = pngBytes.toString('base64');
  const axPromptBlock = formatAccessibilityElementsForPrompt(SAMPLE_AX_ELEMENTS);

  // --- 2A: Vision + formatted AX Tree + Tool Calling (verifies Bonus AX fix & P1-6 usage) ---
  const t2aStart = nowMs();
  let t2aFirstChunkMs = null;
  let t2aText = '';
  const t2aToolCalls = [];
  const t2aActions = [];
  let t2aUsage = null;
  const t2aErrors = [];

  for await (const chunk of adapter.streamTurn({
    model: MODEL_ID,
    temperature: 0,
    maxTokens: 160,
    screenContext: {
      width: 800,
      height: 500,
      screenshotWidth: 800,
      screenshotHeight: 500,
    },
    tools: UNIVERSAL_DESKTOP_TOOLS.filter((t) =>
      ['desktop_click', 'desktop_type', 'desktop_key'].includes(t.name),
    ),
    messages: [
      {
        role: 'system',
        content: [
          {
            type: 'text',
            text: 'You are LibreDive, a desktop automation agent. Inspect the screenshot and visible UI elements, then call desktop_click with the matching element_id.',
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'image',
            mimeType: 'image/png',
            base64: pngBase64,
            width: 800,
            height: 500,
          },
          {
            type: 'text',
            text: `${axPromptBlock}\n\nUser request: Click the Save button.`,
          },
        ],
      },
    ],
  })) {
    if (
      t2aFirstChunkMs === null &&
      (chunk.type === 'text_delta' || chunk.type === 'tool_call')
    ) {
      t2aFirstChunkMs = nowMs() - t2aStart;
    }
    if (chunk.type === 'text_delta') t2aText += chunk.text;
    else if (chunk.type === 'tool_call') t2aToolCalls.push(chunk.toolCall);
    else if (chunk.type === 'computer_action') t2aActions.push(chunk.action);
    else if (chunk.type === 'usage') t2aUsage = chunk.usage;
    else if (chunk.type === 'error') t2aErrors.push(chunk.error);
  }
  const t2aTotalMs = nowMs() - t2aStart;
  const t2aExactElementId = t2aActions.some((a) => a.kind === 'click' && a.elementId === 2);

  console.log(
    `  [2A Vision+AX+ToolCall] TTFT=${t2aFirstChunkMs}ms | total=${t2aTotalMs}ms | usage=${JSON.stringify(t2aUsage)} | exactElementId2=${t2aExactElementId}`,
  );
  console.log(`    axPrompt=${JSON.stringify(axPromptBlock)}`);
  console.log(`    toolCalls=${JSON.stringify(t2aToolCalls)}`);
  console.log(`    computerActions=${JSON.stringify(t2aActions)}`);

  // --- 2B: Vision OCR Streaming (verifies P0-1 word spaces preserved + P1-6 usage) ---
  const t2bStart = nowMs();
  let t2bFirstChunkMs = null;
  let t2bText = '';
  let t2bUsage = null;
  const t2bErrors = [];

  for await (const chunk of adapter.streamTurn({
    model: MODEL_ID,
    temperature: 0,
    maxTokens: 120,
    screenContext: {
      width: 800,
      height: 500,
      screenshotWidth: 800,
      screenshotHeight: 500,
    },
    messages: [
      {
        role: 'system',
        content: [
          {
            type: 'text',
            text: 'Describe the active window title and primary button in one concise sentence.',
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'image',
            mimeType: 'image/png',
            base64: pngBase64,
            width: 800,
            height: 500,
          },
          {
            type: 'text',
            text: 'What window is open and what is the blue button labeled?',
          },
        ],
      },
    ],
  })) {
    if (t2bFirstChunkMs === null && chunk.type === 'text_delta' && chunk.text.length > 0) {
      t2bFirstChunkMs = nowMs() - t2bStart;
    }
    if (chunk.type === 'text_delta') t2bText += chunk.text;
    else if (chunk.type === 'usage') t2bUsage = chunk.usage;
    else if (chunk.type === 'error') t2bErrors.push(chunk.error);
  }
  const t2bTotalMs = nowMs() - t2bStart;
  const t2bOutTok = t2bUsage?.outputTokens ?? 0;
  const t2bGenMs = Math.max(1, t2bTotalMs - (t2bFirstChunkMs ?? t2bTotalMs));
  const t2bTokPerSec = t2bOutTok > 1 ? round((t2bOutTok - 1) / (t2bGenMs / 1000), 2) : null;
  const t2bSpacesClean = /\b[A-Za-z]{2,}\s+[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(t2bText);

  console.log(
    `  [2B Vision+OCR+Spaces+Usage] TTFT=${t2bFirstChunkMs}ms | total=${t2bTotalMs}ms | usage=${JSON.stringify(t2bUsage)} | estTok/s=${t2bTokPerSec} | spacesClean=${t2bSpacesClean}`,
  );
  console.log(`    text=${JSON.stringify(t2bText)}`);

  // --- 2C: Direct llama.cpp timings (cold vs warm cache_prompt reuse) ---
  const benchPromptMessages = [
    {
      role: 'system',
      content:
        'You are LibreDive desktop assistant. Respond concisely in plain English with zero markdown.',
    },
    {
      role: 'user',
      content: `${axPromptBlock}\nConfirm which button saves quarterly-report.md in one short sentence.`,
    },
  ];
  const coldRes = await (
    await fetch(`${BASE_V1}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL_ID,
        temperature: 0,
        max_tokens: 48,
        cache_prompt: true,
        messages: benchPromptMessages,
      }),
    })
  ).json();

  const warmRes = await (
    await fetch(`${BASE_V1}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL_ID,
        temperature: 0,
        max_tokens: 48,
        cache_prompt: true,
        messages: [
          ...benchPromptMessages,
          { role: 'assistant', content: coldRes.choices?.[0]?.message?.content ?? 'Click Save.' },
          { role: 'user', content: 'And which button cancels it? Reply in under 10 words.' },
        ],
      }),
    })
  ).json();

  console.log(
    `  [2C Text CPU Timings] cold: prefill=${round(coldRes.timings?.prompt_per_second ?? 0)} tok/s, decode=${round(coldRes.timings?.predicted_per_second ?? 0)} tok/s (cached=${coldRes.timings?.cache_n})`,
  );
  console.log(
    `  [2C Text CPU Timings] warm: prefill=${round(warmRes.timings?.prompt_per_second ?? 0)} tok/s, decode=${round(warmRes.timings?.predicted_per_second ?? 0)} tok/s (cached=${warmRes.timings?.cache_n})`,
  );

  // --- 2D: Standalone TTS via LlamaCppAdapter.synthesizeSpeech() ---
  const t2dStart = nowMs();
  const ttsResult = await adapter.synthesizeSpeech('Saving your document now.', {
    voice: 'female',
  });
  const t2dMs = nowMs() - t2dStart;
  const ttsDurationSec = round(ttsResult.pcm.length / ttsResult.sampleRateHz, 2);
  const ttsRms = round(computePcm16Rms(ttsResult.pcm), 4);
  console.log(
    `  [2D Adapter TTS] latency=${t2dMs}ms | sampleRate=${ttsResult.sampleRateHz}Hz | samples=${ttsResult.pcm.length} (${ttsDurationSec}s) | rms=${ttsRms}`,
  );

  return {
    visionToolCall: {
      passed:
        t2aErrors.length === 0 &&
        t2aToolCalls.some((tc) => tc.name === 'desktop_click') &&
        t2aExactElementId &&
        Boolean(t2aUsage && t2aUsage.inputTokens > 0 && t2aUsage.outputTokens > 0),
      exactElementId2: t2aExactElementId,
      ttftMs: t2aFirstChunkMs,
      totalMs: t2aTotalMs,
      usage: t2aUsage,
      text: t2aText,
      toolCalls: t2aToolCalls,
      computerActions: t2aActions,
      errors: t2aErrors,
    },
    visionOcrSpacingAndUsage: {
      passed:
        t2bErrors.length === 0 &&
        t2bSpacesClean &&
        /quarterly-report|save/i.test(t2bText) &&
        Boolean(t2bUsage && t2bUsage.inputTokens > 0 && t2bUsage.outputTokens > 0),
      spacesClean: t2bSpacesClean,
      ttftMs: t2bFirstChunkMs,
      totalMs: t2bTotalMs,
      estDecodeTokPerSec: t2bTokPerSec,
      usage: t2bUsage,
      text: t2bText,
      errors: t2bErrors,
    },
    textCpuTimings: {
      cold: {
        text: coldRes.choices?.[0]?.message?.content ?? '',
        timings: coldRes.timings,
        usage: coldRes.usage,
      },
      warm: {
        text: warmRes.choices?.[0]?.message?.content ?? '',
        timings: warmRes.timings,
        usage: warmRes.usage,
      },
    },
    standaloneTts: {
      passed: ttsResult.sampleRateHz === 24000 && ttsResult.pcm.length > 12000 && ttsRms > 0.01,
      latencyMs: t2dMs,
      sampleRateHz: ttsResult.sampleRateHz,
      samples: ttsResult.pcm.length,
      durationSec: ttsDurationSec,
      rms: ttsRms,
    },
  };
}

// ============================================================================
// TEST 3: Live /v1/realtime Omni Audio-In + Speech-Out + All 5 Realtime Fixes
// ============================================================================
async function runTest3RealtimeAdapter() {
  console.log('\n[Test 3] Running live /v1/realtime Omni Audio-In -> Speech-Out + P0-1/P0-2/P0-3/P1-4/P1-5 verification...');

  const wavBytes = new Uint8Array(fs.readFileSync(path.join(QA_DIR, 'test_utterance_16k.wav')));
  const { pcm: pcm16k, sampleRateHz } = decodeWavToPcm16(wavBytes, 16000);
  const pngBytes = new Uint8Array(fs.readFileSync(path.join(QA_DIR, 'test-desktop.png')));
  const axPromptBlock = formatAccessibilityElementsForPrompt(SAMPLE_AX_ELEMENTS);

  const realtime = new Lfm3OmniRealtimeAdapter({
    id: 'llama-cpp-local',
    wsUrl: BASE_WS,
    timeoutMs: 30_000,
  });

  const tConnectStart = nowMs();
  await realtime.connect({
    model: MODEL_ID,
    systemPrompt:
      'You are LibreDive voice assistant. Respond briefly and clearly in interleaved text and speech.',
    voice: 'female',
    tools: [
      {
        name: 'desktop_click',
        description: 'Click a UI element by element_id',
        parameters: {
          type: 'object',
          properties: {
            element_id: { type: 'integer' },
            target_description: { type: 'string' },
          },
          required: ['element_id'],
        },
      },
    ],
  });
  const connectMs = nowMs() - tConnectStart;

  let sessionReadyCount = 0;
  let commitTimeMs = 0;
  let ttftMs = null;
  let ttfaMs = null;
  let turnDoneMs = null;
  let transcriptOut = '';
  const audioChunks = [];
  const toolCalls = [];
  const errors = [];
  let turnCompleteCount = 0;
  let phase = 'turn1';
  let cancelObservedTurnComplete = false;
  let cancelObservedInterrupted = 0;

  let resolveTurn1;
  const turn1DonePromise = new Promise((r) => { resolveTurn1 = r; });
  let resolveTurn2;
  const turn2DonePromise = new Promise((r) => { resolveTurn2 = r; });

  const consumer = (async () => {
    for await (const ev of realtime.events()) {
      const now = nowMs();
      if (ev.type === 'session_ready') {
        sessionReadyCount++;
      } else if (ev.type === 'error') {
        errors.push(ev.error);
      } else if (phase === 'turn1') {
        if (ev.type === 'output_transcript_delta') {
          if (ttftMs === null && commitTimeMs > 0) ttftMs = now - commitTimeMs;
          transcriptOut += ev.text;
        } else if (ev.type === 'output_audio_pcm') {
          if (ttfaMs === null && commitTimeMs > 0) ttfaMs = now - commitTimeMs;
          audioChunks.push(ev.pcm);
        } else if (ev.type === 'tool_call') {
          toolCalls.push(ev.toolCall);
        } else if (ev.type === 'turn_complete') {
          turnCompleteCount++;
          if (turnDoneMs === null && commitTimeMs > 0) {
            turnDoneMs = now - commitTimeMs;
          }
          resolveTurn1();
        }
      } else if (phase === 'turn2_cancel') {
        if (ev.type === 'interrupted') {
          cancelObservedInterrupted++;
        } else if (ev.type === 'turn_complete') {
          cancelObservedTurnComplete = true;
          resolveTurn2();
        }
      }
    }
  })();

  await new Promise((r) => setTimeout(r, 250));

  // Verify P0-2 fix LIVE: sendVideoFrame() caches frame locally & sends ZERO unsupported input_image!
  realtime.sendVideoFrame(pngBytes, 800, 500);
  const cachedFrame = realtime.getLatestVideoFrame();
  const cachedFrameOk = Boolean(
    cachedFrame && cachedFrame.jpegBytes.byteLength === pngBytes.byteLength && cachedFrame.width === 800,
  );
  // Also inject supported AX context summary via sendScreenContextSummary()
  realtime.sendScreenContextSummary(axPromptBlock);
  await new Promise((r) => setTimeout(r, 150));

  // Stream 16 kHz PCM16 in 0.5s slices (8,000 samples each)
  for (let off = 0; off < pcm16k.length; off += 8000) {
    realtime.sendAudioPcm(pcm16k.subarray(off, Math.min(off + 8000, pcm16k.length)), sampleRateHz);
  }
  commitTimeMs = nowMs();
  realtime.commitAudio();

  await Promise.race([
    turn1DonePromise,
    new Promise((r) => setTimeout(r, 35_000)),
  ]);

  // Turn 2: Verify P0-3 fix LIVE: barge-in cancel emits ZERO spurious turn_complete!
  phase = 'turn2_cancel';
  realtime.sendText('Count slowly from one to twenty.');
  await new Promise((r) => setTimeout(r, 2200));
  realtime.interruptResponse();
  await Promise.race([turn2DonePromise, new Promise((r) => setTimeout(r, 3000))]);

  await realtime.close();
  await consumer.catch(() => {});

  const totalSamples = audioChunks.reduce((acc, c) => acc + c.length, 0);
  const mergedAudio = new Int16Array(totalSamples);
  let pos = 0;
  for (const c of audioChunks) {
    mergedAudio.set(c, pos);
    pos += c.length;
  }
  const outputAudioSec = round(totalSamples / 24000, 2);
  const outputAudioRms = totalSamples > 0 ? round(computePcm16Rms(mergedAudio), 4) : 0;
  const transcriptSpacesClean = /\b[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(transcriptOut);

  // Verify P1-5 fix LIVE: connecting with unsupported cloud voice 'alloy' clamps/omits cleanly with ZERO errors!
  const alloyVoiceCheck = await verifyCloudVoiceClamping('alloy');

  console.log(
    `  [3A Realtime Audio-In->Speech-Out] connect=${connectMs}ms | TTFT=${ttftMs}ms | TTFA=${ttfaMs}ms | total=${turnDoneMs}ms | sessionReadyCount=${sessionReadyCount} (expected 1)`,
  );
  console.log(`    transcript=${JSON.stringify(transcriptOut)} | spacesClean=${transcriptSpacesClean}`);
  console.log(
    `    audioChunks=${audioChunks.length} | samples=${totalSamples} (${outputAudioSec}s @ 24kHz) | rms=${outputAudioRms}`,
  );
  console.log(
    `  [3B P0-2 sendVideoFrame] cachedFrameOk=${cachedFrameOk} | wsErrors=${errors.length}`,
  );
  console.log(
    `  [3C P0-3 Barge-In Cancel] interruptedEvents=${cancelObservedInterrupted} | spuriousTurnCompleteOnCancelled=${cancelObservedTurnComplete} (expected false)`,
  );
  console.log(
    `  [3D P1-5 Voice Clamping ('alloy')] passed=${alloyVoiceCheck.passed} | sessionReady=${alloyVoiceCheck.sessionReadyCount} | errors=${JSON.stringify(alloyVoiceCheck.errors)}`,
  );

  return {
    passed:
      errors.length === 0 &&
      sessionReadyCount === 1 &&
      transcriptSpacesClean &&
      cachedFrameOk &&
      !cancelObservedTurnComplete &&
      cancelObservedInterrupted === 1 &&
      alloyVoiceCheck.passed &&
      totalSamples > 12000 &&
      outputAudioRms > 0.01 &&
      turnCompleteCount >= 1,
    connectMs,
    sessionReadyCount,
    ttftMs,
    ttfaMs,
    turnDoneMs,
    transcriptOut,
    transcriptSpacesClean,
    audioChunkCount: audioChunks.length,
    audioSamples24k: totalSamples,
    outputAudioSec,
    outputAudioRms,
    toolCalls,
    errors,
    cachedFrameOk,
    bargeInAudit: {
      interruptedEvents: cancelObservedInterrupted,
      spuriousTurnCompleteOnCancelled: cancelObservedTurnComplete,
    },
    alloyVoiceCheck,
  };
}

async function verifyCloudVoiceClamping(cloudVoice) {
  const rt = new Lfm3OmniRealtimeAdapter({
    id: 'llama-cpp-local',
    wsUrl: BASE_WS,
    timeoutMs: 10_000,
  });
  await rt.connect({
    model: MODEL_ID,
    systemPrompt: 'Say hi.',
    voice: cloudVoice,
  });
  let sessionReadyCount = 0;
  const errors = [];
  const loop = (async () => {
    for await (const ev of rt.events()) {
      if (ev.type === 'session_ready') sessionReadyCount++;
      else if (ev.type === 'error') errors.push(ev.error);
    }
  })();
  await new Promise((r) => setTimeout(r, 500));
  await rt.close();
  await loop.catch(() => {});
  return {
    passed: sessionReadyCount === 1 && errors.length === 0,
    sessionReadyCount,
    errors,
  };
}

// ============================================================================
// TEST 4: Combined HTTP Image + Audio WAV + Formatted AX Tree + Tools
// ============================================================================
async function runTest4CombinedMultimodalHttp() {
  console.log('\n[Test 4] Running HTTP Multimodal (PNG + 16kHz WAV + formatted AX + Tools)...');
  const pngB64 = fs.readFileSync(path.join(QA_DIR, 'test-desktop.png')).toString('base64');
  const wavB64 = fs.readFileSync(path.join(QA_DIR, 'test_utterance_16k.wav')).toString('base64');
  const axPromptBlock = formatAccessibilityElementsForPrompt(SAMPLE_AX_ELEMENTS);

  const t4Start = nowMs();
  const comboHttpRes = await fetch(`${BASE_V1}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL_ID,
      temperature: 0,
      max_tokens: 96,
      cache_prompt: true,
      messages: [
        {
          role: 'system',
          content:
            'You are LibreDive desktop agent. Listen to the user audio, look at the screenshot, and call desktop_click with the matching element_id.',
        },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/png;base64,${pngB64}` } },
            { type: 'input_audio', input_audio: { data: wavB64, format: 'wav' } },
            { type: 'text', text: axPromptBlock },
          ],
        },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'desktop_click',
            description: 'Click a numbered UI element.',
            parameters: {
              type: 'object',
              properties: {
                element_id: { type: 'integer' },
                target_description: { type: 'string' },
              },
              required: ['element_id'],
            },
          },
        },
      ],
      tool_choice: 'auto',
    }),
  });
  const comboHttpJson = await comboHttpRes.json();
  const t4Ms = nowMs() - t4Start;
  const tc = comboHttpJson.choices?.[0]?.message?.tool_calls?.[0];
  let parsedArgs = {};
  try { parsedArgs = JSON.parse(tc?.function?.arguments ?? '{}'); } catch {}
  const exactElementId2 = parsedArgs.element_id === 2;

  console.log(
    `  [4A HTTP Image+Audio+AX+Tools] status=${comboHttpRes.status} | latency=${t4Ms}ms | finish_reason=${comboHttpJson.choices?.[0]?.finish_reason} | exactElementId2=${exactElementId2} | args=${JSON.stringify(parsedArgs)}`,
  );

  return {
    passed: comboHttpRes.status === 200 && tc?.function?.name === 'desktop_click' && exactElementId2,
    httpStatus: comboHttpRes.status,
    latencyMs: t4Ms,
    finishReason: comboHttpJson.choices?.[0]?.finish_reason ?? null,
    exactElementId2,
    toolCalls: comboHttpJson.choices?.[0]?.message?.tool_calls ?? [],
    timings: comboHttpJson.timings ?? null,
    usage: comboHttpJson.usage ?? null,
  };
}

// ============================================================================
// MAIN
// ============================================================================
async function main() {
  console.log(`=== LibreDive LFM3-Omni-2B Live Benchmark Round 2 (${BASE_HTTP}) ===`);
  const serverInfo = await ensureServerHealthy();
  console.log(
    `Server: llama.cpp ${serverInfo.propsSummary.build_info} | model=${serverInfo.propsSummary.model_alias} | modalities=${JSON.stringify(serverInfo.propsSummary.modalities)} | voices=${JSON.stringify(serverInfo.propsSummary.voices)}`,
  );

  const test1 = await runTest1Discovery();
  const test2 = await runTest2VisionAndHttp();
  const test3 = await runTest3RealtimeAdapter();
  const test4 = await runTest4CombinedMultimodalHttp();

  const fixScorecard = {
    'P0-1_streaming_spaces_preserved': test2.visionOcrSpacingAndUsage.spacesClean && test3.transcriptSpacesClean,
    'P0-2_sendVideoFrame_no_ws_error': test3.cachedFrameOk && test3.errors.length === 0,
    'P0-3_barge_in_no_spurious_turn_complete':
      test3.bargeInAudit.interruptedEvents === 1 && !test3.bargeInAudit.spuriousTurnCompleteOnCancelled,
    'P1-4_single_session_ready': test3.sessionReadyCount === 1,
    'P1-5_cloud_voice_clamping': test3.alloyVoiceCheck.passed,
    'P1-6_sse_usage_populated':
      Boolean(test2.visionToolCall.usage?.outputTokens) && Boolean(test2.visionOcrSpacingAndUsage.usage?.outputTokens),
    'BONUS-1_ax_exact_element_id_2': test2.visionToolCall.exactElementId2 && test4.exactElementId2,
    'BONUS-2_discoverAll_alias_under_350ms': test1.passed,
  };

  const allPassed =
    test1.passed &&
    test2.visionToolCall.passed &&
    test2.visionOcrSpacingAndUsage.passed &&
    test2.standaloneTts.passed &&
    test3.passed &&
    test4.passed &&
    Object.values(fixScorecard).every(Boolean);

  console.log('\n=== ROUND 2 FIX VERIFICATION SCORECARD ===');
  for (const [k, v] of Object.entries(fixScorecard)) {
    console.log(`  ${v ? 'PASS' : 'FAIL'}  ${k}`);
  }
  console.log(`OVERALL: ${allPassed ? 'ALL PASS (8/8)' : 'SOME FAILED'}`);

  const summary = {
    round: 2,
    timestamp: new Date().toISOString(),
    endpoint: BASE_HTTP,
    modelId: MODEL_ID,
    allPassed,
    fixScorecard,
    serverInfo,
    test1Discovery: test1,
    test2VisionAndHttp: test2,
    test3RealtimeAdapter: test3,
    test4CombinedMultimodalHttp: test4,
  };

  const outPath = path.join(QA_DIR, 'benchmark-results.json');
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(`\nSaved complete Round 2 live benchmark results to ${outPath}`);
  if (!allPassed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
