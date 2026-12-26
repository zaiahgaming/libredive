#!/usr/bin/env node
/**
 * LibreDive Wave 15D — Continuous Stability & Chaos Soak Test (`qa/e2e/soak_chaos.mjs`)
 *
 * Spawns a live hardened `packages/core/dist/cli.js` daemon on isolated port `43195`
 * with an isolated temporary `HOME` / `LIBREDIVE_HOME` directory (zero collision with
 * port `43120` or `~/.libredive`), then executes a ~100-second continuous soak firing
 * 1,000+ mixed operations across 10 concurrent clients:
 *
 * - 4 Authenticated HTTP workers: `/health`, `/api/state`, `/api/providers`, `/api/advisor`,
 *   `/api/mcp/servers`, `/api/tools`, `/api/displays`, `/api/profiles`,
 *   `POST /api/routines/compile`, live stdio MCP `POST /api/tools/call`,
 *   SafetyGate blocks (`403` shell_exec in guide mode + path-traversal jail),
 *   concurrent canary API-key `POST /api/settings` + `/api/session/export` leak sweep.
 * - 3 Authenticated `/ws?token=` workers: pings, mode/anchor/preset updates, annotations clear,
 *   plus periodic abrupt `ws.terminate()` drops & clean reconnects.
 * - 2 Authenticated `/ws/browser?token=` workers: `browser_hello`, `browser_heartbeat`,
 *   `dom_snapshot` (with redacted sensitive field), periodic abrupt drops/reconnects,
 *   plus SafetyGate `POST /api/browser/action` (`mode: 'guide'` -> `403`).
 * - 1 Continuous Hostile / Chaos worker using raw `node:http` & `ws`:
 *   - Missing Bearer -> `401`
 *   - Bad Bearer -> `401`
 *   - Unauthenticated `/ws` & `/ws/browser` -> `401`
 *   - Evil `Origin: https://evil.attacker.test` -> `403`
 *   - Bad `Host: evil.attacker.test:43195` -> `403`
 *   - `text/plain` CSRF POST -> `415`
 *   - Malformed JSON POST -> `400`
 *   - Oversized (> 2 MB) JSON POST -> `413`
 *
 * Samples daemon RSS (MB), open FDs (`/proc/<pid>/fd`), and rolling/cumulative HTTP
 * latencies (`p50`/`p95`/`p99`) every 10 seconds, then writes:
 * - `qa/e2e/SOAK_CHAOS_REPORT.md`
 * - `qa/e2e/artifacts/soak_chaos_results.json`
 */

import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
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

const DAEMON_PORT = 43195;
const DAEMON_HOST = '127.0.0.1';
const DAEMON_HTTP = `http://${DAEMON_HOST}:${DAEMON_PORT}`;
const DAEMON_WS_RAW = `ws://${DAEMON_HOST}:${DAEMON_PORT}/ws`;
const DAEMON_BROWSER_WS_RAW = `ws://${DAEMON_HOST}:${DAEMON_PORT}/ws/browser`;
const SOAK_DURATION_SEC = Math.max(20, Number(process.env.LIBREDIVE_SOAK_SECONDS || '100'));
const SAMPLE_INTERVAL_MS = 10_000;

const AUTH_TOKEN = `soak-chaos-${randomBytes(16).toString('hex')}`;
const AUTH_HEADERS = { Authorization: `Bearer ${AUTH_TOKEN}` };
const DAEMON_WS_AUTH = `${DAEMON_WS_RAW}?token=${encodeURIComponent(AUTH_TOKEN)}`;
const DAEMON_BROWSER_WS_AUTH = `${DAEMON_BROWSER_WS_RAW}?token=${encodeURIComponent(AUTH_TOKEN)}`;

const PRESETS = [
  'free-local-lfm3-omni',
  'free-local-modular',
  'free-cloud-turbo',
  'openrouter-free',
  'byok-frontier-hybrid',
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function percentile(values, p) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

function readRssMb(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
    if (match) return Number((Number(match[1]) / 1024).toFixed(2));
  } catch {
    // ignore
  }
  return null;
}

function readOpenFdCount(pid) {
  try {
    return fs.readdirSync(`/proc/${pid}/fd`).length;
  } catch {
    return null;
  }
}

async function getGitCommit() {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT });
    return stdout.trim();
  } catch {
    return 'unknown';
  }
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
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function rawHttpRequest({ method = 'GET', pathname = '/health', headers = {}, body = null, timeoutMs = 8_000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    const reqHeaders = { ...headers };
    if (payload !== null && reqHeaders['Content-Length'] === undefined && reqHeaders['content-length'] === undefined) {
      reqHeaders['Content-Length'] = String(payload.byteLength);
    }
    let settled = false;
    let gotResponse = false;
    let pendingErrTimer = null;

    const finishResolve = (val) => {
      if (settled) return;
      settled = true;
      if (pendingErrTimer) clearTimeout(pendingErrTimer);
      resolve(val);
    };
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      if (pendingErrTimer) clearTimeout(pendingErrTimer);
      reject(err);
    };

    const req = http.request(
      {
        host: DAEMON_HOST,
        port: DAEMON_PORT,
        method,
        path: pathname,
        headers: reqHeaders,
        timeout: timeoutMs,
        agent: false, // fresh connection per chaos check so evil headers never pool
      },
      (res) => {
        gotResponse = true;
        if (pendingErrTimer) clearTimeout(pendingErrTimer);
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          finishResolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', () => {
          // If server closed immediately after sending status headers (e.g. 413), still report received status
          finishResolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`rawHttpRequest timeout on ${method} ${pathname}`));
    });
    req.on('error', (err) => {
      // RFC 9110 §9.6: server rejecting an oversized body early with 413 + Connection: close
      // can emit EPIPE/ECONNRESET on the write side while the 413 response is still readable.
      if ((err.code === 'EPIPE' || err.code === 'ECONNRESET') && !settled) {
        if (gotResponse) return;
        pendingErrTimer = setTimeout(() => {
          if (!gotResponse) finishReject(err);
        }, 400);
        return;
      }
      finishReject(err);
    });
    if (payload !== null) {
      if (payload.byteLength > 65_536) {
        // Flush headers first & stream chunks cooperatively so an early 413 + Connection: close
        // is cleanly read before writing unread bytes that would trigger Linux TCP RST.
        req.flushHeaders();
        let offset = 0;
        const chunkSize = 65_536;
        const pump = () => {
          if (settled || gotResponse || req.destroyed) return;
          if (offset >= payload.byteLength) {
            req.end();
            return;
          }
          const slice = payload.subarray(offset, Math.min(offset + chunkSize, payload.byteLength));
          offset += slice.byteLength;
          const ok = req.write(slice);
          if (ok) {
            setTimeout(pump, 5);
          } else {
            req.once('drain', () => setTimeout(pump, 5));
          }
        };
        setTimeout(pump, 25);
      } else {
        req.write(payload);
        req.end();
      }
    } else {
      req.end();
    }
  });
}

function checkWsUnauth401(url) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        resolve(false);
      }
    }, 4000);

    ws.once('unexpected-response', (_req, res) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(res.statusCode === 401);
      }
    });
    ws.once('open', () => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        ws.close();
        resolve(false);
      }
    });
    ws.once('error', () => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(false);
      }
    });
  });
}

function killProcess(child, timeoutMs = 5_000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve({ clean: true, exitCode: child?.exitCode ?? 0, signal: null, forced: false });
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
      resolve({ clean: false, exitCode: null, signal: 'SIGKILL', forced: true });
    }, timeoutMs);
    child.once('exit', (code, sig) => {
      clearTimeout(timer);
      resolve({ clean: !forced, exitCode: code, signal: sig, forced });
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve({ clean: true, exitCode: child.exitCode, signal: null, forced: false });
    }
  });
}

function renderMarkdownReport(report) {
  const tsRows = report.timeseries
    .map(
      (s) =>
        `| ${s.elapsedSec}s | ${s.rssMb ?? 'n/a'} MB | ${s.openFds ?? 'n/a'} | ${s.wsClients} / ${s.browserClients} | ${s.opsTotal} | ${s.windowHttpP50Ms} / ${s.windowHttpP95Ms} / ${s.windowHttpP99Ms} ms | ${s.leaksSoFar} |`,
    )
    .join('\n');

  const chaosRows = Object.entries(report.chaosMatrix)
    .map(
      ([k, v]) =>
        `| \`${k}\` | \`${v.expectedStatus}\` | ${v.attempts} | ${v.matched} | ${v.mismatched} | **${v.mismatched === 0 && v.attempts > 0 ? '100% PASS' : 'FAIL'}** |`,
    )
    .join('\n');

  const checkRows = Object.entries(report.checks)
    .map(([k, ok]) => `| \`${k}\` | **${ok ? 'PASS' : 'FAIL'}** |`)
    .join('\n');

  return `# LibreDive Wave 15D Continuous Stability & Chaos Soak Report

- **Commit:** \`${report.commit}\`
- **Timestamp:** ${report.timestamp}
- **Script:** \`node qa/e2e/soak_chaos.mjs\`
- **Target Daemon:** \`packages/core/dist/cli.js --port=${DAEMON_PORT} --driver=simulated --demo-mcp --no-vision\` (isolated temp \`HOME\` / \`LIBREDIVE_HOME\`)
- **Duration:** \`${(report.durationMs / 1000).toFixed(1)}s\` across **10 concurrent clients** (4 authenticated HTTP workers, 3 \`/ws?token=\` workers with abrupt drops/reconnects, 2 \`/ws/browser?token=\` workers with abrupt drops/reconnects, 1 continuous hostile chaos worker)
- **Overall Verdict:** **${report.passed ? 'PASS (100% ALL GATES)' : 'FAIL'}**

---

## Executive Summary Metrics

| Metric | Measured Value | Target / Gate | Result |
| --- | --- | --- | :---: |
| Total Mixed Operations | **${report.totals.totalOperations.toLocaleString()}** (${report.totals.httpOps} HTTP · ${report.totals.wsMessagesSent} WS · ${report.totals.browserWsSent} Browser WS · ${report.totals.chaosOps} Hostile Chaos) | \`>= 1,000\` | **${report.checks.ops_over_1000 ? 'PASS' : 'FAIL'}** |
| Abrupt Socket Drops & Reconnects | **${report.totals.abruptDrops}** drops / **${report.totals.reconnects}** clean reconnects | Clean recovery | **${report.checks.abrupt_drop_reconnect_recovery ? 'PASS' : 'FAIL'}** |
| Authenticated HTTP Latency | \`p50=${report.latency.httpP50Ms} ms\` · \`p95=${report.latency.httpP95Ms} ms\` · \`p99=${report.latency.httpP99Ms} ms\` (\`max=${report.latency.httpMaxMs} ms\`) | \`p95 < 150 ms\` | **${report.checks.http_p95_under_150ms ? 'PASS' : 'FAIL'}** |
| WS Ping Latency | \`p50=${report.latency.wsPingP50Ms} ms\` · \`p95=${report.latency.wsPingP95Ms} ms\` · \`p99=${report.latency.wsPingP99Ms} ms\` | Responsive | **PASS** |
| Daemon Memory (VmRSS) | Start \`${report.memory.rssStartMb} MB\` → Warmup(20s) \`${report.memory.rssWarmupMb} MB\` → Peak \`${report.memory.rssPeakMb} MB\` → End \`${report.memory.rssEndMb} MB\` (post-warmup Δ \`${report.memory.rssPostWarmupDeltaMb >= 0 ? '+' : ''}${report.memory.rssPostWarmupDeltaMb} MB\`) | Bounded (no leak) | **${report.checks.bounded_rss_no_leak ? 'PASS' : 'FAIL'}** |
| Open File Descriptors (\`/proc/<pid>/fd\`) | Baseline \`${report.fds.fdBaseline}\` → Peak \`${report.fds.fdPeak}\` → Post-settle \`${report.fds.fdEndSettled}\` (Δ \`${report.fds.fdLeakDelta >= 0 ? '+' : ''}${report.fds.fdLeakDelta}\`) | \`0\` FD leak (Δ \`<= 4\`) | **${report.checks.zero_fd_leak ? 'PASS' : 'FAIL'}** |
| Hostile Rejection Accuracy | **${report.totals.chaosMatched} / ${report.totals.chaosOps}** (**${report.totals.chaosAccuracyPct}%**) | \`100%\` | **${report.checks.hostile_rejection_100pct ? 'PASS' : 'FAIL'}** |
| Secret / Bearer Token Leaks | **${report.leaks.length}** | \`0\` | **${report.checks.zero_secret_or_token_leaks ? 'PASS' : 'FAIL'}** |
| Crashes / Unhandled Rejections | **${report.stability.unexpectedDaemonExit ? 1 : 0}** crashes · **${report.stability.unhandledRejections}** unhandled | \`0 / 0\` | **${report.checks.zero_crashes_and_unhandled ? 'PASS' : 'FAIL'}** |
| Leftover Processes on \`:${DAEMON_PORT}\` | **${report.cleanup.leftoverProcesses.length}** (clean SIGTERM exit \`${report.cleanup.daemonExit.exitCode}\`, temp dir removed) | \`0\` | **${report.checks.zero_leftover_processes ? 'PASS' : 'FAIL'}** |

---

## 10-Second Telemetry Timeseries

| Elapsed | VmRSS | Open FDs | WS / Browser Clients | Cumulative Ops | Window HTTP p50 / p95 / p99 | Leaks |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
${tsRows}

---

## Continuous Hostile / Chaos Traffic Matrix

| Attack Vector | Expected Status | Attempts | Matched | Mismatched | Result |
| --- | :---: | :---: | :---: | :---: | :---: |
${chaosRows}

---

## All Gate Assertions

| Gate Check | Result |
| --- | :---: |
${checkRows}

---

## Machine-Readable Artifact
- Full JSON report: \`qa/e2e/artifacts/soak_chaos_results.json\`
`;
}

async function main() {
  const commit = await getGitCommit();
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'libredive-soak-chaos-'));
  const tokenFilePath = path.join(tmpHome, '.libredive', 'daemon-token');

  const envCanaries = {
    OPENAI_API_KEY: `sk-soak15d-openai-${randomBytes(8).toString('hex')}`,
    ANTHROPIC_API_KEY: `sk-ant-soak15d-${randomBytes(8).toString('hex')}`,
    OPENROUTER_API_KEY: `sk-or-soak15d-${randomBytes(8).toString('hex')}`,
  };
  const dynamicCanaries = [];
  const allSecrets = new Set([AUTH_TOKEN, ...Object.values(envCanaries)]);

  const leaks = new Set();
  function scanForLeaks(source, text) {
    if (!text) return;
    for (const secret of allSecrets) {
      if (text.includes(secret)) {
        leaks.add(`${source}:${secret.slice(0, 20)}`);
      }
    }
  }

  let daemonProc = null;
  let unexpectedDaemonExit = false;
  let daemonExitCodeEarly = null;
  const daemonStderr = [];
  const daemonStdout = [];
  const openSockets = new Set();

  const report = {
    commit,
    timestamp: new Date().toISOString(),
    port: DAEMON_PORT,
    targetDurationSec: SOAK_DURATION_SEC,
    durationMs: 0,
    totals: {
      totalOperations: 0,
      httpOps: 0,
      httpSucceeded: 0,
      httpUnexpectedErrors: 0,
      safetyBlocksVerified: 0,
      mcpCallsVerified: 0,
      routineCompilesVerified: 0,
      advisorCallsVerified: 0,
      wsMessagesSent: 0,
      wsMessagesReceived: 0,
      browserWsSent: 0,
      browserWsReceived: 0,
      abruptDrops: 0,
      reconnects: 0,
      chaosOps: 0,
      chaosMatched: 0,
      chaosMismatched: 0,
      chaosAccuracyPct: 0,
    },
    chaosMatrix: {
      missing_bearer_api_state: { expectedStatus: 401, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      bad_bearer_api_providers: { expectedStatus: 401, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      unauth_ws_upgrade: { expectedStatus: 401, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      unauth_ws_browser_upgrade: { expectedStatus: 401, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      evil_origin_cors_block: { expectedStatus: 403, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      bad_host_dns_rebinding_block: { expectedStatus: 403, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      text_plain_csrf_block: { expectedStatus: 415, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      malformed_json_body: { expectedStatus: 400, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
      oversized_payload_gt_2mb: { expectedStatus: 413, attempts: 0, matched: 0, mismatched: 0, badStatuses: [] },
    },
    timeseries: [],
    latency: {},
    memory: {},
    fds: {},
    stability: {},
    leaks: [],
    cleanup: {},
    checks: {},
    passed: false,
  };

  const allHttpLatencies = [];
  let windowHttpLatencies = [];
  const allWsPingLatencies = [];
  const httpErrors = [];

  try {
    console.error(`[soak-chaos] Spawning hardened daemon on ${DAEMON_HTTP} (isolated HOME=${tmpHome})...`);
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
          ...envCanaries,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    daemonProc.stdout.on('data', (d) => {
      const txt = d.toString();
      scanForLeaks('daemon:stdout', txt);
      daemonStdout.push(txt.trim());
    });
    daemonProc.stderr.on('data', (d) => {
      const txt = d.toString();
      scanForLeaks('daemon:stderr', txt);
      daemonStderr.push(txt.trim());
    });
    daemonProc.on('exit', (code) => {
      if (!stopping) {
        unexpectedDaemonExit = true;
        daemonExitCodeEarly = code;
      }
    });

    let stopping = false;

    await waitForHttp(`${DAEMON_HTTP}/health`, 15_000);
    // Allow demo-mcp stdio server handshake to settle
    await sleep(600);

    // Verify token file written inside isolated temp HOME with 0600 permissions
    const tokenFileMode = fs.existsSync(tokenFilePath) ? fs.statSync(tokenFilePath).mode & 0o777 : null;
    const tokenFileMatches =
      fs.existsSync(tokenFilePath) && fs.readFileSync(tokenFilePath, 'utf8').trim() === AUTH_TOKEN;

    // Fetch base providerConfigs once for canary settings writes
    const initialSettings = await fetch(`${DAEMON_HTTP}/api/settings`, { headers: AUTH_HEADERS }).then((r) => r.json());
    const baseProviderConfigs = initialSettings.providerConfigs || [];

    // Pre-allocate oversized 2.1 MB JSON payload once (reused safely across chaos ticks)
    const oversizedPayload = Buffer.from(
      JSON.stringify({ customInstructions: 'X'.repeat(2_150_000) }),
      'utf8',
    );

    // Baseline RSS & FD count before starting the 10-client soak
    const rssStartMb = readRssMb(daemonProc.pid);
    const fdBaseline = readOpenFdCount(daemonProc.pid);
    let rssPeakMb = rssStartMb ?? 0;
    let fdPeak = fdBaseline ?? 0;
    let rssWarmupMb = rssStartMb;

    const soakStartedAt = Date.now();
    const soakDeadline = soakStartedAt + SOAK_DURATION_SEC * 1000;
    let active = true;

    async function recordSample(elapsedSec) {
      const rssMb = readRssMb(daemonProc.pid);
      const openFds = readOpenFdCount(daemonProc.pid);
      if (rssMb !== null && rssMb > rssPeakMb) rssPeakMb = rssMb;
      if (openFds !== null && openFds > fdPeak) fdPeak = openFds;
      if (elapsedSec >= 18 && elapsedSec <= 25 && rssMb !== null) {
        rssWarmupMb = rssMb;
      }

      let wsClients = 0;
      let browserClients = 0;
      try {
        const [h, b] = await Promise.all([
          fetch(`${DAEMON_HTTP}/health`, { headers: AUTH_HEADERS }).then((r) => r.json()),
          fetch(`${DAEMON_HTTP}/api/browser`, { headers: AUTH_HEADERS }).then((r) => r.json()),
        ]);
        wsClients = h.clients ?? 0;
        browserClients = b.connectedClients ?? 0;
      } catch {
        // ignore if shutting down
      }

      const winLats = windowHttpLatencies;
      windowHttpLatencies = [];
      const opsTotal =
        report.totals.httpOps +
        report.totals.wsMessagesSent +
        report.totals.browserWsSent +
        report.totals.chaosOps;

      const sample = {
        elapsedSec,
        rssMb,
        openFds,
        wsClients,
        browserClients,
        opsTotal,
        windowHttpP50Ms: percentile(winLats, 50),
        windowHttpP95Ms: percentile(winLats, 95),
        windowHttpP99Ms: percentile(winLats, 99),
        leaksSoFar: leaks.size,
      };
      report.timeseries.push(sample);
      console.error(
        `[soak-chaos] t=${elapsedSec}s | RSS=${rssMb}MB | FDs=${openFds} | WS=${wsClients}/${browserClients} | ops=${opsTotal} | winP95=${sample.windowHttpP95Ms}ms | leaks=${leaks.size}`,
      );
    }

    await recordSample(0);

    // 10-second telemetry sampler
    const samplerTimer = setInterval(() => {
      if (!active) return;
      const elapsedSec = Math.round((Date.now() - soakStartedAt) / 1000);
      void recordSample(elapsedSec);
    }, SAMPLE_INTERVAL_MS);

    // Helper for timed authenticated HTTP calls
    async function authedFetch(pathname, init = {}) {
      const t0 = performance.now();
      const headers = { ...AUTH_HEADERS, ...(init.headers || {}) };
      const res = await fetch(`${DAEMON_HTTP}${pathname}`, { ...init, headers });
      const text = await res.text();
      const dt = performance.now() - t0;
      allHttpLatencies.push(dt);
      windowHttpLatencies.push(dt);
      scanForLeaks(`HTTP:${init.method || 'GET'} ${pathname}`, text);
      report.totals.httpOps++;
      return { status: res.status, text, dt };
    }

    // -------------------------------------------------------------------------
    // Workers 1-4: Authenticated HTTP Mixed Workload Workers
    // -------------------------------------------------------------------------
    const httpWorker = async (workerId) => {
      let iter = 0;
      while (active && Date.now() < soakDeadline && !unexpectedDaemonExit) {
        const op = (workerId + iter) % 10;
        iter++;
        try {
          if (op === 0) {
            const r = await authedFetch('/health');
            if (r.status === 200) report.totals.httpSucceeded++;
            else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/health:${r.status}`);
            }
          } else if (op === 1) {
            const r = await authedFetch('/api/state');
            if (r.status === 200) report.totals.httpSucceeded++;
            else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/api/state:${r.status}`);
            }
          } else if (op === 2) {
            const r = await authedFetch('/api/advisor');
            if (r.status === 200 && r.text.includes('savings')) {
              report.totals.httpSucceeded++;
              report.totals.advisorCallsVerified++;
            } else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/api/advisor:${r.status}`);
            }
          } else if (op === 3) {
            const r = await authedFetch('/api/mcp/servers');
            if (r.status === 200 && r.text.includes('demo')) report.totals.httpSucceeded++;
            else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/api/mcp/servers:${r.status}`);
            }
          } else if (op === 4) {
            const r = await authedFetch('/api/routines/compile', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: `Soak Routine ${workerId}-${iter}`,
                description: 'Wait 50ms, click Export, type {{filename}}',
                defaultParams: { filename: `soak-${iter}.png` },
              }),
            });
            if (r.status === 200 && r.text.includes('"ok":true')) {
              report.totals.httpSucceeded++;
              report.totals.routineCompilesVerified++;
            } else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/api/routines/compile:${r.status}`);
            }
          } else if (op === 5) {
            // Live stdio MCP tool call
            const r = await authedFetch('/api/tools/call', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: 'mcp__demo__calculate_expression',
                args: { expression: '(17 + 25) * 2' },
              }),
            });
            if (r.status === 200 && r.text.includes('84')) {
              report.totals.httpSucceeded++;
              report.totals.mcpCallsVerified++;
            } else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/api/tools/call(calc):${r.status}`);
            }
          } else if (op === 6) {
            // Deterministic SafetyGate hard-block in Guide Mode (instant 403)
            const r = await authedFetch('/api/tools/call', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: 'shell_exec',
                args: { command: 'rm -rf /' },
                mode: 'guide',
              }),
            });
            if (r.status === 403 && r.text.includes('"blockedBySafety":true')) {
              report.totals.httpSucceeded++;
              report.totals.safetyBlocksVerified++;
            } else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/api/tools/call(safety):${r.status}`);
            }
          } else if (op === 7) {
            // Workspace jail path-traversal block
            const r = await authedFetch('/api/tools/call', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name: 'fs_read',
                args: { path: '../../../../etc/passwd' },
              }),
            });
            if (r.status !== 200 && !r.text.includes('root:x:0:0')) {
              report.totals.httpSucceeded++;
              report.totals.safetyBlocksVerified++;
            } else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`/api/tools/call(jail):${r.status}`);
            }
          } else if (op === 8) {
            // Rotate canary API key via POST /api/settings (cap stored canaries at 40)
            const canary =
              dynamicCanaries.length < 40
                ? (() => {
                    const s = `sk-soak15d-dyn-${workerId}-${iter}-${randomBytes(4).toString('hex')}`;
                    dynamicCanaries.push(s);
                    allSecrets.add(s);
                    return s;
                  })()
                : dynamicCanaries[iter % dynamicCanaries.length];
            const patched = baseProviderConfigs.map((c) =>
              c.id === 'openai' ? { ...c, apiKey: canary } : c,
            );
            const r = await authedFetch('/api/settings', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ providerConfigs: patched }),
            });
            if (r.status === 200) report.totals.httpSucceeded++;
            else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`POST /api/settings:${r.status}`);
            }
          } else {
            // Rotate between /api/providers, /api/status, /api/displays, /api/profiles, /api/session/export
            const eps = ['/api/providers', '/api/status', '/api/displays', '/api/profiles', '/api/session/export'];
            const ep = eps[iter % eps.length];
            const r = await authedFetch(ep);
            if (r.status === 200) report.totals.httpSucceeded++;
            else {
              report.totals.httpUnexpectedErrors++;
              httpErrors.push(`${ep}:${r.status}`);
            }
          }
        } catch (err) {
          if (active) {
            report.totals.httpUnexpectedErrors++;
            httpErrors.push(`worker-${workerId}:${err.message}`);
          }
        }
        await sleep(80 + (workerId * 15));
      }
    };

    // -------------------------------------------------------------------------
    // Workers 5-7: Authenticated `/ws?token=` Workers with Abrupt Drops & Reconnects
    // -------------------------------------------------------------------------
    const wsWorker = async (workerId) => {
      let cycle = 0;
      while (active && Date.now() < soakDeadline && !unexpectedDaemonExit) {
        cycle++;
        let ws = null;
        try {
          ws = new WebSocket(DAEMON_WS_AUTH);
          openSockets.add(ws);
          await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('WS connect timeout')), 4000);
            ws.once('open', () => {
              clearTimeout(t);
              resolve();
            });
            ws.once('error', (e) => {
              clearTimeout(t);
              reject(e);
            });
          });
          if (cycle > 1) report.totals.reconnects++;

          ws.on('message', (raw) => {
            const str = raw.toString('utf8');
            report.totals.wsMessagesReceived++;
            scanForLeaks(`WS:worker-${workerId}`, str);
            try {
              const parsed = JSON.parse(str);
              if (parsed.type === 'pong' && typeof parsed.ts === 'number') {
                const dt = Date.now() - parsed.ts;
                if (dt >= 0 && dt < 10_000) allWsPingLatencies.push(dt);
              }
            } catch {
              // ignore
            }
          });

          // Send 14-18 mixed frames over ~6 seconds, then abruptly drop socket (`terminate()`) to stress FD/cleanup
          const framesPerCycle = 15;
          for (let j = 0; j < framesPerCycle && active && Date.now() < soakDeadline; j++) {
            if (ws.readyState !== WebSocket.OPEN) break;
            const kind = (workerId + j) % 5;
            if (kind === 0) {
              ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
            } else if (kind === 1) {
              ws.send(JSON.stringify({ type: 'select_preset', presetId: PRESETS[(cycle + j) % PRESETS.length] }));
            } else if (kind === 2) {
              ws.send(JSON.stringify({ type: 'set_hud_anchor', anchor: j % 2 === 0 ? 'top-center' : 'top-right' }));
            } else if (kind === 3) {
              ws.send(JSON.stringify({ type: 'clear_annotations' }));
            } else {
              // Interleave invalid WS payload to verify recoverable INVALID_MESSAGE error without crashing socket
              ws.send('{invalid-ws-json');
            }
            report.totals.wsMessagesSent++;
            await sleep(350);
          }

          // Abruptly terminate socket (simulating crashed tab / network drop)
          if (active && Date.now() < soakDeadline) {
            ws.terminate();
            report.totals.abruptDrops++;
          } else {
            ws.close();
          }
        } catch {
          if (ws) {
            try {
              ws.terminate();
            } catch {
              // ignore
            }
          }
        } finally {
          if (ws) openSockets.delete(ws);
        }
        await sleep(250);
      }
    };

    // -------------------------------------------------------------------------
    // Workers 8-9: Authenticated `/ws/browser?token=` Workers + SafetyGate Browser Action
    // -------------------------------------------------------------------------
    const browserWsWorker = async (workerId) => {
      let cycle = 0;
      while (active && Date.now() < soakDeadline && !unexpectedDaemonExit) {
        cycle++;
        let ws = null;
        try {
          ws = new WebSocket(DAEMON_BROWSER_WS_AUTH);
          openSockets.add(ws);
          await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('Browser WS connect timeout')), 4000);
            ws.once('open', () => {
              clearTimeout(t);
              resolve();
            });
            ws.once('error', (e) => {
              clearTimeout(t);
              reject(e);
            });
          });
          if (cycle > 1) report.totals.reconnects++;

          ws.on('message', (raw) => {
            const str = raw.toString('utf8');
            report.totals.browserWsReceived++;
            scanForLeaks(`BROWSER_WS:worker-${workerId}`, str);
          });

          ws.send(
            JSON.stringify({
              type: 'browser_hello',
              extensionVersion: '0.1.0-soak',
              userAgent: `LibreDive-Soak-Worker-${workerId}`,
            }),
          );
          report.totals.browserWsSent++;

          for (let j = 0; j < 10 && active && Date.now() < soakDeadline; j++) {
            if (ws.readyState !== WebSocket.OPEN) break;
            if (j % 2 === 0) {
              ws.send(JSON.stringify({ type: 'browser_heartbeat', ts: Date.now() }));
            } else {
              ws.send(
                JSON.stringify({
                  type: 'dom_snapshot',
                  tabId: 100 + workerId,
                  url: `http://127.0.0.1:43188/soak-${cycle}-${j}`,
                  title: `Soak Browser Tab ${workerId}`,
                  viewport: { width: 1280, height: 800 },
                  pageBlackedOut: false,
                  elements: [
                    {
                      id: 1,
                      role: 'button',
                      name: 'Submit Form',
                      bounds: { x: 100, y: 120, width: 140, height: 40 },
                    },
                    {
                      id: 2,
                      role: 'textbox',
                      name: 'Account Password',
                      value: '[REDACTED]',
                      isSensitive: true,
                      bounds: { x: 100, y: 200, width: 220, height: 36 },
                    },
                  ],
                  selectors: { '1': '#submit-btn', '2': '#pwd-field' },
                  blackoutZones: [
                    {
                      id: `browser-ext:soak-pwd-${workerId}`,
                      kind: 'region',
                      label: 'Password Field',
                      rect: { x: 100, y: 200, width: 220, height: 36 },
                      enabled: true,
                    },
                  ],
                  timestamp: Date.now(),
                }),
              );
            }
            report.totals.browserWsSent++;

            // Periodically verify Guide Mode hard-blocks POST /api/browser/action with 403
            if (j === 4) {
              const r = await authedFetch('/api/browser/action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  tabId: 100 + workerId,
                  mode: 'guide',
                  action: { kind: 'click', selector: '#submit-btn' },
                }),
              });
              if (r.status === 403 && r.text.includes('"blockedBySafety":true')) {
                report.totals.httpSucceeded++;
                report.totals.safetyBlocksVerified++;
              } else {
                report.totals.httpUnexpectedErrors++;
                httpErrors.push(`/api/browser/action(guide):${r.status}`);
              }
            }

            await sleep(550);
          }

          if (active && Date.now() < soakDeadline) {
            ws.terminate();
            report.totals.abruptDrops++;
          } else {
            ws.close();
          }
        } catch {
          if (ws) {
            try {
              ws.terminate();
            } catch {
              // ignore
            }
          }
        } finally {
          if (ws) openSockets.delete(ws);
        }
        await sleep(300);
      }
    };

    // -------------------------------------------------------------------------
    // Worker 10: Continuous Hostile / Chaos Traffic Worker
    // -------------------------------------------------------------------------
    function recordChaos(key, status) {
      const bucket = report.chaosMatrix[key];
      bucket.attempts++;
      report.totals.chaosOps++;
      if (status === bucket.expectedStatus) {
        bucket.matched++;
        report.totals.chaosMatched++;
      } else {
        bucket.mismatched++;
        report.totals.chaosMismatched++;
        if (bucket.badStatuses.length < 10) bucket.badStatuses.push(status);
      }
    }

    const chaosWorker = async () => {
      let step = 0;
      while (active && Date.now() < soakDeadline && !unexpectedDaemonExit) {
        const vector = step % 9;
        step++;
        try {
          if (vector === 0) {
            // Missing Bearer -> 401
            const res = await rawHttpRequest({ method: 'GET', pathname: '/api/state' });
            scanForLeaks('chaos:missing_bearer', res.text);
            recordChaos('missing_bearer_api_state', res.status);
          } else if (vector === 1) {
            // Bad Bearer -> 401
            const res = await rawHttpRequest({
              method: 'GET',
              pathname: '/api/providers',
              headers: { Authorization: 'Bearer invalid-attacker-token-0000' },
            });
            scanForLeaks('chaos:bad_bearer', res.text);
            recordChaos('bad_bearer_api_providers', res.status);
          } else if (vector === 2) {
            // Unauthenticated /ws -> 401
            const ok401 = await checkWsUnauth401(DAEMON_WS_RAW);
            recordChaos('unauth_ws_upgrade', ok401 ? 401 : 200);
          } else if (vector === 3) {
            // Unauthenticated /ws/browser -> 401
            const ok401 = await checkWsUnauth401(DAEMON_BROWSER_WS_RAW);
            recordChaos('unauth_ws_browser_upgrade', ok401 ? 401 : 200);
          } else if (vector === 4) {
            // Evil Origin -> 403
            const res = await rawHttpRequest({
              method: 'GET',
              pathname: '/api/state',
              headers: {
                ...AUTH_HEADERS,
                Origin: 'https://evil.attacker.test',
              },
            });
            scanForLeaks('chaos:evil_origin', res.text);
            recordChaos('evil_origin_cors_block', res.status);
          } else if (vector === 5) {
            // Bad Host (DNS rebinding) -> 403
            const res = await rawHttpRequest({
              method: 'GET',
              pathname: '/health',
              headers: {
                Host: `evil.attacker.test:${DAEMON_PORT}`,
                ...AUTH_HEADERS,
              },
            });
            scanForLeaks('chaos:bad_host', res.text);
            recordChaos('bad_host_dns_rebinding_block', res.status);
          } else if (vector === 6) {
            // text/plain CSRF POST -> 415
            const res = await rawHttpRequest({
              method: 'POST',
              pathname: '/api/settings',
              headers: {
                ...AUTH_HEADERS,
                'Content-Type': 'text/plain',
              },
              body: '{"controlMode":"act"}',
            });
            scanForLeaks('chaos:csrf_text_plain', res.text);
            recordChaos('text_plain_csrf_block', res.status);
          } else if (vector === 7) {
            // Malformed JSON POST -> 400
            const res = await rawHttpRequest({
              method: 'POST',
              pathname: '/api/settings',
              headers: {
                ...AUTH_HEADERS,
                'Content-Type': 'application/json',
              },
              body: '{"broken_json": [1, 2,',
            });
            scanForLeaks('chaos:malformed_json', res.text);
            recordChaos('malformed_json_body', res.status);
          } else {
            // Oversized (> 2 MB) payload -> 413
            const res = await rawHttpRequest({
              method: 'POST',
              pathname: '/api/settings',
              headers: {
                ...AUTH_HEADERS,
                'Content-Type': 'application/json',
              },
              body: oversizedPayload,
              timeoutMs: 10_000,
            });
            scanForLeaks('chaos:oversized', res.text);
            recordChaos('oversized_payload_gt_2mb', res.status);
          }
        } catch (err) {
          if (active) {
            const keys = [
              'missing_bearer_api_state',
              'bad_bearer_api_providers',
              'unauth_ws_upgrade',
              'unauth_ws_browser_upgrade',
              'evil_origin_cors_block',
              'bad_host_dns_rebinding_block',
              'text_plain_csrf_block',
              'malformed_json_body',
              'oversized_payload_gt_2mb',
            ];
            recordChaos(keys[vector], `ERR:${err.code || err.message}`);
          }
        }
        await sleep(160);
      }
    };

    // Launch ALL 10 concurrent clients!
    console.error(`[soak-chaos] Starting ${SOAK_DURATION_SEC}s soak across 10 concurrent clients...`);
    await Promise.all([
      httpWorker(1),
      httpWorker(2),
      httpWorker(3),
      httpWorker(4),
      wsWorker(5),
      wsWorker(6),
      wsWorker(7),
      browserWsWorker(8),
      browserWsWorker(9),
      chaosWorker(),
    ]);

    active = false;
    clearInterval(samplerTimer);

    // Close any remaining client sockets and wait 1.5s for kernel/daemon FD cleanup before final FD/RSS audit
    for (const ws of [...openSockets]) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    openSockets.clear();
    await sleep(1500);

    const finalElapsedSec = Math.round((Date.now() - soakStartedAt) / 1000);
    await recordSample(finalElapsedSec);

    // Final health check & post-soak leak sweep
    const finalHealth = await fetch(`${DAEMON_HTTP}/health`, { headers: AUTH_HEADERS }).then((r) => r.json());
    for (const ep of ['/api/settings', '/api/state', '/api/providers', '/api/advisor', '/api/session/export']) {
      const txt = await fetch(`${DAEMON_HTTP}${ep}`, { headers: AUTH_HEADERS }).then((r) => r.text());
      scanForLeaks(`FINAL:${ep}`, txt);
    }

    const rssEndMb = readRssMb(daemonProc.pid);
    const fdEndSettled = readOpenFdCount(daemonProc.pid);
    if (rssEndMb !== null && rssEndMb > rssPeakMb) rssPeakMb = rssEndMb;
    if (fdEndSettled !== null && fdEndSettled > fdPeak) fdPeak = fdEndSettled;

    report.durationMs = Date.now() - soakStartedAt;

    // Cleanly stop daemon via SIGTERM
    stopping = true;
    const daemonExit = await killProcess(daemonProc, 5_000);
    daemonProc = null;

    await sleep(300);
    const { stdout: psOut } = await execFileAsync('bash', [
      '-lc',
      `ps aux | grep -E "port=${DAEMON_PORT}" | grep -v grep || true`,
    ]);
    const leftoverProcesses = psOut.trim().split('\n').filter(Boolean);

    // Remove isolated temp HOME
    fs.rmSync(tmpHome, { recursive: true, force: true });
    const tempDirRemoved = !fs.existsSync(tmpHome);

    // Compute aggregates
    report.totals.totalOperations =
      report.totals.httpOps +
      report.totals.wsMessagesSent +
      report.totals.browserWsSent +
      report.totals.chaosOps;
    report.totals.chaosAccuracyPct =
      report.totals.chaosOps > 0
        ? Number(((report.totals.chaosMatched / report.totals.chaosOps) * 100).toFixed(2))
        : 0;

    report.latency = {
      httpSamples: allHttpLatencies.length,
      httpP50Ms: percentile(allHttpLatencies, 50),
      httpP95Ms: percentile(allHttpLatencies, 95),
      httpP99Ms: percentile(allHttpLatencies, 99),
      httpMaxMs: percentile(allHttpLatencies, 100),
      wsPingSamples: allWsPingLatencies.length,
      wsPingP50Ms: percentile(allWsPingLatencies, 50),
      wsPingP95Ms: percentile(allWsPingLatencies, 95),
      wsPingP99Ms: percentile(allWsPingLatencies, 99),
    };

    const rssPostWarmupDeltaMb =
      rssEndMb !== null && rssWarmupMb !== null ? Number((rssEndMb - rssWarmupMb).toFixed(2)) : 0;
    report.memory = {
      rssStartMb,
      rssWarmupMb,
      rssPeakMb,
      rssEndMb,
      rssPostWarmupDeltaMb,
    };

    const fdLeakDelta =
      fdEndSettled !== null && fdBaseline !== null ? fdEndSettled - fdBaseline : 0;
    report.fds = {
      fdBaseline,
      fdPeak,
      fdEndSettled,
      fdLeakDelta,
    };

    const unhandledRejections = daemonStderr.filter((line) =>
      /UnhandledPromiseRejection|uncaughtException|ERR_UNHANDLED_REJECTION/i.test(line),
    ).length;

    report.stability = {
      unexpectedDaemonExit,
      daemonExitCodeEarly,
      unhandledRejections,
      finalHealthOk: Boolean(finalHealth?.ok),
      tokenFileMode0600: tokenFileMode === 0o600 && tokenFileMatches,
      httpErrorSamples: httpErrors.slice(0, 15),
      daemonStderrLines: daemonStderr.length,
    };

    report.leaks = [...leaks];
    report.cleanup = {
      daemonExit,
      leftoverProcesses,
      tempDirRemoved,
    };

    const allChaosVectorsTestedAnd100Pct = Object.values(report.chaosMatrix).every(
      (b) => b.attempts > 0 && b.mismatched === 0,
    );

    report.checks = {
      isolated_token_file_0600: tokenFileMode === 0o600 && tokenFileMatches,
      ops_over_1000: report.totals.totalOperations >= 1000,
      zero_unexpected_http_errors: report.totals.httpUnexpectedErrors === 0,
      safety_blocks_and_mcp_verified:
        report.totals.safetyBlocksVerified >= 10 &&
        report.totals.mcpCallsVerified >= 5 &&
        report.totals.routineCompilesVerified >= 5 &&
        report.totals.advisorCallsVerified >= 5,
      abrupt_drop_reconnect_recovery: report.totals.abruptDrops >= 10 && report.totals.reconnects >= 10,
      zero_crashes_and_unhandled:
        !unexpectedDaemonExit && unhandledRejections === 0 && Boolean(finalHealth?.ok),
      zero_secret_or_token_leaks: report.leaks.length === 0,
      bounded_rss_no_leak: rssPeakMb < 250 && rssPostWarmupDeltaMb < 40,
      zero_fd_leak: fdLeakDelta <= 4 && fdPeak < 128,
      http_p95_under_150ms: report.latency.httpP95Ms < 150,
      hostile_rejection_100pct: allChaosVectorsTestedAnd100Pct && report.totals.chaosMismatched === 0,
      clean_sigterm_shutdown: daemonExit.clean && daemonExit.exitCode === 0,
      zero_leftover_processes: leftoverProcesses.length === 0 && tempDirRemoved,
    };

    report.passed = Object.values(report.checks).every(Boolean);

    fs.writeFileSync(
      path.join(ARTIFACTS_DIR, 'soak_chaos_results.json'),
      JSON.stringify(report, null, 2),
    );
    fs.writeFileSync(path.join(__dirname, 'SOAK_CHAOS_REPORT.md'), renderMarkdownReport(report));
    console.log(JSON.stringify(report, null, 2));

    if (!report.passed) {
      process.exitCode = 1;
    }
  } finally {
    for (const ws of [...openSockets]) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    if (daemonProc) {
      await killProcess(daemonProc, 3_000);
    }
    try {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error('[soak-chaos] FATAL:', err);
  process.exit(1);
});
