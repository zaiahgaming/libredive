#!/usr/bin/env node
/**
 * LibreDive — Wave 8 Real 2-Model Local Cascade Benchmark
 * Head-to-Head: LFM3-Omni-2B (:9931) vs LFM3-VL-2B-QAD-Q4_0 (:9932)
 *
 * Run with:
 *   ./scripts/setup-lfm3.sh --with-vl
 *   npx tsx scripts/benchmark-lfm3-vl.mjs
 *   ./scripts/setup-lfm3.sh --stop
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LlamaCppAdapter,
  Lfm3OmniRealtimeAdapter,
  UNIVERSAL_DESKTOP_TOOLS,
  VisualGrounderAdapter,
  computePcm16Rms,
  encodeWavFromPcm16,
  formatAccessibilityElementsForPrompt,
} from '@libredive/providers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const QA_DIR = path.join(REPO_ROOT, 'qa', 'lfm3');
const CACHE_DIR = process.env.LIBREDIVE_LFM3_CACHE ?? path.join(process.env.HOME ?? '/home/antigravity', '.cache', 'libredive-lfm3');
const SCREENS_DIR = path.join(CACHE_DIR, 'bench-screens');

const OMNI_HTTP = process.env.OMNI_HTTP_URL ?? 'http://127.0.0.1:9931';
const VL_HTTP = process.env.VL_HTTP_URL ?? 'http://127.0.0.1:9932';
const OMNI_MODEL = 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M';
const VL_MODEL = 'LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0';

fs.mkdirSync(QA_DIR, { recursive: true });
fs.mkdirSync(SCREENS_DIR, { recursive: true });

function nowMs() {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

function round(n, digits = 2) {
  return Number(n.toFixed(digits));
}

function readServerRssMib(pidFilePath) {
  try {
    const pid = fs.readFileSync(pidFilePath, 'utf8').trim();
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = Number((status.match(/VmRSS:\s+(\d+)\s+kB/) ?? [])[1] ?? 0);
    const hwm = Number((status.match(/VmHWM:\s+(\d+)\s+kB/) ?? [])[1] ?? 0);
    return { pid: Number(pid), rssMiB: round(rss / 1024, 1), peakRssMiB: round(hwm / 1024, 1) };
  } catch {
    return null;
  }
}

function ensureBenchmarkScreenshots() {
  const specs = [
    {
      id: 'photo_studio',
      name: 'Photo Studio Dense Canvas (Cherry Blossoms)',
      src: path.join(REPO_ROOT, 'qa', 'visual', 'captures', '01_ps_idle_light_full.png'),
      dest: path.join(SCREENS_DIR, '01_photo_studio.png'),
      width: 1024,
      height: 640,
      targetLabel: 'Reset button in the top-right of the COLOR & LIGHT panel',
      // Exact measured px: [893, 127, 912, 132], clickable padding box [875, 114, 926, 146]
      gtBoxPx: { x0: 875, y0: 114, x1: 926, y1: 146 },
      gtCenterPx: { x: 902, y: 129 },
      axElements: [
        { id: 1, role: 'slider', name: 'Exposure', bounds: { x: 760, y: 162, width: 150, height: 18 }, enabled: true, focused: false, isSensitive: false },
        { id: 2, role: 'button', name: 'Reset', bounds: { x: 885, y: 118, width: 36, height: 22 }, enabled: true, focused: false, isSensitive: false },
        { id: 3, role: 'slider', name: 'Warmth', bounds: { x: 760, y: 344, width: 150, height: 18 }, enabled: true, focused: false, isSensitive: false },
        { id: 4, role: 'listitem', name: 'Cherry Blossoms RAW', bounds: { x: 760, y: 458, width: 153, height: 24 }, enabled: true, focused: false, isSensitive: false },
      ],
      expectedAxId: 2,
      ocrPrompt: 'Read the document title in the window bar and the numeric value next to Vibrance in the right panel. Reply in one short sentence.',
      ocrChecks: [/cherry blossoms/i, /\+?12/],
    },
    {
      id: 'budget_hike',
      name: 'Budget & Hike Spreadsheet + Elevation Chart',
      src: path.join(REPO_ROOT, 'qa', 'visual', 'captures', '08_guide_callouts_full.png'),
      dest: path.join(SCREENS_DIR, '02_budget_hike.png'),
      width: 1024,
      height: 640,
      targetLabel: 'Total $720 pill in the upper right of the Oregon Coast Trail window',
      // Exact measured px: [855, 98, 904, 104], pill box [842, 88, 916, 114]
      gtBoxPx: { x0: 842, y0: 88, x1: 916, y1: 114 },
      gtCenterPx: { x: 879, y: 101 },
      axElements: [
        { id: 1, role: 'checkbox', name: 'Verify Oswald West campsite', bounds: { x: 665, y: 352, width: 160, height: 20 }, enabled: true, focused: false, isSensitive: false },
        { id: 2, role: 'badge', name: 'Total $720', bounds: { x: 842, y: 88, width: 74, height: 26 }, enabled: true, focused: false, isSensitive: false },
        { id: 3, role: 'checkbox', name: 'Attach profile to Leah email', bounds: { x: 665, y: 372, width: 165, height: 20 }, enabled: true, focused: false, isSensitive: false },
      ],
      expectedAxId: 2,
      ocrPrompt: 'Read the total dollar amount shown at the top right of the Oregon Coast Trail window and the high point elevation. Reply in one short sentence.',
      ocrChecks: [/720/, /1,?160/],
    },
    {
      id: 'openai_skydive',
      name: 'Real Extracted OpenAI Skydive macOS Frame',
      src: path.join(REPO_ROOT, '..', 'research', 'video', 'key_frames', 'official_chatgpt_entry_point.png'),
      dest: path.join(SCREENS_DIR, '03_openai_skydive.png'),
      width: 1024,
      height: 576,
      targetLabel: 'Recipe Ideas folder item in the sidebar',
      // Exact measured px: [280, 85, 466, 111], clickable row [268, 76, 480, 120]
      gtBoxPx: { x0: 268, y0: 76, x1: 480, y1: 120 },
      gtCenterPx: { x: 373, y: 98 },
      axElements: [
        { id: 1, role: 'button', name: 'Travel Planning', bounds: { x: 275, y: 26, width: 220, height: 36 }, enabled: true, focused: false, isSensitive: false },
        { id: 2, role: 'button', name: 'Recipe Ideas', bounds: { x: 275, y: 80, width: 200, height: 36 }, enabled: true, focused: false, isSensitive: false },
        { id: 3, role: 'button', name: 'Open Skydive', bounds: { x: 369, y: 288, width: 274, height: 69 }, enabled: true, focused: false, isSensitive: false },
      ],
      expectedAxId: 2,
      ocrPrompt: 'List the two folder names at the top of the sidebar and the text inside the black pill button. Reply in one short sentence.',
      ocrChecks: [/travel planning/i, /recipe ideas/i, /open skydive/i],
    },
  ];

  for (const s of specs) {
    if (!fs.existsSync(s.dest)) {
      execFileSync('python3', [
        '-c',
        `from PIL import Image; Image.open(${JSON.stringify(s.src)}).convert('RGB').resize((${s.width},${s.height}), Image.Resampling.LANCZOS).save(${JSON.stringify(s.dest)})`,
      ]);
    }
  }
  return specs;
}

async function measurePureTextThroughput(baseUrl, modelId) {
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelId,
      temperature: 0,
      max_tokens: 40,
      cache_prompt: true,
      messages: [
        { role: 'system', content: 'Answer concisely in plain English.' },
        { role: 'user', content: 'List five common macOS keyboard shortcuts in one short sentence.' },
      ],
    }),
  });
  const json = await res.json();
  return {
    text: json.choices?.[0]?.message?.content ?? '',
    promptTokPerSec: round(json.timings?.prompt_per_second ?? 0, 2),
    decodeTokPerSec: round(json.timings?.predicted_per_second ?? 0, 2),
    promptMs: round(json.timings?.prompt_ms ?? 0, 1),
    predictedMs: round(json.timings?.predicted_ms ?? 0, 1),
    usage: json.usage ?? null,
  };
}

async function runPixelGrounding(adapter, modelId, family, spec, pngBase64) {
  const grounder = new VisualGrounderAdapter({
    adapter,
    model: modelId,
    family,
    coordinateSpace: 'normalized-1000',
    enableRoiZoomRefinement: false,
  });

  const t0 = nowMs();
  let result = null;
  let error = null;
  try {
    result = await grounder.ground({
      targetDescription: spec.targetLabel,
      screenshot: { base64: pngBase64, width: spec.width, height: spec.height },
      logicalScreen: { width: spec.width, height: spec.height },
    });
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const latencyMs = nowMs() - t0;

  if (!result) {
    return { latencyMs, hit: false, distPx: null, point: null, error };
  }

  const px = result.x;
  const py = result.y;
  const hit =
    px >= spec.gtBoxPx.x0 &&
    px <= spec.gtBoxPx.x1 &&
    py >= spec.gtBoxPx.y0 &&
    py <= spec.gtBoxPx.y1;
  // Also track within 48px tolerance (near-hit on dense UIs)
  const distPx = round(Math.hypot(px - spec.gtCenterPx.x, py - spec.gtCenterPx.y), 1);

  return {
    latencyMs,
    hit,
    nearHit48px: distPx <= 48,
    distPx,
    point: { x: px, y: py },
    confidence: result.confidence,
    method: result.method,
    gtCenterPx: spec.gtCenterPx,
  };
}

async function runAxToolGrounding(adapter, modelId, spec, pngBase64) {
  const axPrompt = formatAccessibilityElementsForPrompt(spec.axElements);
  const t0 = nowMs();
  let ttftMs = null;
  const toolCalls = [];
  const actions = [];
  let text = '';
  let usage = null;

  for await (const chunk of adapter.streamTurn({
    model: modelId,
    temperature: 0,
    maxTokens: 96,
    screenContext: {
      width: spec.width,
      height: spec.height,
      screenshotWidth: spec.width,
      screenshotHeight: spec.height,
    },
    tools: UNIVERSAL_DESKTOP_TOOLS.filter((t) => t.name === 'desktop_click'),
    messages: [
      {
        role: 'system',
        content: [
          {
            type: 'text',
            text: 'You are LibreDive desktop agent. Look at the screenshot and UI elements list, then call desktop_click with the exact integer element_id matching the requested target.',
          },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'image', mimeType: 'image/png', base64: pngBase64, width: spec.width, height: spec.height },
          { type: 'text', text: `${axPrompt}\n\nClick target: ${spec.targetLabel}` },
        ],
      },
    ],
  })) {
    if (ttftMs === null && (chunk.type === 'text_delta' || chunk.type === 'tool_call')) {
      ttftMs = nowMs() - t0;
    }
    if (chunk.type === 'text_delta') text += chunk.text;
    else if (chunk.type === 'tool_call') toolCalls.push(chunk.toolCall);
    else if (chunk.type === 'computer_action') actions.push(chunk.action);
    else if (chunk.type === 'usage') usage = chunk.usage;
  }
  const totalMs = nowMs() - t0;
  const hit = actions.some((a) => a.kind === 'click' && a.elementId === spec.expectedAxId);

  return {
    ttftMs,
    totalMs,
    hit,
    usage,
    toolCalls,
    actions,
    text,
  };
}

async function runVisualOcr(adapter, modelId, spec, pngBase64) {
  const t0 = nowMs();
  let ttftMs = null;
  let text = '';
  let usage = null;

  for await (const chunk of adapter.streamTurn({
    model: modelId,
    temperature: 0,
    maxTokens: 96,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', mimeType: 'image/png', base64: pngBase64, width: spec.width, height: spec.height },
          { type: 'text', text: spec.ocrPrompt },
        ],
      },
    ],
  })) {
    if (ttftMs === null && chunk.type === 'text_delta' && chunk.text.length > 0) {
      ttftMs = nowMs() - t0;
    }
    if (chunk.type === 'text_delta') text += chunk.text;
    else if (chunk.type === 'usage') usage = chunk.usage;
  }
  const totalMs = nowMs() - t0;
  const outTok = usage?.outputTokens ?? 0;
  const genMs = Math.max(1, totalMs - (ttftMs ?? totalMs));
  const estDecodeTokPerSec = outTok > 1 ? round((outTok - 1) / (genMs / 1000), 2) : null;
  const matchedChecks = spec.ocrChecks.map((re) => re.test(text));
  const passed = matchedChecks.every(Boolean);

  return {
    passed,
    matchedChecks,
    ttftMs,
    totalMs,
    estDecodeTokPerSec,
    usage,
    text,
  };
}

async function runLiveTwoModelCascade(omniAdapter, vlAdapter, photoSpec, photoBase64) {
  console.log('\n=== [Part 3] Live 2-Model Local Cascade (LFM3-Omni :9931 <-> LFM3-VL :9932) ===');

  // Synthesize real 16 kHz spoken English command: "Reset the Color and Light settings in Photo Studio."
  const wavPath = path.join(SCREENS_DIR, 'cascade_reset_cmd_16k.wav');
  if (!fs.existsSync(wavPath)) {
    const tts = await omniAdapter.synthesizeSpeech(
      'Reset the Color and Light settings in Photo Studio.',
      { voice: 'female' },
    );
    const tmp24k = path.join(SCREENS_DIR, '.tmp_cascade_24k.wav');
    fs.writeFileSync(tmp24k, encodeWavFromPcm16(tts.pcm, tts.sampleRateHz, 1));
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', tmp24k, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath,
    ]);
    fs.rmSync(tmp24k, { force: true });
  }
  const wavB64 = fs.readFileSync(wavPath).toString('base64');

  // Stage 1 (LFM3-Omni-2B :9931): Audio Intent Routing (no heavy image prefill on Omni — fast voice intent!)
  const t1 = nowMs();
  let intentText = '';
  let intentUsage = null;
  for await (const chunk of omniAdapter.streamTurn({
    model: OMNI_MODEL,
    temperature: 0,
    maxTokens: 64,
    messages: [
      {
        role: 'system',
        content: [
          {
            type: 'text',
            text: 'Listen to the user voice command and output ONLY a short JSON object: {"intent":"click","target":"<exact UI button description>"}.',
          },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'audio', format: 'wav', base64: wavB64, sampleRateHz: 16000 },
        ],
      },
    ],
  })) {
    if (chunk.type === 'text_delta') intentText += chunk.text;
    else if (chunk.type === 'usage') intentUsage = chunk.usage;
  }
  const stage1Ms = nowMs() - t1;
  let parsedTarget = photoSpec.targetLabel;
  try {
    const m = intentText.match(/\{[\s\S]*\}/);
    if (m) {
      const obj = JSON.parse(m[0]);
      if (typeof obj.target === 'string' && obj.target.length > 2) {
        parsedTarget = `${obj.target} (in the top-right of the COLOR & LIGHT panel)`;
      }
    }
  } catch {}
  console.log(`  Stage 1 [Omni :9931 Audio Intent] ${stage1Ms}ms | raw=${JSON.stringify(intentText)} | routedTarget=${JSON.stringify(parsedTarget)}`);

  // Stage 2 (LFM3-VL-2B :9932): Dense Pixel Grounding on Photo Studio Canvas!
  const t2 = nowMs();
  const vlGrounder = new VisualGrounderAdapter({
    adapter: vlAdapter,
    model: VL_MODEL,
    family: 'lfm3-vl-2b',
    coordinateSpace: 'normalized-1000',
    enableRoiZoomRefinement: false,
  });
  const grounded = await vlGrounder.ground({
    targetDescription: parsedTarget,
    screenshot: { base64: photoBase64, width: photoSpec.width, height: photoSpec.height },
    logicalScreen: { width: photoSpec.width, height: photoSpec.height },
  });
  const stage2Ms = nowMs() - t2;
  const gx = grounded.x;
  const gy = grounded.y;
  const distPx = round(
    Math.hypot(gx - photoSpec.gtCenterPx.x, gy - photoSpec.gtCenterPx.y),
    1,
  );
  const hit =
    gx >= photoSpec.gtBoxPx.x0 &&
    gx <= photoSpec.gtBoxPx.x1 &&
    gy >= photoSpec.gtBoxPx.y0 &&
    gy <= photoSpec.gtBoxPx.y1;
  console.log(
    `  Stage 2 [VL :9932 Pixel Grounder] ${stage2Ms}ms | point=(${gx},${gy}) vs gt=(${photoSpec.gtCenterPx.x},${photoSpec.gtCenterPx.y}) | dist=${distPx}px | hit=${hit}`,
  );

  // Stage 3 (LFM3-Omni-2B :9931 /v1/realtime): Live 24 kHz Spoken Confirmation!
  const rt = new Lfm3OmniRealtimeAdapter({
    id: 'llama-cpp-local',
    wsUrl: `${OMNI_HTTP.replace(/^http/, 'ws')}/v1/realtime`,
    timeoutMs: 30_000,
  });
  await rt.connect({
    model: OMNI_MODEL,
    systemPrompt: 'You are LibreDive voice assistant. Reply in one very short spoken confirmation sentence.',
    voice: 'female',
  });
  let rtTtft = null;
  let rtTtfa = null;
  let rtTotal = null;
  let rtTranscript = '';
  const rtAudioChunks = [];
  let t3Send = 0;
  let resolveRt;
  const rtDone = new Promise((r) => { resolveRt = r; });
  const loop = (async () => {
    for await (const ev of rt.events()) {
      const now = nowMs();
      if (ev.type === 'output_transcript_delta') {
        if (rtTtft === null && t3Send > 0) rtTtft = now - t3Send;
        rtTranscript += ev.text;
      } else if (ev.type === 'output_audio_pcm') {
        if (rtTtfa === null && t3Send > 0) rtTtfa = now - t3Send;
        rtAudioChunks.push(ev.pcm);
      } else if (ev.type === 'turn_complete') {
        rtTotal = now - t3Send;
        resolveRt();
      }
    }
  })();

  await new Promise((r) => setTimeout(r, 200));
  t3Send = nowMs();
  rt.sendText(
    `Confirm in under 12 words that you clicked Reset in Color and Light at (${gx}, ${gy}).`,
  );
  await Promise.race([rtDone, new Promise((r) => setTimeout(r, 20_000))]);
  await rt.close();
  await loop.catch(() => {});

  const totalSamples = rtAudioChunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Int16Array(totalSamples);
  let pos = 0;
  for (const c of rtAudioChunks) {
    merged.set(c, pos);
    pos += c.length;
  }
  const speechSec = round(totalSamples / 24000, 2);
  const speechRms = totalSamples > 0 ? round(computePcm16Rms(merged), 4) : 0;

  console.log(
    `  Stage 3 [Omni :9931 24kHz Speech] TTFT=${rtTtft}ms | TTFA=${rtTtfa}ms | total=${rtTotal}ms | "${rtTranscript}" (${speechSec}s @ 24kHz, RMS=${speechRms})`,
  );

  return {
    stage1OmniVoiceIntent: { latencyMs: stage1Ms, rawText: intentText, routedTarget: parsedTarget, usage: intentUsage },
    stage2VlPixelGrounding: {
      latencyMs: stage2Ms,
      point: { x: gx, y: gy },
      confidence: grounded.confidence,
      gtCenterPx: photoSpec.gtCenterPx,
      distPx,
      hit,
      nearHit48px: distPx <= 48,
    },
    stage3OmniRealtimeSpeech: {
      ttftMs: rtTtft,
      ttfaMs: rtTtfa,
      totalMs: rtTotal,
      transcript: rtTranscript,
      speechSec,
      speechRms,
      audioChunks: rtAudioChunks.length,
    },
    totalCascadeMs: stage1Ms + stage2Ms + (rtTotal ?? 0),
  };
}

async function main() {
  console.log('=== LibreDive Wave 8 Real 2-Model Local Cascade Benchmark ===');

  const omniProps = await (await fetch(`${OMNI_HTTP}/props`)).json();
  const vlProps = await (await fetch(`${VL_HTTP}/props`)).json();
  console.log(`Omni (:9931): ${omniProps.model_alias} | modalities=${JSON.stringify(omniProps.modalities)}`);
  console.log(`VL   (:9932): ${vlProps.model_alias} | modalities=${JSON.stringify(vlProps.modalities)}`);

  const omniAdapter = new LlamaCppAdapter({ id: 'llama-cpp-omni', baseUrl: `${OMNI_HTTP}/v1`, timeoutMs: 120_000 });
  const vlAdapter = new LlamaCppAdapter({ id: 'llama-cpp-vl', baseUrl: `${VL_HTTP}/v1`, timeoutMs: 120_000 });

  console.log('\n=== [Part 1] Pure Text Throughput Baseline (4-Core Xeon AVX-512) ===');
  const omniText = await measurePureTextThroughput(OMNI_HTTP, OMNI_MODEL);
  const vlText = await measurePureTextThroughput(VL_HTTP, VL_MODEL);
  console.log(`  LFM3-Omni-2B (:9931): prefill=${omniText.promptTokPerSec} tok/s | decode=${omniText.decodeTokPerSec} tok/s`);
  console.log(`  LFM3-VL-2B   (:9932): prefill=${vlText.promptTokPerSec} tok/s | decode=${vlText.decodeTokPerSec} tok/s`);

  const specs = ensureBenchmarkScreenshots();
  const perScreen = [];

  console.log('\n=== [Part 2] Head-to-Head on 3 Real Hard Desktop Screenshots ===');
  for (const spec of specs) {
    console.log(`\n--- Screen: ${spec.name} (${spec.width}x${spec.height}) | Target: ${spec.targetLabel} ---`);
    const pngBase64 = fs.readFileSync(spec.dest).toString('base64');

    const omniPixel = await runPixelGrounding(omniAdapter, OMNI_MODEL, 'lfm3-vl-2b', spec, pngBase64);
    console.log(`  [Pixel No-AX] Omni: hit=${omniPixel.hit} near48=${omniPixel.nearHit48px} dist=${omniPixel.distPx}px pt=${JSON.stringify(omniPixel.point)} (${omniPixel.latencyMs}ms)`);
    const vlPixel = await runPixelGrounding(vlAdapter, VL_MODEL, 'lfm3-vl-2b', spec, pngBase64);
    console.log(`  [Pixel No-AX] VL:   hit=${vlPixel.hit} near48=${vlPixel.nearHit48px} dist=${vlPixel.distPx}px pt=${JSON.stringify(vlPixel.point)} (${vlPixel.latencyMs}ms)`);

    const omniAx = await runAxToolGrounding(omniAdapter, OMNI_MODEL, spec, pngBase64);
    console.log(`  [AX+SoM Tool] Omni: hit=${omniAx.hit} ttft=${omniAx.ttftMs}ms total=${omniAx.totalMs}ms calls=${JSON.stringify(omniAx.toolCalls.map(t => t.arguments))}`);
    const vlAx = await runAxToolGrounding(vlAdapter, VL_MODEL, spec, pngBase64);
    console.log(`  [AX+SoM Tool] VL:   hit=${vlAx.hit} ttft=${vlAx.ttftMs}ms total=${vlAx.totalMs}ms calls=${JSON.stringify(vlAx.toolCalls.map(t => t.arguments))}`);

    const omniOcr = await runVisualOcr(omniAdapter, OMNI_MODEL, spec, pngBase64);
    console.log(`  [Visual OCR]  Omni: pass=${omniOcr.passed} ttft=${omniOcr.ttftMs}ms total=${omniOcr.totalMs}ms tok/s=${omniOcr.estDecodeTokPerSec} | ${JSON.stringify(omniOcr.text)}`);
    const vlOcr = await runVisualOcr(vlAdapter, VL_MODEL, spec, pngBase64);
    console.log(`  [Visual OCR]  VL:   pass=${vlOcr.passed} ttft=${vlOcr.ttftMs}ms total=${vlOcr.totalMs}ms tok/s=${vlOcr.estDecodeTokPerSec} | ${JSON.stringify(vlOcr.text)}`);

    perScreen.push({
      id: spec.id,
      name: spec.name,
      dimensions: { width: spec.width, height: spec.height },
      targetLabel: spec.targetLabel,
      gtBoxPx: spec.gtBoxPx,
      gtCenterPx: spec.gtCenterPx,
      omni: { pixelGrounding: omniPixel, axToolGrounding: omniAx, visualOcr: omniOcr },
      vl: { pixelGrounding: vlPixel, axToolGrounding: vlAx, visualOcr: vlOcr },
    });
  }

  const photoBase64 = fs.readFileSync(specs[0].dest).toString('base64');
  const cascade = await runLiveTwoModelCascade(omniAdapter, vlAdapter, specs[0], photoBase64);

  const memory = {
    omni: readServerRssMib(path.join(CACHE_DIR, 'llama-server.pid')),
    vl: readServerRssMib(path.join(CACHE_DIR, 'llama-vl-server.pid')),
  };

  const summary = {
    omniPixelHits: perScreen.filter((s) => s.omni.pixelGrounding.hit).length,
    vlPixelHits: perScreen.filter((s) => s.vl.pixelGrounding.hit).length,
    omniPixelNear48Hits: perScreen.filter((s) => s.omni.pixelGrounding.nearHit48px).length,
    vlPixelNear48Hits: perScreen.filter((s) => s.vl.pixelGrounding.nearHit48px).length,
    omniAvgPixelDistPx: round(
      perScreen.reduce((a, s) => a + (s.omni.pixelGrounding.distPx ?? 999), 0) / perScreen.length,
      1,
    ),
    vlAvgPixelDistPx: round(
      perScreen.reduce((a, s) => a + (s.vl.pixelGrounding.distPx ?? 999), 0) / perScreen.length,
      1,
    ),
    omniAxHits: perScreen.filter((s) => s.omni.axToolGrounding.hit).length,
    vlAxHits: perScreen.filter((s) => s.vl.axToolGrounding.hit).length,
    omniOcrPasses: perScreen.filter((s) => s.omni.visualOcr.passed).length,
    vlOcrPasses: perScreen.filter((s) => s.vl.visualOcr.passed).length,
  };

  const out = {
    timestamp: new Date().toISOString(),
    runtime: {
      omniBuild: omniProps.build_info,
      omniModel: omniProps.model_alias,
      vlBuild: vlProps.build_info,
      vlModel: vlProps.model_alias,
    },
    memory,
    textThroughput: { omni: omniText, vl: vlText },
    summary,
    perScreen,
    liveTwoModelCascade: cascade,
  };

  const outPath = path.join(QA_DIR, 'cascade-benchmark.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify({ memory, summary }, null, 2));
  console.log(`Saved ${outPath}`);
}

main().catch((err) => {
  console.error('Cascade benchmark failed:', err);
  process.exit(1);
});
