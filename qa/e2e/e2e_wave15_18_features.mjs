#!/usr/bin/env node
/**
 * LibreDive Wave 19C — Suite 6 Master E2E Regression (`qa/e2e/e2e_wave15_18_features.mjs`)
 *
 * Covers ALL Wave 15–18 features end-to-end against a live hardened daemon (`:43194`,
 * isolated temp HOME/LIBREDIVE_HOME, env-only LIBREDIVE_AUTH_TOKEN, zero argv token):
 *
 * 1. Guide Mode Visual Sketch Shapes (`?scene=guide_spotlight&clean=1` — spotlight, circle,
 *    underline, paired callout arrow) rendered in Playwright Chromium with 0 console/page errors.
 * 2. Settings Tab 2 One-Click "Auto-Discover Local & Env" -> live authenticated
 *    `GET /api/providers/discover` (200) -> "Apply Recommended" -> `POST /api/providers/auto-apply` (200)
 *    with 0 canary cloud env secret bytes leaked in DOM, localStorage, or HTTP.
 * 3. Compiled `@libredive/cli` (`packages/cli/dist/bin.js`) against live daemon `:43194`:
 *    - `providers discover --json` (detects 4 canary cloud env vars, 0 leaks)
 *    - `providers test --all-local --json` (probes all 10 local runtimes incl. `llama-cpp-vl`)
 *    - `init --auto --json` (writes `0600` `$HOME/.libredive/config.json`, 0 leaks)
 *    - `arena --json` (10/10 LibreDive-Arena tasks PASSED)
 *    Plus auth checks: unauth `/api/state`, `/api/status`, `/api/providers/discover`,
 *    `/api/providers/auto-apply` -> `401`, `/health` minimal, `/proc/<pid>/cmdline` zero token.
 * 4. Real Chrome MV3 Extension `apps/chrome-extension/scripts/verify-chromium.py`
 *    (One-Click Push Page Snapshot + dynamic custom blackout domain toggle).
 * 5. Clean teardown: stops Vite (`:43192`) & daemon (`:43194`), removes temp HOME, verifies 0 zombies.
 */

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

const DAEMON_PORT = 43194;
const DAEMON_HTTP = `http://127.0.0.1:${DAEMON_PORT}`;
const DAEMON_WS = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
const SANDBOX_PORT = 43192;
const SANDBOX_URL = `http://127.0.0.1:${SANDBOX_PORT}`;

const AUTH_TOKEN = `e2e-w1518-${randomBytes(16).toString('hex')}`;
const AUTH_HEADERS = { Authorization: `Bearer ${AUTH_TOKEN}` };

const CANARY_ENV = {
  OPENAI_API_KEY: `sk-proj-w1518-openai-${randomBytes(6).toString('hex')}`,
  ANTHROPIC_API_KEY: `sk-ant-w1518-anthropic-${randomBytes(6).toString('hex')}`,
  GROQ_API_KEY: `gsk_w1518_groq_${randomBytes(6).toString('hex')}`,
  OPENROUTER_API_KEY: `sk-or-v1-w1518-or-${randomBytes(6).toString('hex')}`,
};
const ALL_CANARIES = [...Object.values(CANARY_ENV), AUTH_TOKEN];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 15_000) {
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

function findLeaks(source, text) {
  if (!text) return [];
  const found = [];
  for (const s of ALL_CANARIES) {
    if (text.includes(s)) found.push(`${source}:${s.slice(0, 18)}`);
  }
  return found;
}

function runSubprocess(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(cmd, args, {
      cwd: opts.cwd ?? REPO_ROOT,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }, opts.timeoutMs ?? 60_000);
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, durationMs: Date.now() - start, stdout, stderr });
    });
  });
}

async function runPlaywrightPart() {
  const res = await runSubprocess('python3', [path.join(__dirname, 'pw_wave15_18_driver.py')], {
    timeoutMs: 90_000,
    env: {
      ...process.env,
      LIBREDIVE_SANDBOX_URL: SANDBOX_URL,
      LIBREDIVE_DAEMON_HTTP: DAEMON_HTTP,
      LIBREDIVE_DAEMON_WS: DAEMON_WS,
      LIBREDIVE_AUTH_TOKEN: AUTH_TOKEN,
      LIBREDIVE_CANARY_SECRETS: JSON.stringify(Object.values(CANARY_ENV)),
      LIBREDIVE_QA_ARTIFACTS: ARTIFACTS_DIR,
    },
  });
  if (res.code !== 0) {
    throw new Error(`pw_wave15_18_driver exited ${res.code}:\nSTDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
  }
  return JSON.parse(res.stdout);
}

async function runDaemonAuthAndCliChecks(daemonPid, tmpHome) {
  const checks = {};
  const details = {};
  const leaks = [];

  // 1) Process hygiene (/proc/<pid>/cmdline has ZERO --auth-token & ZERO token/canary bytes)
  let cmdline = '';
  try {
    cmdline = fs.readFileSync(`/proc/${daemonPid}/cmdline`, 'utf8').replace(/\0/g, ' ');
  } catch {
    cmdline = '';
  }
  checks.daemon_cmdline_zero_token =
    !cmdline.includes('--auth-token') && !cmdline.includes(AUTH_TOKEN) && findLeaks('cmdline', cmdline).length === 0;

  // 2) Auth enforcement checks
  const unauthHealth = await fetch(`${DAEMON_HTTP}/health`).then((r) => r.json());
  const unauthState = await fetch(`${DAEMON_HTTP}/api/state`);
  const unauthStatus = await fetch(`${DAEMON_HTTP}/api/status`);
  const unauthDiscover = await fetch(`${DAEMON_HTTP}/api/providers/discover`);
  const unauthAutoApply = await fetch(`${DAEMON_HTTP}/api/providers/auto-apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ presetId: 'free-local-lfm3-omni' }),
  });
  const authStatusRes = await fetch(`${DAEMON_HTTP}/api/status`, { headers: AUTH_HEADERS });
  const authStatusText = await authStatusRes.text();
  leaks.push(...findLeaks('GET /api/status', authStatusText));
  const authStatusJson = JSON.parse(authStatusText);

  checks.unauth_health_minimal = Boolean(unauthHealth?.ok === true && unauthHealth?.authRequired === true);
  checks.unauth_api_state_401 = unauthState.status === 401;
  checks.unauth_api_status_401 = unauthStatus.status === 401;
  checks.unauth_api_discover_401 = unauthDiscover.status === 401;
  checks.unauth_api_auto_apply_401 = unauthAutoApply.status === 401;
  checks.auth_api_status_200 = Boolean(
    authStatusRes.status === 200 && authStatusJson.ok === true && authStatusJson.daemonConnected === true,
  );

  // 3) Compiled CLI (`packages/cli/dist/bin.js`) against live daemon :43194
  const cliBin = path.join(REPO_ROOT, 'packages/cli/dist/bin.js');
  const cliEnv = {
    ...process.env,
    HOME: tmpHome,
    LIBREDIVE_HOME: path.join(tmpHome, '.libredive'),
    LIBREDIVE_AUTH_TOKEN: AUTH_TOKEN,
    ...CANARY_ENV,
  };

  // 3a) `providers discover --json`
  const discRun = await runSubprocess(
    process.execPath,
    [cliBin, 'providers', 'discover', '--url', DAEMON_HTTP, '--json'],
    { env: cliEnv, timeoutMs: 20_000 },
  );
  leaks.push(...findLeaks('cli:providers-discover:stdout', discRun.stdout));
  leaks.push(...findLeaks('cli:providers-discover:stderr', discRun.stderr));
  let discJson = null;
  try {
    discJson = JSON.parse(discRun.stdout);
  } catch {
    discJson = null;
  }
  const cloudDetectedCount =
    discJson?.configuredCloudCount ??
    (Array.isArray(discJson?.cloudEnv)
      ? discJson.cloudEnv.filter((c) => c.configured).length
      : 0);
  const recPresetId = discJson?.recommendedPreset?.presetId ?? discJson?.recommendedPreset?.id ?? null;
  checks.cli_providers_discover_json = Boolean(
    discRun.code === 0 && discJson && cloudDetectedCount >= 4 && Boolean(recPresetId),
  );
  details.cliDiscover = {
    code: discRun.code,
    durationMs: discRun.durationMs,
    cloudDetectedCount,
    recommendedPreset: recPresetId,
  };

  // 3b) `providers test --all-local --json` (must probe all 10 local runtimes incl. llama-cpp-vl)
  const testLocalRun = await runSubprocess(
    process.execPath,
    [cliBin, 'providers', 'test', '--all-local', '--url', DAEMON_HTTP, '--timeout', '300', '--json'],
    { env: cliEnv, timeoutMs: 25_000 },
  );
  leaks.push(...findLeaks('cli:providers-test:stdout', testLocalRun.stdout));
  leaks.push(...findLeaks('cli:providers-test:stderr', testLocalRun.stderr));
  let testLocalJson = null;
  try {
    testLocalJson = JSON.parse(testLocalRun.stdout);
  } catch {
    testLocalJson = null;
  }
  const probedResults = Array.isArray(testLocalJson?.results)
    ? testLocalJson.results
    : Array.isArray(testLocalJson)
      ? testLocalJson
      : [];
  const probedIds = probedResults.map((r) => r.providerId || r.id);
  checks.cli_providers_test_all_local_10 = Boolean(
    testLocalRun.code === 0 &&
      probedIds.length === 10 &&
      probedIds.includes('llama-cpp-local') &&
      probedIds.includes('llama-cpp-vl'),
  );
  details.cliTestAllLocal = {
    code: testLocalRun.code,
    durationMs: testLocalRun.durationMs,
    probedCount: probedIds.length,
    probedIds,
  };

  // 3c) `init --auto --json` (writes 0600 `$HOME/.libredive/config.json`)
  const initRun = await runSubprocess(
    process.execPath,
    [cliBin, 'init', '--auto', '--url', DAEMON_HTTP, '--json'],
    { env: cliEnv, timeoutMs: 20_000 },
  );
  leaks.push(...findLeaks('cli:init-auto:stdout', initRun.stdout));
  leaks.push(...findLeaks('cli:init-auto:stderr', initRun.stderr));
  let initJson = null;
  try {
    initJson = JSON.parse(initRun.stdout);
  } catch {
    initJson = null;
  }
  const configPath = path.join(tmpHome, '.libredive', 'config.json');
  const configExists = fs.existsSync(configPath);
  const configMode = configExists ? fs.statSync(configPath).mode & 0o777 : null;
  if (configExists) {
    leaks.push(...findLeaks('config.json', fs.readFileSync(configPath, 'utf8')));
  }
  checks.cli_init_auto_0600 = Boolean(
    initRun.code === 0 && initJson && configExists && configMode === 0o600,
  );
  details.cliInitAuto = {
    code: initRun.code,
    durationMs: initRun.durationMs,
    configExists,
    configModeOctal: configMode !== null ? `0${configMode.toString(8)}` : null,
  };

  // 3d) `arena --json` (10/10 tasks passed)
  const arenaRun = await runSubprocess(
    process.execPath,
    [cliBin, 'arena', '--json'],
    { env: cliEnv, timeoutMs: 60_000 },
  );
  leaks.push(...findLeaks('cli:arena:stdout', arenaRun.stdout));
  leaks.push(...findLeaks('cli:arena:stderr', arenaRun.stderr));
  let arenaJson = null;
  try {
    arenaJson = JSON.parse(arenaRun.stdout);
  } catch {
    arenaJson = null;
  }
  const arenaPassed = arenaJson?.tasksPassed ?? arenaJson?.summary?.passedTasks ?? 0;
  const arenaTotal = arenaJson?.tasksTotal ?? arenaJson?.summary?.totalTasks ?? 0;
  checks.cli_arena_10_of_10 = Boolean(
    arenaRun.code === 0 && arenaJson?.allPassed === true && arenaTotal === 10 && arenaPassed === 10,
  );
  details.cliArena = {
    code: arenaRun.code,
    durationMs: arenaRun.durationMs,
    passedTasks: arenaPassed,
    totalTasks: arenaTotal,
  };

  checks.zero_secret_leaks_cli_and_http = leaks.length === 0;

  return {
    checks,
    details,
    leaks,
    passed: Object.values(checks).every(Boolean),
  };
}

async function runChromeExtensionVerifyScript() {
  const scriptPath = path.join(REPO_ROOT, 'apps/chrome-extension/scripts/verify-chromium.py');
  const res = await runSubprocess('python3', [scriptPath], { timeoutMs: 60_000 });
  const out = `${res.stdout}\n${res.stderr}`;
  const checks = {
    verify_chromium_exit_0: res.code === 0 && !res.timedOut,
    one_click_push_snapshot_verified: out.includes('One-Click Push Page Snapshot verified'),
    dynamic_custom_blackout_domain_verified: out.includes(
      'Dynamic custom blackout domain add/remove verified live in Chromium',
    ),
    all_mv3_verifications_passed: out.includes('ALL CHROMIUM MV3 EXTENSION VERIFICATIONS PASSED!'),
  };
  return {
    checks,
    durationMs: res.durationMs,
    stdoutTail: res.stdout.trim().split('\n').slice(-12),
    stderrTail: res.stderr.trim().split('\n').slice(-6),
    passed: Object.values(checks).every(Boolean),
  };
}

async function main() {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'libredive-w1518-e2e-'));
  const tokenFilePath = path.join(tmpHome, '.libredive', 'daemon-token');
  let daemonProc = null;
  let sandboxProc = null;

  const report = {
    timestamp: new Date().toISOString(),
    daemonUrl: DAEMON_HTTP,
    sandboxUrl: SANDBOX_URL,
  };

  try {
    console.error(`[w15-18-e2e] Booting live hardened daemon on ${DAEMON_HTTP} (isolated HOME=${tmpHome})...`);
    daemonProc = spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, 'packages/core/dist/cli.js'),
        `--port=${DAEMON_PORT}`,
        '--driver=simulated',
        '--demo-mcp',
        '--no-vision',
        `--token-file=${tokenFilePath}`,
      ],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          HOME: tmpHome,
          LIBREDIVE_HOME: path.join(tmpHome, '.libredive'),
          LIBREDIVE_AUTH_TOKEN: AUTH_TOKEN,
          ...CANARY_ENV,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const daemonLogs = [];
    daemonProc.stdout.on('data', (d) => daemonLogs.push(d.toString().trim()));
    daemonProc.stderr.on('data', (d) => daemonLogs.push(`[stderr] ${d.toString().trim()}`));
    await waitForHttp(`${DAEMON_HTTP}/health`, 15_000);
    await sleep(400);

    console.error(`[w15-18-e2e] Starting web-sandbox preview on ${SANDBOX_URL}...`);
    sandboxProc = spawn(
      path.join(REPO_ROOT, 'node_modules/.bin/vite'),
      ['preview', '--host', '127.0.0.1', '--port', String(SANDBOX_PORT), '--strictPort'],
      {
        cwd: path.join(REPO_ROOT, 'apps/web-sandbox'),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    await waitForHttp(SANDBOX_URL, 15_000);

    console.error('[w15-18-e2e] Running Playwright (guide_spotlight + live Auto-Discover UI), CLI checks, & MV3 verify-chromium.py...');
    const pwReport = await runPlaywrightPart();
    const cliReport = await runDaemonAuthAndCliChecks(daemonProc.pid, tmpHome);
    const mv3Report = await runChromeExtensionVerifyScript();

    const daemonLogLeaks = findLeaks('daemonLogs', daemonLogs.join('\n'));
    report.playwright = pwReport;
    report.cliAndDaemon = cliReport;
    report.chromeMv3Verify = mv3Report;
    report.daemonLogLeaks = daemonLogLeaks;
    report.daemonLogs = daemonLogs;
  } finally {
    console.error('[w15-18-e2e] Cleaning up Vite, daemon, and temp HOME...');
    await killTree(sandboxProc);
    const daemonExit = await killTree(daemonProc);
    report.daemonExit = daemonExit;
    try {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  await sleep(300);
  const { stdout: psOut } = await execFileAsync('bash', [
    '-lc',
    `ps aux | grep -E "port=${DAEMON_PORT}|port ${SANDBOX_PORT}|libredive-chrome-profile" | grep -v grep || true`,
  ]);
  const leftovers = psOut.trim().split('\n').filter(Boolean);
  report.zeroZombieProcesses = leftovers.length === 0;
  report.leftoverProcesses = leftovers;
  report.tempDirRemoved = !fs.existsSync(tmpHome);

  report.passed =
    report.playwright?.passed === true &&
    report.cliAndDaemon?.passed === true &&
    report.chromeMv3Verify?.passed === true &&
    (report.daemonLogLeaks || []).length === 0 &&
    report.zeroZombieProcesses === true &&
    report.tempDirRemoved === true;

  fs.writeFileSync(
    path.join(ARTIFACTS_DIR, 'wave15_18_features_e2e_results.json'),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));

  if (!report.passed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[w15-18-e2e] FATAL:', err);
  process.exit(1);
});
