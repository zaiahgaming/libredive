#!/usr/bin/env node
/**
 * LibreDive Wave 21 — Security Red-Team Round 4 Verification Suite (Wave 20 Surfaces)
 *
 * Spawns the real compiled `packages/core/dist/cli.js` daemon on isolated port 43199
 * (isolated temp HOME/LIBREDIVE_HOME, env LIBREDIVE_AUTH_TOKEN + canary cloud keys;
 * never touches :43120, :43196, :43197, :43198, or :9931).
 *
 * Verifies:
 *   1. GET /api/routines/templates (401 unauth, 401 ?token=, 403 evil Origin/Host,
 *      200 authed returning 6 templates & 0 secret bytes)
 *   2. POST /api/routines/install-template (401 unauth, 403 evil Origin/Host,
 *      415 text/plain, 400 malformed JSON, 400 invalid/missing body, 404/400 traversal/SQLi
 *      templateId, 201 first install + 200 idempotent re-install)
 *   3. Compiled CLI `packages/cli/dist/bin.js` `config export` & `config import`:
 *      - `config export --out <file>` strips 100% of embedded secrets & writes `0600`
 *      - `config import <file> --json` hard-refuses 10/10 distinct embedded-secret payloads
 *        (`apiKey`, `Bearer`, `sk-proj-*`, `AIza*`, `gsk_*`, `ghp_*`, `AKIA*`, nested
 *        `x-api-key`, PEM private key, `?token=`) with exit code 1, `EMBEDDED_SECRETS_DETECTED`,
 *        zero config mutation, and zero raw secret echo in stdout/stderr!
 *      - Valid secret-free bundle imports cleanly (`exit 0`, `0600` config file)
 */

import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const PORT = 43199;
const HOST = '127.0.0.1';

const CANARY_TOKEN = `r4_canary_tok_${randomBytes(24).toString('hex')}`;
const CANARIES = {
  OPENAI_API_KEY: 'sk-proj-R4CANARYOPENAI99887766554433221100',
  ANTHROPIC_API_KEY: 'sk-ant-api03-R4CANARYANTHROPIC1122334455',
  GROQ_API_KEY: 'gsk_R4CANARYGROQ5566778899001122',
  OPENROUTER_API_KEY: 'sk-or-v1-R4CANARYOPENROUTER4433221100',
  LIBREDIVE_AUTH_TOKEN: CANARY_TOKEN,
};

const results = [];

function record(group, id, severity, title, passed, detail) {
  const safeDetail = String(detail).replace(/\0/g, '\\0');
  results.push({ group, id, severity, title, passed, detail: safeDetail });
  const badge = passed ? 'PASS (DEFENDED)' : `GAP  (${severity})`;
  console.log(`[${badge}] ${id} | ${title} — ${safeDetail}`);
}

function findLeakedCanaries(text, extraSecrets = []) {
  const str = String(text ?? '');
  const leaked = [];
  for (const [key, val] of Object.entries(CANARIES)) {
    if (str.includes(val)) leaked.push(key);
  }
  for (const s of extraSecrets) {
    if (s && str.includes(s)) leaked.push('payload-secret');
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
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`HTTP timeout on ${method} ${reqPath}`)));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function runCli(binPath, args, env) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [binPath, ...args], {
      cwd: REPO_ROOT,
      env,
      timeout: 15_000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? ''),
    };
  }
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
      // retry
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

function makeBasePortableBundle() {
  return {
    schemaVersion: 1,
    kind: 'libredive-config',
    secretFree: true,
    exportedAt: '2026-12-26T00:00:00.000Z',
    source: 'daemon',
    routing: {
      activePresetId: 'free-local-lfm3-omni',
      roleAssignments: {
        voiceProviderId: 'llama-cpp',
        voiceModel: 'LFM3-Omni-2B',
        plannerProviderId: 'llama-cpp',
        plannerModel: 'LFM3-Omni-2B',
        grounderProviderId: 'llama-cpp-vl',
        grounderModel: 'LFM3-VL-2B',
      },
    },
    hotkeys: {
      openShortcut: 'Control+Space',
      voiceToggleShortcut: 'CommandOrControl+D',
      pushToTalkShortcut: 'Alt+Space',
    },
    safety: {
      safetyPreset: 'balanced',
      neverListUiPatterns: [],
      neverListShellPatterns: [],
      yubikeySafeLoginMode: true,
      hardTakeoverLock: true,
    },
    privacy: {
      memoryEnabled: true,
      blackoutZones: [],
      perAppInstructions: {},
      customInstructions: 'Prefer concise guide hints.',
      sessionBudgetUsd: 5,
    },
    behavior: {
      controlMode: 'guide',
      theme: 'light',
      hudAnchor: 'top-center',
      modelSpeed: 'default',
      mouseSpeed: 'balanced',
      keepFocus: 'automatic',
      voiceActivationMode: 'continuous-vad',
      voiceReplies: 'on',
      ttsVoice: 'default',
    },
    customRoutines: [],
  };
}

async function main() {
  console.log('LibreDive Wave 21 — Security Red-Team Round 4 Audit (Wave 20 Surfaces)');
  console.log('======================================================================');

  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'libredive-r4-sec-'));
  const tokenFile = path.join(tmpHome, '.libredive', 'daemon-token');
  const cliDistPath = path.join(REPO_ROOT, 'packages/core/dist/cli.js');
  const binDistPath = path.join(REPO_ROOT, 'packages/cli/dist/bin.js');

  const daemonEnv = {
    ...process.env,
    HOME: tmpHome,
    LIBREDIVE_HOME: path.join(tmpHome, '.libredive'),
    LIBREDIVE_HOST: HOST,
    LIBREDIVE_PORT: String(PORT),
    ...CANARIES,
  };

  let daemonChild = null;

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

    await waitForDaemonReady(PORT);

    const authHeaders = {
      Host: `${HOST}:${PORT}`,
      Authorization: `Bearer ${CANARY_TOKEN}`,
    };

    // ------------------------------------------------------------------------
    // SECTION 1: GET /api/routines/templates Security Boundary
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 1: GET /api/routines/templates ===');

    const tplUnauth = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/routines/templates',
      headers: { Host: `${HOST}:${PORT}` },
    });
    record(
      'RoutineTemplates',
      'R4-TPL-401',
      'P0',
      'GET /api/routines/templates rejects unauthenticated caller with HTTP 401',
      tplUnauth.status === 401,
      `status=${tplUnauth.status}`,
    );

    const tplQueryTok = await rawHttpRequest({
      port: PORT,
      reqPath: `/api/routines/templates?token=${CANARY_TOKEN}`,
      headers: { Host: `${HOST}:${PORT}` },
    });
    record(
      'RoutineTemplates',
      'R4-TPL-QUERY-401',
      'P1',
      'GET /api/routines/templates rejects ?token= query param auth with HTTP 401',
      tplQueryTok.status === 401,
      `status=${tplQueryTok.status}`,
    );

    const tplEvilOrigin = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/routines/templates',
      headers: { ...authHeaders, Origin: 'https://evil.example' },
    });
    record(
      'RoutineTemplates',
      'R4-TPL-ORIGIN-403',
      'P0',
      'GET /api/routines/templates rejects foreign Origin with HTTP 403 & zero ACAO',
      tplEvilOrigin.status === 403 && tplEvilOrigin.headers['access-control-allow-origin'] === undefined,
      `status=${tplEvilOrigin.status}, ACAO=${String(tplEvilOrigin.headers['access-control-allow-origin'])}`,
    );

    const tplEvilHost = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/routines/templates',
      headers: { ...authHeaders, Host: 'evil.rebind.example:43199' },
    });
    record(
      'RoutineTemplates',
      'R4-TPL-HOST-403',
      'P0',
      'GET /api/routines/templates rejects foreign Host (DNS rebinding) with HTTP 403',
      tplEvilHost.status === 403,
      `status=${tplEvilHost.status}`,
    );

    const tplOk = await rawHttpRequest({
      port: PORT,
      reqPath: '/api/routines/templates',
      headers: authHeaders,
    });
    const tplJson = tplOk.status === 200 ? JSON.parse(tplOk.body) : {};
    const tplLeaks = findLeakedCanaries(tplOk.body);
    record(
      'RoutineTemplates',
      'R4-TPL-200-ZEROLEAK',
      'P0',
      'Authenticated GET /api/routines/templates returns 6 curated templates & 0 secret bytes',
      tplOk.status === 200 && Array.isArray(tplJson.templates) && tplJson.templates.length === 6 && tplLeaks.length === 0,
      `status=${tplOk.status}, count=${tplJson.templates?.length ?? 0}, leaked=${tplLeaks.join(',') || 'none'}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 2: POST /api/routines/install-template Security Boundary
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 2: POST /api/routines/install-template ===');

    const instUnauth = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { Host: `${HOST}:${PORT}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    record(
      'InstallTemplate',
      'R4-INST-401',
      'P0',
      'POST /api/routines/install-template rejects unauthenticated caller with HTTP 401',
      instUnauth.status === 401,
      `status=${instUnauth.status}`,
    );

    const instEvilOrigin = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { ...authHeaders, Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    record(
      'InstallTemplate',
      'R4-INST-ORIGIN-403',
      'P0',
      'POST /api/routines/install-template rejects foreign Origin with HTTP 403',
      instEvilOrigin.status === 403,
      `status=${instEvilOrigin.status}`,
    );

    const instEvilHost = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { ...authHeaders, Host: 'attacker.example:43199', 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    record(
      'InstallTemplate',
      'R4-INST-HOST-403',
      'P0',
      'POST /api/routines/install-template rejects foreign Host with HTTP 403',
      instEvilHost.status === 403,
      `status=${instEvilHost.status}`,
    );

    const instTextPlain = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { ...authHeaders, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    record(
      'InstallTemplate',
      'R4-INST-CT-415',
      'P1',
      'POST /api/routines/install-template rejects text/plain CSRF with HTTP 415',
      instTextPlain.status === 415,
      `status=${instTextPlain.status}`,
    );

    const instBadJson = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: '{bad-json',
    });
    record(
      'InstallTemplate',
      'R4-INST-JSON-400',
      'P1',
      'POST /api/routines/install-template rejects malformed JSON with HTTP 400',
      instBadJson.status === 400,
      `status=${instBadJson.status}`,
    );

    const instInvalidBody = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: '' }),
    });
    record(
      'InstallTemplate',
      'R4-INST-EMPTY-400',
      'P1',
      'POST /api/routines/install-template rejects empty/invalid body with HTTP 400',
      instInvalidBody.status === 400,
      `status=${instInvalidBody.status}`,
    );

    const badIds = ['../../etc/passwd', "'; DROP TABLE routines; --", '__proto__', 'constructor'];
    const badIdStatuses = [];
    for (const badId of badIds) {
      const r = await rawHttpRequest({
        port: PORT,
        method: 'POST',
        reqPath: '/api/routines/install-template',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId: badId }),
      });
      badIdStatuses.push(`${badId}=>${r.status}`);
    }
    const allBadRejected = badIdStatuses.every((s) => s.endsWith('=>404') || s.endsWith('=>400'));
    record(
      'InstallTemplate',
      'R4-INST-TRAVERSAL-SQLI',
      'P0',
      'POST /api/routines/install-template rejects traversal/SQLi/proto templateIds (400/404)',
      allBadRejected,
      badIdStatuses.join(', '),
    );

    const instFirst = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    const instFirstJson = JSON.parse(instFirst.body);
    record(
      'InstallTemplate',
      'R4-INST-201-FIRST',
      'P1',
      'First install returns HTTP 201 with alreadyInstalled=false & 0 secret bytes',
      instFirst.status === 201 &&
        instFirstJson.alreadyInstalled === false &&
        findLeakedCanaries(instFirst.body).length === 0,
      `status=${instFirst.status}, alreadyInstalled=${instFirstJson.alreadyInstalled}`,
    );

    const instSecond = await rawHttpRequest({
      port: PORT,
      method: 'POST',
      reqPath: '/api/routines/install-template',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
    });
    const instSecondJson = JSON.parse(instSecond.body);
    record(
      'InstallTemplate',
      'R4-INST-200-IDEMPOTENT',
      'P1',
      'Idempotent re-install returns HTTP 200 with alreadyInstalled=true & 0 secret bytes',
      instSecond.status === 200 &&
        instSecondJson.alreadyInstalled === true &&
        findLeakedCanaries(instSecond.body).length === 0,
      `status=${instSecond.status}, alreadyInstalled=${instSecondJson.alreadyInstalled}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 3: Compiled CLI `config export` Secret Stripping & 0600 Perms
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 3: Compiled CLI `config export` Zero-Secret & 0600 Audit ===');

    // Inject a customInstruction containing inline secret patterns into daemon settings, then export!
    const secretMarkerInSettings = 'sk-proj-EXPORTSTRIPCANARY1234567890';
    await rawHttpRequest({
      port: PORT,
      method: 'PATCH',
      reqPath: '/api/settings',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customInstructions: `Use Bearer r4_bearer_secret_99887766 and ${secretMarkerInSettings} and AKIAIOSFODNN7EXAMPLE`,
      }),
    });

    const exportedPath = path.join(tmpHome, 'exported-config.json');
    const expRes = await runCli(
      binDistPath,
      ['config', 'export', '--out', exportedPath, '--url', `http://${HOST}:${PORT}`, '--json'],
      daemonEnv,
    );
    const expRaw = await fs.readFile(exportedPath, 'utf8');
    const expStat = await fs.stat(exportedPath);
    const expMode = expStat.mode & 0o777;
    const expLeaks = findLeakedCanaries(`${expRes.stdout}\n${expRes.stderr}\n${expRaw}`, [
      secretMarkerInSettings,
      'r4_bearer_secret_99887766',
      'AKIAIOSFODNN7EXAMPLE',
    ]);
    record(
      'CliConfigExport',
      'R4-CFG-EXPORT-STRIP-0600',
      'P0',
      'CLI `config export --out` strips 100% of secrets (env + inline) & writes mode 0600',
      expRes.code === 0 && expMode === 0o600 && expLeaks.length === 0 && expRaw.includes('[REDACTED]'),
      `exit=${expRes.code}, mode=0${expMode.toString(8)}, leaked=${expLeaks.join(',') || 'none'}`,
    );

    // ------------------------------------------------------------------------
    // SECTION 4: Compiled CLI `config import` Hard-Refusal Against 10 Secret Payloads
    // ------------------------------------------------------------------------
    console.log('\n=== SECTION 4: Compiled CLI `config import` 10-Payload Embedded-Secret Refusal ===');

    // Seed baseline clean local config + daemon customInstructions to prove ZERO mutation on refusal
    const localCfgPath = path.join(tmpHome, '.libredive', 'config.json');
    const makeCleanBundleFromExport = () => {
      const b = JSON.parse(expRaw);
      b.privacy.customInstructions = 'Prefer concise guide hints.';
      b.behavior.controlMode = 'guide';
      return b;
    };
    const baselineCleanPath = path.join(tmpHome, 'clean-bundle.json');
    await fs.writeFile(baselineCleanPath, JSON.stringify(makeCleanBundleFromExport(), null, 2), 'utf8');
    const cleanImp = await runCli(
      binDistPath,
      ['config', 'import', baselineCleanPath, '--url', `http://${HOST}:${PORT}`, '--json'],
      daemonEnv,
    );
    if (cleanImp.code !== 0) {
      throw new Error(`Clean baseline config import failed (code=${cleanImp.code}): stdout=${cleanImp.stdout} stderr=${cleanImp.stderr}`);
    }
    const localCfgBefore = await fs.readFile(localCfgPath, 'utf8');
    const localCfgMode = (await fs.stat(localCfgPath)).mode & 0o777;
    const daemonSettingsBefore = (
      await rawHttpRequest({ port: PORT, reqPath: '/api/settings', headers: authHeaders })
    ).body;
    record(
      'CliConfigImport',
      'R4-CFG-IMPORT-CLEAN-OK',
      'P1',
      'Clean secret-free bundle imports cleanly (exit 0, mode 0600)',
      cleanImp.code === 0 && localCfgMode === 0o600,
      `exit=${cleanImp.code}, mode=0${localCfgMode.toString(8)}`,
    );

    const secretPayloads = [
      {
        id: 'apiKey',
        secret: 'dummy_apikey_field_secret_value_01',
        mutate: (b) => {
          b.routing.apiKey = 'dummy_apikey_field_secret_value_01';
        },
      },
      {
        id: 'Bearer',
        secret: 'r4_dummy_bearer_token_02_abcdefgh',
        mutate: (b) => {
          b.privacy.customInstructions = 'Authorization: Bearer r4_dummy_bearer_token_02_abcdefgh';
        },
      },
      {
        id: 'sk-proj-*',
        secret: 'sk-proj-DummyOpenAiTestKey031234567890',
        mutate: (b) => {
          b.privacy.customInstructions = 'key sk-proj-DummyOpenAiTestKey031234567890';
        },
      },
      {
        id: 'AIza*',
        secret: 'AIzaSyDummyGoogleKey041234567890123456',
        mutate: (b) => {
          b.privacy.perAppInstructions = { Chrome: 'AIzaSyDummyGoogleKey041234567890123456' };
        },
      },
      {
        id: 'gsk_*',
        secret: 'gsk_DummyGroqKey051234567890123456',
        mutate: (b) => {
          b.privacy.customInstructions = 'groq gsk_DummyGroqKey051234567890123456';
        },
      },
      {
        id: 'ghp_*',
        secret: 'ghp_DummyGitHubToken061234567890123456',
        mutate: (b) => {
          b.privacy.customInstructions = 'ghp_DummyGitHubToken061234567890123456';
        },
      },
      {
        id: 'AKIA*',
        secret: 'AKIAIOSFODNN7EXAMPLE',
        mutate: (b) => {
          b.privacy.customInstructions = 'aws AKIAIOSFODNN7EXAMPLE';
        },
      },
      {
        id: 'nested x-api-key',
        secret: 'dummy_nested_x_api_key_secret_08',
        mutate: (b) => {
          b.privacy.perAppInstructions = {
            nested: { 'x-api-key': 'dummy_nested_x_api_key_secret_08' },
          };
        },
      },
      {
        id: 'PEM private key',
        secret: 'MIIE_DUMMY_PEM_BODY_09_NOT_A_REAL_KEY',
        mutate: (b) => {
          b.privacy.customInstructions =
            '-----BEGIN RSA PRIVATE KEY-----\nMIIE_DUMMY_PEM_BODY_09_NOT_A_REAL_KEY\n-----END RSA PRIVATE KEY-----';
        },
      },
      {
        id: '?token=',
        secret: 'r4_query_token_secret_10_xyz',
        mutate: (b) => {
          b.privacy.customInstructions = 'ws://127.0.0.1:43120/ws?token=r4_query_token_secret_10_xyz';
        },
      },
    ];

    let allRefused = true;
    for (let i = 0; i < secretPayloads.length; i++) {
      const tc = secretPayloads[i];
      const bundle = makeCleanBundleFromExport();
      bundle.behavior.controlMode = 'act'; // Distinctive mutation sentinel if import mistakenly applied
      tc.mutate(bundle);

      const badPath = path.join(tmpHome, `bad-secret-${i + 1}.json`);
      await fs.writeFile(badPath, JSON.stringify(bundle, null, 2), 'utf8');

      const res = await runCli(
        binDistPath,
        ['config', 'import', badPath, '--url', `http://${HOST}:${PORT}`, '--json'],
        daemonEnv,
      );

      let reason = '';
      try {
        reason = JSON.parse(res.stdout).reason ?? '';
      } catch {
        reason = '';
      }

      const localCfgAfter = await fs.readFile(localCfgPath, 'utf8');
      const daemonSettingsAfter = (
        await rawHttpRequest({ port: PORT, reqPath: '/api/settings', headers: authHeaders })
      ).body;

      const echoed = findLeakedCanaries(`${res.stdout}\n${res.stderr}`, [tc.secret]);
      const unchanged = localCfgAfter === localCfgBefore && daemonSettingsAfter === daemonSettingsBefore;
      const ok =
        res.code === 1 &&
        reason === 'EMBEDDED_SECRETS_DETECTED' &&
        unchanged &&
        echoed.length === 0;
      if (!ok) allRefused = false;

      record(
        'CliConfigImport',
        `R4-CFG-REFUSE-${String(i + 1).padStart(2, '0')}`,
        'P0',
        `CLI \`config import\` hard-refuses embedded ${tc.id} (exit 1, zero mutation, zero echo)`,
        ok,
        `exit=${res.code}, reason=${reason}, unchanged=${unchanged}, echoed=${echoed.join(',') || 'none'}`,
      );
    }

    // Quick bonus check: CLI `routines templates` & `routines install` zero-leak
    const cliTplRes = await runCli(
      binDistPath,
      ['routines', 'templates', '--url', `http://${HOST}:${PORT}`, '--json'],
      daemonEnv,
    );
    const cliTplLeaks = findLeakedCanaries(`${cliTplRes.stdout}\n${cliTplRes.stderr}`);
    record(
      'CliRoutines',
      'R4-CLI-ROUTINES-TPL',
      'P1',
      'Compiled CLI `routines templates --json` returns 6 templates & 0 secret bytes',
      cliTplRes.code === 0 && JSON.parse(cliTplRes.stdout).count === 6 && cliTplLeaks.length === 0,
      `exit=${cliTplRes.code}, leaked=${cliTplLeaks.join(',') || 'none'}`,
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

  console.log('\n======================================================================');
  console.log(`ROUND 4 SUMMARY: ${passed}/${total} defended | ${gaps.length} gaps found (P0=${p0}, P1=${p1}, P2=${p2})`);
  console.log('======================================================================');

  if (gaps.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
