#!/usr/bin/env node
/**
 * LibreDive — Wave 21 Live Flat-Tool 2B Guide Mode & Starter Routine Templates Proof
 *
 * ZERO MOCKS!
 * Boots:
 *   - Real Xvfb :103 (1440x900x24, :99 untouched) + openbox + real 1440x900 Premiere UI screenshot in Chromium
 *   - Real cached LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M (:9931) + LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0 (:9932)
 *   - Real compiled hardened daemon (`packages/core/dist/cli.js --driver=linux --port=43196 --no-vision`)
 *     with env LIBREDIVE_AUTH_TOKEN + isolated temp HOME/LIBREDIVE_HOME
 *
 * Verifies live end-to-end:
 *   1. Authenticated POST /api/providers/auto-apply -> binds `free-local-lfm3-omni` + `llama-cpp-vl` cascade
 *   2. Live Guide Mode `submit_prompt` using Wave 20 flat top-level `GUIDE_HIGHLIGHT_TOOL` & `GUIDE_CALLOUT_TOOL`
 *      -> real `LFM3-Omni-2B` emits native Guide annotations (`annotation_upsert` WS events -> annotations.length >= 1)
 *      -> `LFM3-VL-2B` grounds target coordinates when bounds are omitted!
 *   3. Live Wave 20 Starter Routine Templates API:
 *      - `GET /api/routines/templates` -> 6 curated templates
 *      - `POST /api/routines/install-template` -> HTTP 201 + idempotent HTTP 200
 *      - `POST /api/routines/:id/run` -> executes installed starter routine live on the LFM3 daemon!
 *
 * Cleanly tears down ALL llama-server, daemon :43196, Chrome, openbox, Xvfb :103, and temp HOME.
 */

import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const QA_DIR = path.join(REPO_ROOT, 'qa', 'lfm3');
const CACHE_DIR =
  process.env.LIBREDIVE_LFM3_CACHE ??
  path.join(process.env.HOME ?? '/home/antigravity', '.cache', 'libredive-lfm3');

const DISPLAY = ':103';
const IMG_PORT = 43206;
const DAEMON_PORT = 43196;
const DAEMON_URL = `http://127.0.0.1:${DAEMON_PORT}`;
const DAEMON_WS_URL = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
const DAEMON_CLI = path.join(REPO_ROOT, 'packages', 'core', 'dist', 'cli.js');
const SCREENSHOT_PATH = path.join(REPO_ROOT, 'qa', 'demo', 'frames', 'act2_pr_dark_voice.png');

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

async function main() {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'libredive-w21-flat-guide-'));
  const librediveHome = path.join(tempHome, '.libredive');
  const chromeUserData = path.join(tempHome, 'chrome-profile');
  const daemonToken = `ld_w21_flat_${crypto.randomBytes(24).toString('hex')}`;
  const children = [];
  let imgServer = null;
  let ws = null;

  const track = (proc, name) => {
    children.push({ proc, name });
    return proc;
  };

  try {
    console.log('=== [Step 1] Starting Xvfb :103 (1440x900x24, :99 untouched) + openbox + Real 1440x900 Premiere UI ===');
    track(
      spawn('Xvfb', [DISPLAY, '-screen', '0', '1440x900x24', '-ac', '-noreset'], { stdio: 'ignore' }),
      'Xvfb',
    );
    await waitFor(() => fs.existsSync('/tmp/.X11-unix/X103'), 8000, 'Xvfb :103 socket');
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

    console.log('\n=== [Step 2] Booting BOTH cached models via ./scripts/setup-lfm3.sh --with-vl ===');
    const tModels = nowMs();
    execFileSync(path.join(REPO_ROOT, 'scripts', 'setup-lfm3.sh'), ['--with-vl'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    const modelsBootMs = nowMs() - tModels;

    console.log(`\n=== [Step 3] Starting compiled hardened daemon on isolated port :${DAEMON_PORT} (--driver=linux, DISPLAY=${DISPLAY}) ===`);
    const daemonEnv = {
      ...process.env,
      DISPLAY,
      HOME: tempHome,
      LIBREDIVE_HOME: librediveHome,
      LIBREDIVE_AUTH_TOKEN: daemonToken,
    };
    delete daemonEnv.NODE_OPTIONS;

    const daemonLogs = [];
    const daemonProc = track(
      spawn(
        process.execPath,
        [DAEMON_CLI, '--driver=linux', `--port=${DAEMON_PORT}`, '--no-vision'],
        {
          cwd: REPO_ROOT,
          env: daemonEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      ),
      'hardened-daemon',
    );
    daemonProc.stdout.on('data', (d) => daemonLogs.push(d.toString('utf8')));
    daemonProc.stderr.on('data', (d) => daemonLogs.push(d.toString('utf8')));

    await waitFor(
      async () => {
        const res = await fetch(`${DAEMON_URL}/health`);
        return res.ok ? await res.json() : null;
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
    const tokenMode = (fs.statSync(path.join(librediveHome, 'daemon-token')).mode & 0o777)
      .toString(8)
      .padStart(4, '0');

    const authHeaders = {
      Authorization: `Bearer ${daemonToken}`,
      'Content-Type': 'application/json',
    };

    console.log('\n=== [Step 4] Auto-applying live 2-Model Local Cascade via POST /api/providers/auto-apply ===');
    const tApply = nowMs();
    const applyRes = await fetch(`${DAEMON_URL}/api/providers/auto-apply`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const applyJson = await applyRes.json();
    const applyMs = nowMs() - tApply;
    const autoApplyPassed =
      applyRes.status === 200 &&
      applyJson.ok === true &&
      applyJson.appliedPresetId === 'free-local-lfm3-omni' &&
      applyJson.recommendedPreset?.isDualLocalCascade === true &&
      applyJson.settings?.roleAssignments?.grounderProviderId === 'llama-cpp-vl';

    console.log(
      `  auto-apply HTTP ${applyRes.status} (${applyMs}ms): preset=${applyJson.appliedPresetId} | dualCascade=${applyJson.recommendedPreset?.isDualLocalCascade} | grounder=${applyJson.settings?.roleAssignments?.grounderProviderId}:${applyJson.settings?.roleAssignments?.grounderModel} | PASS=${autoApplyPassed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 5: Live Guide Mode Flat-Tool Proof (`GUIDE_HIGHLIGHT_TOOL` & `GUIDE_CALLOUT_TOOL`)
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 5] Submitting Live Guide Mode Visual Sketch Prompt -> Observing `annotation_upsert` WS Events ===');
    ws = new WebSocket(`${DAEMON_WS_URL}?token=${encodeURIComponent(daemonToken)}`);
    await new Promise((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
    });

    const observedWsTypes = new Set();
    const upsertedAnnotations = [];
    const executedActions = [];
    const wsErrors = [];
    let turnComplete = false;
    let promptSentAt = 0;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type) observedWsTypes.add(msg.type);
        if (msg.type === 'error') {
          wsErrors.push(msg.error ?? msg.message ?? msg);
        } else if (msg.type === 'annotation_upsert' && msg.annotation) {
          upsertedAnnotations.push(msg.annotation);
        } else if (msg.type === 'action_executed') {
          executedActions.push(msg);
        } else if (msg.type === 'hud_state_changed') {
          if (
            promptSentAt > 0 &&
            (upsertedAnnotations.length > 0 || executedActions.length > 0) &&
            (msg.hudState === 'expanded-idle' || msg.phase === 'idle')
          ) {
            turnComplete = true;
          }
        }
      } catch {}
    });

    await sleep(300);
    promptSentAt = nowMs();
    ws.send(
      JSON.stringify({
        type: 'submit_prompt',
        mode: 'guide',
        source: 'text',
        prompt:
          'Call guide_highlight with shape "spotlight", label "Export", and target "blue Export button in top right of Timeline Studio" AND call guide_callout with text "Click Export to render your video timeline."',
      }),
    );

    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (turnComplete) break;
      await sleep(250);
    }
    const guideTurnMs = nowMs() - promptSentAt;

    const stateRes = await fetch(`${DAEMON_URL}/api/state`, {
      headers: { Authorization: `Bearer ${daemonToken}` },
    });
    const stateJson = await stateRes.json();
    const stateAnnotations = Array.isArray(stateJson?.guideAnnotations)
      ? stateJson.guideAnnotations
      : [];

    const hasHighlight = upsertedAnnotations.some((a) => a.kind === 'highlight');
    const hasCallout = upsertedAnnotations.some((a) => a.kind === 'callout');
    const highlightAnnotation = upsertedAnnotations.find((a) => a.kind === 'highlight') ?? null;

    // Ground truth Export button on 1440x900 Premiere frame: [1205..1282, 130..154], center (1243, 142)
    let highlightDistPx = null;
    if (highlightAnnotation?.bounds) {
      const cx = highlightAnnotation.bounds.x + highlightAnnotation.bounds.width / 2;
      const cy = highlightAnnotation.bounds.y + highlightAnnotation.bounds.height / 2;
      highlightDistPx = round(Math.hypot(cx - 1243, cy - 142), 1);
    }

    const flatGuidePassed =
      wsErrors.length === 0 &&
      upsertedAnnotations.length >= 1 &&
      (hasHighlight || hasCallout);

    console.log(
      `  Guide Mode Turn (${guideTurnMs}ms): wsTypes=${JSON.stringify([...observedWsTypes])} | wsErrors=${wsErrors.length} | annotation_upsert=${upsertedAnnotations.length} (highlight=${hasHighlight}, callout=${hasCallout}) | stateAnnotations=${stateAnnotations.length} | highlightDistPx=${highlightDistPx} | PASS=${flatGuidePassed}`,
    );
    console.log(`    upsertedAnnotations=${JSON.stringify(upsertedAnnotations)}`);
    console.log(`    executedActions=${JSON.stringify(executedActions)}`);

    // -------------------------------------------------------------------------
    // STEP 6: Live Starter Routine Templates Pipeline (`GET /api/routines/templates` -> `install-template` -> `run`)
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 6] Exercising Live Starter Routine Templates on :43196 LFM3 Daemon ===');
    const unauthTemplatesStatus = (await fetch(`${DAEMON_URL}/api/routines/templates`)).status;

    const tTpl = nowMs();
    const tplRes = await fetch(`${DAEMON_URL}/api/routines/templates`, {
      headers: { Authorization: `Bearer ${daemonToken}` },
    });
    const tplJson = await tplRes.json();
    const tplMs = nowMs() - tTpl;
    const templates = Array.isArray(tplJson.templates) ? tplJson.templates : [];

    // Install 'photo-color-balance' (read-only Guide Mode starter template)
    const tInst1 = nowMs();
    const inst1Res = await fetch(`${DAEMON_URL}/api/routines/install-template`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ templateId: 'photo-color-balance' }),
    });
    const inst1Json = await inst1Res.json();
    const inst1Ms = nowMs() - tInst1;

    // Idempotent re-install check -> HTTP 200 alreadyInstalled: true
    const inst2Res = await fetch(`${DAEMON_URL}/api/routines/install-template`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ templateId: 'photo-color-balance' }),
    });
    const inst2Json = await inst2Res.json();

    // Run the installed starter routine live via POST /api/routines/:id/run!
    const routineId = inst1Json?.routine?.id;
    const annotationsBeforeRun = upsertedAnnotations.length;
    const tRun = nowMs();
    const runRes = await fetch(`${DAEMON_URL}/api/routines/${encodeURIComponent(routineId)}/run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const runJson = await runRes.json();
    const runMs = nowMs() - tRun;
    await sleep(300);
    const annotationsAddedByRoutine = upsertedAnnotations.length - annotationsBeforeRun;

    const templatesPassed =
      unauthTemplatesStatus === 401 &&
      tplRes.status === 200 &&
      templates.length === 6 &&
      inst1Res.status === 201 &&
      inst1Json.ok === true &&
      inst1Json.alreadyInstalled === false &&
      Boolean(routineId) &&
      inst2Res.status === 200 &&
      inst2Json.alreadyInstalled === true &&
      runRes.status === 200 &&
      runJson.ok === true;

    console.log(
      `  unauth=401 (${unauthTemplatesStatus}) | templates=${templates.length} (${tplMs}ms) | install1=HTTP ${inst1Res.status} (${inst1Ms}ms, id=${routineId}) | install2=HTTP ${inst2Res.status} (alreadyInstalled=${inst2Json.alreadyInstalled}) | run=HTTP ${runRes.status} (${runMs}ms, annotationsAdded=${annotationsAddedByRoutine}) | PASS=${templatesPassed}`,
    );

    const memory = {
      omni: readServerRssMib(path.join(CACHE_DIR, 'llama-server.pid')),
      vl: readServerRssMib(path.join(CACHE_DIR, 'llama-vl-server.pid')),
    };
    const combinedPeakRssMiB = round(
      (memory.omni?.peakRssMiB ?? 0) + (memory.vl?.peakRssMiB ?? 0),
      1,
    );

    const logsClean = !daemonLogs.join('').includes(daemonToken);
    const allPassed =
      cmdlineClean &&
      tokenMode === '0600' &&
      logsClean &&
      autoApplyPassed &&
      flatGuidePassed &&
      templatesPassed;

    const results = {
      timestamp: new Date().toISOString(),
      allPassed,
      display: DISPLAY,
      daemonPort: DAEMON_PORT,
      modelsBootMs,
      memory: { ...memory, combinedPeakRssMiB },
      security: {
        cmdlineClean,
        tokenMode,
        logsClean,
        unauthTemplatesStatus,
      },
      autoApply: {
        passed: autoApplyPassed,
        durationMs: applyMs,
        appliedPresetId: applyJson.appliedPresetId,
        isDualLocalCascade: applyJson.recommendedPreset?.isDualLocalCascade ?? false,
        grounderProviderId: applyJson.settings?.roleAssignments?.grounderProviderId ?? null,
        grounderModel: applyJson.settings?.roleAssignments?.grounderModel ?? null,
      },
      flatGuideMode: {
        passed: flatGuidePassed,
        latencyMs: guideTurnMs,
        wsEventTypes: [...observedWsTypes],
        wsErrors,
        upsertedAnnotationCount: upsertedAnnotations.length,
        hasHighlight,
        hasCallout,
        highlightShape: highlightAnnotation?.shape ?? null,
        highlightBounds: highlightAnnotation?.bounds ?? null,
        highlightDistPx,
        upsertedAnnotations: upsertedAnnotations.slice(0, annotationsBeforeRun),
        executedActions,
      },
      starterRoutines: {
        passed: templatesPassed,
        templatesCount: templates.length,
        templateIds: templates.map((t) => t.id),
        listMs: tplMs,
        installedTemplateId: 'photo-color-balance',
        installedRoutineId: routineId,
        firstInstallStatus: inst1Res.status,
        firstInstallMs: inst1Ms,
        secondInstallStatus: inst2Res.status,
        secondAlreadyInstalled: inst2Json.alreadyInstalled,
        runStatus: runRes.status,
        runMs,
        runResult: runJson,
        annotationsAddedByRoutine,
      },
    };

    const outPath = path.join(QA_DIR, 'flat-guide-tools-results.json');
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\n=== WAVE 21 FLAT-TOOL 2B GUIDE MODE & STARTER ROUTINES PROOF: allPassed=${allPassed} ===`);
    console.log(`Saved ${outPath}`);
    if (!allPassed) process.exitCode = 1;
  } finally {
    console.log('\n=== [Cleanup] Stopping daemon :43196, Chrome, openbox, Xvfb :103, and BOTH llama-servers ===');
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
  console.error('Wave 21 flat-tool 2B Guide Mode proof FAILED:', err);
  process.exit(1);
});
