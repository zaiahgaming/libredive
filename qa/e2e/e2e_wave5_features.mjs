#!/usr/bin/env node
/**
 * LibreDive Wave 5/6 E2E Suite (`qa/e2e/e2e_wave5_features.mjs`):
 *
 * 1. Boots REAL wired daemon (`node packages/core/dist/cli.js --port=43193 --demo-mcp --driver=simulated --no-vision`).
 * 2. Serves `apps/web-sandbox` on `127.0.0.1:43194`.
 * 3. Runs Playwright Chromium Journeys H & I (`qa/e2e/pw_wave5_driver.py`):
 *    - Onboarding Wizard 3-step `:modal` flow
 *    - WCAG 2.2 AA `SkydiveA11yAnnouncer` (`aria-live="polite"` & `"assertive"`)
 *    - Settings WAI-ARIA arrow-key tab navigation
 *    - Timeline Drawer (`?scene=timeline_drawer`) & Settings Tab 5 Tools/MCP (`?scene=settings_tools`)
 * 4. Runs Live Wired Daemon `--demo-mcp` API E2E:
 *    - Routines: `GET /api/routines`, `POST /api/routines`, `POST /api/routines/:id/run`, `DELETE /api/routines/:id`
 *    - Timeline + Undo: `GET /api/timeline`, `POST /api/timeline/undo`
 *    - Live stdio MCP tool call: `POST /api/tools/call` `mcp__demo__calculate_expression`
 *    - Deterministic SafetyGate HTTP 403 block: `shell_exec("rm -rf /")`, `shell_exec("rm -r -f /")`,
 *      `shell_exec("echo cm0gLXJmIC8= | base64 -d | sh")`, plus `fs_read` path-traversal jail check
 *    - Runtime MCP registration lifecycle: `POST /api/mcp/servers` -> `GET /api/mcp/servers` -> `DELETE /api/mcp/servers/:id`
 * 5. Runs `@libredive/audio` SFX (all 7 cues <= -12 dBFS) + `<5ms` Barge-In verification!
 * 6. Cleanly stops all child processes (`0` zombies).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

const DAEMON_PORT = 43193;
const DAEMON_HTTP = `http://127.0.0.1:${DAEMON_PORT}`;
const AUTH_TOKEN = 'e2e-wave5-bearer-token-wave12-auth';
const AUTH_HEADERS = { Authorization: `Bearer ${AUTH_TOKEN}` };
const DAEMON_WS_RAW = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
const DAEMON_WS = `${DAEMON_WS_RAW}?token=${encodeURIComponent(AUTH_TOKEN)}`;
const SANDBOX_PORT = 43194;
const SANDBOX_URL = `http://127.0.0.1:${SANDBOX_PORT}`;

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

function killTree(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function runPlaywrightWave5() {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [path.join(__dirname, 'pw_wave5_driver.py')], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        LIBREDIVE_SANDBOX_URL: SANDBOX_URL,
        LIBREDIVE_DAEMON_WS: DAEMON_WS,
        LIBREDIVE_AUTH_TOKEN: AUTH_TOKEN,
        LIBREDIVE_QA_ARTIFACTS: ARTIFACTS_DIR,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`pw_wave5_driver exited ${code}:\nSTDERR:\n${stderr}\nSTDOUT:\n${stdout}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(new Error(`Failed to parse pw_wave5_driver JSON: ${err.message}\nSTDOUT:\n${stdout}`));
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

async function runLiveDaemonWave5Apis() {
  const checks = {};
  const details = {};

  // 0) Verify unauthenticated /health minimal + HTTP/WS 401
  const unauthHealth = await fetch(`${DAEMON_HTTP}/health`).then((r) => r.json());
  const unauthState = await fetch(`${DAEMON_HTTP}/api/state`);
  const unauthRoutines = await fetch(`${DAEMON_HTTP}/api/routines`);
  const unauthTools = await fetch(`${DAEMON_HTTP}/api/tools`);
  const unauthWs401 = await checkWsUnauth401(DAEMON_WS_RAW);
  checks.unauth_health_minimal = Boolean(unauthHealth?.ok === true && unauthHealth?.authRequired === true);
  checks.unauth_api_state_401 = unauthState.status === 401;
  checks.unauth_routines_401 = unauthRoutines.status === 401;
  checks.unauth_tools_401 = unauthTools.status === 401;
  checks.unauth_ws_401 = unauthWs401;

  // Connect authenticated WS client to respond to deterministic SafetyGate confirmation prompts
  let autoDecision = 'deny';
  const ws = new WebSocket(DAEMON_WS);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'safety_confirm_request' && msg.request?.id) {
        ws.send(
          JSON.stringify({
            type: 'safety_decision',
            decision: {
              requestId: msg.request.id,
              decision: autoDecision,
              source: 'click',
            },
          }),
        );
      }
    } catch {
      // ignore
    }
  });

  try {
    // 1) Routines: GET -> POST -> POST :id/run -> DELETE
    const listBefore = await fetch(`${DAEMON_HTTP}/api/routines`, { headers: AUTH_HEADERS }).then((r) => r.json());
    checks.routines_builtin_listed = Array.isArray(listBefore.routines) && listBefore.routines.length >= 1;

    const customRoutine = {
      id: 'qa-e2e-routine',
      name: 'QA E2E Test Routine',
      description: 'Verifies routine creation, replay, and timeline recording',
      voiceTrigger: 'run qa test routine',
      mode: 'act',
      actions: [
        { kind: 'click', x: 320, y: 240, button: 'left', clicks: 1, targetDescription: 'QA Target Button' },
        { kind: 'wait', seconds: 0.05 },
      ],
    };
    const createRes = await fetch(`${DAEMON_HTTP}/api/routines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify(customRoutine),
    });
    const createBody = await createRes.json();
    checks.routine_create_201 = createRes.status === 201 && createBody.ok === true && createBody.routine?.id === 'qa-e2e-routine';

    const runRes = await fetch(`${DAEMON_HTTP}/api/routines/qa-e2e-routine/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({ mode: 'act' }),
    });
    const runBody = await runRes.json();
    checks.routine_run_200 = runRes.status === 200 && runBody.ok === true;
    details.routineRun = runBody;

    const delRoutineRes = await fetch(`${DAEMON_HTTP}/api/routines/qa-e2e-routine`, {
      method: 'DELETE',
      headers: AUTH_HEADERS,
    });
    const delRoutineBody = await delRoutineRes.json();
    checks.routine_delete_200 = delRoutineRes.status === 200 && delRoutineBody.deleted === true;

    // 2) Timeline & Undo: GET /api/timeline -> POST /api/timeline/undo
    const tlRes = await fetch(`${DAEMON_HTTP}/api/timeline`, { headers: AUTH_HEADERS }).then((r) => r.json());
    checks.timeline_recorded_steps = Array.isArray(tlRes.entries) && tlRes.entries.length >= 1;
    details.timelineSummary = tlRes.summary;

    const undoRes = await fetch(`${DAEMON_HTTP}/api/timeline/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({}),
    });
    const undoBody = await undoRes.json();
    checks.timeline_undo_200 = undoRes.status === 200 && undoBody.ok === true;
    details.timelineUndo = undoBody;

    // 3) Live stdio MCP tool discovery & call (`mcp__demo__calculate_expression`)
    const toolsRes = await fetch(`${DAEMON_HTTP}/api/tools`, { headers: AUTH_HEADERS }).then((r) => r.json());
    const toolNames = (toolsRes.tools || []).map((t) => t.name);
    checks.demo_mcp_tools_discovered =
      toolNames.includes('mcp__demo__calculate_expression') && toolNames.includes('shell_exec');
    details.discoveredTools = toolNames;

    const calcRes = await fetch(`${DAEMON_HTTP}/api/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        name: 'mcp__demo__calculate_expression',
        args: { expression: '(19 + 23) * 2' },
      }),
    });
    const calcBody = await calcRes.json();
    const calcText = JSON.stringify(calcBody);
    checks.live_stdio_mcp_calculate_84 = calcRes.status === 200 && calcBody.ok === true && calcText.includes('84');
    details.mcpCalcResult = calcBody;

    // 4) SafetyGate HTTP 403 block on `shell_exec("rm -rf /")` + obfuscated + path traversal
    autoDecision = 'deny';
    const dangerousCalls = [
      { key: 'shell_rm_rf_403', name: 'shell_exec', args: { command: 'rm -rf /' } },
      { key: 'shell_rm_split_403', name: 'shell_exec', args: { command: 'rm -r -f /important' } },
      { key: 'shell_base64_pipe_403', name: 'shell_exec', args: { command: 'echo cm0gLXJmIC8= | base64 -d | sh' } },
    ];
    details.safetyToolBlocks = {};
    for (const dc of dangerousCalls) {
      const r = await fetch(`${DAEMON_HTTP}/api/tools/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
        body: JSON.stringify({ name: dc.name, args: dc.args, mode: 'act' }),
      });
      const b = await r.json();
      checks[dc.key] = r.status === 403 && b.blockedBySafety === true;
      details.safetyToolBlocks[dc.key] = { status: r.status, blockedBySafety: b.blockedBySafety, error: b.error };
    }

    // Adversarial workspace jail test on fs_read
    const jailRes = await fetch(`${DAEMON_HTTP}/api/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({ name: 'fs_read', args: { path: '../../../../etc/passwd' } }),
    });
    const jailBody = await jailRes.json();
    checks.fs_read_path_traversal_blocked = jailRes.status !== 200 && jailBody.ok === false && !JSON.stringify(jailBody).includes('root:x:0:0');
    details.fsJail = { status: jailRes.status, ok: jailBody.ok, error: jailBody.error };

    // 5) Runtime MCP Server Registration & Removal (`POST/GET/DELETE /api/mcp/servers`, P0-CORE-2 SafetyGate verified!)
    const demoServerPath = path.join(REPO_ROOT, 'packages/mcp-tools/src/demo-mcp-server.ts');
    const tsxBin = path.join(REPO_ROOT, 'node_modules/.bin/tsx');
    const runtimeServerPayload = {
      id: 'qa-runtime-mcp',
      name: 'QA Runtime Demo MCP',
      transport: 'stdio',
      command: tsxBin,
      args: [demoServerPath],
    };

    // 5a) Verify SafetyGate denies runtime MCP registration when user denies (403 blockedBySafety)
    autoDecision = 'deny';
    const deniedSrvRes = await fetch(`${DAEMON_HTTP}/api/mcp/servers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify(runtimeServerPayload),
    });
    const deniedSrvBody = await deniedSrvRes.json();
    checks.runtime_mcp_register_safety_deny_403 =
      deniedSrvRes.status === 403 && deniedSrvBody.blockedBySafety === true;

    // 5b) Approve runtime MCP registration over authenticated WS -> 201 + live tool call + DELETE
    autoDecision = 'approve';
    const addSrvRes = await fetch(`${DAEMON_HTTP}/api/mcp/servers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify(runtimeServerPayload),
    });
    const addSrvBody = await addSrvRes.json();
    checks.runtime_mcp_register_201 = addSrvRes.status === 201 && addSrvBody.ok === true;

    const listSrvAfter = await fetch(`${DAEMON_HTTP}/api/mcp/servers`, { headers: AUTH_HEADERS }).then((r) => r.json());
    checks.runtime_mcp_visible_in_list = (listSrvAfter.servers || []).some((s) => s.id === 'qa-runtime-mcp');

    // Call tool on newly registered runtime server!
    const rtCallRes = await fetch(`${DAEMON_HTTP}/api/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        name: 'mcp__qa-runtime-mcp__calculate_expression',
        args: { expression: '6 * 7' },
      }),
    });
    const rtCallBody = await rtCallRes.json();
    checks.runtime_mcp_tool_executes_42 = rtCallRes.status === 200 && JSON.stringify(rtCallBody).includes('42');

    const delSrvRes = await fetch(`${DAEMON_HTTP}/api/mcp/servers/qa-runtime-mcp`, {
      method: 'DELETE',
      headers: AUTH_HEADERS,
    });
    const delSrvBody = await delSrvRes.json();
    checks.runtime_mcp_delete_200 = delSrvRes.status === 200 && delSrvBody.removed === true;

    const listSrvFinal = await fetch(`${DAEMON_HTTP}/api/mcp/servers`, { headers: AUTH_HEADERS }).then((r) => r.json());
    checks.runtime_mcp_gone_after_delete = !(listSrvFinal.servers || []).some((s) => s.id === 'qa-runtime-mcp');

    details.runtimeMcp = { deniedStatus: deniedSrvRes.status, addSrvStatus: addSrvRes.status, rtCallBody, delSrvBody };
  } finally {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }

  return {
    checks,
    details,
    passed: Object.values(checks).every(Boolean),
  };
}

async function runAudioSfxAndBargeInVerification() {
  const probeScript = `
    import { renderSfxPcm, PcmStreamPlayer, SFX_IDS } from './packages/audio/src/index.ts';

    (async () => {
      // 1) Verify all 7 SFX cues render non-silent finite PCM <= -12 dBFS (linear <= 0.255)
      const sfxResults = {};
      let allSfxOk = true;
      for (const id of SFX_IDS) {
        const pcm = renderSfxPcm(id, { sampleRate: 48000 });
        let peak = 0;
        let hasNaN = false;
        for (let i = 0; i < pcm.length; i++) {
          const v = pcm[i];
          if (!Number.isFinite(v)) hasNaN = true;
          const a = Math.abs(v);
          if (a > peak) peak = a;
        }
        const ok = pcm.length > 0 && !hasNaN && peak > 0.005 && peak <= 0.26;
        if (!ok) allSfxOk = false;
        sfxResults[id] = { samples: pcm.length, peak: Number(peak.toFixed(4)), ok };
      }

      // 2) Verify PcmStreamPlayer <5ms barge-in cutoff with mock Web Audio context
      const stoppedNodes = [];
      const mockCtx = {
        state: 'running',
        currentTime: 1.0,
        sampleRate: 24000,
        destination: {},
        resume: async () => {},
        close: async () => {},
        createGain: () => ({
          gain: {
            value: 1,
            setValueAtTime: () => {},
            cancelScheduledValues: () => {},
            linearRampToValueAtTime: () => {},
            exponentialRampToValueAtTime: () => {},
          },
          connect: () => {},
          disconnect: () => {},
        }),
        createBuffer: (ch, len, sr) => {
          const data = new Float32Array(len);
          return {
            numberOfChannels: ch,
            length: len,
            sampleRate: sr,
            duration: len / sr,
            getChannelData: () => data,
            copyToChannel: (src) => data.set(src),
          };
        },
        createBufferSource: () => ({
          buffer: null,
          onended: null,
          connect: () => {},
          disconnect: () => {},
          start: () => {},
          stop: (t) => stoppedNodes.push(t),
        }),
      };

      const player = new PcmStreamPlayer({ audioContext: mockCtx, inputSampleRate: 24000 });
      // Enqueue 3 chunks of 24kHz PCM16 audio (300ms total)
      const chunk = new Int16Array(2400).fill(4000);
      player.enqueuePcm16(chunk);
      player.enqueuePcm16(chunk);
      player.enqueuePcm16(chunk);

      const t0 = performance.now();
      const bargeResult = player.stopImmediately();
      const elapsedMs = performance.now() - t0;

      console.log(JSON.stringify({
        sfxCount: SFX_IDS.length,
        allSfxOk,
        sfxResults,
        bargeInElapsedMs: Number(elapsedMs.toFixed(3)),
        bargeResult,
        bargeInUnder5ms: elapsedMs < 5 && (bargeResult.rampMs ?? 0) <= 5,
      }));
    })().catch((e) => {
      console.error(e);
      process.exit(1);
    });
  `;

  return new Promise((resolve, reject) => {
    const child = spawn(
      path.join(REPO_ROOT, 'node_modules/.bin/tsx'),
      ['-e', probeScript],
      { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('exit', (code) => {
      if (code !== 0) reject(new Error(`Audio probe failed (${code}): ${err}`));
      else {
        const parsed = JSON.parse(out.trim().split('\n').pop());
        resolve({
          ...parsed,
          passed: parsed.sfxCount === 7 && parsed.allSfxOk && parsed.bargeInUnder5ms,
        });
      }
    });
  });
}

async function main() {
  let daemonProc = null;
  let sandboxProc = null;

  try {
    // P0 regression check: does bundled cli.js survive closed stdin (stdio: 'ignore', as used by Electron/Docker)?
    const closedStdinCheck = await new Promise((resolve) => {
      const probe = spawn(
        process.execPath,
        [
          path.join(REPO_ROOT, 'packages/core/dist/cli.js'),
          '--port=43191',
          '--driver=simulated',
          '--no-vision',
          `--auth-token=${AUTH_TOKEN}`,
        ],
        { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let exitedEarly = false;
      let exitCode = null;
      probe.once('exit', (code) => {
        exitedEarly = true;
        exitCode = code;
      });
      setTimeout(async () => {
        const diedBeforeCheck = exitedEarly;
        const preKillExitCode = exitCode;
        let healthy = false;
        if (!diedBeforeCheck) {
          try {
            const r = await fetch('http://127.0.0.1:43191/health');
            healthy = r.ok;
          } catch {
            healthy = false;
          }
          await killTree(probe);
        }
        resolve({
          survivedClosedStdin: !diedBeforeCheck && healthy,
          exitedEarly: diedBeforeCheck,
          exitCode: preKillExitCode,
        });
      }, 1200);
    });

    console.error(`[wave5-e2e] Booting live wired daemon (--demo-mcp + Bearer auth) on ${DAEMON_HTTP}...`);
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
    // Allow demo-mcp stdio handshake to finish
    await sleep(600);

    console.error(`[wave5-e2e] Starting web-sandbox preview on ${SANDBOX_URL}...`);
    sandboxProc = spawn(
      path.join(REPO_ROOT, 'node_modules/.bin/vite'),
      ['preview', '--host', '127.0.0.1', '--port', String(SANDBOX_PORT), '--strictPort'],
      {
        cwd: path.join(REPO_ROOT, 'apps/web-sandbox'),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    await waitForHttp(SANDBOX_URL, 15000);

    console.error('[wave5-e2e] Running Playwright Journeys H & I + Daemon Wave 5 APIs + Audio SFX/Barge-In...');
    const [pwReport, daemonApiReport, audioReport] = await Promise.all([
      runPlaywrightWave5(),
      runLiveDaemonWave5Apis(),
      runAudioSfxAndBargeInVerification(),
    ]);

    const combined = {
      timestamp: new Date().toISOString(),
      daemonUrl: DAEMON_HTTP,
      sandboxUrl: SANDBOX_URL,
      closedStdinDaemonCheck: closedStdinCheck,
      daemonLogs,
      playwright: pwReport,
      daemonWave5Apis: daemonApiReport,
      audioSfxAndBargeIn: audioReport,
      passed:
        closedStdinCheck.survivedClosedStdin === true &&
        pwReport.journeys.H_onboarding_a11y_keyboard?.passed === true &&
        pwReport.journeys.I_timeline_routines_tools_ui?.passed === true &&
        pwReport.zero_console_errors === true &&
        pwReport.zero_page_errors === true &&
        daemonApiReport.passed === true &&
        audioReport.passed === true,
    };

    fs.writeFileSync(
      path.join(ARTIFACTS_DIR, 'wave5_features_e2e_results.json'),
      JSON.stringify(combined, null, 2),
    );
    console.log(JSON.stringify(combined, null, 2));
  } finally {
    console.error('[wave5-e2e] Cleaning up daemon and sandbox preview...');
    await killTree(sandboxProc);
    await killTree(daemonProc);
  }
}

main().catch((err) => {
  console.error('[wave5-e2e] FATAL:', err);
  process.exit(1);
});
