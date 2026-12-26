#!/usr/bin/env node
/**
 * Wave 23 — LibreDive Real Performance, Cold-Start & Bundle Size Budget Harness.
 * Measures 100% live numbers on this host (isolated port 43193 + isolated temp HOME, zero leftovers).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cpus, hostname, platform, release, tmpdir, totalmem } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SCRIPT_DIR = resolve(fileURLToPath(import.meta.url), '..');
const REPO_ROOT = resolve(SCRIPT_DIR, '../..');
const ISOLATED_PORT = 43193;
const RUNS = 5;

function listFilesRecursive(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

function measureFile(absPath) {
  const buf = readFileSync(absPath);
  const rawBytes = buf.byteLength;
  const gzipBytes = gzipSync(buf, { level: 9 }).byteLength;
  return {
    path: relative(REPO_ROOT, absPath),
    rawBytes,
    rawKb: Number((rawBytes / 1024).toFixed(2)),
    gzipBytes,
    gzipKb: Number((gzipBytes / 1024).toFixed(2)),
  };
}

function measureDirectoryGroup(label, dirPath) {
  const files = listFilesRecursive(dirPath).map(measureFile);
  const totalRawBytes = files.reduce((s, f) => s + f.rawBytes, 0);
  const totalGzipBytes = files.reduce((s, f) => s + f.gzipBytes, 0);
  return {
    label,
    dir: relative(REPO_ROOT, dirPath),
    fileCount: files.length,
    totalRawBytes,
    totalRawKb: Number((totalRawBytes / 1024).toFixed(2)),
    totalGzipBytes,
    totalGzipKb: Number((totalGzipBytes / 1024).toFixed(2)),
    files,
  };
}

function summarizeTimings(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const median =
    n % 2 === 1 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const p95Idx = Math.min(n - 1, Math.ceil(n * 0.95) - 1);
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  return {
    runs: n,
    samplesMs: samples.map((v) => Number(v.toFixed(2))),
    minMs: Number(sorted[0].toFixed(2)),
    medianMs: Number(median.toFixed(2)),
    meanMs: Number(mean.toFixed(2)),
    p95Ms: Number(sorted[p95Idx].toFixed(2)),
    maxMs: Number(sorted[n - 1].toFixed(2)),
  };
}

function runCommandTimed(cmd, args, env) {
  return new Promise((resolvePromise, rejectPromise) => {
    const t0 = performance.now();
    const child = spawn(cmd, args, {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c.toString('utf8');
    });
    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });
    child.once('error', rejectPromise);
    child.once('close', (code) => {
      const elapsedMs = performance.now() - t0;
      if (code !== 0) {
        rejectPromise(
          new Error(`Command ${cmd} ${args.join(' ')} exited with code ${code}: ${stderr || stdout}`),
        );
        return;
      }
      resolvePromise({ elapsedMs, stdout, stderr, code });
    });
  });
}

async function stopChildCleanly(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolvePromise) => {
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
      resolvePromise();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(killTimer);
      resolvePromise();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(killTimer);
      resolvePromise();
    }
  });
}

async function spawnDaemonAndWaitHealth(daemonJs, port, token, tokenFile, env) {
  const t0 = performance.now();
  const child = spawn(
    process.execPath,
    [
      daemonJs,
      `--port=${port}`,
      '--driver=simulated',
      '--no-vision',
      `--token-file=${tokenFile}`,
    ],
    {
      cwd: REPO_ROOT,
      env: { ...env, LIBREDIVE_AUTH_TOKEN: token },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let stderr = '';
  child.stderr.on('data', (c) => {
    stderr += c.toString('utf8');
  });

  const deadline = performance.now() + 8000;
  try {
    while (performance.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Daemon exited early (${child.exitCode}): ${stderr}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(200),
        });
        if (res.status === 200) {
          const readyMs = performance.now() - t0;
          return { child, readyMs };
        }
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 8));
    }
    throw new Error(`Timed out waiting for daemon /health on :${port}`);
  } catch (err) {
    await stopChildCleanly(child);
    throw err;
  }
}

function measureMcpStdioColdStart(mcpJs, env) {
  return new Promise((resolvePromise, rejectPromise) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [mcpJs], {
      cwd: REPO_ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let buffer = '';
    let stderr = '';
    let gotInit = false;
    let initMs = 0;

    const timeout = setTimeout(async () => {
      await stopChildCleanly(child);
      rejectPromise(new Error(`MCP stdio timeout. stderr=${stderr}`));
    }, 6000);

    const sendLine = (msg) => {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    };

    child.stderr.on('data', (c) => {
      stderr += c.toString('utf8');
    });

    child.stdout.on('data', async (chunk) => {
      buffer += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }
        if (parsed.id === 1 && !gotInit) {
          gotInit = true;
          initMs = performance.now() - t0;
          sendLine({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
          sendLine({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        } else if (parsed.id === 2) {
          const totalMs = performance.now() - t0;
          clearTimeout(timeout);
          const toolCount = Array.isArray(parsed.result?.tools) ? parsed.result.tools.length : 0;
          await stopChildCleanly(child);
          resolvePromise({ initMs, totalMs, toolCount });
          return;
        }
      }
    });

    child.once('error', async (err) => {
      clearTimeout(timeout);
      await stopChildCleanly(child);
      rejectPromise(err);
    });

    sendLine({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'libredive-perf', version: '0.1.0' },
      },
    });
  });
}

function readProcFootprint(pid) {
  const statusText = readFileSync(`/proc/${pid}/status`, 'utf8');
  const parseKb = (key) => {
    const m = statusText.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const fdCount = readdirSync(`/proc/${pid}/fd`).length;
  const vmRssKb = parseKb('VmRSS');
  const vmHwmKb = parseKb('VmHWM');
  const vmSizeKb = parseKb('VmSize');
  const threads = (() => {
    const m = statusText.match(/^Threads:\s+(\d+)/m);
    return m ? Number(m[1]) : null;
  })();
  return {
    pid,
    vmRssKb,
    vmRssMb: vmRssKb !== null ? Number((vmRssKb / 1024).toFixed(2)) : null,
    vmHwmKb,
    vmHwmMb: vmHwmKb !== null ? Number((vmHwmKb / 1024).toFixed(2)) : null,
    vmSizeKb,
    vmSizeMb: vmSizeKb !== null ? Number((vmSizeKb / 1024).toFixed(2)) : null,
    openFds: fdCount,
    threads,
  };
}

async function main() {
  const tempHome = join(tmpdir(), `libredive-perf-home-${randomBytes(4).toString('hex')}`);
  mkdirSync(join(tempHome, '.libredive'), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  const tokenFile = join(tempHome, '.libredive', 'daemon-token');
  writeFileSync(tokenFile, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  chmodSync(tokenFile, 0o600);

  const isolatedEnv = {
    ...process.env,
    HOME: tempHome,
    LIBREDIVE_AUTH_TOKEN: token,
    LIBREDIVE_TOKEN_FILE: tokenFile,
  };

  const cliBin = join(REPO_ROOT, 'packages/cli/dist/bin.js');
  const daemonCli = join(REPO_ROOT, 'packages/core/dist/cli.js');
  const demoMcp = join(REPO_ROOT, 'packages/core/dist/demo-mcp-server.js');
  const extZip = join(REPO_ROOT, 'apps/chrome-extension/release/libredive-chrome-extension-mv3.zip');
  const desktopTarball = join(REPO_ROOT, 'apps/desktop/release/libredive-linux-x64.tar.gz');

  let persistentDaemon = null;

  try {
    // 1. Bundle Size Measurements
    const bundles = {
      cliBin: measureFile(cliBin),
      coreDaemon: measureFile(daemonCli),
      demoMcpServer: measureFile(demoMcp),
      chromeExtensionDist: measureDirectoryGroup(
        'Chrome MV3 Extension (dist/)',
        join(REPO_ROOT, 'apps/chrome-extension/dist'),
      ),
      chromeExtensionZip: existsSync(extZip) ? measureFile(extZip) : null,
      webSandboxDist: measureDirectoryGroup(
        'Web Sandbox (apps/web-sandbox/dist/)',
        join(REPO_ROOT, 'apps/web-sandbox/dist'),
      ),
      desktopDist: measureDirectoryGroup(
        'Electron Desktop (apps/desktop/dist/)',
        join(REPO_ROOT, 'apps/desktop/dist'),
      ),
      desktopTarballBytes: existsSync(desktopTarball) ? statSync(desktopTarball).size : null,
    };

    // 2. Cold-Start A: CLI `--version` (5 runs)
    const cliVersionSamples = [];
    let cliVersionOutput = '';
    for (let i = 0; i < RUNS; i++) {
      const r = await runCommandTimed(process.execPath, [cliBin, '--version'], isolatedEnv);
      cliVersionSamples.push(r.elapsedMs);
      cliVersionOutput = r.stdout.trim();
    }

    // 3. Cold-Start C: Daemon spawn -> GET /health 200 (5 runs)
    const daemonSpawnSamples = [];
    for (let i = 0; i < RUNS; i++) {
      const { child, readyMs } = await spawnDaemonAndWaitHealth(
        daemonCli,
        ISOLATED_PORT,
        token,
        tokenFile,
        isolatedEnv,
      );
      daemonSpawnSamples.push(readyMs);
      await stopChildCleanly(child);
    }

    // 4. Keep one idle daemon on :43193 for idle footprint + CLI `doctor --json` (5 runs)
    const booted = await spawnDaemonAndWaitHealth(
      daemonCli,
      ISOLATED_PORT,
      token,
      tokenFile,
      isolatedEnv,
    );
    persistentDaemon = booted.child;

    // Immediate boot footprint + 1.5s settled idle footprint
    const immediateFootprint = readProcFootprint(persistentDaemon.pid);
    await new Promise((r) => setTimeout(r, 1500));
    const idleFootprint = readProcFootprint(persistentDaemon.pid);

    // Warm authenticated /api/status check
    const statusRes = await fetch(`http://127.0.0.1:${ISOLATED_PORT}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (statusRes.status !== 200) {
      throw new Error(`Expected 200 from /api/status, got ${statusRes.status}`);
    }

    // 5. Cold-Start B: CLI `doctor --json` (5 runs)
    const cliDoctorSamples = [];
    let lastDoctorSummary = null;
    for (let i = 0; i < RUNS; i++) {
      const r = await runCommandTimed(
        process.execPath,
        [cliBin, 'doctor', '--url', `http://127.0.0.1:${ISOLATED_PORT}`, '--json'],
        isolatedEnv,
      );
      cliDoctorSamples.push(r.elapsedMs);
      lastDoctorSummary = JSON.parse(r.stdout);
    }

    // Measure footprint after 5 doctor probes to confirm zero FD/memory leaks
    const postDoctorFootprint = readProcFootprint(persistentDaemon.pid);

    await stopChildCleanly(persistentDaemon);
    persistentDaemon = null;

    // 6. Cold-Start D: Stdio MCP server spawn -> initialize + tools/list (5 runs)
    const mcpInitSamples = [];
    const mcpTotalSamples = [];
    let mcpToolCount = 0;
    for (let i = 0; i < RUNS; i++) {
      const r = await measureMcpStdioColdStart(demoMcp, isolatedEnv);
      mcpInitSamples.push(r.initMs);
      mcpTotalSamples.push(r.totalMs);
      mcpToolCount = r.toolCount;
    }

    const report = {
      measuredAtIso: new Date().toISOString(),
      environment: {
        nodeVersion: process.version,
        os: `${platform()} ${release()}`,
        hostname: hostname(),
        cpuModel: cpus()[0]?.model ?? 'unknown',
        cpuCores: cpus().length,
        totalMemoryGb: Number((totalmem() / 1024 ** 3).toFixed(2)),
        isolatedPort: ISOLATED_PORT,
      },
      bundles,
      coldStarts: {
        cliVersion: {
          output: cliVersionOutput,
          ...summarizeTimings(cliVersionSamples),
        },
        cliDoctorJson: {
          checksCount: Array.isArray(lastDoctorSummary?.checks)
            ? lastDoctorSummary.checks.length
            : null,
          ...summarizeTimings(cliDoctorSamples),
        },
        daemonSpawnToHealth200: summarizeTimings(daemonSpawnSamples),
        mcpStdioInitialize: summarizeTimings(mcpInitSamples),
        mcpStdioInitializeAndToolsList: {
          toolCount: mcpToolCount,
          ...summarizeTimings(mcpTotalSamples),
        },
      },
      idleDaemonFootprint: {
        immediateBoot: immediateFootprint,
        settledIdle1500ms: idleFootprint,
        after5DoctorProbes: postDoctorFootprint,
      },
    };

    const outJson = join(SCRIPT_DIR, 'perf-results.json');
    writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (persistentDaemon) {
      await stopChildCleanly(persistentDaemon);
    }
    rmSync(tempHome, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[perf-budget] Fatal error:', err);
  process.exit(1);
});
