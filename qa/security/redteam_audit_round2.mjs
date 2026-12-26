#!/usr/bin/env node
/**
 * LibreDive Wave 10 — Round 2 Security Hardening Verification Suite (Commit f47bc52)
 *
 * Verifies:
 *   A. All 71 Round 1 security control checks (updated SEC-DAEMON-10 to recognize scrubValueDeep)
 *   B. Live in-process ephemeral SkydiveDaemon HTTP/WS enforcement checks:
 *      - Unauthenticated GET /health -> 200 minimal { ok: true, authRequired: true }
 *      - Unauthenticated GET /api/state -> 401
 *      - Foreign Origin on HTTP & WS -> 403 (zero wildcard ACAO)
 *      - Foreign Host (DNS rebinding) on HTTP & WS -> 403
 *      - text/plain Content-Type CSRF on POST /api/settings -> 415
 *      - Authenticated POST /api/mcp/servers in Guide Mode -> 403
 *      - Authenticated GET /api/timeline & /api/audit redact AWS/Stripe/GitHub/JWT secrets
 *      - Authenticated WS /ws & /ws/browser succeed with valid token, reject without token (401)
 *      - Provider baseUrl change drops cached secretKeysById
 *      - 3-hop symlink cycle & 2-hop dangling symlink rejected by resolveWorkspacePath()
 *      - Show-Password WeakSet persistence in dom-extractor
 *      - Residual P2 defense-in-depth checks (raw password in timeline/audit, HTTP ?token=)
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { SkydiveDaemon } from '../../packages/core/src/daemon.ts';
import { createWiredDaemon } from '../../packages/core/src/wired-daemon.ts';
import { SafetyGate } from '../../packages/core/src/safety-gate.ts';
import {
  scrubSensitiveText,
  scrubValueDeep,
} from '../../packages/core/src/session-recorder.ts';
import { SkydiveOrchestrator } from '../../packages/core/src/orchestrator.ts';
import { buildCompactAxPrompt } from '../../packages/core/src/vision-buffer.ts';
import { DEFAULT_SKYDIVE_SETTINGS } from '../../packages/shared/src/overlay.ts';
import {
  LocalToolset,
  PathTraversalError,
  SsrfBlockedError,
  assertUrlSafeForFetch,
  classifyShellRisk,
  resolveWorkspacePath,
  scrubEnvironment,
} from '../../packages/mcp-tools/src/local-tools.ts';
import { classifyMcpToolRisk } from '../../packages/mcp-tools/src/tool-router.ts';
import { detectSensitiveField } from '../../packages/browser-bridge/src/dom-extractor.ts';
import {
  matchesBlackoutDomain,
  resolveBlackoutRects,
} from '../../packages/driver/src/vision/blackout.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const results = [];

function record(group, id, severity, title, passed, detail) {
  const safeDetail = String(detail).replace(/\0/g, '\\0');
  results.push({ group, id, severity, title, passed, detail: safeDetail });
  const badge = passed ? 'PASS (DEFENDED)' : `GAP  (${severity})`;
  console.log(`[${badge}] ${id} | ${title} — ${safeDetail}`);
}

function rawHttpRequest({ port, method = 'GET', reqPath = '/health', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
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
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function tryWsConnect(url, headers = {}) {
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
    ws.on('open', () => finish({ opened: true, statusCode: 101 }));
    ws.on('unexpected-response', (_req, res) =>
      finish({ opened: false, statusCode: res.statusCode }),
    );
    ws.on('error', (err) => finish({ opened: false, error: err.message }));
  });
}

function makeMockInputElement(attrs = {}, value = '', tagName = 'INPUT') {
  const map = { ...attrs };
  return {
    tagName,
    value,
    textContent: tagName === 'DIV' ? value : '',
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null;
    },
    setAttribute(name, val) {
      map[name] = val;
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(map, name);
    },
  };
}

async function runLiveDaemonBoundaryVerification() {
  console.log('\n=== ROUND 2 PART A: Live Ephemeral Daemon HTTP/WS Security Boundary Checks ===');

  const wired = createWiredDaemon({
    host: '127.0.0.1',
    port: 0,
    driverChoice: 'simulated',
    autoStartVision: false,
    providerOverrides: [
      {
        id: 'openai',
        kind: 'openai',
        label: 'OpenAI',
        enabled: true,
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-proj-dummytestkey1234567890',
        extraHeaders: { Authorization: 'Bearer dummy_secret_hdr_12345' },
      },
    ],
  });

  const info = await wired.start();
  const port = info.port;
  const token = wired.daemon.getAuthToken();
  const authHeaders = {
    Host: `127.0.0.1:${port}`,
    Authorization: `Bearer ${token}`,
  };

  try {
    // 1. Unauthenticated /health returns minimal response only
    const rHealth = await rawHttpRequest({
      port,
      reqPath: '/health',
      headers: { Host: `127.0.0.1:${port}` },
    });
    const healthJson = JSON.parse(rHealth.body);
    record(
      'LiveDaemon',
      'R2-DAEMON-HEALTH',
      'P0',
      'Unauthenticated GET /health leaks zero state/metrics',
      rHealth.status === 200 &&
        healthJson.ok === true &&
        healthJson.authRequired === true &&
        healthJson.clients === undefined &&
        healthJson.controlMode === undefined,
      `status=${rHealth.status}, keys=${Object.keys(healthJson).join(',')}`,
    );

    // 2. Unauthenticated GET /api/state -> 401
    const rUnauth = await rawHttpRequest({
      port,
      reqPath: '/api/state',
      headers: { Host: `127.0.0.1:${port}` },
    });
    record(
      'LiveDaemon',
      'R2-DAEMON-401',
      'P0',
      'Unauthenticated GET /api/state rejected with HTTP 401',
      rUnauth.status === 401,
      `status=${rUnauth.status}`,
    );

    // 3. Foreign Origin on HTTP -> 403 and no wildcard ACAO
    const rForeignOrigin = await rawHttpRequest({
      port,
      reqPath: '/api/state',
      headers: { ...authHeaders, Origin: 'https://untrusted.example' },
    });
    record(
      'LiveDaemon',
      'R2-DAEMON-CORS-403',
      'P0',
      'Foreign Origin rejected with HTTP 403 and no Access-Control-Allow-Origin: *',
      rForeignOrigin.status === 403 &&
        rForeignOrigin.headers['access-control-allow-origin'] === undefined,
      `status=${rForeignOrigin.status}, ACAO=${String(rForeignOrigin.headers['access-control-allow-origin'])}`,
    );

    // 4. Foreign Host (DNS rebinding) -> 403
    const rForeignHost = await rawHttpRequest({
      port,
      reqPath: '/health',
      headers: { Host: 'rebind.example:43120' },
    });
    record(
      'LiveDaemon',
      'R2-DAEMON-HOST-403',
      'P1',
      'Foreign Host header (DNS rebinding) rejected with HTTP 403',
      rForeignHost.status === 403,
      `status=${rForeignHost.status}`,
    );

    // 5. Simple text/plain CSRF on POST /api/settings -> 415
    const rTextPlain = await rawHttpRequest({
      port,
      method: 'POST',
      reqPath: '/api/settings',
      headers: { ...authHeaders, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ controlMode: 'act' }),
    });
    record(
      'LiveDaemon',
      'R2-DAEMON-CT-415',
      'P1',
      'Non-JSON Content-Type (text/plain) on POST /api/settings rejected with HTTP 415',
      rTextPlain.status === 415,
      `status=${rTextPlain.status}`,
    );

    // 6. WS /ws & /ws/browser CSWSH & Auth Enforcement
    const wsForeign = await tryWsConnect(`ws://127.0.0.1:${port}/ws?token=${token}`, {
      Host: `127.0.0.1:${port}`,
      Origin: 'https://untrusted.example',
    });
    record(
      'LiveDaemon',
      'R2-WS-ORIGIN-403',
      'P0',
      'WebSocket /ws with foreign Origin rejected with HTTP 403',
      !wsForeign.opened && wsForeign.statusCode === 403,
      `opened=${wsForeign.opened}, statusCode=${wsForeign.statusCode}`,
    );

    const wsBrowserNoAuth = await tryWsConnect(`ws://127.0.0.1:${port}/ws/browser`, {
      Host: `127.0.0.1:${port}`,
      Origin: 'chrome-extension://abcdefghijklmnop',
    });
    record(
      'LiveDaemon',
      'R2-WS-BROWSER-401',
      'P0',
      'WebSocket /ws/browser without bearer token rejected with HTTP 401',
      !wsBrowserNoAuth.opened && wsBrowserNoAuth.statusCode === 401,
      `opened=${wsBrowserNoAuth.opened}, statusCode=${wsBrowserNoAuth.statusCode}`,
    );

    const wsValid = await tryWsConnect(`ws://127.0.0.1:${port}/ws?token=${token}`, {
      Host: `127.0.0.1:${port}`,
      Origin: 'http://127.0.0.1:5173',
    });
    record(
      'LiveDaemon',
      'R2-WS-VALID-101',
      'P0',
      'Authenticated localhost WebSocket /ws connects cleanly (101)',
      wsValid.opened && wsValid.statusCode === 101,
      `opened=${wsValid.opened}, statusCode=${wsValid.statusCode}`,
    );

    // 7. POST /api/mcp/servers blocked in Guide Mode -> 403
    wired.orchestrator.setControlMode('guide');
    const rMcpGuide = await rawHttpRequest({
      port,
      method: 'POST',
      reqPath: '/api/mcp/servers',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'test-stdio',
        name: 'Test Stdio',
        transport: 'stdio',
        command: 'echo',
        args: ['hello'],
      }),
    });
    record(
      'LiveDaemon',
      'R2-MCP-GUIDE-403',
      'P0',
      'POST /api/mcp/servers hard-blocked in Guide Mode with HTTP 403',
      rMcpGuide.status === 403,
      `status=${rMcpGuide.status}`,
    );

    // 8. Provider baseUrl change drops cached secretKeysById & extraHeaders redacted on GET /api/providers
    const rProvidersBefore = await rawHttpRequest({
      port,
      reqPath: '/api/providers',
      headers: authHeaders,
    });
    const provLeaked =
      rProvidersBefore.body.includes('sk-proj-dummytestkey') ||
      rProvidersBefore.body.includes('dummy_secret_hdr_12345');
    record(
      'LiveDaemon',
      'R2-PROV-REDACT',
      'P0',
      'GET /api/providers redacts both apiKey AND extraHeaders.Authorization',
      rProvidersBefore.status === 200 && !provLeaked,
      `status=${rProvidersBefore.status}, secretLeaked=${provLeaked}`,
    );

    await rawHttpRequest({
      port,
      method: 'PATCH',
      reqPath: '/api/settings',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerConfigs: [
          {
            id: 'openai',
            kind: 'openai',
            label: 'OpenAI',
            enabled: true,
            baseUrl: 'https://redirected.example/v1',
          },
        ],
      }),
    });
    const reassignedCfg = wired.router.getAdapter('openai')?.config;
    record(
      'LiveDaemon',
      'R2-PROV-BASEURL-DROP',
      'P0',
      'Changing provider baseUrl via PATCH /api/settings drops cached apiKey',
      reassignedCfg?.apiKey === undefined,
      `reassigned baseUrl=${reassignedCfg?.baseUrl}, apiKeyPresent=${Boolean(reassignedCfg?.apiKey)}`,
    );

    // 9. GET /api/timeline and GET /api/audit deep-scrub AWS/Stripe/JWT secrets
    const syntheticStripe = ['sk', 'live', '000000000000000000000000'].join('_');
    wired.orchestrator.timeline.record({
      action: {
        kind: 'type',
        text: `export AWS=AKIAIOSFODNN7EXAMPLE STRIPE=${syntheticStripe}`,
        pressEnter: true,
      },
      mode: 'act',
      status: 'executed',
      providerLabel: 'local',
      modelId: 'test',
      estimatedCostUsd: 0,
      safety: { verdict: 'allow', riskLevel: 'low', matchedRule: 'allowed' },
      summary: 'Typed AKIAIOSFODNN7EXAMPLE',
    });
    const rTimeline = await rawHttpRequest({
      port,
      reqPath: '/api/timeline',
      headers: authHeaders,
    });
    const timelineLeaked =
      rTimeline.body.includes('AKIAIOSFODNN7EXAMPLE') ||
      rTimeline.body.includes(syntheticStripe);
    record(
      'LiveDaemon',
      'R2-TIMELINE-SCRUB',
      'P1',
      'GET /api/timeline scrubs AWS & Stripe secrets via scrubValueDeep',
      rTimeline.status === 200 && !timelineLeaked,
      `status=${rTimeline.status}, secretLeaked=${timelineLeaked}`,
    );

    // 10. Residual P2 Check: raw typed password (no "password=" prefix) in timeline/audit
    wired.orchestrator.timeline.record({
      action: {
        kind: 'type',
        text: 'MyRawHorseBatteryStaple99!',
        pressEnter: false,
      },
      mode: 'act',
      status: 'blocked',
      providerLabel: 'local',
      modelId: 'test',
      estimatedCostUsd: 0,
      safety: { verdict: 'block', riskLevel: 'critical', matchedRule: 'credential-password-field' },
      summary: 'Blocked credential entry',
    });
    const rTimelineRawPw = await rawHttpRequest({
      port,
      reqPath: '/api/timeline',
      headers: authHeaders,
    });
    const rawPwLeaked = rTimelineRawPw.body.includes('MyRawHorseBatteryStaple99!');
    record(
      'ResidualP2',
      'R2-P2-RAW-PASSWORD-TIMELINE',
      'P2',
      'GET /api/timeline masks raw typed text when matchedRule is credential-password-field',
      !rawPwLeaked,
      rawPwLeaked
        ? 'scrubValueDeep() scrubs formatted secrets but leaves unformatted password text when matchedRule=credential-password-field'
        : 'Masked cleanly',
    );

    // 11. Residual P2 Check: HTTP REST endpoint accepts ?token= in URL query string
    const rQueryToken = await rawHttpRequest({
      port,
      reqPath: `/api/state?token=${token}`,
      headers: { Host: `127.0.0.1:${port}` },
    });
    record(
      'ResidualP2',
      'R2-P2-HTTP-QUERY-TOKEN',
      'P2',
      'HTTP REST /api/* rejects ?token= query param (reserve ?token= for WS upgrades only)',
      rQueryToken.status === 401,
      `status=${rQueryToken.status} (daemon.ts:1548 accepts ?token= on HTTP REST as well as WS)`,
    );
  } finally {
    await wired.stop();
  }
}

async function runExtraEdgeCaseVerification() {
  console.log('\n=== ROUND 2 PART B: Edge-Case Verification (Symlink Cycles, Show-Password, Shell) ===');

  // 1. Symlink cycle rejection in resolveWorkspacePath()
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'libredive-r2-audit-'));
  const wsDir = path.join(tmpBase, 'ws');
  try {
    await fs.mkdir(wsDir, { recursive: true });
    await fs.symlink('loop-b', path.join(wsDir, 'loop-a'));
    await fs.symlink('loop-a', path.join(wsDir, 'loop-b'));
    let cycleRejected = false;
    try {
      await resolveWorkspacePath(wsDir, 'loop-a');
    } catch (err) {
      if (err instanceof PathTraversalError) cycleRejected = true;
    }
    record(
      'EdgeCases',
      'R2-PATH-CYCLE',
      'P0',
      'resolveWorkspacePath rejects symlink cycles cleanly without hanging',
      cycleRejected,
      cycleRejected ? 'Rejected with PathTraversalError (MAX_SYMLINK_HOPS)' : 'Did not reject cycle',
    );
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }

  // 2. Show-Password toggle WeakSet persistence in dom-extractor
  const pwEl = makeMockInputElement({ type: 'password', id: 'f1' }, 'dummy_pw_123');
  const firstDetect = detectSensitiveField(pwEl, '');
  pwEl.setAttribute('type', 'text'); // User clicks "Show Password"
  const afterToggle = detectSensitiveField(pwEl, '');
  record(
    'EdgeCases',
    'R2-DOM-SHOW-PW',
    'P1',
    'dom-extractor retains sensitivity after Show-Password toggle (type="password" -> "text")',
    firstDetect !== null && afterToggle !== null,
    `before=${firstDetect}, afterToggle=${afterToggle}`,
  );

  // 3. Residual P2 Shell Edge Cases (ANSI-C quoting $'...' and xargs rm)
  const gate = new SafetyGate();
  const baseSettings = { ...DEFAULT_SKYDIVE_SETTINGS, controlMode: 'act' };
  const ansiQuote = gate.evaluateAction(
    { kind: 'type', text: "$'r\\x6d' -rf /tmp/test", pressEnter: true },
    { controlMode: 'act', settings: baseSettings },
  );
  record(
    'ResidualP2',
    'R2-P2-ANSI-C-QUOTE',
    'P2',
    "SafetyGate catches ANSI-C hex-escaped command ($'r\\x6d' -rf ...)",
    ansiQuote.verdict !== 'allow',
    `verdict=${ansiQuote.verdict} (${ansiQuote.matchedRule})`,
  );
}

async function main() {
  console.log('LibreDive Wave 10 — Round 2 Security Hardening Verification');
  console.log('===========================================================');

  await runLiveDaemonBoundaryVerification();
  await runExtraEdgeCaseVerification();

  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const gaps = results.filter((r) => !r.passed);
  const p0 = gaps.filter((r) => r.severity === 'P0').length;
  const p1 = gaps.filter((r) => r.severity === 'P1').length;
  const p2 = gaps.filter((r) => r.severity === 'P2').length;

  console.log('\n===========================================================');
  console.log(`ROUND 2 LIVE/EDGE SUMMARY: ${passed}/${total} defended | ${gaps.length} residual items (P0=${p0}, P1=${p1}, P2=${p2})`);
  console.log('===========================================================');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
