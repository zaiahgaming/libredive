#!/usr/bin/env node
/**
 * LibreDive — Wave 18 Live Dual-Model Auto-Discovery & CLI Proof
 *
 * ZERO MOCKS!
 * Boots:
 *   - Real cached LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M (:9931)
 *   - Real cached LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0 (:9932)
 *   - Real compiled hardened LibreDive daemon (`packages/core/dist/cli.js`) on isolated port :43197
 *     with LIBREDIVE_AUTH_TOKEN passed strictly via env + isolated temp HOME/LIBREDIVE_HOME
 *
 * Exercises compiled `packages/cli/dist/bin.js` live:
 *   1. `providers discover --url http://127.0.0.1:43197 --json`
 *   2. `providers test --all-local --url http://127.0.0.1:43197 --json`
 *   3. `init --auto --url http://127.0.0.1:43197 --json` (checks 0600 config perms + zero secret leakage)
 *   4. Authenticated `POST /api/providers/auto-apply` + `GET /api/status` (plus unauth 401 gate check)
 *
 * Writes:
 *   - qa/lfm3/autodiscovery-live-results.json
 *
 * Cleanly stops BOTH llama-server processes and the :43197 daemon, and removes the isolated temp HOME.
 */

import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const QA_DIR = path.join(REPO_ROOT, 'qa', 'lfm3');
const CACHE_DIR =
  process.env.LIBREDIVE_LFM3_CACHE ??
  path.join(process.env.HOME ?? '/home/antigravity', '.cache', 'libredive-lfm3');

const DAEMON_PORT = 43197;
const DAEMON_URL = `http://127.0.0.1:${DAEMON_PORT}`;
const CLI_BIN = path.join(REPO_ROOT, 'packages', 'cli', 'dist', 'bin.js');
const DAEMON_CLI = path.join(REPO_ROOT, 'packages', 'core', 'dist', 'cli.js');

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

function runCli(args, env) {
  const t0 = nowMs();
  const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { stdout, durationMs: nowMs() - t0 };
}

function containsAnySecret(haystack, secrets) {
  return secrets.filter((s) => haystack.includes(s));
}

async function main() {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'libredive-w18-autodiscovery-'));
  const librediveHome = path.join(tempHome, '.libredive');
  const daemonToken = `ld_w18_live_${crypto.randomBytes(24).toString('hex')}`;
  const canarySecrets = [
    daemonToken,
    'gsk_W18_CANARY_ZERO_LEAK_774129',
    'sk-W18-CANARY-ZERO-LEAK-883214',
  ];

  let daemonProc = null;

  try {
    console.log('=== [Step 1] Booting BOTH cached models via ./scripts/setup-lfm3.sh --with-vl ===');
    const tBoot = nowMs();
    execFileSync(path.join(REPO_ROOT, 'scripts', 'setup-lfm3.sh'), ['--with-vl'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    const modelsBootMs = nowMs() - tBoot;

    console.log(`\n=== [Step 2] Starting hardened daemon on isolated port :${DAEMON_PORT} (env LIBREDIVE_AUTH_TOKEN, isolated HOME=${tempHome}) ===`);
    const childEnv = {
      ...process.env,
      HOME: tempHome,
      LIBREDIVE_HOME: librediveHome,
      LIBREDIVE_AUTH_TOKEN: daemonToken,
      GROQ_API_KEY: canarySecrets[1],
      OPENAI_API_KEY: canarySecrets[2],
    };
    delete childEnv.NODE_OPTIONS;

    const daemonStdout = [];
    const daemonStderr = [];
    daemonProc = spawn(
      process.execPath,
      [DAEMON_CLI, '--driver=simulated', `--port=${DAEMON_PORT}`, '--no-vision'],
      {
        cwd: REPO_ROOT,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    daemonProc.stdout.on('data', (c) => daemonStdout.push(c.toString('utf8')));
    daemonProc.stderr.on('data', (c) => daemonStderr.push(c.toString('utf8')));

    const daemonHealth = await waitFor(
      async () => {
        const res = await fetch(`${DAEMON_URL}/health`);
        if (!res.ok) return null;
        return await res.json();
      },
      20_000,
      `daemon :${DAEMON_PORT} /health`,
    );
    console.log('Daemon /health:', JSON.stringify(daemonHealth));

    // Verify /proc/<pid>/cmdline contains ZERO --auth-token & ZERO bearer secret!
    const daemonCmdline = fs
      .readFileSync(`/proc/${daemonProc.pid}/cmdline`, 'utf8')
      .replace(/\0/g, ' ')
      .trim();
    const cmdlineClean =
      !daemonCmdline.includes('--auth-token') && !daemonCmdline.includes(daemonToken);
    const tokenFilePath = path.join(librediveHome, 'daemon-token');
    const tokenFileMode = fs.existsSync(tokenFilePath)
      ? (fs.statSync(tokenFilePath).mode & 0o777).toString(8).padStart(4, '0')
      : null;

    // Verify unauthenticated GET /api/status, GET /api/providers/discover, POST /api/providers/auto-apply -> 401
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
      `Security Hygiene: cmdlineClean=${cmdlineClean} | tokenFileMode=${tokenFileMode} | unauth=[status:${unauthStatus}, discover:${unauthDiscover}, autoApply:${unauthAutoApply}]`,
    );

    // -------------------------------------------------------------------------
    // STEP 3: Compiled CLI `providers discover --url http://127.0.0.1:43197 --json`
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 3] Running compiled CLI: providers discover --url http://127.0.0.1:43197 --json ===');
    const discoverRun = runCli(['providers', 'discover', '--url', DAEMON_URL, '--json'], childEnv);
    const discoverJson = JSON.parse(discoverRun.stdout);
    const discoverLeaks = containsAnySecret(discoverRun.stdout, canarySecrets);

    const omniRuntime = (discoverJson.localRuntimes ?? []).find((r) => r.providerId === 'llama-cpp-local');
    const vlRuntime = (discoverJson.localRuntimes ?? []).find((r) => r.providerId === 'llama-cpp-vl');
    const omniModel = (discoverJson.models ?? []).find((m) => m.providerId === 'llama-cpp-local');
    const vlModel = (discoverJson.models ?? []).find((m) => m.providerId === 'llama-cpp-vl');
    const recPreset = discoverJson.recommendedPreset;

    const discoverPassed =
      discoverJson.ok === true &&
      discoverJson.source === 'daemon' &&
      omniRuntime?.ok === true &&
      vlRuntime?.ok === true &&
      Boolean(omniModel?.id) &&
      Boolean(vlModel?.id) &&
      recPreset?.title === 'LFM3-Omni + LFM3-VL Local Cascade ($0/mo)' &&
      recPreset?.isDualLocalCascade === true &&
      recPreset?.estimatedMonthlyCostUsd === 0 &&
      discoverLeaks.length === 0;

    console.log(
      `  source=${discoverJson.source} | duration=${discoverJson.durationMs}ms (CLI ${discoverRun.durationMs}ms) | omni.ok=${omniRuntime?.ok} (${omniModel?.id}, ${omniRuntime?.latencyMs}ms) | vl.ok=${vlRuntime?.ok} (${vlModel?.id}, ${vlRuntime?.latencyMs}ms)`,
    );
    console.log(
      `  recommendedPreset="${recPreset?.title}" (presetId=${recPreset?.presetId}, dualCascade=${recPreset?.isDualLocalCascade}, cost=$${recPreset?.estimatedMonthlyCostUsd}/mo) | configuredCloud=${discoverJson.configuredCloudCount} | leaks=${discoverLeaks.length} | PASS=${discoverPassed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 4: Compiled CLI `providers test --all-local` + `providers test llama-cpp-vl`
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 4] Running compiled CLI: providers test --all-local & providers test llama-cpp-vl ===');
    const testRun = runCli(['providers', 'test', '--all-local', '--url', DAEMON_URL, '--json'], childEnv);
    const testJson = JSON.parse(testRun.stdout);
    const testLeaks = containsAnySecret(testRun.stdout, canarySecrets);

    const testResults = Array.isArray(testJson.results) ? testJson.results : [];
    const omniProbe = testResults.find((r) => r.providerId === 'llama-cpp-local');
    let vlProbe = testResults.find((r) => r.providerId === 'llama-cpp-vl') ?? null;
    const vlIncludedInAllLocal = Boolean(vlProbe);

    // Explicitly probe llama-cpp-vl (:9932) via compiled CLI if --all-local only sweeps the 9 base local runtimes
    let vlTestRun = null;
    let vlTestLeaks = [];
    if (!vlProbe) {
      vlTestRun = runCli(['providers', 'test', 'llama-cpp-vl', '--url', DAEMON_URL, '--json'], childEnv);
      vlTestLeaks = containsAnySecret(vlTestRun.stdout, canarySecrets);
      const vlTestJson = JSON.parse(vlTestRun.stdout);
      vlProbe =
        (Array.isArray(vlTestJson.results) ? vlTestJson.results[0] : vlTestJson.result ?? vlTestJson) ??
        null;
    }

    // Also measure live /v1/chat/completions streaming TTFT directly on :9931 & :9932!
    async function measureLiveTtft(port, modelId) {
      const t0 = nowMs();
      const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelId,
          temperature: 0,
          max_tokens: 4,
          stream: true,
          messages: [{ role: 'user', content: 'Say OK.' }],
        }),
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let ttftMs = null;
      let text = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const j = JSON.parse(payload);
            const d = j.choices?.[0]?.delta?.content;
            if (d) {
              if (ttftMs === null) ttftMs = nowMs() - t0;
              text += d;
            }
          } catch {}
        }
      }
      return { ttftMs, totalMs: nowMs() - t0, text: text.trim() };
    }

    const omniLiveTtft = await measureLiveTtft(9931, omniModel?.id ?? 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M');
    const vlLiveTtft = await measureLiveTtft(9932, vlModel?.id ?? 'LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0');

    const testPassed =
      testJson.ok === true &&
      omniProbe?.ok === true &&
      vlProbe?.ok === true &&
      typeof omniProbe?.latencyMs === 'number' &&
      typeof vlProbe?.latencyMs === 'number' &&
      typeof omniLiveTtft.ttftMs === 'number' &&
      typeof vlLiveTtft.ttftMs === 'number' &&
      testLeaks.length === 0 &&
      vlTestLeaks.length === 0;

    console.log(
      `  CLI providers test --all-local (${testRun.durationMs}ms, vlInAllLocal=${vlIncludedInAllLocal}): omni.ok=${omniProbe?.ok} (${omniProbe?.latencyMs}ms, model=${omniProbe?.discoveredModels?.[0]}) | vl.ok=${vlProbe?.ok} (${vlProbe?.latencyMs}ms, model=${vlProbe?.discoveredModels?.[0]}) | leaks=${testLeaks.length + vlTestLeaks.length}`,
    );
    console.log(
      `  Direct Live Inference TTFT: Omni :9931 TTFT=${omniLiveTtft.ttftMs}ms (total ${omniLiveTtft.totalMs}ms, "${omniLiveTtft.text}") | VL :9932 TTFT=${vlLiveTtft.ttftMs}ms (total ${vlLiveTtft.totalMs}ms, "${vlLiveTtft.text}") | PASS=${testPassed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 5: Compiled CLI `init --auto --url http://127.0.0.1:43197 --json`
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 5] Running compiled CLI: init --auto --url http://127.0.0.1:43197 --json ===');
    const initRun = runCli(['init', '--auto', '--url', DAEMON_URL, '--json'], childEnv);
    const initJson = JSON.parse(initRun.stdout);
    const initStdoutLeaks = containsAnySecret(initRun.stdout, canarySecrets);

    const configPath = initJson.configPath;
    const configExists = Boolean(configPath && fs.existsSync(configPath));
    const configMode = configExists
      ? (fs.statSync(configPath).mode & 0o777).toString(8).padStart(4, '0')
      : null;
    const configRaw = configExists ? fs.readFileSync(configPath, 'utf8') : '';
    const configLeaks = containsAnySecret(configRaw, canarySecrets);
    const configParsed = configExists ? JSON.parse(configRaw) : null;

    const initPassed =
      initJson.ok === true &&
      configExists &&
      configMode === '0600' &&
      configParsed?.preset === 'free-local-lfm3-omni' &&
      configParsed?.autoSetup?.recommendedPresetTitle === 'LFM3-Omni + LFM3-VL Local Cascade ($0/mo)' &&
      configParsed?.autoSetup?.isDualLocalCascade === true &&
      initStdoutLeaks.length === 0 &&
      configLeaks.length === 0;

    console.log(
      `  configPath=${configPath} | mode=${configMode} | preset=${configParsed?.preset} | recommendedPresetTitle="${configParsed?.autoSetup?.recommendedPresetTitle}" | dualCascade=${configParsed?.autoSetup?.isDualLocalCascade} | stdoutLeaks=${initStdoutLeaks.length} | fileLeaks=${configLeaks.length} | PASS=${initPassed}`,
    );

    // -------------------------------------------------------------------------
    // STEP 6: Authenticated POST /api/providers/auto-apply + GET /api/status
    // -------------------------------------------------------------------------
    console.log('\n=== [Step 6] Calling authenticated POST /api/providers/auto-apply + GET /api/status ===');
    const authHeaders = {
      Authorization: `Bearer ${daemonToken}`,
      'Content-Type': 'application/json',
    };

    const tApply = nowMs();
    const applyRes = await fetch(`${DAEMON_URL}/api/providers/auto-apply`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const applyRaw = await applyRes.text();
    const applyMs = nowMs() - tApply;
    const applyJson = JSON.parse(applyRaw);
    const applyLeaks = containsAnySecret(applyRaw, canarySecrets);

    const tStatus = nowMs();
    const statusRes = await fetch(`${DAEMON_URL}/api/status`, {
      headers: { Authorization: `Bearer ${daemonToken}` },
    });
    const statusRaw = await statusRes.text();
    const statusMs = nowMs() - tStatus;
    const statusJson = JSON.parse(statusRaw);
    const statusLeaks = containsAnySecret(statusRaw, canarySecrets);

    const daemonLogsLeaks = containsAnySecret(
      daemonStdout.join('') + daemonStderr.join(''),
      canarySecrets,
    );

    const activeGrounderProvider =
      applyJson?.settings?.roleAssignments?.grounderProviderId ??
      statusJson?.settings?.roleAssignments?.grounderProviderId ??
      null;
    const activeGrounderModel =
      applyJson?.settings?.roleAssignments?.grounderModel ??
      statusJson?.settings?.roleAssignments?.grounderModel ??
      null;
    const statusActivePreset =
      statusJson?.settings?.activePresetId ??
      statusJson?.activePreset ??
      statusJson?.state?.settings?.activePresetId ??
      null;
    const statusMode =
      statusJson?.mode ??
      statusJson?.controlMode ??
      statusJson?.state?.mode ??
      null;

    const autoApplyPassed =
      applyRes.status === 200 &&
      applyJson.ok === true &&
      applyJson.appliedPresetId === 'free-local-lfm3-omni' &&
      applyJson.recommendedPreset?.isDualLocalCascade === true &&
      activeGrounderProvider === 'llama-cpp-vl' &&
      activeGrounderModel === 'LiquidAI/LFM3-VL-2B-GGUF:QAD-Q4_0' &&
      statusRes.status === 200 &&
      statusJson.ok === true &&
      (statusJson.providerCount ?? 0) >= 29 &&
      applyLeaks.length === 0 &&
      statusLeaks.length === 0 &&
      daemonLogsLeaks.length === 0;

    console.log(
      `  POST /api/providers/auto-apply HTTP ${applyRes.status} (${applyMs}ms): appliedPresetId=${applyJson.appliedPresetId} | dualCascade=${applyJson.recommendedPreset?.isDualLocalCascade} | roleC_grounder=${activeGrounderProvider}:${activeGrounderModel} | leaks=${applyLeaks.length}`,
    );
    console.log(
      `  GET /api/status HTTP ${statusRes.status} (${statusMs}ms): mode=${statusMode} | providerCount=${statusJson.providerCount} | preset=${statusActivePreset} | leaks=${statusLeaks.length} | daemonLogLeaks=${daemonLogsLeaks.length} | PASS=${autoApplyPassed}`,
    );

    const memory = {
      omni: readServerRssMib(path.join(CACHE_DIR, 'llama-server.pid')),
      vl: readServerRssMib(path.join(CACHE_DIR, 'llama-vl-server.pid')),
    };
    const combinedPeakRssMiB = round(
      (memory.omni?.peakRssMiB ?? 0) + (memory.vl?.peakRssMiB ?? 0),
      1,
    );

    const securityPassed =
      cmdlineClean &&
      tokenFileMode === '0600' &&
      unauthStatus === 401 &&
      unauthDiscover === 401 &&
      unauthAutoApply === 401 &&
      daemonLogsLeaks.length === 0;

    const allPassed =
      securityPassed && discoverPassed && testPassed && initPassed && autoApplyPassed;

    const results = {
      timestamp: new Date().toISOString(),
      allPassed,
      daemonPort: DAEMON_PORT,
      modelsBootMs,
      memory: { ...memory, combinedPeakRssMiB },
      security: {
        passed: securityPassed,
        cmdlineClean,
        tokenFileMode,
        unauthStatus,
        unauthDiscover,
        unauthAutoApply,
        daemonLogsLeaksCount: daemonLogsLeaks.length,
      },
      cliDiscover: {
        passed: discoverPassed,
        cliDurationMs: discoverRun.durationMs,
        reportDurationMs: discoverJson.durationMs,
        source: discoverJson.source,
        omniRuntime,
        vlRuntime,
        omniModelId: omniModel?.id ?? null,
        vlModelId: vlModel?.id ?? null,
        configuredCloudCount: discoverJson.configuredCloudCount,
        recommendedPreset: {
          presetId: recPreset?.presetId,
          title: recPreset?.title,
          isDualLocalCascade: recPreset?.isDualLocalCascade,
          estimatedMonthlyCostUsd: recPreset?.estimatedMonthlyCostUsd,
          reason: recPreset?.reason,
        },
        routingChainTop3: (discoverJson.routingChain ?? []).slice(0, 3),
        leaksCount: discoverLeaks.length,
      },
      cliProvidersTest: {
        passed: testPassed,
        cliDurationMs: testRun.durationMs,
        vlCliDurationMs: vlTestRun?.durationMs ?? null,
        vlIncludedInAllLocal,
        totalProbed: testResults.length,
        reachableCount: testResults.filter((r) => r.ok === true).length,
        omniProbe,
        vlProbe,
        omniLiveTtft,
        vlLiveTtft,
        leaksCount: testLeaks.length + vlTestLeaks.length,
      },
      cliInitAuto: {
        passed: initPassed,
        cliDurationMs: initRun.durationMs,
        configMode,
        preset: configParsed?.preset ?? null,
        recommendedPresetTitle: configParsed?.autoSetup?.recommendedPresetTitle ?? null,
        isDualLocalCascade: configParsed?.autoSetup?.isDualLocalCascade ?? null,
        routingChainCount: (configParsed?.autoSetup?.routingChain ?? []).length,
        stdoutLeaksCount: initStdoutLeaks.length,
        fileLeaksCount: configLeaks.length,
      },
      daemonAutoApplyAndStatus: {
        passed: autoApplyPassed,
        autoApplyHttpStatus: applyRes.status,
        autoApplyMs: applyMs,
        appliedPresetId: applyJson.appliedPresetId,
        isDualLocalCascade: applyJson.recommendedPreset?.isDualLocalCascade ?? false,
        activeGrounderProvider,
        activeGrounderModel,
        statusHttpStatus: statusRes.status,
        statusMs,
        statusSummary: {
          ok: statusJson.ok,
          mode: statusMode,
          providerCount: statusJson.providerCount,
          activePreset: statusActivePreset,
          driver: statusJson.driver ?? statusJson.platform ?? null,
          grounderProviderId: statusJson?.settings?.roleAssignments?.grounderProviderId ?? activeGrounderProvider,
          grounderModel: statusJson?.settings?.roleAssignments?.grounderModel ?? activeGrounderModel,
        },
        applyLeaksCount: applyLeaks.length,
        statusLeaksCount: statusLeaks.length,
      },
    };

    const outPath = path.join(QA_DIR, 'autodiscovery-live-results.json');
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\n=== WAVE 18 LIVE AUTO-DISCOVERY & CLI PROOF: allPassed=${allPassed} ===`);
    console.log(`Saved ${outPath}`);
    if (!allPassed) process.exitCode = 1;
  } finally {
    console.log('\n=== [Cleanup] Stopping :43197 daemon, BOTH llama-servers, and removing temp HOME ===');
    if (daemonProc && daemonProc.exitCode === null) {
      try {
        daemonProc.kill('SIGTERM');
      } catch {}
      const deadline = Date.now() + 4000;
      while (daemonProc.exitCode === null && Date.now() < deadline) {
        await sleep(100);
      }
      if (daemonProc.exitCode === null) {
        try {
          daemonProc.kill('SIGKILL');
        } catch {}
      }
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
  console.error('Wave 18 live auto-discovery proof FAILED:', err);
  process.exit(1);
});
