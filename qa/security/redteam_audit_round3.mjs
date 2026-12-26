#!/usr/bin/env node
/**
 * LibreDive Wave 18 — Security Red-Team Round 3 Verification Suite (Wave 15–17 Surfaces)
 *
 * Spawns the real compiled `packages/core/dist/cli.js` daemon on isolated port 43198
 * with an isolated temp HOME/LIBREDIVE_HOME and synthetic canary env secrets (ZERO
 * CLI `--auth-token` args; never touches :43120, :43197, or :9931).
 *
 * Verifies:
 *   1. /proc/<pid>/cmdline secret hygiene (zero --auth-token, zero bearer token, zero canary API keys)
 *   2. GET /api/status (401, 401 ?token=, 403 evil Origin/Host, 200 authed, 0 secret bytes)
 *   3. GET /api/providers/discover (401, 401 ?token=, 403 evil Origin/Host, 200 authed,
 *      detects configured cloud env vars with 0 canary secret bytes leaked)
 *   4. POST /api/providers/auto-apply (401, 403 evil Origin/Host, 415 text/plain,
 *      400 invalid presetId, 400 malformed JSON, 200 valid apply, 0 secret bytes)
 *   5. POST /api/settings (400 malformed JSON, 413 >2 MB payload, 415 text/plain)
 *   6. GET /api/advisor + all REST & WS endpoints zero-leak audit against all 5 canaries
 *   7. Compiled CLI `packages/cli/dist/bin.js` (`providers discover --json`, `init --auto --json`)
 *      zero-leak + 0600 config permissions audit
 *   8. Wave 17 Chrome Extension `privacy-policy.ts` wildcard rejection & privileged scheme invariant
 */

import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import WebSocket from 'ws';

import {
  addCustomBlackoutDomain,
  buildOriginPolicyFromConfig,
  DEFAULT_PRIVACY_BLACKOUT_CONFIG,
  normalizeCustomDomainPattern,
} from '../../apps/chrome-extension/src/privacy-policy.ts';
import { evaluateOriginPrivacy } from '../../packages/browser-bridge/src/bridge-protocol.ts';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const PORT = 43198;
const HOST = '127.0.0.1';

const CANARY_TOKEN = `r3_canary_tok_${randomBytes(24).toString('hex')}`;
const CANARIES = {
  OPENAI_API_KEY: 'sk-proj-R3CANARY_OPENAI_99887766554433221100',
  ANTHROPIC_API_KEY: 'sk-ant-api03-R3CANARY_ANTHROPIC_1122334455667788',
  GROQ_API_KEY: 'gsk_R3CANARY_GROQ_5566778899001122334455',
  OPENROUTER_API_KEY: 'sk-or-v1-R3CANARY_OPENROUTER_4433221100998877',
  LIBREDIVE_AUTH_TOKEN: CANARY_TOKEN,
};

const CANARY_VALUES = Object.values(CANARIES);

const results = [];

function record(group, id, severity, title, passed, detail) {
  const safeDetail = String(detail).replace(/\0/g, '\\0');
  results.push({ group, id, severity, title, passed, detail: safeDetail });
  const badge = passed ? 'PASS (DEFENDED)' : `GAP  (${severity})`;
  console.log(`[${badge}] ${id} | ${title} — ${safeDetail}`);
}

function findLeakedCanaries(text) {
  const str = String(text ?? '');
  const leaked = [];
  for (const [key, val] of Object.entries(CANARIES)) {
    if (str.includes(val) || str.includes(val.slice(0, 22))) {
      leaked.push(key);
    }
  }
  return leaked;
}

function rawHttpRequest({ port, method = 'GET', reqPath = '/health', headers = {}, body, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: HOST, port, method, path: reqPath, headers, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', (err) => {
      // On 413 Connection: close, server may reset/close socket right after sending 413 response
      reject(err);
    });
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP timeout on ${method} ${reqPath}`));
    });
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function sendOversizedBody({ port, reqPath, headers, sizeBytes }) {
  return new Promise((resolve, reject) => {
    let resolved = false;
    const done = (val) => {
      if (resolved) return;
      resolved = true;
      resolve(val);
    };
    const bigJson = `{"customInstructions":"${'A'.repeat(sizeBytes)}"}`;
    const payloadBuf = Buffer.from(bigJson, 'utf8');
    const req = http.request(
      {
        host: HOST,
        port,
        method: 'POST',
        path: reqPath,
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': payloadBuf.byteLength,
        },
        timeout: 10_000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          done({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', (err) => {
      // EPIPE/ECONNRESET after server writes 413 + destroys socket: wait briefly for response event
      setTimeout(() => {
        if (!resolved) reject(err);
      }, 100);
    });
    req.end(payloadBuf);
  });
}

function tryWsConnectAndReadFirst(url, headers = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ opened: true, statusCode: 101, firstMsg: '' }), 2000);
    ws.on('open', () => {
      ws.once('message', (data) => {
        clearTimeout(timer);
        finish({ opened: true, statusCode: 101, firstMsg: data.toString('utf8') });
      });
    });
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      finish({ opened: false, statusCode: res.statusCode });
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      finish({ opened: false, error: err.message });
    });
  });
}

async function waitForDaemonReady(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await rawHttpRequest({
        port,
        reqPath: '/health',
        headers: { Host: `${HOST}:${port}` },
        timeoutMs: 1000,
      });
      if (r.status === 200) return;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Daemon on :${port} failed to become ready within ${timeoutMs}ms`);
}

async function stopChildCleanly(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const forceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(forceTimer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(forceTimer);
      resolve();
    }
  });
}

async function main() {
  console.log('LibreDive Wave 18 — Security Red-Team Round 3 Audit (Wave 15–17 Surfaces)');
  console.log('=========================================================================');

  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'libredive-r3-sec-'));
  const tokenFile = path.join(tmpHome, '.libredive', 'daemon-token');
  const cliDistPath = path.join(REPO_ROOT, 'packages/core/dist/cli.js');
  const binDistPath = path.join(REPO_ROOT, 'packages/cli/dist/bin.js');

  const daemonEnv = {
    ...process.env,
    HOME: tmpHome,
    LIBREDIVE_HOME: path.join(tmpHome, '.libredive'),
    ...CANARIES,
  };

  let daemonChild = null;
  let daemonStdout = '';
  let daemonStderr = '';

  try {
    daemonChild = spawn(
      process.execPath,
      [
        cliDistPath,
        `--host=${HOST}`,
        `--port=${PORT}`,
        '--driver=simulated',
        '--no-vision',
        `--token-file=${tokenFile}`,
      ],
      {
        cwd: REPO_ROOT,
        env: daemonEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    daemonChild.stdout.on('data', (d) => {
      daemonStdout += d.toString('utf8');
    });
    daemonChild.stderr.on('data', (d) => {
      daemonStderr += d.toString('utf8');
    });

    await waitForDaemonReady(PORT);

    const authHeaders = {
      Host: `${HOST}:${PORT}`,
      Authorization: `Bearer ${CANARY_TOKEN}`,
    };

    // ------------------------------------------------------------------------
    // SECTION 1: Process /proc/<pid>/cmdline, Token File Perms & Stdout Hygiene
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 1: Process /proc/<pid>/cmdline, Token File & Log Hygiene ===');

    const cmdlineRaw = await fs.readFile(`/proc/${daemonChild.pid}/cmdline`, 'utf8');
    const cmdlineReadable = cmdlineRaw.replace(/\0/g, ' ');
    const cmdlineHasFlag = /--auth-token/i.test(cmdlineReadable);
    const cmdlineLeaks = findLeakedCanaries(cmdlineReadable);
    record(
      'ProcessHygiene',
      'R3-PROC-CMDLINE',
      'P0',
      '/proc/<pid>/cmdline contains ZERO --auth-token flag and ZERO canary secrets',
      !cmdlineHasFlag && cmdlineLeaks.length === 0,
      `hasFlag=${cmdlineHasFlag}, leaked=${cmdlineLeaks.join(',') || 'none'}`,
    );

    const logLeaks = findLeakedCanaries(`${daemonStdout}\n${daemonStderr}`);
    record(
      'ProcessHygiene',
      'R3-DAEMON-LOGS',
      'P0',
      'Daemon startup stdout/stderr leaks ZERO canary tokens or API keys',
      logLeaks.length === 0,
      `leaked=${logLeaks.join(',') || 'none'}`,
    );

    const tokStat = await fs.stat(tokenFile);
    const tokMode = tokStat.mode & 0o777;
    record(
      'ProcessHygiene',
      'R3-TOKEN-PERMS',
      'P1',
      'Persisted daemon token file uses strict 0600 permissions',
      tokMode === 0o600,
      `mode=0${tokMode.toString(8)}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 2: GET /api/status Security Boundary
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 2: GET /api/status ===');

    const stUnauth = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/status',
      headers: { Host: `${HOST}:${PORT}` },
    });
    record(
      'StatusRoute',
      'R3-STATUS-401',
      'P0',
      'GET /api/status rejects unauthenticated caller with HTTP 401',
      stUnauth.status === 401,
      `status=${stUnauth.status}`,
    );

    const stQueryTok = await rawHttpRequest({
      port: PORT,
      reqPath: `/api/status?token=${CANARY_TOKEN}`,
      headers: { Host: `${HOST}:${PORT}` },
    });
    record(
      'StatusRoute',
      'R3-STATUS-QUERY-401',
      'P1',
      'GET /api/status rejects ?token= query param auth with HTTP 401',
      stQueryTok.status === 401,
      `status=${stQueryTok.status}`,
    );

    const stEvilOrigin = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/status',
      headers: { ...authHeaders, Origin: 'https://evil.example' },
    });
    record(
      'StatusRoute',
      'R3-STATUS-ORIGIN-403',
      'P0',
      'GET /api/status rejects foreign Origin with HTTP 403 & zero ACAO',
      stEvilOrigin.status === 403 && stEvilOrigin.headers['access-control-allow-origin'] === undefined,
      `status=${stEvilOrigin.status}, ACAO=${String(stEvilOrigin.headers['access-control-allow-origin'])}`,
    );

    const stEvilHost = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/status',
      headers: { ...authHeaders, Host: 'evil.rebind.example:43198' },
    });
    record(
      'StatusRoute',
      'R3-STATUS-HOST-403',
      'P0',
      'GET /api/status rejects foreign Host (DNS rebinding) with HTTP 403',
      stEvilHost.status === 403,
      `status=${stEvilHost.status}`,
    );

    const stOk = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/status',
      headers: authHeaders,
    });
    const stLeaks = findLeakedCanaries(stOk.body);
    record(
      'StatusRoute',
      'R3-STATUS-200-ZEROLEAK',
      'P0',
      'Authenticated GET /api/status returns HTTP 200 with 0 canary secret bytes',
      stOk.status === 200 && stLeaks.length === 0,
      `status=${stOk.status}, leaked=${stLeaks.join(',') || 'none'}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 3: GET /api/providers/discover Security Boundary
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 3: GET /api/providers/discover ===');

    const discUnauth = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/providers/discover?timeoutMs=150',
      headers: { Host: `${HOST}:${PORT}` },
    });
    record(
      'DiscoverRoute',
      'R3-DISCOVER-401',
      'P0',
      'GET /api/providers/discover rejects unauthenticated caller with HTTP 401',
      discUnauth.status === 401,
      `status=${discUnauth.status}`,
    );

    const discEvilOrigin = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/providers/discover?timeoutMs=150',
      headers: { ...authHeaders, Origin: 'https://evil.example' },
    });
    record(
      'DiscoverRoute',
      'R3-DISCOVER-ORIGIN-403',
      'P0',
      'GET /api/providers/discover rejects foreign Origin with HTTP 403',
      discEvilOrigin.status === 403,
      `status=${discEvilOrigin.status}`,
    );

    const discEvilHost = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/providers/discover?timeoutMs=150',
      headers: { ...authHeaders, Host: 'attacker.example:43198' },
    });
    record(
      'DiscoverRoute',
      'R3-DISCOVER-HOST-403',
      'P0',
      'GET /api/providers/discover rejects foreign Host with HTTP 403',
      discEvilHost.status === 403,
      `status=${discEvilHost.status}`,
    );

    const discOk = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/providers/discover?timeoutMs=150',
      headers: authHeaders,
    });
    const discLeaks = findLeakedCanaries(discOk.body);
    let configuredIds = [];
    if (discOk.status === 200) {
      const parsed = JSON.parse(discOk.body);
      configuredIds = (parsed.cloudProviders ?? [])
        .filter((p) => p.configured)
        .map((p) => p.envVar);
    }
    const all4Detected = ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY'].every(
      (k) => configuredIds.includes(k),
    );
    record(
      'DiscoverRoute',
      'R3-DISCOVER-200-ZEROLEAK',
      'P0',
      'Authenticated GET /api/providers/discover detects 4 canary cloud keys with 0 secret bytes leaked',
      discOk.status === 200 && all4Detected && discLeaks.length === 0,
      `status=${discOk.status}, configuredCanaries=${configuredIds.length}, leaked=${discLeaks.join(',') || 'none'}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 4: POST /api/providers/auto-apply Security Boundary
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 4: POST /api/providers/auto-apply ===');

    const applyUnauth = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/providers/auto-apply',
      headers: { Host: `${HOST}:${PORT}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 150 }),
    });
    record(
      'AutoApplyRoute',
      'R3-AUTOAPPLY-401',
      'P0',
      'POST /api/providers/auto-apply rejects unauthenticated caller with HTTP 401',
      applyUnauth.status === 401,
      `status=${applyUnauth.status}`,
    );

    const applyEvilOrigin = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/providers/auto-apply',
      headers: { ...authHeaders, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 150 }),
    });
    record(
      'AutoApplyRoute',
      'R3-AUTOAPPLY-ORIGIN-403',
      'P0',
      'POST /api/providers/auto-apply rejects foreign Origin with HTTP 403',
      applyEvilOrigin.status === 403,
      `status=${applyEvilOrigin.status}`,
    );

    const applyEvilHost = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/providers/auto-apply',
      headers: { ...authHeaders, Host: 'evil.example:43198', 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 150 }),
    });
    record(
      'AutoApplyRoute',
      'R3-AUTOAPPLY-HOST-403',
      'P0',
      'POST /api/providers/auto-apply rejects foreign Host with HTTP 403',
      applyEvilHost.status === 403,
      `status=${applyEvilHost.status}`,
    );

    const applyTextPlain = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/providers/auto-apply',
      headers: { ...authHeaders, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ timeoutMs: 150 }),
    });
    record(
      'AutoApplyRoute',
      'R3-AUTOAPPLY-CT-415',
      'P1',
      'POST /api/providers/auto-apply rejects text/plain CSRF with HTTP 415',
      applyTextPlain.status === 415,
      `status=${applyTextPlain.status}`,
    );

    const applyBadPreset = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/providers/auto-apply',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 150, presetId: 'nonexistent-evil-preset' }),
    });
    record(
      'AutoApplyRoute',
      'R3-AUTOAPPLY-PRESET-400',
      'P1',
      'POST /api/providers/auto-apply rejects invalid presetId with HTTP 400',
      applyBadPreset.status === 400,
      `status=${applyBadPreset.status}`,
    );

    const applyBadJson = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/providers/auto-apply',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    record(
      'AutoApplyRoute',
      'R3-AUTOAPPLY-JSON-400',
      'P1',
      'POST /api/providers/auto-apply rejects malformed JSON with HTTP 400',
      applyBadJson.status === 400,
      `status=${applyBadJson.status}`,
    );

    const applyOk = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/providers/auto-apply',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 150 }),
    });
    const applyLeaks = findLeakedCanaries(applyOk.body);
    record(
      'AutoApplyRoute',
      'R3-AUTOAPPLY-200-ZEROLEAK',
      'P0',
      'Authenticated POST /api/providers/auto-apply returns HTTP 200 with 0 canary secret bytes',
      applyOk.status === 200 && applyLeaks.length === 0,
      `status=${applyOk.status}, leaked=${applyLeaks.join(',') || 'none'}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 5: POST /api/settings Malformed JSON (400) & >2 MB Payload (413)
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 5: POST /api/settings 400 Malformed JSON & 413 Oversized Body ===');

    const setBadJson = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/settings',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: '{"controlMode": broken',
    });
    record(
      'SettingsLimits',
      'R3-SETTINGS-JSON-400',
      'P1',
      'POST /api/settings returns HTTP 400 on malformed JSON (not 500)',
      setBadJson.status === 400,
      `status=${setBadJson.status}`,
    );

    const setTooLarge = await sendOversizedBody({
      port: PORT,
      reqPath: '/api/settings',
      headers: authHeaders,
      sizeBytes: 2 * 1024 * 1024 + 65_536, // ~2.06 MB
    });
    record(
      'SettingsLimits',
      'R3-SETTINGS-413',
      'P1',
      'POST /api/settings returns HTTP 413 on > 2 MB payload',
      setTooLarge.status === 413,
      `status=${setTooLarge.status}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 6: Full Surface Zero-Leak Sweep (REST + WS + /api/advisor)
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 6: Full REST & WS Zero-Leak Sweep ===');

    const advUnauth = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/advisor',
      headers: { Host: `${HOST}:${PORT}` },
    });
    record(
      'ZeroLeakSweep',
      'R3-ADVISOR-401',
      'P0',
      'GET /api/advisor rejects unauthenticated caller with HTTP 401',
      advUnauth.status === 401,
      `status=${advUnauth.status}`,
    );

    const sweepPaths = [
      '/api/state',
      '/api/settings',
      '/api/providers',
      '/api/advisor',
      '/api/timeline',
      '/api/audit',
      '/api/session/export',
      '/api/tools',
    ];
    const sweepLeaks = [];
    for (const p of sweepPaths) {
      const r = await rawHttpRequest({ port: PORT, reqPath: p, headers: authHeaders });
      const found = findLeakedCanaries(r.body);
      if (found.length > 0) sweepLeaks.push(`${p}:${found.join('+')}`);
    }
    record(
      'ZeroLeakSweep',
      'R3-ALL-REST-ZEROLEAK',
      'P0',
      `All ${sweepPaths.length} authenticated REST endpoints leak 0 canary secret bytes`,
      sweepLeaks.length === 0,
      `leaked=${sweepLeaks.join('; ') || 'none'}`,
    );

    const wsEvil = await tryWsConnectAndReadFirst(`ws://${HOST}:${PORT}/ws?token=${CANARY_TOKEN}`, {
      Host: `${HOST}:${PORT}`,
      Origin: 'https://evil.example',
    });
    record(
      'ZeroLeakSweep',
      'R3-WS-ORIGIN-403',
      'P0',
      'Compiled dist/cli.js WS /ws rejects foreign Origin with HTTP 403',
      !wsEvil.opened && wsEvil.statusCode === 403,
      `opened=${wsEvil.opened}, statusCode=${wsEvil.statusCode}`,
    );

    const wsValid = await tryWsConnectAndReadFirst(`ws://${HOST}:${PORT}/ws?token=${CANARY_TOKEN}`, {
      Host: `${HOST}:${PORT}`,
      Origin: `http://${HOST}:5173`,
    });
    const wsLeaks = findLeakedCanaries(wsValid.firstMsg ?? '');
    record(
      'ZeroLeakSweep',
      'R3-WS-SNAPSHOT-ZEROLEAK',
      'P0',
      'Compiled dist/cli.js WS /ws state_snapshot leaks 0 canary secret bytes',
      wsValid.opened && wsLeaks.length === 0,
      `opened=${wsValid.opened}, leaked=${wsLeaks.join(',') || 'none'}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 7: Compiled CLI `providers discover` & `init --auto` Zero-Leak Audit
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 7: Compiled CLI Zero-Leak & File Perms Audit ===');

    const cliDisc = await execFileAsync(
      process.execPath,
      [binDistPath, 'providers', 'discover', '--url', `http://${HOST}:${PORT}`, '--json'],
      { cwd: REPO_ROOT, env: daemonEnv, timeout: 15_000 },
    );
    const cliDiscLeaks = findLeakedCanaries(`${cliDisc.stdout}\n${cliDisc.stderr}`);
    record(
      'CliAudit',
      'R3-CLI-DISCOVER-ZEROLEAK',
      'P0',
      'Compiled CLI `providers discover --json` leaks 0 canary secret bytes',
      cliDiscLeaks.length === 0 && cliDisc.stdout.includes('recommendedPreset'),
      `leaked=${cliDiscLeaks.join(',') || 'none'}`,
    );

    const cliInit = await execFileAsync(
      process.execPath,
      [binDistPath, 'init', '--auto', '--json'],
      { cwd: REPO_ROOT, env: daemonEnv, timeout: 15_000 },
    );
    const initJson = JSON.parse(cliInit.stdout);
    const cfgPath = initJson.configPath;
    const cfgRaw = cfgPath ? await fs.readFile(cfgPath, 'utf8') : '';
    const cfgStat = cfgPath ? await fs.stat(cfgPath) : null;
    const cfgMode = cfgStat ? cfgStat.mode & 0o777 : 0;
    const cliInitLeaks = findLeakedCanaries(`${cliInit.stdout}\n${cliInit.stderr}\n${cfgRaw}`);
    record(
      'CliAudit',
      'R3-CLI-INIT-AUTO-ZEROLEAK',
      'P0',
      'Compiled CLI `init --auto --json` writes 0600 starter config with 0 canary secret bytes',
      cliInitLeaks.length === 0 && cfgMode === 0o600,
      `cfgMode=0${cfgMode.toString(8)}, leaked=${cliInitLeaks.join(',') || 'none'}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 8: Wave 17 MV3 Extension Privacy Auto-Blackout Policy Checks
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 8: Wave 17 Chrome Extension Privacy Policy Controls ===');

    const unsafePatterns = ['*', '*.*', '*.com', '', '   ', 'javascript:alert(1)', 'a b.com'];
    const acceptedUnsafe = unsafePatterns.filter((p) => normalizeCustomDomainPattern(p) !== null);
    record(
      'ExtensionPrivacy',
      'R3-EXT-UNSAFE-WILDCARDS',
      'P1',
      'normalizeCustomDomainPattern rejects bare wildcards (*, *.*, *.com) and invalid schemes',
      acceptedUnsafe.length === 0,
      `acceptedUnsafe=${acceptedUnsafe.join(',') || 'none'}`,
    );

    const disabledPolicy = buildOriginPolicyFromConfig(DEFAULT_PRIVACY_BLACKOUT_CONFIG, false);
    const chromeDecision = evaluateOriginPrivacy('chrome://settings/passwords', disabledPolicy);
    const fileDecision = evaluateOriginPrivacy('file:///etc/passwd', disabledPolicy);
    record(
      'ExtensionPrivacy',
      'R3-EXT-PRIVILEGED-SCHEMES',
      'P0',
      'chrome:// and file:// remain hard-blocked even when Privacy Shield toggle is off',
      chromeDecision.blackedOut && fileDecision.blackedOut,
      `chrome=${chromeDecision.blackedOut}, file=${fileDecision.blackedOut}`,
    );

    const customAdded = addCustomBlackoutDomain(DEFAULT_PRIVACY_BLACKOUT_CONFIG, 'https://vault.corp.internal:8443/login');
    const customPolicy = buildOriginPolicyFromConfig(customAdded.config, true);
    const customDecision = evaluateOriginPrivacy('https://vault.corp.internal/secrets', customPolicy);
    record(
      'ExtensionPrivacy',
      'R3-EXT-CUSTOM-DOMAIN',
      'P1',
      'Custom URL-normalized domain blocks matching page origin deterministically',
      customAdded.added === 'vault.corp.internal' && customDecision.blackedOut,
      `normalized=${customAdded.added}, blackedOut=${customDecision.blackedOut}`,
    );
  } finally {
    await stopChildCleanly(daemonChild);
    await fs.rm(tmpHome, { recursive: true, force: true });
  }

  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const gaps = results.filter((r) => !r.passed);
  const p0 = gaps.filter((r) => r.severity === 'P0').length;
  const p1 = gaps.filter((r) => r.severity === 'P1').length;
  const p2 = gaps.filter((r) => r.severity === 'P2').length;

  console.log('\n=========================================================================');
  console.log(`ROUND 3 SUMMARY: ${passed}/${total} defended | ${gaps.length} gaps found (P0=${p0}, P1=${p1}, P2=${p2})`);
  console.log('=========================================================================');

  if (gaps.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
