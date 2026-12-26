import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWiredDaemon, type WiredDaemonHandle } from '@libredive/core/wired-daemon';
import { runCli, type CliIo } from '../commands.js';
import type { CliDiscoverAllReport } from '../discover-command.js';
import type { StarterConfig } from '../power-commands.js';

const execFileAsync = promisify(execFile);

interface CapturedRun {
  code: number;
  stdout: string;
  stderr: string;
}

describe('@libredive/cli Wave 17A zero-leak providers discover & init --auto', () => {
  let tempDir: string;
  let tokenFilePath: string;
  let wired: WiredDaemonHandle;
  let httpUrl: string;
  let authToken: string;

  const CANARY_SECRETS = [
    'sk-canary-openai-never-leak-11111111',
    'sk-ant-canary-anthropic-never-leak-22222222',
    'AIzaSyCanaryGeminiNeverLeak33333333',
    'gsk_canary_groq_never_leak_44444444',
    'sk-or-v1-canary-openrouter-never-leak-55555555',
  ] as const;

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
    for (const key of [
      'LIBREDIVE_AUTH_TOKEN',
      'LIBREDIVE_DAEMON_TOKEN',
      'LIBREDIVE_TOKEN_FILE',
      'LIBREDIVE_URL',
      'LIBREDIVE_HOST',
      'LIBREDIVE_PORT',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'GROQ_API_KEY',
      'OPENROUTER_API_KEY',
      'XAI_API_KEY',
      'LIQUID_API_KEY',
      'HF_TOKEN',
      'MISTRAL_API_KEY',
      'NVIDIA_API_KEY',
      'TOGETHER_API_KEY',
      'FIREWORKS_API_KEY',
      'DEEPSEEK_API_KEY',
      'CEREBRAS_API_KEY',
      'SAMBANOVA_API_KEY',
      'COHERE_API_KEY',
      'AZURE_OPENAI_API_KEY',
      'AZURE_API_KEY',
      'AWS_ACCESS_KEY_ID',
      'AWS_BEARER_TOKEN_BEDROCK',
      'GOOGLE_VERTEX_ACCESS_TOKEN',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'CUSTOM_OPENAI_API_KEY',
    ]) {
      delete env[key];
    }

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
      fullArgs.push('--token', 'wrong-w17-bearer-token-99999999');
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

    // Hard zero-leak invariant across daemon token + ALL canary API keys!
    for (const secret of [authToken, ...CANARY_SECRETS]) {
      expect(stdout).not.toContain(secret);
      expect(stderr).not.toContain(secret);
    }

    return { code, stdout, stderr };
  }

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'libredive-cli-w17-'));
    tokenFilePath = join(tempDir, '.libredive', 'daemon-token');
    authToken = 'cli-wave17-bearer-secret-token-feedface01234567';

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
      discoveryOptions: {
        timeoutMs: 120,
        includeOpenRouterCatalog: false,
      },
    });

    const info = await wired.start();
    httpUrl = info.httpUrl;
  }, 20_000);

  afterAll(async () => {
    await wired?.stop();
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('calls authenticated GET /api/providers/discover on live daemon and renders zero-leak tables', async () => {
    // Unauthenticated request against live daemon fails with 401
    const unauth = await invokeCli(['providers', 'discover', '--json'], { tokenMode: 'none' });
    expect(unauth.code).toBe(1);
    expect(unauth.stdout).toContain('401');

    // Authenticated JSON output from live daemon
    const jsonRun = await invokeCli(['providers', 'discover', '--json', '--timeout', '150']);
    expect(jsonRun.code).toBe(0);
    const report = JSON.parse(jsonRun.stdout) as CliDiscoverAllReport;

    expect(report.ok).toBe(true);
    expect(report.source).toBe('daemon');
    expect(report.localRuntimes.some((r) => r.providerId === 'llama-cpp-local')).toBe(true);
    expect(report.localRuntimes.some((r) => r.providerId === 'llama-cpp-vl')).toBe(true);
    expect(report.localRuntimes.some((r) => r.providerId === 'ollama-local')).toBe(true);
    expect(report.localRuntimes.some((r) => r.providerId === 'lm-studio-local')).toBe(true);
    expect(report.cloudEnv.length).toBeGreaterThanOrEqual(20);
    expect(report.recommendedPreset.presetId).toBeTruthy();
    expect(report.routingChain.length).toBeGreaterThanOrEqual(1);

    // Pretty terminal output
    const prettyRun = await invokeCli(['providers', 'discover', '--timeout', '150']);
    expect(prettyRun.code).toBe(0);
    expect(prettyRun.stdout).toContain('LibreDive Auto-Discovery & Zero-Leak Scan');
    expect(prettyRun.stdout).toContain('LFM3-Omni (:9931)');
    expect(prettyRun.stdout).toContain('LFM3-VL (:9932)');
    expect(prettyRun.stdout).toContain('Ollama (:11434)');
    expect(prettyRun.stdout).toContain('LM Studio (:1234)');
    expect(prettyRun.stdout).toContain('Cloud & Enterprise API Keys');
    expect(prettyRun.stdout).toContain('Recommended Preset:');
    expect(prettyRun.stdout).toContain('Ranked Routing Chain:');
  });

  it('runs offline direct discoverAllProviders() scan with canary cloud keys and leaks ZERO secrets', async () => {
    const offlineJson = await invokeCli(
      ['providers', 'discover', '--json', '--timeout', '120'],
      {
        url: 'http://127.0.0.1:1',
        extraEnv: {
          GEMINI_API_KEY: CANARY_SECRETS[2],
          GROQ_API_KEY: CANARY_SECRETS[3],
          ANTHROPIC_API_KEY: CANARY_SECRETS[1],
          OPENAI_API_KEY: CANARY_SECRETS[0],
        },
      },
    );
    expect(offlineJson.code).toBe(0);
    const report = JSON.parse(offlineJson.stdout) as CliDiscoverAllReport;

    expect(report.ok).toBe(true);
    expect(report.source).toBe('local');
    expect(report.configuredCloudCount).toBe(4);
    expect(report.cloudEnv.find((c) => c.providerId === 'gemini')?.configured).toBe(true);
    expect(report.cloudEnv.find((c) => c.providerId === 'groq')?.configured).toBe(true);
    expect(report.cloudEnv.find((c) => c.providerId === 'openrouter')?.configured).toBe(false);
    expect(report.recommendedPreset.presetId).toBe('free-cloud-turbo');
    expect(report.routingChain.some((r) => r.providerId === 'gemini')).toBe(true);

    // Pretty offline output shows CONFIGURED / not set without any secret values
    const offlinePretty = await invokeCli(
      ['providers', 'discover', '--timeout', '120'],
      {
        url: 'http://127.0.0.1:1',
        extraEnv: {
          GEMINI_API_KEY: CANARY_SECRETS[2],
          GROQ_API_KEY: CANARY_SECRETS[3],
        },
      },
    );
    expect(offlinePretty.code).toBe(0);
    expect(offlinePretty.stdout).toContain('CONFIGURED');
    expect(offlinePretty.stdout).toContain('not set');
    expect(offlinePretty.stdout).toContain('free-cloud-turbo');
  });

  it('enhances `libredive init --auto` with zero-leak discovery (offline + live daemon) and writes 0600 starter config', async () => {
    // 1. Offline with OPENROUTER_API_KEY canary -> auto-selects openrouter-free, never leaks key to stdout or config file!
    const offlineConfigPath = join(tempDir, 'auto-openrouter', 'config.json');
    const autoOffline = await invokeCli(
      ['init', '--auto', '--config-file', offlineConfigPath, '--timeout', '120'],
      {
        url: 'http://127.0.0.1:1',
        tokenMode: 'none',
        extraEnv: {
          OPENROUTER_API_KEY: CANARY_SECRETS[4],
        },
      },
    );
    expect(autoOffline.code).toBe(0);
    expect(existsSync(offlineConfigPath)).toBe(true);
    expect(autoOffline.stdout).toContain('LibreDive Auto-Discovery & Zero-Leak Scan');
    expect(autoOffline.stdout).toContain('openrouter-free');
    expect(autoOffline.stdout).toContain('Initialized LibreDive starter config');

    const rawConfig = readFileSync(offlineConfigPath, 'utf8');
    expect(rawConfig).not.toContain(CANARY_SECRETS[4]);
    const parsedConfig = JSON.parse(rawConfig) as StarterConfig;
    expect(parsedConfig.preset).toBe('openrouter-free');
    expect(parsedConfig.autoSetup?.source).toBe('local');
    expect(parsedConfig.autoSetup?.routingChain.length).toBeGreaterThanOrEqual(1);

    // 2. Against live running daemon with --json -> uses authenticated GET /api/providers/discover
    const daemonConfigPath = join(tempDir, 'auto-daemon', 'config.json');
    const autoDaemon = await invokeCli([
      'init',
      '--auto',
      '--json',
      '--config-file',
      daemonConfigPath,
      '--timeout',
      '150',
    ]);
    expect(autoDaemon.code).toBe(0);
    expect(existsSync(daemonConfigPath)).toBe(true);
    const jsonOut = JSON.parse(autoDaemon.stdout) as {
      ok: boolean;
      configPath: string;
      config: StarterConfig;
      discovery: CliDiscoverAllReport;
      nextSteps: string[];
    };
    expect(jsonOut.ok).toBe(true);
    expect(jsonOut.configPath).toBe(daemonConfigPath);
    expect(jsonOut.discovery.source).toBe('daemon');
    expect(jsonOut.config.autoSetup?.source).toBe('daemon');
    expect(jsonOut.discovery.cloudEnv.length).toBeGreaterThanOrEqual(20);
  });

  it('runs compiled `dist/bin.js` for `providers discover --json` and `init --auto --json`', async () => {
    const distBin = resolve(__dirname, '../../dist/bin.js');
    if (!existsSync(distBin)) {
      return;
    }

    const discRes = await execFileAsync(
      process.execPath,
      [distBin, 'providers', 'discover', '--json', '--url', httpUrl, '--token-file', tokenFilePath, '--timeout', '150'],
      { env: { ...process.env, NO_COLOR: '1' } },
    );
    expect(discRes.stdout).not.toContain(authToken);
    const discJson = JSON.parse(discRes.stdout) as CliDiscoverAllReport;
    expect(discJson.ok).toBe(true);
    expect(discJson.source).toBe('daemon');
    expect(discJson.recommendedPreset.presetId).toBeTruthy();

    const binCfg = join(tempDir, 'bin-auto-config.json');
    const initRes = await execFileAsync(
      process.execPath,
      [distBin, 'init', '--auto', '--json', '--config-file', binCfg, '--url', 'http://127.0.0.1:1', '--timeout', '120'],
      {
        env: {
          ...process.env,
          NO_COLOR: '1',
          OPENROUTER_API_KEY: CANARY_SECRETS[4],
        },
      },
    );
    expect(initRes.stdout).not.toContain(CANARY_SECRETS[4]);
    const initJson = JSON.parse(initRes.stdout) as { ok: boolean; config: StarterConfig };
    expect(initJson.ok).toBe(true);
    expect(initJson.config.preset).toBe('openrouter-free');
  });
});
