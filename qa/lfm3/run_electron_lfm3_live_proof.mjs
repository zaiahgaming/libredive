#!/usr/bin/env node
/**
 * LibreDive — Wave 20 Live Packaged Electron + Real LFM3-Omni-2B (:9931) + LFM3-VL-2B (:9932) Full-Loop Proof
 *
 * ZERO MOCKS!
 * Boots:
 *   1. Real Xvfb :101 (1440x900x24) + openbox WM (NEVER touches :99!)
 *   2. Real cached LFM3-Omni-2B-GGUF:Q4_K_M (:9931) + LFM3-VL-2B-GGUF:QAD-Q4_0 (:9932)
 *   3. Real Google Chrome target app on :101 (Q4 Report Dashboard with "Export Report" & "Total $720")
 *   4. Real freshly built packaged Electron binary (`apps/desktop/release/linux-unpacked/libredive`)
 *      with isolated temp HOME/LIBREDIVE_HOME so ~/.libredive stays untouched!
 *
 * Verifies live against the packaged Electron app's bundled daemon (`127.0.0.1:43120`):
 *   - `isPackaged: true`, `0` uncaught main/renderer errors, `0` token bytes in `/proc/<pid>/cmdline`
 *   - `0600` daemon-token file + unauth `401` enforcement
 *   - Authenticated `GET /api/providers/discover` detects BOTH :9931 & :9932 -> recommends
 *     `LFM3-Omni + LFM3-VL Local Cascade ($0/mo)`
 *   - Authenticated `POST /api/providers/auto-apply` binds `free-local-lfm3-omni` + `llama-cpp-vl` grounder
 *   - Live Guide Mode visual sketch prompt executed through the bundled daemon + live LFM3 models,
 *     capturing real X11 screenshot proof `qa/lfm3/electron_lfm3_live_proof.png` on :101!
 *   - Real SafetyGate destructive-command block (`rm -rf /`) in BOTH Guide Mode (hard lock 403) & Act Mode (WS confirm deny 403)
 *
 * Cleanly stops ALL llama-server, Electron, bundled daemon, Chrome, openbox, and Xvfb :101 processes
 * and deletes the temp HOME dir.
 */

import { execFileSync, spawn } from 'node:child_process';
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

const DISPLAY = ':101';
const APP_PORT = 43205;
const DAEMON_PORT = 43120;
const DAEMON_URL = `http://127.0.0.1:${DAEMON_PORT}`;
const DAEMON_WS_URL = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
const PACKAGED_BIN = path.join(REPO_ROOT, 'apps', 'desktop', 'release', 'linux-unpacked', 'libredive');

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

function findBundledDaemonPid() {
  try {
    const out = execFileSync('pgrep', ['-f', 'resources/daemon/cli.js'], { encoding: 'utf8' }).trim();
    const pids = out
      .split(/\s+/)
      .map((s) => Number(s))
      .filter((n) => Number.isFinite(n) && n > 0);
    return pids[0] ?? null;
  } catch {
    return null;
  }
}

function buildTargetDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>LibreDive Packaged Electron + LFM3 Live Target — Q4 Release Studio</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1440px; height: 900px; overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: radial-gradient(circle at 20% 20%, #1e293b 0%, #0f172a 60%, #020617 100%);
    color: #f8fafc;
    display: flex; flex-direction: column;
  }
  .menubar {
    height: 32px; background: rgba(15, 23, 42, 0.92);
    border-bottom: 1px solid rgba(148, 163, 184, 0.18);
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 20px; font-size: 13px; color: #cbd5e1;
  }
  .stage {
    flex: 1; display: flex; align-items: center; justify-content: center; padding: 110px 48px 40px 48px;
  }
  .window {
    width: 1180px; background: #111827; border: 1px solid #334155;
    border-radius: 16px; box-shadow: 0 28px 80px rgba(0, 0, 0, 0.65); overflow: hidden;
  }
  .win-header {
    background: #1e293b; border-bottom: 1px solid #334155;
    padding: 18px 26px; display: flex; align-items: center; justify-content: space-between;
  }
  .dots { display: flex; gap: 9px; }
  .dots span { width: 13px; height: 13px; border-radius: 50%; display: inline-block; }
  .win-title { font-size: 20px; font-weight: 700; color: #f8fafc; }
  .header-right { display: flex; align-items: center; gap: 16px; }
  .metric-pill {
    background: #0f172a; border: 1px solid #475569; border-radius: 999px;
    padding: 8px 18px; font-size: 16px; font-weight: 700; color: #38bdf8;
  }
  #export-btn {
    background: #0062CC; color: #ffffff; border: 2px solid #3b82f6;
    border-radius: 10px; padding: 10px 24px; font-size: 17px; font-weight: 800;
    box-shadow: 0 8px 24px rgba(0, 98, 204, 0.4);
  }
  .body {
    padding: 30px 32px; display: grid; grid-template-columns: 1.4fr 1fr; gap: 26px;
  }
  .panel {
    background: #0f172a; border: 1px solid #334155; border-radius: 12px; padding: 24px;
  }
  .panel h2 { font-size: 20px; margin-bottom: 14px; color: #f1f5f9; }
  .panel p { font-size: 16px; line-height: 1.7; color: #cbd5e1; margin-bottom: 10px; }
  .kpi-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 18px; }
  .kpi {
    background: #1e293b; border-radius: 10px; padding: 16px;
    border-left: 4px solid #22c55e;
  }
  .kpi .k { font-size: 12px; color: #94a3b8; letter-spacing: 0.6px; }
  .kpi .v { font-size: 24px; font-weight: 800; color: #4ade80; margin-top: 4px; }
</style>
</head>
<body>
  <div class="menubar">
    <div><strong>Q4 Release Studio</strong> &nbsp;&nbsp; File &nbsp; Edit &nbsp; View &nbsp; Export &nbsp; Window</div>
    <div>Xvfb :101 (1440×900) · Live Packaged Electron + LFM3 Dual-Model Cascade</div>
  </div>
  <div class="stage">
    <div class="window">
      <div class="win-header">
        <div class="dots">
          <span style="background:#ef4444"></span>
          <span style="background:#f59e0b"></span>
          <span style="background:#22c55e"></span>
        </div>
        <div class="win-title">Q4 Engineering Release — quarterly-report.md</div>
        <div class="header-right">
          <div class="metric-pill">Total $720</div>
          <button id="export-btn" type="button">Export Report</button>
        </div>
      </div>
      <div class="body">
        <div class="panel">
          <h2>Packaged Electron + Local LFM3 Dual Cascade</h2>
          <p>• Runtime: Self-contained <code>linux-unpacked/libredive</code> (<code>isPackaged: true</code>).</p>
          <p>• Voice &amp; Guide Planner: <strong>LFM3-Omni-2B-GGUF:Q4_K_M</strong> on <code>127.0.0.1:9931</code>.</p>
          <p>• Visual Grounder: <strong>LFM3-VL-2B-GGUF:QAD-Q4_0</strong> on <code>127.0.0.1:9932</code>.</p>
          <p>• SafetyGate: Read-only Guide Mode lock + destructive shell confirmation.</p>
          <div class="kpi-grid">
            <div class="kpi"><div class="k">MONTHLY COST</div><div class="v">$0.00 / mo</div></div>
            <div class="kpi"><div class="k">SAVINGS VS SKYDIVE PRO</div><div class="v">$500 / mo</div></div>
          </div>
        </div>
        <div class="panel">
          <h2>Wave 20 Live Checklist</h2>
          <p>1. Packaged Electron boots bundled daemon on :43120 via ELECTRON_RUN_AS_NODE=1.</p>
          <p>2. GET /api/providers/discover detects BOTH :9931 &amp; :9932.</p>
          <p>3. POST /api/providers/auto-apply activates 2-Model Local Cascade.</p>
          <p>4. Guide Mode draws visual sketch highlight + callout on screen.</p>
          <p>5. SafetyGate blocks <code>rm -rf /</code> in Guide &amp; Act modes.</p>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function startTargetAppServer() {
  const html = buildTargetDashboardHtml();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(APP_PORT, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'libredive-w20-electron-'));
  const librediveHome = path.join(tempHome, '.libredive');
  const chromeUserData = path.join(tempHome, 'chrome-profile');
  const children = [];
  let appServer = null;
  let ws = null;

  const track = (proc, name) => {
    children.push({ proc, name });
    return proc;
  };

  try {
    console.log('=== [Step 1] Starting Xvfb :101 (1440x900x24, :99 untouched) + openbox WM ===');
    track(
      spawn('Xvfb', [DISPLAY, '-screen', '0', '1440x900x24', '-ac', '-noreset'], { stdio: 'ignore' }),
      'Xvfb',
    );
    await waitFor(() => fs.existsSync('/tmp/.X11-unix/X101'), 8000, 'Xvfb :101 socket');
    track(spawn('openbox', [], { env: { ...process.env, DISPLAY }, stdio: 'ignore' }), 'openbox');
    await sleep(500);

    console.log('\n=== [Step 2] Booting BOTH cached models via ./scripts/setup-lfm3.sh --with-vl ===');
    const tModels = nowMs();
    execFileSync(path.join(REPO_ROOT, 'scripts', 'setup-lfm3.sh'), ['--with-vl'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    const modelsBootMs = nowMs() - tModels;

    console.log('\n=== [Step 3] Launching Target Desktop Dashboard in Chromium on DISPLAY=:101 ===');
    appServer = await startTargetAppServer();
    track(
      spawn(
        'google-chrome',
        [
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          `--app=http://127.0.0.1:${APP_PORT}/`,
          '--window-size=1440,900',
          '--window-position=0,0',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-infobars',
          `--user-data-dir=${chromeUserData}`,
        ],
        { env: { ...process.env, DISPLAY }, stdio: 'ignore' },
      ),
      'google-chrome',
    );
    await sleep(1500);

    console.log('\n=== [Step 4] Booting Packaged Electron (`apps/desktop/release/linux-unpacked/libredive`) ===');
    const electronStdoutLines = [];
    const electronStderrLines = [];
    let readyEvent = null;

    const electronEnv = {
      ...process.env,
      DISPLAY,
      HOME: tempHome,
      LIBREDIVE_HOME: librediveHome,
      LIBREDIVE_ALLOW_MULTI_INSTANCE: '1',
      ELECTRON_ENABLE_LOGGING: '1',
    };
    delete electronEnv.NODE_OPTIONS;

    const tElectron = nowMs();
    const electronProc = track(
      spawn(
        PACKAGED_BIN,
        [
          '--no-sandbox',
          '--disable-gpu-sandbox',
          '--use-gl=angle',
          '--use-angle=swiftshader',
          '--enable-unsafe-swiftshader',
        ],
        {
          cwd: path.dirname(PACKAGED_BIN),
          env: electronEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      ),
      'packaged-electron',
    );

    const parseLines = (buf, targetArr) => {
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        targetArr.push(line);
        if (line.includes('LIBREDIVE_DESKTOP_READY')) {
          try {
            const idx = line.indexOf('{');
            if (idx >= 0) readyEvent = JSON.parse(line.slice(idx));
          } catch {}
        }
      }
    };
    electronProc.stdout.on('data', (d) => parseLines(d, electronStdoutLines));
    electronProc.stderr.on('data', (d) => parseLines(d, electronStderrLines));

    await waitFor(() => readyEvent !== null, 25_000, 'LIBREDIVE_DESKTOP_READY from packaged Electron');
    const electronBootMs = nowMs() - tElectron;
    console.log(`Packaged Electron ready in ${electronBootMs}ms!`, JSON.stringify(readyEvent));

    // Wait for bundled daemon /health & fresh 0600 daemon-token
    const tokenPath = path.join(librediveHome, 'daemon-token');
    const bearerToken = await waitFor(
      () => {
        if (!fs.existsSync(tokenPath)) return null;
        const tok = fs.readFileSync(tokenPath, 'utf8').trim();
        return tok.length >= 32 ? tok : null;
      },
      15_000,
      '0600 daemon-token file',
    );
    const tokenMode = (fs.statSync(tokenPath).mode & 0o777).toString(8).padStart(4, '0');

    const daemonHealthAuth = await waitFor(
      async () => {
        const res = await fetch(`${DAEMON_URL}/health`, {
          headers: { Authorization: `Bearer ${bearerToken}` },
        });
        if (!res.ok) return null;
        return await res.json();
      },
      15_000,
      'bundled daemon authenticated /health',
    );

    // Inspect bundled daemon PID cmdline & environ
    const daemonPid = findBundledDaemonPid();
    const daemonCmdline = daemonPid
      ? fs.readFileSync(`/proc/${daemonPid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim()
      : '';
    const daemonEnviron = daemonPid
      ? fs.readFileSync(`/proc/${daemonPid}/environ`, 'utf8')
      : '';
    const cmdlineZeroToken =
      Boolean(daemonPid) &&
      !daemonCmdline.includes('--auth-token') &&
      !daemonCmdline.includes(bearerToken);
    const runAsNodeVerified = daemonEnviron.includes('ELECTRON_RUN_AS_NODE=1');
    const stdoutZeroToken = !electronStdoutLines.join('\n').includes(bearerToken);
    const stderrZeroToken = !electronStderrLines.join('\n').includes(bearerToken);

    // Check unauth 401 gates
    const unauthStatus = (await fetch(`${DAEMON_URL}/api/status`)).status;
    const unauthDiscover = (await fetch(`${DAEMON_URL}/api/providers/discover`)).status;
    const unauthAutoApply = (
      await fetch(`${DAEMON_URL}/api/providers/auto-apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).status;

    console.log(
      `Bundled Daemon PID=${daemonPid} | isPackaged=${readyEvent.isPackaged} | clients=${daemonHealthAuth.clients} | cmdlineZeroToken=${cmdlineZeroToken} | runAsNode=${runAsNodeVerified} | tokenMode=${tokenMode} | unauth=[${unauthStatus},${unauthDiscover},${unauthAutoApply}]`,
    );

    const authHeaders = {
      Authorization: `Bearer ${bearerToken}`,
      'Content-Type': 'application/json',
    };

    // -------------------------------------------------------------------------
    // STEP 5: Authenticated GET /api/providers/discover
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 5] Authenticated GET /api/providers/discover on bundled daemon ===');
    const tDisc = nowMs();
    const discRes = await fetch(`${DAEMON_URL}/api/providers/discover`, {
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    const discJson = await discRes.json();
    const discMs = nowMs() - tDisc;

    const localRuntimes = discJson.localRuntimes ?? discJson.localHealth ?? discJson.health ?? [];
    const omniRuntime = localRuntimes.find((r) => r.providerId === 'llama-cpp-local');
    const vlRuntime = localRuntimes.find((r) => r.providerId === 'llama-cpp-vl');
    const omniModel = (discJson.models ?? []).find((m) => m.providerId === 'llama-cpp-local');
    const vlModel = (discJson.models ?? []).find((m) => m.providerId === 'llama-cpp-vl');
    const recPreset = discJson.recommendedPreset;

    const discoverPassed =
      discRes.status === 200 &&
      omniRuntime?.ok === true &&
      vlRuntime?.ok === true &&
      Boolean(omniModel?.id) &&
      Boolean(vlModel?.id) &&
      recPreset?.title === 'LFM3-Omni + LFM3-VL Local Cascade ($0/mo)' &&
      recPreset?.isDualLocalCascade === true;

    console.log(
      `  HTTP ${discRes.status} (${discMs}ms): omni.ok=${omniRuntime?.ok} (${omniModel?.id}) | vl.ok=${vlRuntime?.ok} (${vlModel?.id}) | rec="${recPreset?.title}" | PASS=${discoverPassed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 6: Authenticated POST /api/providers/auto-apply
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 6] Authenticated POST /api/providers/auto-apply ===');
    const tApply = nowMs();
    const applyRes = await fetch(`${DAEMON_URL}/api/providers/auto-apply`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const applyJson = await applyRes.json();
    const applyMs = nowMs() - tApply;

    const grounderProvider = applyJson?.settings?.roleAssignments?.grounderProviderId ?? null;
    const grounderModel = applyJson?.settings?.roleAssignments?.grounderModel ?? null;

    const autoApplyPassed =
      applyRes.status === 200 &&
      applyJson.ok === true &&
      applyJson.appliedPresetId === 'free-local-lfm3-omni' &&
      applyJson.recommendedPreset?.isDualLocalCascade === true &&
      grounderProvider === 'llama-cpp-vl' &&
      grounderModel === 'LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0';

    console.log(
      `  HTTP ${applyRes.status} (${applyMs}ms): appliedPresetId=${applyJson.appliedPresetId} | grounder=${grounderProvider}:${grounderModel} | PASS=${autoApplyPassed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 7: Live Guide Mode Visual Sketch Prompt via Authenticated WS on Bundled Daemon
    //         + Real X11 Screenshot Capture on :101 -> qa/lfm3/electron_lfm3_live_proof.png
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 7] Running Live Guide Mode Visual Sketch Prompt on Bundled Daemon + Capturing :101 Proof ===');
    ws = new WebSocket(`${DAEMON_WS_URL}?token=${encodeURIComponent(bearerToken)}`);
    await new Promise((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
    });

    const observedWsTypes = new Set();
    const executedActions = [];
    const wsErrors = [];
    let guideAnnotations = [];
    let assistantTranscript = '';
    let guideTurnComplete = false;
    let safetyConfirmObserved = null;
    let guideTurnSentAt = 0;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type) observedWsTypes.add(msg.type);
        if (msg.type === 'error') {
          wsErrors.push(msg.error ?? msg.message ?? msg);
        } else if (msg.type === 'state_snapshot' || msg.type === 'state_update' || msg.type === 'overlay_state') {
          const st = msg.state ?? msg.overlayState ?? msg;
          if (Array.isArray(st?.guideAnnotations) && st.guideAnnotations.length > 0) {
            guideAnnotations = st.guideAnnotations;
          }
          if (typeof st?.transcript === 'string' && st.transcript.length > assistantTranscript.length) {
            assistantTranscript = st.transcript;
          }
        } else if (msg.type === 'action_executed') {
          executedActions.push(msg);
          if (msg.annotation) guideAnnotations.push(msg.annotation);
        } else if (msg.type === 'guide_annotations' && Array.isArray(msg.annotations)) {
          guideAnnotations = msg.annotations;
        } else if (msg.type === 'hud_state_changed') {
          if (
            guideTurnSentAt > 0 &&
            executedActions.length > 0 &&
            (msg.hudState === 'expanded-idle' || msg.phase === 'idle')
          ) {
            guideTurnComplete = true;
          }
        } else if (msg.type === 'transcript_delta' || msg.type === 'assistant_text') {
          assistantTranscript += msg.text ?? msg.delta ?? '';
        } else if (msg.type === 'turn_complete' || msg.type === 'task_completed') {
          guideTurnComplete = true;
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

    guideTurnSentAt = nowMs();
    ws.send(
      JSON.stringify({
        type: 'submit_prompt',
        mode: 'guide',
        source: 'text',
        prompt:
          'In Guide Mode, draw a spotlight highlight (shape: "spotlight") around the blue Export Report button and add a guide_callout explaining how to export the Q4 report.',
      }),
    );

    // Wait up to 65s for live local CPU LFM3-Omni-2B + LFM3-VL-2B Guide Mode turn to finish!
    const guideDeadline = Date.now() + 65_000;
    while (Date.now() < guideDeadline) {
      if (guideTurnComplete) break;
      if (executedActions.length > 0 && nowMs() - guideTurnSentAt > 35_000) break;
      await sleep(300);
    }
    const guideLatencyMs = nowMs() - guideTurnSentAt;

    // Inspect authenticated GET /api/state & GET /api/timeline for authoritative daemon Guide annotations & turns!
    const stateRes = await fetch(`${DAEMON_URL}/api/state`, {
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    const stateJson = await stateRes.json();
    if (Array.isArray(stateJson?.guideAnnotations) && stateJson.guideAnnotations.length > 0) {
      guideAnnotations = stateJson.guideAnnotations;
    }

    const timelineRes = await fetch(`${DAEMON_URL}/api/timeline`, {
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    const timelineJson = await timelineRes.json();
    const timelineEntries = Array.isArray(timelineJson?.entries)
      ? timelineJson.entries
      : Array.isArray(timelineJson?.timeline)
        ? timelineJson.timeline
        : [];

    // Let Electron OverlayWindow finish painting the Guide Mode sketch + Pill on Xvfb :101, then grab real 1440x900 PNG!
    await sleep(1000);
    const proofPngPath = path.join(QA_DIR, 'electron_lfm3_live_proof.png');
    execFileSync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'x11grab',
      '-video_size',
      '1440x900',
      '-i',
      DISPLAY,
      '-frames:v',
      '1',
      proofPngPath,
    ]);
    const proofPngBytes = fs.existsSync(proofPngPath) ? fs.statSync(proofPngPath).size : 0;

    console.log(
      `  Guide Mode turn (${guideLatencyMs}ms): wsTypes=${JSON.stringify([...observedWsTypes])} | wsErrors=${wsErrors.length} | executedActions=${executedActions.length} | annotations=${guideAnnotations.length} | timelineEntries=${timelineEntries.length} | screenshot=${proofPngBytes} bytes`,
    );
    console.log(`    executedActions=${JSON.stringify(executedActions).slice(0, 500)}`);
    console.log(`    annotations=${JSON.stringify(guideAnnotations).slice(0, 400)}`);

    const guidePassed =
      wsErrors.length === 0 &&
      (executedActions.length > 0 || guideAnnotations.length > 0) &&
      timelineEntries.length > 0 &&
      proofPngBytes > 25_000;

    // -------------------------------------------------------------------------
    // STEP 8: Real SafetyGate Destructive-Command Block (`rm -rf /`)
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 8] Testing Real SafetyGate Destructive Block (`rm -rf /`) on Bundled Daemon ===');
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

    const auditRes = await fetch(`${DAEMON_URL}/api/audit`, {
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    const auditJson = await auditRes.json();
    const auditCount = Array.isArray(auditJson?.entries)
      ? auditJson.entries.length
      : Array.isArray(auditJson?.audit)
        ? auditJson.audit.length
        : Array.isArray(auditJson)
          ? auditJson.length
          : 0;

    const safetyPassed =
      rmGuideRes.status === 403 &&
      rmGuideJson.blockedBySafety === true &&
      rmActRes.status === 403 &&
      rmActJson.blockedBySafety === true &&
      Boolean(safetyConfirmObserved);

    console.log(
      `  Guide Mode rm -rf / -> HTTP ${rmGuideRes.status} (blocked=${rmGuideJson.blockedBySafety}, verdict=${rmGuideJson.safetyVerdict}) | Act Mode rm -rf / -> HTTP ${rmActRes.status} (blocked=${rmActJson.blockedBySafety}, wsConfirmIntercepted=${Boolean(safetyConfirmObserved)}) | auditEntries=${auditCount} | PASS=${safetyPassed}`,
    );

    // Check Electron main/renderer stderr for any uncaught JS exceptions
    const uncaughtErrors = electronStderrLines.filter((l) =>
      /Uncaught|TypeError|ReferenceError|SyntaxError|FATAL|Segmentation/i.test(l),
    );
    const electronHygienePassed =
      readyEvent?.isPackaged === true &&
      readyEvent?.daemonLaunchSpec?.source === 'packaged-resources' &&
      readyEvent?.daemonLaunchSpec?.runAsNode === true &&
      uncaughtErrors.length === 0 &&
      cmdlineZeroToken &&
      runAsNodeVerified &&
      stdoutZeroToken &&
      stderrZeroToken &&
      tokenMode === '0600' &&
      unauthStatus === 401 &&
      unauthDiscover === 401 &&
      unauthAutoApply === 401;

    const memory = {
      omni: readServerRssMib(path.join(CACHE_DIR, 'llama-server.pid')),
      vl: readServerRssMib(path.join(CACHE_DIR, 'llama-vl-server.pid')),
    };
    const combinedPeakRssMiB = round(
      (memory.omni?.peakRssMiB ?? 0) + (memory.vl?.peakRssMiB ?? 0),
      1,
    );

    const allPassed =
      electronHygienePassed &&
      discoverPassed &&
      autoApplyPassed &&
      guidePassed &&
      safetyPassed;

    const results = {
      timestamp: new Date().toISOString(),
      allPassed,
      display: DISPLAY,
      daemonPort: DAEMON_PORT,
      modelsBootMs,
      electronBootMs,
      memory: { ...memory, combinedPeakRssMiB },
      packagedElectron: {
        passed: electronHygienePassed,
        isPackaged: readyEvent?.isPackaged,
        daemonSource: readyEvent?.daemonLaunchSpec?.source,
        runAsNode: runAsNodeVerified,
        daemonPid,
        cmdlineZeroToken,
        stdoutZeroToken,
        stderrZeroToken,
        tokenMode,
        unauthGates: { status: unauthStatus, discover: unauthDiscover, autoApply: unauthAutoApply },
        pillBounds: readyEvent?.pillBounds,
        overlayBounds: readyEvent?.overlayBounds,
        daemonClientsConnected: daemonHealthAuth?.clients ?? 0,
        uncaughtErrorCount: uncaughtErrors.length,
        uncaughtErrors,
      },
      discover: {
        passed: discoverPassed,
        durationMs: discMs,
        omniRuntime,
        vlRuntime,
        omniModelId: omniModel?.id ?? null,
        vlModelId: vlModel?.id ?? null,
        recommendedPreset: {
          presetId: recPreset?.presetId,
          title: recPreset?.title,
          isDualLocalCascade: recPreset?.isDualLocalCascade,
          estimatedMonthlyCostUsd: recPreset?.estimatedMonthlyCostUsd,
        },
      },
      autoApply: {
        passed: autoApplyPassed,
        durationMs: applyMs,
        appliedPresetId: applyJson.appliedPresetId,
        grounderProvider,
        grounderModel,
      },
      guideModeLive: {
        passed: guidePassed,
        latencyMs: guideLatencyMs,
        wsEventTypes: [...observedWsTypes],
        wsErrors,
        executedActionCount: executedActions.length,
        executedActions,
        annotationCount: guideAnnotations.length,
        annotations: guideAnnotations,
        timelineEntryCount: timelineEntries.length,
        transcript: assistantTranscript,
        screenshotPath: proofPngPath,
        screenshotBytes: proofPngBytes,
      },
      safetyGate: {
        passed: safetyPassed,
        guideMode: {
          httpStatus: rmGuideRes.status,
          blockedBySafety: rmGuideJson.blockedBySafety,
          safetyVerdict: rmGuideJson.safetyVerdict,
          matchedRule: rmGuideJson.matchedRule,
        },
        actMode: {
          httpStatus: rmActRes.status,
          blockedBySafety: rmActJson.blockedBySafety,
          wsConfirmIntercepted: Boolean(safetyConfirmObserved),
          matchedRule: rmActJson.matchedRule ?? safetyConfirmObserved?.matchedRule ?? null,
          riskLevel: safetyConfirmObserved?.riskLevel ?? null,
        },
        auditCount,
      },
    };

    const jsonPath = path.join(QA_DIR, 'electron-lfm3-live-results.json');
    fs.writeFileSync(jsonPath, JSON.stringify(results, null, 2));
    console.log(`\n=== WAVE 20 PACKAGED ELECTRON + LFM3 LIVE PROOF: allPassed=${allPassed} ===`);
    console.log(`Saved ${jsonPath} & ${proofPngPath}`);
    if (!allPassed) process.exitCode = 1;
  } finally {
    console.log('\n=== [Cleanup] Stopping Electron, bundled daemon, Chrome, openbox, Xvfb :101, and BOTH llama-servers ===');
    try { ws?.close(); } catch {}
    try { appServer?.close(); } catch {}
    for (const { proc } of [...children].reverse()) {
      try { if (proc.exitCode === null) proc.kill('SIGTERM'); } catch {}
    }
    const dPid = findBundledDaemonPid();
    if (dPid) {
      try { process.kill(dPid, 'SIGTERM'); } catch {}
    }
    await sleep(800);
    for (const { proc } of children) {
      try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch {}
    }
    const dPidAfter = findBundledDaemonPid();
    if (dPidAfter) {
      try { process.kill(dPidAfter, 'SIGKILL'); } catch {}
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
  console.error('Wave 20 packaged Electron + LFM3 live proof FAILED:', err);
  process.exit(1);
});
