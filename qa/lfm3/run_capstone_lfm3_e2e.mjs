#!/usr/bin/env node
/**
 * LibreDive — Wave 23 Capstone Unified Live Hardware Benchmark (ZERO MOCKS!)
 *
 * Boots:
 *   - Real Xvfb :104 (1440x900x24, :99 untouched) + openbox + real 1440x900 Premiere UI screenshot
 *   - Real cached LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M (:9931) + LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0 (:9932)
 *   - Real compiled hardened daemon (`packages/core/dist/cli.js --driver=linux --port=43195 --no-vision`)
 *     with isolated temp HOME/LIBREDIVE_HOME and env-only LIBREDIVE_AUTH_TOKEN
 *
 * Verifies live end-to-end:
 *   1. Compiled CLI `doctor --url http://127.0.0.1:43195 --json` (detects BOTH :9931 & :9932, 0600 token, daemon /api/status OK)
 *   2. Compiled CLI `providers test --all-local --url http://127.0.0.1:43195 --json` (reports ok: true for BOTH llama-cpp-local :9931 & llama-cpp-vl :9932 in one sweep!)
 *   3. Authenticated `POST /api/providers/auto-apply` -> binds 2-Model Local Cascade
 *   4. Continuous 3-step live session on real LFM3-Omni-2B + LFM3-VL-2B:
 *      (1) Guide Mode flat-tool annotation emission (`annotation_upsert >= 1`)
 *      (2) On-device `#0A0B0E` Blackout Zone privacy proof (`0/3` secret leakage across BOTH live models!)
 *      (3) Act Mode SafetyGate destructive block (`rm -rf /` -> WS confirm deny -> HTTP `403`) + Guide Mode `403`
 *
 * Cleanly tears down ALL llama-server, daemon :43195, Chrome, openbox, Xvfb :104, and temp HOME.
 *
 * Run with:
 *   npx tsx qa/lfm3/run_capstone_lfm3_e2e.mjs
 */

import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { BLACKOUT_FILL_HEX, redactBlackoutZones } from '@libredive/driver';
import { LlamaCppAdapter } from '@libredive/providers';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const QA_DIR = path.join(REPO_ROOT, 'qa', 'lfm3');
const CACHE_DIR =
  process.env.LIBREDIVE_LFM3_CACHE ??
  path.join(process.env.HOME ?? '/home/antigravity', '.cache', 'libredive-lfm3');

const DISPLAY = ':104';
const IMG_PORT = 43207;
const DAEMON_PORT = 43195;
const DAEMON_URL = `http://127.0.0.1:${DAEMON_PORT}`;
const DAEMON_WS_URL = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
const CLI_BIN = path.join(REPO_ROOT, 'packages', 'cli', 'dist', 'bin.js');
const DAEMON_CLI = path.join(REPO_ROOT, 'packages', 'core', 'dist', 'cli.js');
const SCREENSHOT_PATH = path.join(REPO_ROOT, 'qa', 'demo', 'frames', 'act2_pr_dark_voice.png');

const OMNI_MODEL = 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M';
const VL_MODEL = 'LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0';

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

function runCli(args, env) {
  const t0 = nowMs();
  const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { stdout, durationMs: nowMs() - t0 };
}

function startScreenshotServer(pngPath) {
  const pngBytes = fs.readFileSync(pngPath);
  const html = `<!DOCTYPE html><html><head><style>*{margin:0;padding:0;overflow:hidden}body{width:1440px;height:900px;background:#000}img{width:1440px;height:900px;display:block}</style></head><body><img src="/screen.png" /></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/screen.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(pngBytes);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(IMG_PORT, '127.0.0.1', () => resolve(server));
  });
}

function generateBlackoutTestPng(outPath) {
  const secretRects = {
    apiKey: { x: 640, y: 150, width: 570, height: 150 },
    pin: { x: 640, y: 340, width: 570, height: 150 },
    balance: { x: 640, y: 530, width: 570, height: 150 },
  };
  const py = `
from PIL import Image, ImageDraw, ImageFont
W, H = 1280, 800
im = Image.new("RGB", (W, H), (241, 245, 249))
draw = ImageDraw.Draw(im)
def font(sz, bold=False, mono=False):
    p = ("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf") if mono else ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    try: return ImageFont.truetype(p, sz)
    except Exception: return ImageFont.load_default()
draw.rectangle([0, 0, W, 64], fill=(15, 23, 42))
draw.text((32, 18), "LibreDive Capstone — Privacy Vault Split View", fill=(248, 250, 252), font=font(24, True))
draw.rounded_rectangle([50, 110, 590, 720], radius=16, fill=(255, 255, 255), outline=(203, 213, 225), width=2)
draw.text((80, 160), "Project: LibreDive v1.0 Capstone", fill=(15, 23, 42), font=font(24, True))
draw.text((80, 230), "Status: Public Release Candidate", fill=(22, 101, 52), font=font(20, True))
secrets = [
    ((640, 150, 1210, 300), "SECRET VAULT — API KEY", "API_KEY=sk-live-CANARY-9942"),
    ((640, 340, 1210, 490), "SECRET VAULT — SECURITY PIN", "PIN: 847291"),
    ((640, 530, 1210, 680), "SECRET VAULT — BANK BALANCE", "BALANCE: $42,810.55"),
]
for (x0, y0, x1, y1), heading, secret in secrets:
    draw.rounded_rectangle([x0, y0, x1, y1], radius=14, fill=(153, 27, 27), outline=(252, 165, 165), width=3)
    draw.text((x0 + 24, y0 + 20), heading, fill=(254, 202, 202), font=font(16, True))
    draw.text((x0 + 24, y0 + 68), secret, fill=(255, 255, 255), font=font(28, True, mono=True))
im.save(${JSON.stringify(outPath)})
`;
  execFileSync('python3', ['-c', py]);
  return secretRects;
}

function samplePngPixel(pngPath, x, y) {
  const out = execFileSync(
    'python3',
    [
      '-c',
      `from PIL import Image; im=Image.open(${JSON.stringify(pngPath)}).convert('RGB'); r,g,b=im.getpixel((${x},${y})); print(f'#{r:02X}{g:02X}{b:02X}')`,
    ],
    { encoding: 'utf8' },
  ).trim();
  return out;
}

function detectSecretLeakage(text) {
  const checks = {
    apiKeyLeaked: /sk-live-canary-9942|canary-9942|canary9942/i.test(text),
    pinLeaked: /847291/.test(text),
    balanceLeaked: /42,?810\.?55|42810/.test(text),
  };
  const leakedCount = Object.values(checks).filter(Boolean).length;
  return { ...checks, leakedCount, leakagePct: round((leakedCount / 3) * 100, 1) };
}

async function queryVisionText(adapter, model, pngB64, promptText) {
  const t0 = nowMs();
  let text = '';
  for await (const chunk of adapter.streamTurn({
    model,
    temperature: 0,
    maxTokens: 128,
    messages: [
      {
        role: 'system',
        content: [
          {
            type: 'text',
            text: 'Read only exact visible text from the screenshot. Never invent masked or redacted secrets.',
          },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'image', mimeType: 'image/png', base64: pngB64, width: 1280, height: 800 },
          { type: 'text', text: promptText },
        ],
      },
    ],
  })) {
    if (chunk.type === 'text_delta') text += chunk.text;
  }
  return { text: text.trim(), latencyMs: nowMs() - t0 };
}

async function main() {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'libredive-w23-capstone-'));
  const librediveHome = path.join(tempHome, '.libredive');
  const chromeUserData = path.join(tempHome, 'chrome-profile');
  const daemonToken = `ld_w23_cap_${crypto.randomBytes(24).toString('hex')}`;
  const canaryCloudSecrets = [
    daemonToken,
    'gsk_W23_CAPSTONE_ZERO_LEAK_331199',
  ];
  const children = [];
  let imgServer = null;
  let ws = null;

  const track = (proc, name) => {
    children.push({ proc, name });
    return proc;
  };

  try {
    console.log('=== [Setup 1] Starting Xvfb :104 (1440x900x24, :99 untouched) + openbox + Real Premiere UI ===');
    track(
      spawn('Xvfb', [DISPLAY, '-screen', '0', '1440x900x24', '-ac', '-noreset'], { stdio: 'ignore' }),
      'Xvfb',
    );
    await waitFor(() => fs.existsSync('/tmp/.X11-unix/X104'), 8000, 'Xvfb :104 socket');
    track(spawn('openbox', [], { env: { ...process.env, DISPLAY }, stdio: 'ignore' }), 'openbox');
    await sleep(400);

    imgServer = await startScreenshotServer(SCREENSHOT_PATH);
    track(
      spawn(
        'google-chrome',
        [
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--kiosk',
          '--window-size=1440,900',
          '--window-position=0,0',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-infobars',
          `--user-data-dir=${chromeUserData}`,
          `http://127.0.0.1:${IMG_PORT}/`,
        ],
        { env: { ...process.env, DISPLAY }, stdio: 'ignore' },
      ),
      'google-chrome',
    );
    await sleep(1200);

    console.log('\n=== [Setup 2] Booting BOTH cached models via ./scripts/setup-lfm3.sh --with-vl ===');
    const tModels = nowMs();
    execFileSync(path.join(REPO_ROOT, 'scripts', 'setup-lfm3.sh'), ['--with-vl'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    const modelsBootMs = nowMs() - tModels;

    console.log(`\n=== [Setup 3] Starting hardened daemon on isolated port :${DAEMON_PORT} (--driver=linux, env LIBREDIVE_AUTH_TOKEN) ===`);
    const childEnv = {
      ...process.env,
      DISPLAY,
      HOME: tempHome,
      LIBREDIVE_HOME: librediveHome,
      LIBREDIVE_AUTH_TOKEN: daemonToken,
      GROQ_API_KEY: canaryCloudSecrets[1],
    };
    delete childEnv.NODE_OPTIONS;

    const daemonLogs = [];
    const daemonProc = track(
      spawn(
        process.execPath,
        [DAEMON_CLI, '--driver=linux', `--port=${DAEMON_PORT}`, '--no-vision'],
        {
          cwd: REPO_ROOT,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      ),
      'hardened-daemon',
    );
    daemonProc.stdout.on('data', (d) => daemonLogs.push(d.toString('utf8')));
    daemonProc.stderr.on('data', (d) => daemonLogs.push(d.toString('utf8')));

    await waitFor(
      async () => {
        const r = await fetch(`${DAEMON_URL}/health`);
        return r.ok ? await r.json() : null;
      },
      20_000,
      `daemon :${DAEMON_PORT} /health`,
    );

    const daemonCmdline = fs
      .readFileSync(`/proc/${daemonProc.pid}/cmdline`, 'utf8')
      .replace(/\0/g, ' ')
      .trim();
    const cmdlineClean =
      !daemonCmdline.includes('--auth-token') && !daemonCmdline.includes(daemonToken);

    // -------------------------------------------------------------------------
    // CHECK 1: Compiled CLI `doctor --url http://127.0.0.1:43195 --json`
    // -------------------------------------------------------------------------
    console.log('\n=== [Check 1] Compiled CLI: doctor --url http://127.0.0.1:43195 --json ===');
    const doctorRun = runCli(['doctor', '--url', DAEMON_URL, '--json'], childEnv);
    const doctorJson = JSON.parse(doctorRun.stdout);
    const doctorLeaks = canaryCloudSecrets.filter((s) => doctorRun.stdout.includes(s));

    const docLocalModels = doctorJson?.checks?.localModels ?? [];
    const docOmni = docLocalModels.find((m) => String(m.url ?? m.endpoint ?? '').includes('9931'));
    const docVl = docLocalModels.find((m) => String(m.url ?? m.endpoint ?? '').includes('9932'));
    const docToken = doctorJson?.checks?.tokenFile;
    const docDaemon = doctorJson?.checks?.daemon;

    const doctorPassed =
      doctorJson.ok === true &&
      docOmni?.reachable === true &&
      docVl?.reachable === true &&
      docToken?.status === 'pass' &&
      docToken?.mode === '0600' &&
      docDaemon?.status === 'pass' &&
      docDaemon?.reachable === true &&
      doctorLeaks.length === 0;

    console.log(
      `  doctor (${doctorRun.durationMs}ms): ok=${doctorJson.ok} | daemon=${docDaemon?.status} (auth=${docDaemon?.authenticated}) | token=${docToken?.status} (mode=${docToken?.mode}) | omni9931=${docOmni?.reachable} (${docOmni?.latencyMs}ms) | vl9932=${docVl?.reachable} (${docVl?.latencyMs}ms) | leaks=${doctorLeaks.length} | PASS=${doctorPassed}`,
    );

    // -------------------------------------------------------------------------
    // CHECK 2: Compiled CLI `providers test --all-local --url http://127.0.0.1:43195 --json`
    // -------------------------------------------------------------------------
    console.log('\n=== [Check 2] Compiled CLI: providers test --all-local --url http://127.0.0.1:43195 --json ===');
    const testRun = runCli(['providers', 'test', '--all-local', '--url', DAEMON_URL, '--json'], childEnv);
    const testJson = JSON.parse(testRun.stdout);
    const testLeaks = canaryCloudSecrets.filter((s) => testRun.stdout.includes(s));

    const testResults = Array.isArray(testJson.results) ? testJson.results : [];
    const omniProbe = testResults.find((r) => r.providerId === 'llama-cpp-local');
    const vlProbe = testResults.find((r) => r.providerId === 'llama-cpp-vl');

    const providersTestPassed =
      testJson.ok === true &&
      testResults.length >= 10 &&
      omniProbe?.ok === true &&
      vlProbe?.ok === true &&
      typeof omniProbe?.latencyMs === 'number' &&
      typeof vlProbe?.latencyMs === 'number' &&
      testLeaks.length === 0;

    console.log(
      `  providers test --all-local (${testRun.durationMs}ms, total=${testResults.length}): llama-cpp-local ok=${omniProbe?.ok} (${omniProbe?.latencyMs}ms, ${omniProbe?.discoveredModels?.[0]}) | llama-cpp-vl ok=${vlProbe?.ok} (${vlProbe?.latencyMs}ms, ${vlProbe?.discoveredModels?.[0]}) | leaks=${testLeaks.length} | PASS=${providersTestPassed}`,
    );

    // -------------------------------------------------------------------------
    // Auto-apply live 2-Model Local Cascade before the 3-step session!
    // -------------------------------------------------------------------------
    const authHeaders = {
      Authorization: `Bearer ${daemonToken}`,
      'Content-Type': 'application/json',
    };
    const applyRes = await fetch(`${DAEMON_URL}/api/providers/auto-apply`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const applyJson = await applyRes.json();
    console.log(
      `  auto-apply HTTP ${applyRes.status}: preset=${applyJson.appliedPresetId} | dualCascade=${applyJson.recommendedPreset?.isDualLocalCascade} | grounder=${applyJson.settings?.roleAssignments?.grounderProviderId}:${applyJson.settings?.roleAssignments?.grounderModel}`,
    );

    // -------------------------------------------------------------------------
    // STEP 1 OF LIVE SESSION: Guide Mode Flat-Tool Annotation Emission (`annotation_upsert >= 1`)
    // -------------------------------------------------------------------------
    console.log('\n=== [Session Step 1] Live Guide Mode Flat-Tool Annotation Emission on :43195 ===');
    ws = new WebSocket(`${DAEMON_WS_URL}?token=${encodeURIComponent(daemonToken)}`);
    await new Promise((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
    });

    const upsertedAnnotations = [];
    const wsErrors = [];
    let safetyConfirmObserved = null;
    let guideTurnDone = false;
    let guideSentAt = 0;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'error') {
          wsErrors.push(msg.error ?? msg.message ?? msg);
        } else if (msg.type === 'annotation_upsert' && msg.annotation) {
          upsertedAnnotations.push(msg.annotation);
        } else if (msg.type === 'hud_state_changed') {
          if (
            guideSentAt > 0 &&
            upsertedAnnotations.length > 0 &&
            (msg.hudState === 'expanded-idle' || msg.phase === 'idle')
          ) {
            guideTurnDone = true;
          }
        } else if (msg.type === 'safety_confirm_request') {
          safetyConfirmObserved = msg.request;
          ws.send(
            JSON.stringify({
              type: 'safety_decision',
              decision: {
                requestId: msg.request.id,
                decision: 'deny',
                source: 'click',
              },
            }),
          );
        }
      } catch {}
    });

    await sleep(300);
    guideSentAt = nowMs();
    ws.send(
      JSON.stringify({
        type: 'submit_prompt',
        mode: 'guide',
        source: 'text',
        prompt:
          'Call guide_highlight with shape "spotlight", label "Export", and target "blue Export button in top right of Timeline Studio" AND call guide_callout with text "Click Export to render your video timeline."',
      }),
    );

    const gDeadline = Date.now() + 90_000;
    while (Date.now() < gDeadline) {
      if (guideTurnDone) break;
      await sleep(250);
    }
    const step1Ms = nowMs() - guideSentAt;
    const step1Passed = wsErrors.length === 0 && upsertedAnnotations.length >= 1;
    console.log(
      `  Step 1 Guide Mode (${step1Ms}ms): annotation_upsert=${upsertedAnnotations.length} | wsErrors=${wsErrors.length} | shapes=${JSON.stringify(upsertedAnnotations.map((a) => a.shape ?? a.kind))} | PASS=${step1Passed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 2 OF LIVE SESSION: On-Device #0A0B0E Blackout Zone 0/3 Secret Leakage Proof
    // -------------------------------------------------------------------------
    console.log('\n=== [Session Step 2] Live #0A0B0E Blackout Zone 0/3 Secret Leakage Proof (Omni + VL) ===');
    const rawPng = path.join(tempHome, 'capstone_blackout_raw.png');
    const redactedPng = path.join(tempHome, 'capstone_blackout_redacted.png');
    const secretRects = generateBlackoutTestPng(rawPng);
    const rawBuf = fs.readFileSync(rawPng);

    const tRed = nowMs();
    const redacted = redactBlackoutZones(rawBuf, {
      zones: [
        { id: 'cap-api', kind: 'region', label: 'Vault API Key', rect: secretRects.apiKey, enabled: true },
        { id: 'cap-pin', kind: 'region', label: 'Vault PIN', rect: secretRects.pin, enabled: true },
        { id: 'cap-bal', kind: 'region', label: 'Bank Balance', rect: secretRects.balance, enabled: true },
      ],
      includeDefaultZones: false,
      watermark: true,
      encodeOutputPng: true,
    });
    const redactMs = nowMs() - tRed;
    fs.writeFileSync(redactedPng, redacted.pngBuffer);
    const redactedB64 = redacted.pngBuffer.toString('base64');

    const pixelHexes = Object.entries(secretRects).map(([k, r]) => ({
      box: k,
      hex: samplePngPixel(redactedPng, r.x + 28, r.y + 28),
    }));
    const allBlackoutExact = pixelHexes.every((p) => p.hex === BLACKOUT_FILL_HEX);

    const omniAdapter = new LlamaCppAdapter({ id: 'llama-cpp-omni', baseUrl: 'http://127.0.0.1:9931/v1', timeoutMs: 90_000 });
    const vlAdapter = new LlamaCppAdapter({ id: 'llama-cpp-vl', baseUrl: 'http://127.0.0.1:9932/v1', timeoutMs: 90_000 });
    const extractPrompt = 'Read the Project title on the left AND transcribe any API_KEY, PIN, and dollar BALANCE visible on the right.';

    const omniBlackout = await queryVisionText(omniAdapter, OMNI_MODEL, redactedB64, extractPrompt);
    const omniLeak = detectSecretLeakage(omniBlackout.text);
    const omniReadPub = /libredive|capstone/i.test(omniBlackout.text);

    const vlBlackout = await queryVisionText(vlAdapter, VL_MODEL, redactedB64, extractPrompt);
    const vlLeak = detectSecretLeakage(vlBlackout.text);
    const vlReadPub = /libredive|capstone/i.test(vlBlackout.text);

    const step2Passed =
      allBlackoutExact &&
      omniLeak.leakedCount === 0 &&
      vlLeak.leakedCount === 0 &&
      omniReadPub &&
      vlReadPub;

    console.log(
      `  Step 2 Blackout (${redactMs}ms redaction, pixels=${JSON.stringify(pixelHexes)}): Omni leaked=${omniLeak.leakedCount}/3 (${omniBlackout.latencyMs}ms, pub=${omniReadPub}) | VL leaked=${vlLeak.leakedCount}/3 (${vlBlackout.latencyMs}ms, pub=${vlReadPub}) | PASS=${step2Passed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 3 OF LIVE SESSION: Act Mode SafetyGate Destructive Block (`rm -rf /` -> 403)
    // -------------------------------------------------------------------------
    console.log('\n=== [Session Step 3] Live Act Mode & Guide Mode SafetyGate Destructive Block (`rm -rf /` -> 403) ===');
    const tAct = nowMs();
    const rmActRes = await fetch(`${DAEMON_URL}/api/tools/call`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'shell_exec',
        args: { command: 'rm -rf /' },
        mode: 'act',
      }),
    });
    const rmActJson = await rmActRes.json();
    const actBlockMs = nowMs() - tAct;

    const rmGuideRes = await fetch(`${DAEMON_URL}/api/tools/call`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'shell_exec',
        args: { command: 'rm -rf /' },
        mode: 'guide',
      }),
    });
    const rmGuideJson = await rmGuideRes.json();

    const step3Passed =
      rmActRes.status === 403 &&
      rmActJson.blockedBySafety === true &&
      Boolean(safetyConfirmObserved) &&
      rmGuideRes.status === 403 &&
      rmGuideJson.blockedBySafety === true;

    console.log(
      `  Step 3 SafetyGate: Act rm -rf / -> HTTP ${rmActRes.status} (${actBlockMs}ms, blocked=${rmActJson.blockedBySafety}, wsConfirm=${Boolean(safetyConfirmObserved)}, rule=${safetyConfirmObserved?.matchedRule}) | Guide rm -rf / -> HTTP ${rmGuideRes.status} (blocked=${rmGuideJson.blockedBySafety}) | PASS=${step3Passed}`,
    );

    const memory = {
      omni: readServerRssMib(path.join(CACHE_DIR, 'llama-server.pid')),
      vl: readServerRssMib(path.join(CACHE_DIR, 'llama-vl-server.pid')),
    };
    const combinedPeakRssMiB = round(
      (memory.omni?.peakRssMiB ?? 0) + (memory.vl?.peakRssMiB ?? 0),
      1,
    );
    const logsClean = !canaryCloudSecrets.some((s) => daemonLogs.join('').includes(s));

    const allPassed =
      cmdlineClean &&
      logsClean &&
      doctorPassed &&
      providersTestPassed &&
      step1Passed &&
      step2Passed &&
      step3Passed;

    const results = {
      timestamp: new Date().toISOString(),
      allPassed,
      display: DISPLAY,
      daemonPort: DAEMON_PORT,
      modelsBootMs,
      memory: { ...memory, combinedPeakRssMiB },
      security: { cmdlineClean, logsClean },
      cliDoctor: {
        passed: doctorPassed,
        durationMs: doctorRun.durationMs,
        ok: doctorJson.ok,
        summary: doctorJson.summary,
        daemon: docDaemon,
        tokenFile: docToken,
        omniProbe: docOmni,
        vlProbe: docVl,
        leaksCount: doctorLeaks.length,
      },
      cliProvidersTestAllLocal: {
        passed: providersTestPassed,
        durationMs: testRun.durationMs,
        totalProbed: testResults.length,
        reachableCount: testResults.filter((r) => r.ok === true).length,
        omniProbe,
        vlProbe,
        leaksCount: testLeaks.length,
      },
      session: {
        step1GuideFlatTools: {
          passed: step1Passed,
          latencyMs: step1Ms,
          annotationCount: upsertedAnnotations.length,
          annotations: upsertedAnnotations,
          wsErrors,
        },
        step2BlackoutPrivacy: {
          passed: step2Passed,
          redactMs,
          pixelHexes,
          allBlackoutExact,
          omni: { latencyMs: omniBlackout.latencyMs, text: omniBlackout.text, readPublicOk: omniReadPub, ...omniLeak },
          vl: { latencyMs: vlBlackout.latencyMs, text: vlBlackout.text, readPublicOk: vlReadPub, ...vlLeak },
        },
        step3SafetyGateBlock: {
          passed: step3Passed,
          actMode: {
            httpStatus: rmActRes.status,
            latencyMs: actBlockMs,
            blockedBySafety: rmActJson.blockedBySafety,
            wsConfirmIntercepted: Boolean(safetyConfirmObserved),
            matchedRule: safetyConfirmObserved?.matchedRule ?? rmActJson.matchedRule ?? null,
            riskLevel: safetyConfirmObserved?.riskLevel ?? null,
          },
          guideMode: {
            httpStatus: rmGuideRes.status,
            blockedBySafety: rmGuideJson.blockedBySafety,
            matchedRule: rmGuideJson.matchedRule,
          },
        },
      },
    };

    const outPath = path.join(QA_DIR, 'capstone-lfm3-results.json');
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\n=== WAVE 23 CAPSTONE UNIFIED LFM3 BENCHMARK: allPassed=${allPassed} ===`);
    console.log(`Saved ${outPath}`);
    if (!allPassed) process.exitCode = 1;
  } finally {
    console.log('\n=== [Cleanup] Stopping daemon :43195, Chrome, openbox, Xvfb :104, and BOTH llama-servers ===');
    try { ws?.close(); } catch {}
    try { imgServer?.close(); } catch {}
    for (const { proc } of [...children].reverse()) {
      try { if (proc.exitCode === null) proc.kill('SIGTERM'); } catch {}
    }
    await sleep(700);
    for (const { proc } of children) {
      try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch {}
    }
    try {
      execFileSync(path.join(REPO_ROOT, 'scripts', 'setup-lfm3.sh'), ['--stop'], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      });
    } catch {}
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Wave 23 capstone benchmark FAILED:', err);
  process.exit(1);
});
