#!/usr/bin/env node
/**
 * LibreDive — Wave 13B Real 3-Turn Live Multi-Step Workflow + KV-Cache Warmup + Mid-Speech Barge-In Proof
 *
 * ZERO MOCKS for models or OS!
 * Boots:
 *   - Real Xvfb :102 (1280x800x24) + openbox + real Google Chrome kiosk desktop app
 *   - Real LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M (:9931) + LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0 (:9932)
 *   - Real LinuxDesktopDriver (x11grab capture + xdotool Bézier click)
 *   - Real @libredive/providers (LlamaCppAdapter, Lfm3OmniRealtimeAdapter, VisualGrounderAdapter, foldDistantScreenshots)
 *
 * Run with:
 *   npx tsx scripts/benchmark-multiturn-lfm3.mjs
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LinuxDesktopDriver } from '@libredive/driver';
import {
  LlamaCppAdapter,
  Lfm3OmniRealtimeAdapter,
  UNIVERSAL_DESKTOP_TOOLS,
  VisualGrounderAdapter,
  computePcm16Rms,
  encodeWavFromPcm16,
  foldDistantScreenshots,
} from '@libredive/providers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const QA_DIR = path.join(REPO_ROOT, 'qa', 'lfm3');
const CACHE_DIR =
  process.env.LIBREDIVE_LFM3_CACHE ??
  path.join(process.env.HOME ?? '/home/antigravity', '.cache', 'libredive-lfm3');
const AUDIO_CACHE_DIR = path.join(CACHE_DIR, 'multiturn-audio');

const DISPLAY = ':102';
const APP_PORT = 43199;
const OMNI_HTTP = 'http://127.0.0.1:9931';
const OMNI_V1 = `${OMNI_HTTP}/v1`;
const OMNI_WS = 'ws://127.0.0.1:9931/v1/realtime';
const VL_HTTP = 'http://127.0.0.1:9932';
const VL_V1 = `${VL_HTTP}/v1`;
const OMNI_MODEL = 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M';
const VL_MODEL = 'LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0';

fs.mkdirSync(QA_DIR, { recursive: true });
fs.mkdirSync(AUDIO_CACHE_DIR, { recursive: true });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function nowMs() {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

function round(n, digits = 2) {
  return Number(n.toFixed(digits));
}

async function waitFor(fn, timeoutMs, label, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`,
  );
}

function readServerRssMib(pidFile) {
  try {
    const pid = fs.readFileSync(pidFile, 'utf8').trim();
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = Number((status.match(/VmRSS:\s+(\d+)\s+kB/) ?? [])[1] ?? 0);
    const hwm = Number((status.match(/VmHWM:\s+(\d+)\s+kB/) ?? [])[1] ?? 0);
    return { pid: Number(pid), rssMiB: round(rss / 1024, 1), peakRssMiB: round(hwm / 1024, 1) };
  } catch {
    return null;
  }
}

function buildAppHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>quarterly-report.md — LibreDive Multi-Turn Live Desktop</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px; height: 800px; overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: linear-gradient(135deg, #0f172a 0%, #1e293b 60%, #0f172a 100%);
    color: #f8fafc; display: flex; flex-direction: column;
  }
  .topbar {
    height: 46px; background: rgba(15, 23, 42, 0.94);
    border-bottom: 1px solid rgba(148, 163, 184, 0.25);
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 28px; font-size: 15px; color: #cbd5e1;
  }
  .topbar .title { font-weight: 800; color: #ffffff; font-size: 16px; }
  .main {
    flex: 1; display: flex; align-items: center; justify-content: center; padding: 32px;
  }
  .window {
    width: 1020px; background: #ffffff; color: #0f172a;
    border-radius: 18px; box-shadow: 0 24px 64px rgba(0,0,0,0.5); overflow: hidden;
    display: flex; flex-direction: column;
  }
  .win-header {
    background: #e2e8f0; border-bottom: 1px solid #cbd5e1;
    padding: 18px 26px; display: flex; align-items: center; justify-content: space-between;
  }
  .dots { display: flex; gap: 9px; }
  .dots span { width: 14px; height: 14px; border-radius: 50%; display: inline-block; }
  .win-title { font-size: 24px; font-weight: 800; color: #0f172a; letter-spacing: 0.2px; }
  .banner {
    margin: 24px 28px 0 28px; padding: 20px 24px; border-radius: 12px;
    font-size: 22px; font-weight: 800;
    background: #fef3c7; color: #92400e; border: 3px solid #f59e0b;
    display: flex; align-items: center; justify-content: space-between;
  }
  .banner.saved {
    background: #dcfce7; color: #166534; border-color: #22c55e;
  }
  .content {
    margin: 22px 28px; padding: 24px; border-radius: 12px;
    background: #f8fafc; border: 1px solid #cbd5e1;
    font-size: 18px; line-height: 1.7; color: #334155;
  }
  .content h2 { font-size: 26px; color: #0f172a; margin-bottom: 12px; }
  .telemetry {
    margin: 0 28px 20px 28px; padding: 16px 22px; border-radius: 10px;
    background: #0f172a; color: #e2e8f0; font-family: monospace; font-size: 15px;
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px;
  }
  .telemetry .k { color: #94a3b8; font-size: 12px; display: block; }
  .telemetry .v { color: #38bdf8; font-size: 20px; font-weight: 800; }
  .telemetry .v.ok { color: #4ade80; }
  .footer {
    padding: 20px 28px 26px 28px; border-top: 1px solid #e2e8f0;
    display: flex; justify-content: flex-end; gap: 20px; background: #ffffff;
  }
  button {
    font-size: 20px; font-weight: 800; padding: 16px 36px;
    border-radius: 10px; cursor: pointer; border: 2px solid transparent;
  }
  #discard-btn { background: #e2e8f0; color: #334155; border-color: #94a3b8; }
  #save-report-btn {
    background: #216ee9; color: #ffffff; border-color: #1d4ed8;
    box-shadow: 0 10px 26px rgba(33,110,233,0.35);
  }
  #save-report-btn.saved { background: #16a34a; border-color: #15803d; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="title">LibreDive Wave 13B — Live 3-Turn Multi-Step Desktop Workflow</div>
    <div>Report Title: quarterly-report.md · 1280×800 Real X11</div>
  </div>
  <div class="main">
    <div class="window">
      <div class="win-header">
        <div class="dots">
          <span style="background:#ef4444"></span>
          <span style="background:#f59e0b"></span>
          <span style="background:#22c55e"></span>
        </div>
        <div class="win-title">Report Title: quarterly-report.md</div>
        <div style="font-size:14px;color:#475569;font-weight:700">X11 Chromium</div>
      </div>
      <div id="status-banner" class="banner">
        <span id="status-text">STATUS: UNSAVED CHANGES</span>
        <span id="status-pill">PENDING SAVE</span>
      </div>
      <div class="content">
        <h2>Document: quarterly-report.md</h2>
        <p>• Turn 1: LFM3-Omni-2B reads the report title ("quarterly-report.md") from voice + pixels.</p>
        <p>• Turn 2: LFM3-VL-2B grounds the blue "Save Report" button -> physical xdotool click.</p>
        <p>• Turn 3: Distant Screenshot Folding (&lt;=2 frames) + /v1/realtime 24 kHz confirmation + mid-speech barge-in cancel.</p>
      </div>
      <div class="telemetry">
        <div><span class="k">CLICK COUNT</span><span id="click-count" class="v">0</span></div>
        <div><span class="k">EVENT isTrusted</span><span id="is-trusted" class="v">—</span></div>
        <div><span class="k">CLICK COORDS</span><span id="click-coords" class="v">—</span></div>
      </div>
      <div class="footer">
        <button id="discard-btn" type="button">Discard</button>
        <button id="save-report-btn" type="button">Save Report</button>
      </div>
    </div>
  </div>
<script>
  let clickCount = 0;
  function rectObj(el) {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  }
  function sync(extra = {}) {
    fetch('/dom-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ready: true,
        clickCount,
        statusText: document.getElementById('status-text').textContent,
        rects: {
          saveBtn: rectObj(document.getElementById('save-report-btn')),
          discardBtn: rectObj(document.getElementById('discard-btn')),
        },
        ...extra,
      }),
    }).catch(() => {});
  }
  document.getElementById('save-report-btn').addEventListener('click', (ev) => {
    clickCount++;
    const b = document.getElementById('status-banner');
    b.classList.add('saved');
    document.getElementById('status-text').textContent = 'STATUS: REPORT SAVED!';
    document.getElementById('status-pill').textContent = 'isTrusted: ' + String(ev.isTrusted);
    const btn = document.getElementById('save-report-btn');
    btn.classList.add('saved');
    btn.textContent = 'Saved ✓';
    const cc = document.getElementById('click-count');
    cc.textContent = String(clickCount); cc.classList.add('ok');
    const tr = document.getElementById('is-trusted');
    tr.textContent = String(ev.isTrusted); tr.classList.add('ok');
    document.getElementById('click-coords').textContent = '(' + Math.round(ev.clientX) + ', ' + Math.round(ev.clientY) + ')';
    sync({
      lastClickTrusted: ev.isTrusted,
      lastClickCoords: { x: Math.round(ev.clientX), y: Math.round(ev.clientY) },
      lastClickAtIso: new Date().toISOString(),
    });
  });
  window.addEventListener('load', () => setTimeout(() => sync(), 150));
</script>
</body>
</html>`;
}

function startAppServer() {
  const html = buildAppHtml();
  let state = { ready: false, clickCount: 0, lastClickTrusted: false };
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.method === 'POST' && req.url === '/dom-state') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try { state = { ...state, ...JSON.parse(body) }; } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    if (req.method === 'GET' && req.url === '/dom-state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(APP_PORT, '127.0.0.1', () => resolve({ server, getState: () => state }));
  });
}

async function ensureSpokenWav16k(omniAdapter, filename, phrase) {
  const wavPath = path.join(AUDIO_CACHE_DIR, filename);
  if (fs.existsSync(wavPath)) return wavPath;
  console.log(`  Synthesizing real 16kHz spoken WAV (${filename}): "${phrase}"`);
  const tts = await omniAdapter.synthesizeSpeech(phrase, { voice: 'female' });
  const tmp24 = `${wavPath}.tmp24.wav`;
  fs.writeFileSync(tmp24, encodeWavFromPcm16(tts.pcm, tts.sampleRateHz, 1));
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', tmp24, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath,
  ]);
  fs.rmSync(tmp24, { force: true });
  return wavPath;
}

function countImageParts(messages) {
  let n = 0;
  for (const m of messages) {
    for (const p of m.content) {
      if (p.type === 'image') n++;
    }
  }
  return n;
}

async function main() {
  const children = [];
  let appServer = null;
  const chromeUserData = '/tmp/libredive-multiturn-chrome';

  const track = (proc, name) => {
    children.push({ proc, name });
    return proc;
  };

  try {
    console.log('=== [Setup 1] Starting Xvfb :102 (1280x800x24) + openbox WM ===');
    track(spawn('Xvfb', [DISPLAY, '-screen', '0', '1280x800x24', '-noreset'], { stdio: 'ignore' }), 'Xvfb');
    await waitFor(() => fs.existsSync('/tmp/.X11-unix/X102'), 8000, 'Xvfb :102 socket');
    track(spawn('openbox', [], { env: { ...process.env, DISPLAY }, stdio: 'ignore' }), 'openbox');
    await sleep(500);

    console.log('=== [Setup 2] Booting BOTH cached models via ./scripts/setup-lfm3.sh --with-vl ===');
    execFileSync(path.join(REPO_ROOT, 'scripts', 'setup-lfm3.sh'), ['--with-vl'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });

    const omniAdapter = new LlamaCppAdapter({ id: 'llama-cpp-omni', baseUrl: OMNI_V1, wsUrl: OMNI_WS, timeoutMs: 120_000 });
    const vlAdapter = new LlamaCppAdapter({ id: 'llama-cpp-vl', baseUrl: VL_V1, timeoutMs: 120_000 });

    console.log('=== [Setup 3] Preparing 3 real 16kHz spoken English WAV commands ===');
    const wavTurn1 = await ensureSpokenWav16k(omniAdapter, 'turn1_title_16k.wav', 'What is the report title on screen?');
    const wavTurn2 = await ensureSpokenWav16k(omniAdapter, 'turn2_save_16k.wav', 'Click the Save Report button.');
    const wavTurn3 = await ensureSpokenWav16k(omniAdapter, 'turn3_confirm_16k.wav', 'Confirm it saved out loud.');

    console.log('=== [Setup 4] Launching Real Google Chrome Kiosk App on DISPLAY=:102 ===');
    const app = await startAppServer();
    appServer = app.server;
    fs.rmSync(chromeUserData, { recursive: true, force: true });
    track(
      spawn(
        'google-chrome',
        [
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--kiosk',
          '--window-size=1280,800',
          '--window-position=0,0',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-infobars',
          `--user-data-dir=${chromeUserData}`,
          `http://127.0.0.1:${APP_PORT}/`,
        ],
        { env: { ...process.env, DISPLAY }, stdio: 'ignore' },
      ),
      'google-chrome',
    );
    const initialDom = await waitFor(
      () => {
        const st = app.getState();
        return st.ready && st.rects?.saveBtn?.width > 0 ? st : null;
      },
      15_000,
      'Chromium DOM layout',
    );
    console.log('Chromium DOM ready! Save Report rect:', JSON.stringify(initialDom.rects.saveBtn));
    await sleep(400);

    const driver = new LinuxDesktopDriver({ display: DISPLAY, mouseSpeed: 'balanced', enableCdpBridge: false });

    // Shared multi-turn ChatMessage history across all 3 consecutive turns!
    const history = [
      {
        role: 'system',
        content: [
          {
            type: 'text',
            text: 'You are LibreDive, a concise local desktop copilot. Listen to the user spoken audio and read the live 1280x800 desktop screenshot carefully. Reply concisely in plain text.',
          },
        ],
      },
    ];

    // =========================================================================
    // TURN 1: Spoken WAV ("What is the report title on screen?") + 1280x800 PNG
    //         Measure COLD vs WARM KV-cache TTFT!
    // =========================================================================
    console.log('\n=== [TURN 1] Live 16kHz Voice + 1280x800 X11 Screenshot -> LFM3-Omni-2B Reads Report Title ===');
    const frame1 = await driver.captureFrame({ applyBlackout: false });
    const wav1B64 = fs.readFileSync(wavTurn1).toString('base64');

    // Note: placing input_audio before image_url avoids LFM3-Omni-2B's premature EOS when
    // audio is the trailing token without a text part, keeping Turn 1 100% pure audio+vision!
    const turn1UserMsg = {
      role: 'user',
      content: [
        { type: 'audio', format: 'wav', base64: wav1B64, sampleRateHz: 16000 },
        { type: 'image', mimeType: 'image/png', base64: frame1.base64, width: 1280, height: 800 },
      ],
    };
    history.push(turn1UserMsg);

    // Cold Turn 1 run
    const t1ColdStart = nowMs();
    let t1ColdTtft = null;
    let t1ColdText = '';
    let t1ColdUsage = null;
    for await (const chunk of omniAdapter.streamTurn({
      model: OMNI_MODEL,
      temperature: 0,
      maxTokens: 64,
      messages: history,
    })) {
      if (t1ColdTtft === null && chunk.type === 'text_delta' && chunk.text.length > 0) {
        t1ColdTtft = nowMs() - t1ColdStart;
      }
      if (chunk.type === 'text_delta') t1ColdText += chunk.text;
      else if (chunk.type === 'usage') t1ColdUsage = chunk.usage;
    }
    const t1ColdTotal = nowMs() - t1ColdStart;
    const t1ReadTitleOk = /quarterly-report\.md/i.test(t1ColdText);

    // Warm KV-cache probe right after Turn 1 (reusing the exact same system + audio + frame1 prefix via cache_prompt: true!)
    const warmProbeMessages = [
      ...history,
      { role: 'assistant', content: [{ type: 'text', text: t1ColdText }] },
      { role: 'user', content: [{ type: 'text', text: 'What is the status banner currently showing? Reply in 5 words.' }] },
    ];
    const t1WarmStart = nowMs();
    let t1WarmTtft = null;
    let t1WarmText = '';
    let t1WarmUsage = null;
    for await (const chunk of omniAdapter.streamTurn({
      model: OMNI_MODEL,
      temperature: 0,
      maxTokens: 48,
      messages: warmProbeMessages,
    })) {
      if (t1WarmTtft === null && chunk.type === 'text_delta' && chunk.text.length > 0) {
        t1WarmTtft = nowMs() - t1WarmStart;
      }
      if (chunk.type === 'text_delta') t1WarmText += chunk.text;
      else if (chunk.type === 'usage') t1WarmUsage = chunk.usage;
    }
    const t1WarmTotal = nowMs() - t1WarmStart;
    const kvSpeedupX = t1WarmTtft && t1ColdTtft ? round(t1ColdTtft / t1WarmTtft, 1) : null;

    // Commit Turn 1 assistant reply to multi-turn history
    history.push({ role: 'assistant', content: [{ type: 'text', text: t1ColdText }] });

    console.log(`  Turn 1 COLD: TTFT=${t1ColdTtft}ms | total=${t1ColdTotal}ms | usage=${JSON.stringify(t1ColdUsage)} | readTitle=${t1ReadTitleOk}`);
    console.log(`    text=${JSON.stringify(t1ColdText)}`);
    console.log(`  Turn 1 WARM (KV-cache reuse): TTFT=${t1WarmTtft}ms | total=${t1WarmTotal}ms | speedup=${kvSpeedupX}x | usage=${JSON.stringify(t1WarmUsage)}`);
    console.log(`    text=${JSON.stringify(t1WarmText)}`);

    // =========================================================================
    // TURN 2: Spoken WAV ("Click the Save Report button.") + Screenshot
    //         -> Omni voice intent -> LFM3-VL-2B (:9932) Pixel Grounding
    //         -> Physical xdotool click on DISPLAY=:102 -> Chromium DOM isTrusted!
    // =========================================================================
    console.log('\n=== [TURN 2] Live 16kHz Voice -> Omni Intent -> LFM3-VL-2B (:9932) Grounding -> Real xdotool Click ===');
    const frame2 = await driver.captureFrame({ applyBlackout: false });
    const wav2B64 = fs.readFileSync(wavTurn2).toString('base64');

    // Append Turn 2 user turn (now 2 screenshots in history)
    history.push({
      role: 'user',
      content: [
        { type: 'audio', format: 'wav', base64: wav2B64, sampleRateHz: 16000 },
        { type: 'image', mimeType: 'image/png', base64: frame2.base64, width: 1280, height: 800 },
      ],
    });

    // Stage 2A: LFM3-Omni-2B hears 16kHz spoken command -> emits native desktop_click tool call!
    const t2IntentStart = nowMs();
    let t2IntentText = '';
    const t2ToolCalls = [];
    let t2IntentUsage = null;
    for await (const chunk of omniAdapter.streamTurn({
      model: OMNI_MODEL,
      temperature: 0,
      maxTokens: 64,
      tools: UNIVERSAL_DESKTOP_TOOLS.filter((t) => t.name === 'desktop_click'),
      messages: [
        {
          role: 'system',
          content: [
            {
              type: 'text',
              text: 'Listen to the user spoken command and call desktop_click with target_description set to the exact button label.',
            },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'audio', format: 'wav', base64: wav2B64, sampleRateHz: 16000 },
          ],
        },
      ],
    })) {
      if (chunk.type === 'text_delta') t2IntentText += chunk.text;
      else if (chunk.type === 'tool_call') t2ToolCalls.push(chunk.toolCall);
      else if (chunk.type === 'usage') t2IntentUsage = chunk.usage;
    }
    const t2IntentMs = nowMs() - t2IntentStart;
    const clickToolCall = t2ToolCalls.find((tc) => tc.name === 'desktop_click');
    const parsedIntentTarget =
      typeof clickToolCall?.arguments?.target_description === 'string' &&
      clickToolCall.arguments.target_description.trim().length > 2
        ? clickToolCall.arguments.target_description.trim()
        : null;
    const t2IntentOk = Boolean(parsedIntentTarget && /save\s*report/i.test(parsedIntentTarget));
    if (!parsedIntentTarget) {
      throw new Error(`Turn 2A failed to extract native desktop_click target_description from audio: ${JSON.stringify({ t2ToolCalls, t2IntentText })}`);
    }
    const targetLabel = `blue ${parsedIntentTarget} button`;
    console.log(`  Turn 2A [Omni Native Tool Call]: ${t2IntentMs}ms | toolCall=${JSON.stringify(clickToolCall)} -> target=${JSON.stringify(targetLabel)}`);

    // Stage 2B: LFM3-VL-2B (:9932) pixel-grounds the target button directly on the live 1280x800 screenshot!
    const vlGrounder = new VisualGrounderAdapter({
      adapter: vlAdapter,
      model: VL_MODEL,
      family: 'lfm3-vl-2b',
      coordinateSpace: 'normalized-1000',
      enableRoiZoomRefinement: false,
    });
    const t2VlStart = nowMs();
    const grounded = await vlGrounder.ground({
      targetDescription: targetLabel,
      screenshot: { base64: frame2.base64, width: 1280, height: 800 },
      logicalScreen: { width: 1280, height: 800 },
    });
    const t2VlMs = nowMs() - t2VlStart;

    const sb = initialDom.rects.saveBtn;
    const gtCenter = { x: Math.round(sb.x + sb.width / 2), y: Math.round(sb.y + sb.height / 2) };
    const vlDistPx = round(Math.hypot(grounded.x - gtCenter.x, grounded.y - gtCenter.y), 1);
    const vlInsideBtn =
      grounded.x >= sb.x &&
      grounded.x <= sb.x + sb.width &&
      grounded.y >= sb.y &&
      grounded.y <= sb.y + sb.height;

    console.log(`  Turn 2B [VL :9932 Grounder]: ${t2VlMs}ms | predicted=(${grounded.x},${grounded.y}) vs gtCenter=(${gtCenter.x},${gtCenter.y}) | dist=${vlDistPx}px | insideBtn=${vlInsideBtn}`);

    // Stage 2C: Physical xdotool click at LFM3-VL-2B's EXACT predicted coordinates!
    execFileSync('xdotool', ['mousemove', '220', '220'], { env: { ...process.env, DISPLAY } });
    await sleep(200);
    const t2ClickStart = nowMs();
    const clickRes = await driver.click(grounded.x, grounded.y, { button: 'left', clicks: 1 });
    const t2ClickMs = nowMs() - t2ClickStart;
    await sleep(500);

    const postClickDom = app.getState();
    const domClickVerified =
      postClickDom.clickCount === 1 &&
      postClickDom.lastClickTrusted === true &&
      postClickDom.statusText === 'STATUS: REPORT SAVED!';
    console.log(`  Turn 2C [Real xdotool Click]: ${t2ClickMs}ms (ok=${clickRes.ok}) -> DOM clickCount=${postClickDom.clickCount} | isTrusted=${postClickDom.lastClickTrusted} | status=${JSON.stringify(postClickDom.statusText)}`);

    history.push({
      role: 'assistant',
      content: [{ type: 'text', text: `Clicked Save Report at (${grounded.x}, ${grounded.y}).` }],
    });

    // =========================================================================
    // TURN 3: Spoken WAV ("Confirm it saved out loud.") + Post-Click Screenshot
    //         -> Verify Distant Screenshot Folding (3 -> <= 2 active images!)
    //         -> Omni verifies "STATUS: REPORT SAVED!"
    //         -> Live /v1/realtime 24kHz Speech + MID-SPEECH BARGE-IN after >= 10 chunks!
    // =========================================================================
    console.log('\n=== [TURN 3] Post-Click Frame + Distant Screenshot Folding + /v1/realtime 24kHz Confirmation + Mid-Speech Barge-In ===');
    const frame3 = await driver.captureFrame({ applyBlackout: false });
    const wav3B64 = fs.readFileSync(wavTurn3).toString('base64');

    // Append Turn 3 user message (history now holds 3 raw screenshots!)
    history.push({
      role: 'user',
      content: [
        { type: 'audio', format: 'wav', base64: wav3B64, sampleRateHz: 16000 },
        { type: 'image', mimeType: 'image/png', base64: frame3.base64, width: 1280, height: 800 },
      ],
    });

    const rawImagesBeforeFold = countImageParts(history);
    const foldedHistory = foldDistantScreenshots(history, 2);
    const activeImagesAfterFold = countImageParts(foldedHistory);
    const turn1FoldedPlaceholder = foldedHistory[1]?.content?.find((p) => p.type === 'text')?.text ?? null;
    console.log(
      `  Distant Screenshot Folding: rawImages=${rawImagesBeforeFold} -> activeAfterFold=${activeImagesAfterFold} (<= 2 verified: ${activeImagesAfterFold <= 2}) | foldedPlaceholder=${JSON.stringify(turn1FoldedPlaceholder)}`,
    );

    // Stage 3A: Omni verifies post-click screen state through folded 3-turn context!
    const t3VerifyStart = nowMs();
    let t3VerifyTtft = null;
    let t3VerifyText = '';
    let t3VerifyUsage = null;
    for await (const chunk of omniAdapter.streamTurn({
      model: OMNI_MODEL,
      temperature: 0,
      maxTokens: 64,
      messages: foldedHistory,
    })) {
      if (t3VerifyTtft === null && chunk.type === 'text_delta' && chunk.text.length > 0) {
        t3VerifyTtft = nowMs() - t3VerifyStart;
      }
      if (chunk.type === 'text_delta') t3VerifyText += chunk.text;
      else if (chunk.type === 'usage') t3VerifyUsage = chunk.usage;
    }
    const t3VerifyTotal = nowMs() - t3VerifyStart;
    const t3SawSaved = /report saved|saved/i.test(t3VerifyText);
    console.log(`  Turn 3A [Omni Post-Click Verify on Folded 3-Turn History]: TTFT=${t3VerifyTtft}ms | total=${t3VerifyTotal}ms | sawSaved=${t3SawSaved} | usage=${JSON.stringify(t3VerifyUsage)}`);
    console.log(`    text=${JSON.stringify(t3VerifyText)}`);

    // Stage 3B: Live /v1/realtime 24kHz Spoken Confirmation + MID-SPEECH BARGE-IN after >= 10 voiced audio chunks!
    const rt = new Lfm3OmniRealtimeAdapter({
      id: 'llama-cpp-omni',
      wsUrl: OMNI_WS,
      timeoutMs: 30_000,
    });
    const tRtConnStart = nowMs();
    await rt.connect({
      model: OMNI_MODEL,
      systemPrompt:
        'You are LibreDive voice assistant. Confirm clearly out loud that STATUS: REPORT SAVED is visible on quarterly-report.md and explain all three verification steps in detail.',
      voice: 'female',
    });
    const rtConnectMs = nowMs() - tRtConnStart;

    let sessionReadyCount = 0;
    let rtSendMs = 0;
    let rtTtftMs = null;
    let rtTtfaMs = null;
    let rtTranscript = '';
    let audioChunksBeforeCancel = 0;
    let voicedChunksBeforeCancel = 0;
    let audioChunksAfterCancel = 0;
    let cancelSentMs = null;
    let interruptedAtMs = null;
    let lastAudioAfterCancelMs = null;
    let interruptedCount = 0;
    let spuriousTurnComplete = false;
    const pcmChunks = [];
    const rtErrors = [];

    let resolveBargeInDone;
    const bargeInDonePromise = new Promise((r) => { resolveBargeInDone = r; });

    const rtConsumer = (async () => {
      for await (const ev of rt.events()) {
        const now = nowMs();
        if (ev.type === 'session_ready') {
          sessionReadyCount++;
        } else if (ev.type === 'error') {
          rtErrors.push(ev.error);
        } else if (ev.type === 'output_transcript_delta') {
          if (rtTtftMs === null && rtSendMs > 0) rtTtftMs = now - rtSendMs;
          rtTranscript += ev.text;
        } else if (ev.type === 'output_audio_pcm') {
          if (rtTtfaMs === null && rtSendMs > 0) rtTtfaMs = now - rtSendMs;
          pcmChunks.push(ev.pcm);
          if (cancelSentMs === null) {
            audioChunksBeforeCancel++;
            if (computePcm16Rms(ev.pcm) > 0.015) voicedChunksBeforeCancel++;
            // Trigger mid-speech barge-in after >= 10 audio chunks once real vocal waveform is active (cap at 18 chunks)
            if (audioChunksBeforeCancel >= 10 && (voicedChunksBeforeCancel >= 3 || audioChunksBeforeCancel >= 18)) {
              cancelSentMs = nowMs();
              rt.interruptResponse();
            }
          } else {
            audioChunksAfterCancel++;
            lastAudioAfterCancelMs = now;
          }
        } else if (ev.type === 'interrupted') {
          interruptedCount++;
          if (interruptedAtMs === null && cancelSentMs !== null) {
            interruptedAtMs = now - cancelSentMs;
          }
        } else if (ev.type === 'turn_complete') {
          if (cancelSentMs !== null) {
            spuriousTurnComplete = true;
          }
          resolveBargeInDone();
        }
      }
    })();

    await sleep(250);
    rtSendMs = nowMs();
    rt.sendText(
      'STATUS: REPORT SAVED! is now shown on quarterly-report.md. Confirm out loud in three full sentences that quarterly-report.md is saved and summarize every step of what happened.',
    );

    // Wait until barge-in fires + 2.5s observation window to prove zero trailing audio & zero spurious turn_complete follow!
    await waitFor(() => cancelSentMs !== null, 25_000, '>= 10 realtime audio chunks before barge-in');
    const quietWindowMs = 2500;
    await Promise.race([bargeInDonePromise, sleep(quietWindowMs)]);
    const cancelQuiescenceMs =
      lastAudioAfterCancelMs !== null ? lastAudioAfterCancelMs - cancelSentMs : 0;

    await rt.close();
    await rtConsumer.catch(() => {});

    const totalSamples = pcmChunks.reduce((a, c) => a + c.length, 0);
    const mergedPcm = new Int16Array(totalSamples);
    let pOff = 0;
    for (const c of pcmChunks) {
      mergedPcm.set(c, pOff);
      pOff += c.length;
    }
    const audioSecBeforeStop = round(totalSamples / 24000, 2);
    const audioRms = totalSamples > 0 ? round(computePcm16Rms(mergedPcm), 4) : 0;
    const rtSawSaved = /report saved|saved|quarterly/i.test(rtTranscript);

    console.log(
      `  Turn 3B [/v1/realtime 24kHz + Barge-In @${audioChunksBeforeCancel} chunks (${voicedChunksBeforeCancel} voiced)]: connect=${rtConnectMs}ms | TTFT=${rtTtftMs}ms | TTFA=${rtTtfaMs}ms | chunksBeforeCancel=${audioChunksBeforeCancel} | chunksAfterCancel=${audioChunksAfterCancel} | interruptedLatency=${interruptedAtMs}ms | audioQuiescence=${cancelQuiescenceMs}ms | interruptedCount=${interruptedCount} | spuriousTurnComplete=${spuriousTurnComplete}`,
    );
    console.log(`    partialSpokenTranscript=${JSON.stringify(rtTranscript)} (${audioSecBeforeStop}s @ 24kHz, RMS=${audioRms})`);

    const memory = {
      omni: readServerRssMib(path.join(CACHE_DIR, 'llama-server.pid')),
      vl: readServerRssMib(path.join(CACHE_DIR, 'llama-vl-server.pid')),
    };

    const allPassed =
      t1ReadTitleOk &&
      Boolean(t1WarmTtft && t1ColdTtft && t1WarmTtft < t1ColdTtft) &&
      t2IntentOk &&
      vlInsideBtn &&
      clickRes.ok &&
      domClickVerified &&
      rawImagesBeforeFold === 3 &&
      activeImagesAfterFold === 2 &&
      t3SawSaved &&
      sessionReadyCount === 1 &&
      rtErrors.length === 0 &&
      audioChunksBeforeCancel >= 10 &&
      audioRms > 0.01 &&
      interruptedCount === 1 &&
      !spuriousTurnComplete;

    const results = {
      timestamp: new Date().toISOString(),
      allPassed,
      display: DISPLAY,
      models: { omni: OMNI_MODEL, vl: VL_MODEL },
      memory,
      turn1: {
        passed: t1ReadTitleOk && Boolean(t1WarmTtft && t1ColdTtft && t1WarmTtft < t1ColdTtft),
        coldTtftMs: t1ColdTtft,
        coldTotalMs: t1ColdTotal,
        coldUsage: t1ColdUsage,
        coldText: t1ColdText,
        readTitleOk: t1ReadTitleOk,
        warmTtftMs: t1WarmTtft,
        warmTotalMs: t1WarmTotal,
        warmUsage: t1WarmUsage,
        warmText: t1WarmText,
        kvCacheSpeedupX: kvSpeedupX,
      },
      turn2: {
        passed: t2IntentOk && vlInsideBtn && clickRes.ok && domClickVerified,
        omniVoiceIntentOk: t2IntentOk,
        omniVoiceIntentMs: t2IntentMs,
        omniVoiceIntentUsage: t2IntentUsage,
        omniVoiceToolCall: clickToolCall,
        omniVoiceIntentRaw: t2IntentText,
        routedTarget: targetLabel,
        vlGrounderMs: t2VlMs,
        vlPredictedPoint: { x: grounded.x, y: grounded.y },
        gtButtonRect: sb,
        gtButtonCenter: gtCenter,
        vlDistPx,
        vlInsideBtn,
        xdotoolClickMs: t2ClickMs,
        driverOk: clickRes.ok,
        domState: postClickDom,
        domClickVerified,
      },
      turn3: {
        passed:
          rawImagesBeforeFold === 3 &&
          activeImagesAfterFold === 2 &&
          t3SawSaved &&
          sessionReadyCount === 1 &&
          rtErrors.length === 0 &&
          audioChunksBeforeCancel >= 10 &&
          audioRms > 0.01 &&
          interruptedCount === 1 &&
          !spuriousTurnComplete,
        screenshotFolding: {
          rawImagesBeforeFold,
          activeImagesAfterFold,
          turn1FoldedPlaceholder,
        },
        omniPostClickVerify: {
          ttftMs: t3VerifyTtft,
          totalMs: t3VerifyTotal,
          usage: t3VerifyUsage,
          text: t3VerifyText,
          sawSaved: t3SawSaved,
        },
        realtimeBargeIn: {
          connectMs: rtConnectMs,
          sessionReadyCount,
          ttftMs: rtTtftMs,
          ttfaMs: rtTtfaMs,
          audioChunksBeforeCancel,
          voicedChunksBeforeCancel,
          audioChunksAfterCancel,
          interruptedEventLatencyMs: interruptedAtMs,
          audioQuiescenceMs: cancelQuiescenceMs,
          cancelLatencyMs: cancelQuiescenceMs,
          interruptedCount,
          spuriousTurnComplete,
          partialTranscript: rtTranscript,
          sawSavedInRealtime: rtSawSaved,
          audioSamples24k: totalSamples,
          audioSecBeforeStop,
          audioRms,
          errors: rtErrors,
        },
      },
    };

    const outPath = path.join(QA_DIR, 'multiturn-results.json');
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\n=== WAVE 13B 3-TURN LIVE PROOF: allPassed=${allPassed} ===`);
    console.log(`Saved ${outPath}`);
    if (!allPassed) process.exitCode = 1;
  } finally {
    console.log('=== [Cleanup] Stopping Chrome, openbox, Xvfb :102, and BOTH llama-servers ===');
    try { appServer?.close(); } catch {}
    for (const { proc } of [...children].reverse()) {
      try { if (proc.exitCode === null) proc.kill('SIGTERM'); } catch {}
    }
    await sleep(600);
    for (const { proc } of children) {
      try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch {}
    }
    try {
      execFileSync(path.join(REPO_ROOT, 'scripts', 'setup-lfm3.sh'), ['--stop'], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
    } catch {}
    fs.rmSync(chromeUserData, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Multi-turn live proof FAILED:', err);
  process.exit(1);
});
