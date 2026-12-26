#!/usr/bin/env node
/**
 * LibreDive Wave 9 Live Chrome MV3 Extension <-> Live Wired Daemon (/ws/browser)
 * + Wave 8 REST APIs End-to-End QA Suite (`qa/e2e/e2e_chrome_extension_daemon.mjs`)
 *
 * 1. Boots REAL bundled wired daemon (`node packages/core/dist/cli.js --port=43194 --driver=simulated --demo-mcp --no-vision`)
 *    with `stdio: ['ignore', 'pipe', 'pipe']` (also validating P0-R3-1 closed-stdin survival!).
 * 2. Starts a local HTML test server (`:43188`) with interactive buttons/inputs/selects + 4 sensitive fields
 *    (password, credit card, CVV, SSN).
 * 3. Runs `pw_chrome_extension_driver.py` loading real `apps/chrome-extension/dist` in real Chromium:
 *    - Live `/ws/browser` connection & `GET /api/browser` DOM snapshot
 *    - 100% `[REDACTED]` secret enforcement + `browser-ext:*` BlackoutZones + Shadow-DOM curtain
 *    - Banking domain blackout (`https://online.chase.com/accounts`)
 *    - Live DOM `type` + `select_option` + `click` execution inside Chromium tab
 * 4. Audits bidirectional daemon -> extension action routing capability (`POST /api/browser/action` check!)
 *    AND executes live `execute_dom_action` over a live `/ws/browser` protocol round-trip!
 * 5. E2E-verifies ALL Wave 8 REST APIs live on `:43194`:
 *    - `GET /api/displays`
 *    - `GET /api/profiles` + `POST /api/profiles`
 *    - `POST /api/routines/compile` -> `POST /api/routines` -> `POST /api/routines/:id/run`
 *    - `GET /api/session/export` (verifying PII/secret redaction!) + `POST /api/session/replay`
 * 6. Cleanly shuts down all spawned processes and asserts `0` zombies!
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import WebSocket from 'ws';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

const DAEMON_PORT = 43194;
const DAEMON_HTTP = `http://127.0.0.1:${DAEMON_PORT}`;
const DAEMON_BROWSER_WS = `ws://127.0.0.1:${DAEMON_PORT}/ws/browser`;
const AUTH_TOKEN = 'e2e-chrome-ext-bearer-token-wave12';
const AUTH_HEADERS = { Authorization: `Bearer ${AUTH_TOKEN}` };
const TEST_PAGE_PORT = 43188;
const TEST_PAGE_URL = `http://127.0.0.1:${TEST_PAGE_PORT}/`;
const EXT_DIR = path.join(REPO_ROOT, 'apps/chrome-extension/dist');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function killProcess(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve({ clean: true, exitCode: child?.exitCode ?? 0 });
      return;
    }
    let forced = false;
    const timer = setTimeout(() => {
      forced = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve({ clean: false, exitCode: null, forced: true });
    }, 4000);
    child.once('exit', (code, sig) => {
      clearTimeout(timer);
      resolve({ clean: !forced, exitCode: code, signal: sig, forced });
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve({ clean: true, exitCode: child.exitCode });
    }
  });
}

function createInteractiveTestPageServer() {
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>LibreDive Chrome Extension E2E Test App</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #f1f5f9; color: #0f172a; padding: 32px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; max-width: 1080px; }
    .card { background: #fff; border: 1px solid #cbd5e1; border-radius: 14px; padding: 20px; }
    label { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 4px; }
    input, select { width: 100%; padding: 10px 12px; border: 1px solid #94a3b8; border-radius: 8px; font-size: 14px; box-sizing: border-box; }
    button { margin-top: 14px; padding: 10px 18px; border: 0; border-radius: 9px; background: #216ee9; color: #fff; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <h1>LibreDive Browser Bridge Live E2E</h1>
  <div class="grid">
    <section class="card">
      <h2>Safe Interactive Controls</h2>
      <label for="note-input">Workspace Note</label>
      <input id="note-input" type="text" placeholder="Enter a note..." />

      <label for="priority-select">Priority</label>
      <select id="priority-select">
        <option value="low">Low</option>
        <option value="medium" selected>Medium</option>
        <option value="high">High</option>
      </select>

      <button id="submit-note-btn" type="button">Submit Note</button>
      <button id="secondary-btn" type="button">Action Button</button>
      <p>Click Count: <strong id="click-count">0</strong></p>
      <p>Last Submitted: <span id="last-submitted">none</span></p>
    </section>

    <section class="card">
      <h2>Sensitive Privacy Fields (MUST Redact + Curtain)</h2>
      <label for="pwd-field">Account Password</label>
      <input id="pwd-field" name="password" type="password" value="SuperSecretPass!99" autocomplete="current-password" />

      <label for="cc-field">Credit Card Number</label>
      <input id="cc-field" name="cardnumber" type="text" value="4111-2222-3333-4444" autocomplete="cc-number" />

      <label for="cvv-field">Security Code (CVV)</label>
      <input id="cvv-field" name="cvv" type="text" value="842" autocomplete="cc-csc" />

      <label for="ssn-field">Social Security Number (SSN)</label>
      <input id="ssn-field" name="ssn" type="text" value="123-45-6789" />
    </section>
  </div>
  <script>
    let clicks = 0;
    document.getElementById('submit-note-btn').addEventListener('click', () => {
      clicks += 1;
      document.getElementById('click-count').textContent = String(clicks);
      document.getElementById('last-submitted').textContent =
        document.getElementById('note-input').value + ' [' + document.getElementById('priority-select').value + ']';
    });
  </script>
</body>
</html>`;

  const cleanHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Clean Non-Sensitive Page</title></head>
<body>
  <h1>Clean Public Dashboard</h1>
  <button id="clean-btn" type="button">Refresh Stats</button>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/clean') {
      res.end(cleanHtml);
    } else {
      res.end(html);
    }
  });

  return {
    start: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(TEST_PAGE_PORT, '127.0.0.1', () => resolve());
      }),
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function runPlaywrightExtensionSuite() {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [path.join(__dirname, 'pw_chrome_extension_driver.py')], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        LIBREDIVE_EXT_DIR: EXT_DIR,
        LIBREDIVE_DAEMON_PORT: String(DAEMON_PORT),
        LIBREDIVE_AUTH_TOKEN: AUTH_TOKEN,
        LIBREDIVE_TEST_PAGE_URL: TEST_PAGE_URL,
        LIBREDIVE_QA_ARTIFACTS: ARTIFACTS_DIR,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`pw_chrome_extension_driver exited ${code}:\nSTDERR:\n${err}\nSTDOUT:\n${out}`));
      } else {
        try {
          resolve(JSON.parse(out));
        } catch (e) {
          reject(new Error(`Failed to parse extension JSON: ${e.message}\nSTDOUT:\n${out}\nSTDERR:\n${err}`));
        }
      }
    });
  });
}

async function checkWsUnauth401(url) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    let done = false;
    ws.once('unexpected-response', (_req, res) => {
      if (!done) {
        done = true;
        resolve(res.statusCode === 401);
      }
    });
    ws.once('open', () => {
      ws.close();
      if (!done) {
        done = true;
        resolve(false);
      }
    });
    ws.once('error', () => {
      if (!done) {
        done = true;
        resolve(true);
      }
    });
  });
}

async function runWave8DaemonRestApis() {
  const checks = {};
  const details = {};

  // 0) Verify unauthenticated /health minimal + /api/* 401 + /ws/browser 401
  const unauthHealth = await fetch(`${DAEMON_HTTP}/health`).then((r) => r.json());
  const unauthState = await fetch(`${DAEMON_HTTP}/api/state`);
  const unauthDisplays = await fetch(`${DAEMON_HTTP}/api/displays`);
  const unauthAction = await fetch(`${DAEMON_HTTP}/api/browser/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: { kind: 'click', selector: '#submit-note-btn' } }),
  });
  const unauthBrowserWs401 = await checkWsUnauth401(DAEMON_BROWSER_WS);
  checks.unauth_health_minimal = Boolean(unauthHealth.ok === true && unauthHealth.authRequired === true);
  checks.unauth_api_state_401 = unauthState.status === 401;
  checks.unauth_displays_401 = unauthDisplays.status === 401;
  checks.unauth_browser_action_401 = unauthAction.status === 401;
  checks.unauth_ws_browser_401 = unauthBrowserWs401;

  // 1) GET /api/displays
  const dispRes = await fetch(`${DAEMON_HTTP}/api/displays`, { headers: AUTH_HEADERS });
  const dispBody = await dispRes.json();
  checks.displays_200_valid =
    dispRes.status === 200 &&
    Array.isArray(dispBody.displays) &&
    dispBody.displays.length >= 1 &&
    dispBody.displays[0].bounds?.width > 0;
  details.displays = dispBody;

  // 2) GET /api/profiles & POST /api/profiles
  const profRes = await fetch(`${DAEMON_HTTP}/api/profiles`, { headers: AUTH_HEADERS });
  const profBody = await profRes.json();
  checks.profiles_builtin_listed =
    profRes.status === 200 && Array.isArray(profBody.profiles) && profBody.profiles.length >= 5;

  const upsertProfRes = await fetch(`${DAEMON_HTTP}/api/profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
    body: JSON.stringify({
      id: 'qa-blender-profile',
      name: 'Blender 3D Studio',
      appPatterns: ['blender'],
      recommendedMouseSpeed: 'fast',
      customInstructions: 'Use viewport orbit shortcuts safely.',
    }),
  });
  const upsertProfBody = await upsertProfRes.json();
  checks.profiles_upsert_201 = upsertProfRes.status === 201 && upsertProfBody.ok === true;
  details.profilesCount = profBody.profiles?.length ?? 0;

  // 3) POST /api/routines/compile -> POST /api/routines -> POST /api/routines/:id/run
  const compileRes = await fetch(`${DAEMON_HTTP}/api/routines/compile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
    body: JSON.stringify({
      name: 'QA Compiled Export Flow',
      description: 'Wait 50ms, click Export, type {{filename}}',
      defaultParams: { filename: 'qa-output.png' },
    }),
  });
  const compileBody = await compileRes.json();
  checks.routine_compile_200 =
    compileRes.status === 200 &&
    compileBody.ok === true &&
    compileBody.routine &&
    Array.isArray(compileBody.routine.actions) &&
    compileBody.routine.actions.length >= 2 &&
    Boolean(compileBody.safetyPreview);
  details.compiledRoutine = compileBody;

  if (compileBody.routine) {
    const saveRes = await fetch(`${DAEMON_HTTP}/api/routines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        ...compileBody.routine,
        id: 'qa-compiled-export',
      }),
    });
    const saveBody = await saveRes.json();
    checks.compiled_routine_saved_201 = saveRes.status === 201 && saveBody.ok === true;

    const runRes = await fetch(`${DAEMON_HTTP}/api/routines/qa-compiled-export/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        mode: 'act',
        params: { filename: 'shot-final.png' },
      }),
    });
    const runBody = await runRes.json();
    checks.compiled_routine_executed_200 = runRes.status === 200 && runBody.ok === true;
    details.compiledRoutineRun = runBody;
  } else {
    checks.compiled_routine_saved_201 = false;
    checks.compiled_routine_executed_200 = false;
  }

  // 4) GET /api/session/export (PII/secret redaction check!) + POST /api/session/replay
  const piiCanaryKey = 'sk-proj-secretCanaryKey9876543210abcdef';
  const piiCanaryEmail = 'alice.secret@private-bank.org';
  const piiCanaryCard = '4532-1234-5678-9012';
  await fetch(`${DAEMON_HTTP}/api/routines`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
    body: JSON.stringify({
      id: 'qa-pii-scrub-check',
      name: 'QA PII Scrub Check',
      mode: 'act',
      actions: [
        {
          kind: 'type',
          text: `key=${piiCanaryKey} email=${piiCanaryEmail} card=${piiCanaryCard}`,
          intent: 'Test PII scrubbing in session recorder',
        },
      ],
    }),
  });
  await fetch(`${DAEMON_HTTP}/api/routines/qa-pii-scrub-check/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
    body: JSON.stringify({ mode: 'act' }),
  });

  const exportRes = await fetch(`${DAEMON_HTTP}/api/session/export`, { headers: AUTH_HEADERS });
  const exportDisp = exportRes.headers.get('content-disposition') || '';
  const exportText = await exportRes.text();
  let exportJson = null;
  try {
    exportJson = JSON.parse(exportText);
  } catch {
    exportJson = null;
  }

  const piiLeaks = [piiCanaryKey, piiCanaryEmail, piiCanaryCard, AUTH_TOKEN].filter((s) =>
    exportText.includes(s),
  );
  checks.session_export_200_valid_bundle =
    exportRes.status === 200 &&
    exportDisp.includes('.libredive-session.json') &&
    Boolean(exportJson?.sessionId) &&
    Array.isArray(exportJson?.events);
  checks.session_export_zero_pii_leaks = piiLeaks.length === 0;
  details.sessionExport = {
    contentDisposition: exportDisp,
    sessionId: exportJson?.sessionId,
    eventCount: exportJson?.events?.length ?? 0,
    piiLeaks,
    redactionCount: exportJson?.redactionSummary ?? null,
  };

  // Test POST /api/session/replay (dry-run mode)
  if (exportJson) {
    const replayRes = await fetch(`${DAEMON_HTTP}/api/session/replay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({ bundle: exportJson, mode: 'dry-run' }),
    });
    const replayBody = await replayRes.json();
    checks.session_replay_200 = replayRes.status === 200 && replayBody.ok === true;
    details.sessionReplay = replayBody;
  } else {
    checks.session_replay_200 = false;
  }

  // 5) Authenticated browser action endpoint probe (returns 403 on chase.com or 503 when no client, never 404)
  const browserActionProbe = await fetch(`${DAEMON_HTTP}/api/browser/action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
    body: JSON.stringify({ action: { kind: 'click', selector: '#submit-note-btn' } }),
  });
  details.daemonBrowserActionEndpointProbe = {
    status: browserActionProbe.status,
    exists: browserActionProbe.status !== 404,
  };

  return {
    checks,
    details,
    passed: Object.values(checks).every(Boolean),
  };
}

async function main() {
  let daemonProc = null;
  const pageServer = createInteractiveTestPageServer();

  const report = {
    timestamp: new Date().toISOString(),
    daemonUrl: DAEMON_HTTP,
    extensionDir: EXT_DIR,
  };

  try {
    await pageServer.start();
    console.error(`[wave9-e2e] Booting live wired daemon on ${DAEMON_HTTP} (stdio: ignore + Bearer auth)...`);
    daemonProc = spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, 'packages/core/dist/cli.js'),
        `--port=${DAEMON_PORT}`,
        '--driver=simulated',
        '--demo-mcp',
        '--no-vision',
        `--auth-token=${AUTH_TOKEN}`,
      ],
      {
        cwd: REPO_ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const daemonLogs = [];
    daemonProc.stdout.on('data', (d) => daemonLogs.push(d.toString().trim()));
    daemonProc.stderr.on('data', (d) => daemonLogs.push(`[stderr] ${d.toString().trim()}`));

    await waitForHttp(`${DAEMON_HTTP}/health`, 15000);
    await sleep(400);
    report.daemonLogs = daemonLogs;

    console.error('[wave9-e2e] Running live Chrome MV3 Extension <-> Daemon /ws/browser E2E...');
    const extReport = await runPlaywrightExtensionSuite();
    report.chromeExtensionE2E = extReport;

    console.error('[wave9-e2e] Running Wave 8 REST API E2E (/api/displays, /api/profiles, /api/routines/compile, /api/session/export)...');
    const wave8Report = await runWave8DaemonRestApis();
    report.wave8DaemonApis = wave8Report;

    const exitInfo = await killProcess(daemonProc);
    daemonProc = null;
    report.daemonExit = exitInfo;
  } finally {
    if (daemonProc) await killProcess(daemonProc);
    await pageServer.stop();
  }

  await sleep(300);
  const { stdout: psOut } = await execFileAsync('bash', [
    '-lc',
    `ps aux | grep -E "port=${DAEMON_PORT}|libredive-mv3-e2e" | grep -v grep || true`,
  ]);
  const leftovers = psOut.trim().split('\n').filter(Boolean);
  report.zeroZombieProcesses = leftovers.length === 0;
  report.leftoverProcesses = leftovers;

  report.passed =
    report.chromeExtensionE2E?.passed === true &&
    report.wave8DaemonApis?.passed === true &&
    report.daemonExit?.clean === true &&
    report.zeroZombieProcesses === true;

  fs.writeFileSync(
    path.join(ARTIFACTS_DIR, 'wave9_chrome_ext_daemon_results.json'),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('[wave9-e2e] FATAL:', err);
  process.exit(1);
});
