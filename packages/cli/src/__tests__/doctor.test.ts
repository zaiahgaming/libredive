import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWiredDaemon, type WiredDaemonHandle } from '@libredive/core/wired-daemon';
import { runCli, type CliIo } from '../commands.js';
import {
  checkElectronDesktopStatus,
  checkOsDriverPrerequisites,
  type DoctorReport,
} from '../power-commands.js';

const execFileAsync = promisify(execFile);

describe('@libredive/cli Wave 22 actionable pre-flight `libredive doctor`', () => {
  let tempDir: string;
  let tokenFilePath: string;
  let wired: WiredDaemonHandle;
  let httpUrl: string;
  let authToken: string;

  const CLOUD_CANARIES = {
    GEMINI_API_KEY: 'AIzaSyDoctorCanaryGeminiKey111122223333',
    GROQ_API_KEY: 'gsk_DoctorCanaryGroqKey444455556666',
    ANTHROPIC_API_KEY: 'sk-ant-DoctorCanaryAnthropicKey777788889999',
  } as const;

  async function invokeDoctor(
    args: string[],
    opts?: {
      url?: string;
      tokenFile?: string;
      extraEnv?: Record<string, string | undefined>;
    },
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: tempDir,
      NO_COLOR: '1',
    };
    for (const k of [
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
      delete env[k];
    }
    if (opts?.extraEnv) {
      for (const [k, v] of Object.entries(opts.extraEnv)) {
        if (v === undefined) delete env[k];
        else env[k] = v;
      }
    }

    const fullArgs = [
      '--url',
      opts?.url ?? httpUrl,
      '--token-file',
      opts?.tokenFile ?? tokenFilePath,
      'doctor',
      ...args,
    ];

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

    for (const secret of [authToken, ...Object.values(CLOUD_CANARIES)]) {
      expect(stdout).not.toContain(secret);
      expect(stderr).not.toContain(secret);
    }

    return { code, stdout, stderr };
  }

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'libredive-cli-doctor-'));
    tokenFilePath = join(tempDir, '.libredive', 'daemon-token');
    authToken = 'cli-wave22-doctor-secret-bearer-token-deadbeef1234';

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

  it('verifies Node >=20 & OS/arch, /health + /api/status, zero-leak cloud env count, Chrome MV3, Electron desktop, and LFM3 setup hint', async () => {
    const res = await invokeDoctor(['--json'], { extraEnv: { ...CLOUD_CANARIES } });
    expect(res.code).toBe(0);
    const report = JSON.parse(res.stdout) as DoctorReport;

    expect(report.ok).toBe(true);
    expect(report.summary.fail).toBe(0);

    // 1. Node >=20 & OS/arch
    expect(report.checks.node.status).toBe('pass');
    expect(report.checks.node.required).toBe('>=20.0.0');
    expect(report.checks.node.os).toBe(process.platform);
    expect(report.checks.node.arch).toBe(process.arch);

    // 2. Daemon /health + /api/status
    expect(report.checks.daemon.status).toBe('pass');
    expect(report.checks.daemon.reachable).toBe(true);
    expect(report.checks.daemon.authenticated).toBe(true);
    expect(report.checks.daemon.statusEndpointOk).toBe(true);
    expect(report.checks.daemon.providerCount).toBeGreaterThanOrEqual(29);

    // 3. Strict 0600 token file
    expect(report.checks.tokenFile.status).toBe('pass');
    expect(report.checks.tokenFile.secure).toBe(true);
    if (process.platform !== 'win32') {
      expect(report.checks.tokenFile.mode).toBe('0600');
      expect(report.checks.tokenFile.groupOrWorldReadable).toBe(false);
    }

    // 4. Zero-leak cloud env count
    expect(report.checks.cloudEnv.status).toBe('pass');
    expect(report.checks.cloudEnv.configuredCount).toBe(3);
    expect(report.checks.cloudEnv.freeTierConfiguredCount).toBe(2);
    expect(report.checks.cloudEnv.totalCount).toBeGreaterThanOrEqual(20);
    expect(report.checks.cloudEnv.configuredProviders.map((p) => p.providerId)).toEqual(
      expect.arrayContaining(['gemini', 'groq', 'anthropic']),
    );

    // 5. Local probes + LFM3 setup hint when offline
    expect(report.checks.localModels.map((m) => m.id)).toEqual([
      'lfm3-omni',
      'lfm3-vl',
      'ollama',
      'lm-studio',
    ]);
    if (!report.checks.localModels[0]?.reachable) {
      expect(report.actionableHints.some((h) => h.includes('./scripts/setup-lfm3.sh --with-vl'))).toBe(
        true,
      );
    }

    // 6. Chrome MV3 + Electron desktop checks present
    expect(report.checks.chromeExtension.built).toBe(true);
    expect(report.checks.chromeExtension.manifestVersion).toBe(3);
    expect(typeof report.checks.electronDesktop.distBuilt).toBe('boolean');
    expect(typeof report.checks.electronDesktop.packagedBinaryFound).toBe('boolean');

    // Pretty output contains every section and zero secrets
    const pretty = await invokeDoctor([], { extraEnv: { ...CLOUD_CANARIES } });
    expect(pretty.code).toBe(0);
    expect(pretty.stdout).toContain('Node.js / OS:');
    expect(pretty.stdout).toContain('/api/status=OK');
    expect(pretty.stdout).toContain('Cloud Env Keys:');
    expect(pretty.stdout).toContain('OS Driver Tools:');
    expect(pretty.stdout).toContain('Chrome MV3 Ext:');
    expect(pretty.stdout).toContain('Electron Desktop:');
  });

  it('warns with actionable `chmod 600` fix when daemon-token is group/world-readable', async () => {
    if (process.platform === 'win32') return;

    const looseTokenPath = join(tempDir, 'loose-daemon-token');
    writeFileSync(looseTokenPath, `${authToken}\n`, { encoding: 'utf8', mode: 0o644 });
    chmodSync(looseTokenPath, 0o644);

    const res = await invokeDoctor(['--json'], { tokenFile: looseTokenPath });
    expect(res.code).toBe(0);
    const report = JSON.parse(res.stdout) as DoctorReport;

    expect(report.checks.tokenFile.status).toBe('warn');
    expect(report.checks.tokenFile.secure).toBe(false);
    expect(report.checks.tokenFile.mode).toBe('0644');
    expect(report.checks.tokenFile.groupOrWorldReadable).toBe(true);
    expect(report.checks.tokenFile.fixHint).toContain(`chmod 600 ${looseTokenPath}`);
    expect(report.actionableHints.some((h) => h.includes(`chmod 600 ${looseTokenPath}`))).toBe(true);
  });

  it('checks cross-platform OS desktop-driver prerequisites (Linux, macOS TCC, Windows UIA) & Electron build status', () => {
    // 1. Linux with synthetic PATH containing all 3 executable tools
    const fakeBinDir = join(tempDir, 'fake-bin');
    mkdirSync(fakeBinDir, { recursive: true });
    for (const tool of ['xdotool', 'ffmpeg', 'python3']) {
      const p = join(fakeBinDir, tool);
      writeFileSync(p, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      chmodSync(p, 0o755);
    }
    const linuxOk = checkOsDriverPrerequisites({ PATH: fakeBinDir }, 'linux');
    expect(linuxOk.status).toBe('pass');
    expect(linuxOk.tools.every((t) => t.found)).toBe(true);

    // 2. Linux with missing tools reports actionable apt-get fix hint
    const linuxMissing = checkOsDriverPrerequisites({ PATH: join(tempDir, 'empty-path') }, 'linux');
    expect(linuxMissing.status).toBe('warn');
    expect(linuxMissing.tools.every((t) => !t.found)).toBe(true);
    expect(linuxMissing.fixHint).toContain('sudo apt-get install -y xdotool ffmpeg python3');

    // 3. macOS TCC Accessibility & Screen Recording hint
    const mac = checkOsDriverPrerequisites({}, 'darwin');
    expect(mac.status).toBe('pass');
    expect(mac.hint).toContain('TCC');
    expect(mac.fixHint).toContain('Accessibility & Screen Recording');

    // 4. Windows UIA hint
    const win = checkOsDriverPrerequisites({ PATH: '' }, 'win32');
    expect(win.fixHint).toContain('UI Automation (UIA)');

    // 5. Electron desktop check detects workspace build cleanly
    const electronStatus = checkElectronDesktopStatus(resolve(__dirname, '../../..'), process.platform);
    expect(electronStatus.distBuilt || electronStatus.packagedBinaryFound).toBe(true);
  });

  it('runs compiled `dist/bin.js doctor --json` cleanly against live daemon without leaking tokens', async () => {
    const distBin = resolve(__dirname, '../../dist/bin.js');
    if (!existsSync(distBin)) return;

    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [distBin, 'doctor', '--json', '--url', httpUrl, '--token-file', tokenFilePath],
      {
        env: {
          ...process.env,
          NO_COLOR: '1',
          GEMINI_API_KEY: CLOUD_CANARIES.GEMINI_API_KEY,
        },
      },
    );

    expect(stdout).not.toContain(authToken);
    expect(stdout).not.toContain(CLOUD_CANARIES.GEMINI_API_KEY);
    expect(stderr).not.toContain(authToken);
    const report = JSON.parse(stdout) as DoctorReport;
    expect(report.ok).toBe(true);
    expect(report.checks.daemon.statusEndpointOk).toBe(true);
    expect(report.checks.cloudEnv.configuredCount).toBeGreaterThanOrEqual(1);
  });
});
