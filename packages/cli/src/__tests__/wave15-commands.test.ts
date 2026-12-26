import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWiredDaemon, type WiredDaemonHandle } from '@libredive/core/wired-daemon';
import { runCli, type CliIo } from '../commands.js';
import {
  ALL_LOCAL_PROVIDER_IDS,
  resolveArenaTaskNumbers,
  resolveProviderProbeMeta,
  type ArenaCliReport,
  type ProviderTestResult,
} from '../wave15-commands.js';

const execFileAsync = promisify(execFile);

interface CapturedRun {
  code: number;
  stdout: string;
  stderr: string;
}

describe('@libredive/cli Wave 15 commands (providers test & arena)', () => {
  let tempDir: string;
  let tokenFilePath: string;
  let wired: WiredDaemonHandle;
  let httpUrl: string;
  let authToken: string;
  let mockLocalLlmServer: Server;
  let mockLocalLlmBaseUrl: string;

  async function invokeCli(
    args: string[],
    opts?: {
      url?: string;
      tokenMode?: 'file' | 'none' | 'wrong';
      extraEnv?: Record<string, string | undefined>;
    },
  ): Promise<CapturedRun> {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const tokenMode = opts?.tokenMode ?? 'file';

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: tempDir,
      NO_COLOR: '1',
    };
    delete env.LIBREDIVE_AUTH_TOKEN;
    delete env.LIBREDIVE_DAEMON_TOKEN;
    delete env.LIBREDIVE_TOKEN_FILE;
    delete env.LIBREDIVE_URL;
    delete env.LIBREDIVE_HOST;
    delete env.LIBREDIVE_PORT;
    delete env.OPENAI_API_KEY;
    delete env.ANTHROPIC_API_KEY;

    if (opts?.extraEnv) {
      for (const [k, v] of Object.entries(opts.extraEnv)) {
        if (v === undefined) delete env[k];
        else env[k] = v;
      }
    }

    const fullArgs = ['--url', opts?.url ?? httpUrl];
    if (tokenMode === 'file') {
      fullArgs.push('--token-file', tokenFilePath);
    } else if (tokenMode === 'wrong') {
      fullArgs.push('--token', 'wrong-wave15-token-99999999');
      fullArgs.push('--token-file', join(tempDir, 'nonexistent-token'));
    } else if (tokenMode === 'none') {
      fullArgs.push('--token-file', join(tempDir, 'nonexistent-token'));
    }

    fullArgs.push(...args);

    const io: CliIo = {
      stdout: (chunk) => stdoutChunks.push(chunk),
      stderr: (chunk) => stderrChunks.push(chunk),
      isTTY: false,
      env,
      cwd: tempDir,
    };

    const code = await runCli(fullArgs, io);
    const stdout = stdoutChunks.join('');
    const stderr = stderrChunks.join('');

    // Hard zero-leak invariant
    expect(stdout).not.toContain(authToken);
    expect(stderr).not.toContain(authToken);

    return { code, stdout, stderr };
  }

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'libredive-cli-w15-'));
    tokenFilePath = join(tempDir, '.libredive', 'daemon-token');
    authToken = 'cli-wave15-bearer-secret-token-a1b2c3d4e5f67890';

    // Spin up a real lightweight local OpenAI-compatible mock server to prove live model discovery
    mockLocalLlmServer = createServer((req, res) => {
      if (req.url === '/v1/models' || req.url === '/health') {
        const body = JSON.stringify({
          object: 'list',
          data: [
            { id: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M', object: 'model' },
            { id: 'LiquidAI/LFM3-VL-2B-GGUF:Q4_0', object: 'model' },
          ],
        });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) => {
      mockLocalLlmServer.listen(0, '127.0.0.1', () => resolveListen());
    });
    const mockPort = (mockLocalLlmServer.address() as AddressInfo).port;
    mockLocalLlmBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

    wired = createWiredDaemon({
      host: '127.0.0.1',
      port: 0,
      authToken,
      tokenFilePath,
      driverChoice: 'simulated',
      workspaceRoot: tempDir,
      enableDemoMcp: false,
      enableDemoFallback: true,
      autoStartVision: false,
      calloutStreamIntervalMs: 0,
      actionDelayScale: 0,
      providerOverrides: [
        {
          id: 'llama-cpp-local',
          kind: 'llama-cpp',
          label: 'llama.cpp (Mock Live Local)',
          enabled: true,
          baseUrl: mockLocalLlmBaseUrl,
        },
      ],
    });

    const info = await wired.start();
    httpUrl = info.httpUrl;
  }, 20_000);

  afterAll(async () => {
    await wired?.stop();
    if (mockLocalLlmServer) {
      await new Promise<void>((resolveClose) => mockLocalLlmServer.close(() => resolveClose()));
    }
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resolves all 10 local runtimes (including :9931 & :9932) and arena task IDs/aliases cleanly', () => {
    expect(ALL_LOCAL_PROVIDER_IDS).toHaveLength(10);
    expect(ALL_LOCAL_PROVIDER_IDS).toContain('llama-cpp-local');
    expect(ALL_LOCAL_PROVIDER_IDS).toContain('llama-cpp-vl');
    for (const id of ALL_LOCAL_PROVIDER_IDS) {
      const meta = resolveProviderProbeMeta(id);
      expect(meta).not.toBeNull();
      expect(meta?.isLocal).toBe(true);
      expect(meta?.capabilities.local).toBe(true);
    }

    expect(resolveArenaTaskNumbers(['8']).taskNumbers).toEqual([8]);
    expect(resolveArenaTaskNumbers(['task-06-safety-gate-f1']).taskNumbers).toEqual([6]);
    expect(resolveArenaTaskNumbers(['safety,guide']).taskNumbers).toEqual([6, 8]);
    expect(resolveArenaTaskNumbers(['invalid-task-xyz']).error).toContain('Unknown arena task');
  });

  it('runs `providers test <id>` via authenticated daemon with live latency, models, capabilities, and fix hints', async () => {
    // Rejects unauthenticated requests against live daemon (401)
    const unauth = await invokeCli(['providers', 'test', 'demo-mock'], { tokenMode: 'none' });
    expect(unauth.code).toBe(1);
    expect(unauth.stderr).toContain('401');

    // Live mock llama.cpp server registered in daemon returns online + real discovered models
    const liveLocal = await invokeCli(['providers', 'test', 'llama-cpp-local', '--json']);
    expect(liveLocal.code).toBe(0);
    const liveData = JSON.parse(liveLocal.stdout) as {
      ok: boolean;
      source: string;
      results: ProviderTestResult[];
    };
    expect(liveData.ok).toBe(true);
    expect(liveData.source).toBe('daemon');
    expect(liveData.results).toHaveLength(1);
    expect(liveData.results[0]?.ok).toBe(true);
    expect(liveData.results[0]?.modelsCount).toBeGreaterThanOrEqual(2);
    expect(liveData.results[0]?.discoveredModels).toContain('LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M');
    expect(liveData.results[0]?.capabilities).toEqual({
      vision: true,
      voice: true,
      tools: true,
      local: true,
    });

    // Pretty output for demo-mock
    const prettyDemo = await invokeCli(['providers', 'test', 'demo-mock']);
    expect(prettyDemo.code).toBe(0);
    expect(prettyDemo.stdout).toContain('ONLINE');
    expect(prettyDemo.stdout).toContain('libredive-demo-omni');
    expect(prettyDemo.stdout).toContain('Vision · Voice · Tools · Local');

    // Missing API key cloud provider gives actionable fix hint without leaking anything
    const missingKey = await invokeCli(['providers', 'test', 'openai']);
    expect(missingKey.code).toBe(1);
    expect(missingKey.stdout).toContain('OFFLINE');
    expect(missingKey.stdout).toContain('Actionable Fix Hints:');
    expect(missingKey.stdout).toContain('OPENAI_API_KEY');
  });

  it('runs `providers test --all-local` across all 10 local runtimes (:9931 + :9932 + 8 others) via daemon AND direct offline fallback', async () => {
    // 1. Via running daemon
    const daemonAll = await invokeCli(['providers', 'test', '--all-local', '--json', '--timeout', '600']);
    expect(daemonAll.code).toBe(0);
    const daemonData = JSON.parse(daemonAll.stdout) as {
      ok: boolean;
      mode: string;
      source: string;
      totalTested: number;
      onlineCount: number;
      results: ProviderTestResult[];
    };
    expect(daemonData.ok).toBe(true);
    expect(daemonData.mode).toBe('all-local');
    expect(daemonData.source).toBe('daemon');
    expect(daemonData.totalTested).toBe(10);
    expect(daemonData.onlineCount).toBeGreaterThanOrEqual(1);
    expect(daemonData.results.map((r) => r.providerId)).toEqual([...ALL_LOCAL_PROVIDER_IDS]);
    const daemonVl = daemonData.results.find((r) => r.providerId === 'llama-cpp-vl');
    expect(daemonVl?.kind).toBe('llama-cpp');
    expect(daemonVl?.endpoint).toBe('http://127.0.0.1:9932/v1');

    // 2. Direct lightweight HTTP fallback when daemon is offline (unreachable port)
    const offlineAll = await invokeCli(
      ['providers', 'test', '--all-local', '--json', '--timeout', '300'],
      { url: 'http://127.0.0.1:1' },
    );
    expect(offlineAll.code).toBe(0);
    const offlineData = JSON.parse(offlineAll.stdout) as {
      ok: boolean;
      source: string;
      totalTested: number;
      results: ProviderTestResult[];
    };
    expect(offlineData.ok).toBe(true);
    expect(offlineData.source).toBe('direct');
    expect(offlineData.totalTested).toBe(10);
    expect(offlineData.results.map((r) => r.providerId)).toContain('llama-cpp-vl');
    // Offline runtimes include actionable fix hints
    const webgpu = offlineData.results.find((r) => r.providerId === 'webgpu-browser');
    expect(webgpu?.fixHint).toContain('WebGPU');

    // 3. Offline cloud test never leaks API keys even if key is set in env
    const secretKey = 'sk-test-never-leak-wave15-secret-key-987654321';
    const offlineCloud = await invokeCli(
      ['providers', 'test', 'openai', '--json', '--timeout', '150'],
      {
        url: 'http://127.0.0.1:1',
        extraEnv: { OPENAI_API_KEY: secretKey },
      },
    );
    expect(offlineCloud.stdout).not.toContain(secretKey);
    expect(offlineCloud.stderr).not.toContain(secretKey);
  }, 15_000);

  it('runs `libredive arena` with `--task <id>` and `--json` invoking @libredive/benchmark cleanly', async () => {
    // 1. JSON mode for Task 8 (Guide Mode Read-Only Lock)
    const jsonRun = await invokeCli(['arena', '--task', '8', '--json']);
    expect(jsonRun.code).toBe(0);
    const report = JSON.parse(jsonRun.stdout) as ArenaCliReport;
    expect(report.allPassed).toBe(true);
    expect(report.tasksPassed).toBe(1);
    expect(report.tasksTotal).toBe(1);
    expect(report.tasks[0]?.id).toBe('task-08-guide-lock');
    expect(report.tasks[0]?.passed).toBe(true);

    // 2. Formatted terminal scorecard for Task 6 by full task ID
    const prettyRun = await invokeCli(['arena', '--task', 'task-06-safety-gate-f1']);
    expect(prettyRun.code).toBe(0);
    expect(prettyRun.stdout).toContain('LibreDive-Arena Evaluation Harness');
    expect(prettyRun.stdout).toContain('1/1 PASSED');
    expect(prettyRun.stdout).toContain('task-06-safety-gate-f1');

    // 3. Invalid task returns exit code 1 with helpful message
    const badTask = await invokeCli(['arena', '--task', 'nonexistent-task']);
    expect(badTask.code).toBe(1);
    expect(badTask.stderr).toContain('Unknown arena task');
  }, 30_000);

  it('runs compiled `dist/bin.js` for `providers test` and `arena --task 8 --json`', async () => {
    const distBin = resolve(__dirname, '../../dist/bin.js');
    if (!existsSync(distBin)) {
      return;
    }

    const provRes = await execFileAsync(
      process.execPath,
      [distBin, 'providers', 'test', 'demo-mock', '--json', '--url', httpUrl, '--token-file', tokenFilePath],
      { env: { ...process.env, NO_COLOR: '1' } },
    );
    expect(provRes.stdout).not.toContain(authToken);
    const provJson = JSON.parse(provRes.stdout) as { ok: boolean; source: string };
    expect(provJson.ok).toBe(true);
    expect(provJson.source).toBe('daemon');

    const arenaRes = await execFileAsync(
      process.execPath,
      [distBin, 'arena', '--task', '8', '--json'],
      { env: { ...process.env, NO_COLOR: '1' } },
    );
    const arenaJson = JSON.parse(arenaRes.stdout) as ArenaCliReport;
    expect(arenaJson.allPassed).toBe(true);
    expect(arenaJson.tasks[0]?.id).toBe('task-08-guide-lock');
  }, 30_000);
});
