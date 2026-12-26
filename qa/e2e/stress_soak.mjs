#!/usr/bin/env node
/**
 * LibreDive Adversarial Stress, Fuzz & Concurrency Soak Test (`qa/e2e/stress_soak.mjs`)
 *
 * Hammers a live wired daemon (`packages/core/dist/cli.js --port=43199 --demo-mcp --driver=simulated --no-vision`) with:
 * - 8 simultaneous WebSocket clients sending 240+ rapid/concurrent messages:
 *   - Valid commands (`ping`, `set_control_mode`, `set_hud_anchor`, `select_preset`, `clear_annotations`)
 *   - Malformed JSON & binary garbage
 *   - Invalid Zod schema payloads (prototype pollution attempts, invalid enums, wrong types)
 *   - Oversized WS frames (256 KB prompt strings & malformed payloads)
 *   - Rapid `Esc×2` / `emergency_stop` barge-in storm (40 rapid emergency stops)
 *   - Concurrent preset hot-switches across all 5 presets
 * - Concurrent Secret-Update Race Condition Storm:
 *   - 25 concurrent `POST /api/settings` calls injecting unique canary API keys (`sk-race-canary-0..24`)
 *   - Interleaved with 40 concurrent `GET /api/settings`, `GET /api/state`, `GET /api/providers`
 *   - ALL 8 WS clients inspect EVERY frame received -> assert ZERO API key leaks under race conditions!
 * - Measures p50 / p95 / max WS ping latency & HTTP latency, RSS memory before/peak/after, and clean exit (`0` zombies).
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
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

const DAEMON_PORT = 43199;
const DAEMON_HTTP = `http://127.0.0.1:${DAEMON_PORT}`;
const AUTH_TOKEN = 'e2e-stress-soak-bearer-token-wave12';
const AUTH_HEADERS = { Authorization: `Bearer ${AUTH_TOKEN}` };
const DAEMON_WS = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
const DAEMON_WS_AUTH = `${DAEMON_WS}?token=${encodeURIComponent(AUTH_TOKEN)}`;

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
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function getRssMb(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
    if (match) return Number((Number(match[1]) / 1024).toFixed(2));
  } catch {
    // ignore
  }
  return null;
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
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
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

async function main() {
  const envCanaries = {
    OPENAI_API_KEY: 'sk-soak-env-openai-11111',
    OPENROUTER_API_KEY: 'sk-soak-env-openrouter-22222',
    ANTHROPIC_API_KEY: 'sk-soak-env-anthropic-33333',
  };
  const raceCanaries = Array.from({ length: 25 }, (_, i) => `sk-soak-race-secret-${i}-${Date.now()}`);
  const allCanaries = [...Object.values(envCanaries), ...raceCanaries, AUTH_TOKEN];

  let daemonProc = null;
  const clients = [];
  const report = {
    timestamp: new Date().toISOString(),
    daemonUrl: DAEMON_HTTP,
    checks: {},
    metrics: {},
    leaks: [],
  };

  try {
    console.error(`[stress-soak] Booting live wired daemon on ${DAEMON_HTTP} with Bearer auth...`);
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
        env: { ...process.env, ...envCanaries },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    const daemonStderr = [];
    daemonProc.stderr.on('data', (d) => daemonStderr.push(d.toString().trim()));

    await waitForHttp(`${DAEMON_HTTP}/health`, 15000);
    await sleep(300);

    // 0) Verify unauthenticated /health minimal + HTTP & WS return 401
    const unauthHealthRes = await fetch(`${DAEMON_HTTP}/health`).then((r) => r.json());
    const unauthStateRes = await fetch(`${DAEMON_HTTP}/api/state`);
    const unauthSettingsRes = await fetch(`${DAEMON_HTTP}/api/settings`);
    const unauthWs401 = await checkWsUnauth401(DAEMON_WS);

    const rssStartMb = await getRssMb(daemonProc.pid);
    let rssPeakMb = rssStartMb ?? 0;

    const recordRss = async () => {
      const cur = await getRssMb(daemonProc.pid);
      if (cur && cur > rssPeakMb) rssPeakMb = cur;
      return cur;
    };

    // Open 8 concurrent authenticated WS clients
    const wsLeakSet = new Set();
    const pongLatenciesMs = [];
    let totalWsReceived = 0;
    let totalInvalidErrors = 0;

    for (let i = 0; i < 8; i++) {
      const ws = new WebSocket(DAEMON_WS_AUTH);
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      ws.on('message', (raw) => {
        const str = raw.toString('utf8');
        totalWsReceived++;
        for (const secret of allCanaries) {
          if (str.includes(secret)) {
            wsLeakSet.add(`WS:client-${i}:${secret.slice(0, 24)}`);
          }
        }
        try {
          const parsed = JSON.parse(str);
          if (parsed.type === 'pong' && typeof parsed.ts === 'number') {
            const dt = Date.now() - parsed.ts;
            if (dt >= 0 && dt < 10000) pongLatenciesMs.push(dt);
          } else if (parsed.type === 'error' && parsed.code === 'INVALID_MESSAGE') {
            totalInvalidErrors++;
          }
        } catch {
          // ignore
        }
      });
      clients.push(ws);
    }

    await sleep(150);
    let wsSentCount = 0;

    // 1) Fire 240+ mixed rapid/concurrent WS messages across all 8 clients!
    console.error('[stress-soak] Firing 240+ mixed valid/fuzz/oversized/barge-in/preset WS storm...');
    const oversized256k = 'A'.repeat(256 * 1024);

    const wsStormPromises = clients.map(async (ws, idx) => {
      for (let j = 0; j < 32; j++) {
        const mod = (idx + j) % 8;
        if (mod === 0) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } else if (mod === 1) {
          ws.send(JSON.stringify({ type: 'select_preset', presetId: PRESETS[j % PRESETS.length] }));
        } else if (mod === 2) {
          ws.send(JSON.stringify({ type: 'emergency_stop', reason: 'double-esc' }));
        } else if (mod === 3) {
          ws.send('{malformed json ' + j);
        } else if (mod === 4) {
          ws.send(JSON.stringify({ type: 'set_control_mode', mode: 'INVALID_HACK_MODE', __proto__: { polluted: true } }));
        } else if (mod === 5) {
          ws.send(JSON.stringify({ type: 'set_hud_anchor', anchor: j % 2 === 0 ? 'top-center' : 'top-right' }));
        } else if (mod === 6) {
          ws.send(JSON.stringify({ type: 'stop_action', keepVoiceConnected: true }));
        } else {
          // Oversized frame (256 KB) on selected iterations to test buffer/memory bounds
          if (j < 2) {
            ws.send(JSON.stringify({ type: 'unknown_oversized_type', blob: oversized256k }));
          } else {
            ws.send(JSON.stringify({ type: 'clear_annotations' }));
          }
        }
        wsSentCount++;
        if (j % 8 === 0) await sleep(5);
      }
    });

    // 2) Simultaneously run Concurrent POST /api/settings Secret Race Storm + Concurrent GET reads!
    console.error('[stress-soak] Running concurrent secret-injection race storm (25 POSTs + 40 GETs)...');
    const httpLatenciesMs = [];
    const httpLeaks = new Set();

    const baseSettings = await fetch(`${DAEMON_HTTP}/api/settings`, { headers: AUTH_HEADERS }).then((r) => r.json());
    const baseConfigs = baseSettings.providerConfigs || [];

    const secretPosts = raceCanaries.map(async (secret, i) => {
      const targetId = i % 2 === 0 ? 'openai' : 'openrouter';
      const patchedConfigs = baseConfigs.map((c) =>
        c.id === targetId ? { ...c, apiKey: secret } : c,
      );
      const t0 = performance.now();
      const res = await fetch(`${DAEMON_HTTP}/api/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
        body: JSON.stringify({ providerConfigs: patchedConfigs }),
      });
      const txt = await res.text();
      httpLatenciesMs.push(performance.now() - t0);
      for (const s of allCanaries) {
        if (txt.includes(s)) httpLeaks.add(`POST /api/settings:${s.slice(0, 24)}`);
      }
      return res.status;
    });

    const concurrentReads = Array.from({ length: 40 }, async (_, i) => {
      const ep = i % 3 === 0 ? '/api/settings' : i % 3 === 1 ? '/api/state' : '/api/providers';
      await sleep(i * 3);
      const t0 = performance.now();
      const res = await fetch(`${DAEMON_HTTP}${ep}`, { headers: AUTH_HEADERS });
      const txt = await res.text();
      httpLatenciesMs.push(performance.now() - t0);
      for (const s of allCanaries) {
        if (txt.includes(s)) httpLeaks.add(`GET ${ep}:${s.slice(0, 24)}`);
      }
      return res.status;
    });

    const [_, postStatuses, readStatuses] = await Promise.all([
      Promise.all(wsStormPromises),
      Promise.all(secretPosts),
      Promise.all(concurrentReads),
    ]);

    await recordRss();
    await sleep(300);

    // Measure clean post-storm WS ping latencies (20 sequential pings)
    for (let i = 0; i < 20; i++) {
      clients[0].send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      await sleep(10);
    }
    await sleep(150);

    // Final health & post-soak leak sweep
    const finalHealth = await fetch(`${DAEMON_HTTP}/health`).then((r) => r.json());
    for (const ep of ['/api/settings', '/api/state', '/api/providers']) {
      const txt = await fetch(`${DAEMON_HTTP}${ep}`, { headers: AUTH_HEADERS }).then((r) => r.text());
      for (const s of allCanaries) {
        if (txt.includes(s)) httpLeaks.add(`FINAL GET ${ep}:${s.slice(0, 24)}`);
      }
    }

    const rssEndMb = await recordRss();

    for (const ws of clients) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    await sleep(150);

    const daemonExit = await killProcess(daemonProc);
    daemonProc = null;

    // Check zero zombies
    await sleep(250);
    const { stdout: psOut } = await execFileAsync('bash', [
      '-lc',
      `ps aux | grep -E "port=${DAEMON_PORT}|demo-mcp-server" | grep -v grep || true`,
    ]);
    const leftovers = psOut.trim().split('\n').filter(Boolean);

    const allLeaks = [...wsLeakSet, ...httpLeaks];
    report.leaks = allLeaks;

    report.metrics = {
      wsClients: 8,
      wsMessagesSent: wsSentCount,
      wsMessagesReceived: totalWsReceived,
      wsInvalidErrorsReturned: totalInvalidErrors,
      wsPingSamples: pongLatenciesMs.length,
      wsPingP50Ms: percentile(pongLatenciesMs, 50),
      wsPingP95Ms: percentile(pongLatenciesMs, 95),
      wsPingMaxMs: percentile(pongLatenciesMs, 100),
      httpRequestsCount: httpLatenciesMs.length,
      httpP50Ms: percentile(httpLatenciesMs, 50),
      httpP95Ms: percentile(httpLatenciesMs, 95),
      httpMaxMs: percentile(httpLatenciesMs, 100),
      rssStartMb,
      rssPeakMb,
      rssEndMb,
      rssDeltaMb: rssStartMb && rssEndMb ? Number((rssEndMb - rssStartMb).toFixed(2)) : null,
      daemonExit,
      leftoverProcesses: leftovers,
      daemonStderrCount: daemonStderr.length,
    };

    report.checks = {
      unauth_health_minimal: Boolean(unauthHealthRes?.ok === true && unauthHealthRes?.authRequired === true),
      unauth_api_state_401: unauthStateRes.status === 401,
      unauth_http_401: unauthSettingsRes.status === 401,
      unauth_ws_401: unauthWs401,
      sent_over_200_ws_messages: wsSentCount >= 200,
      all_secret_posts_200: postStatuses.every((s) => s === 200),
      all_concurrent_reads_200: readStatuses.every((s) => s === 200),
      malformed_and_fuzz_handled_safely: totalInvalidErrors >= 40,
      zero_api_key_and_token_leaks_under_concurrency: allLeaks.length === 0,
      daemon_healthy_post_soak: Boolean(finalHealth?.ok),
      ws_p95_under_200ms: report.metrics.wsPingP95Ms < 200,
      http_p95_under_350ms: report.metrics.httpP95Ms < 350,
      bounded_rss_under_250mb: (rssPeakMb ?? 0) < 250,
      clean_shutdown_exit_0: daemonExit.clean && daemonExit.exitCode === 0,
      zero_zombie_processes: leftovers.length === 0,
    };

    report.passed = Object.values(report.checks).every(Boolean);
    fs.writeFileSync(
      path.join(ARTIFACTS_DIR, 'stress_soak_results.json'),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    for (const ws of clients) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    if (daemonProc) {
      await killProcess(daemonProc);
    }
  }
}

main().catch((err) => {
  console.error('[stress-soak] FATAL:', err);
  process.exit(1);
});
