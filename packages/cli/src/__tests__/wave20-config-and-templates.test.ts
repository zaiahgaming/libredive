import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWiredDaemon, type WiredDaemonHandle } from '@libredive/core/wired-daemon';
import { runCli, type CliIo } from '../commands.js';
import {
  detectEmbeddedSecrets,
  scrubConfigSecretsDeep,
  type PortableConfigBundle,
} from '../wave20-commands.js';

const execFileAsync = promisify(execFile);

interface CapturedRun {
  code: number;
  stdout: string;
  stderr: string;
}

describe('@libredive/cli Wave 20C secret-free config export/import & starter routine templates', () => {
  let tempDir: string;
  let tokenFilePath: string;
  let wired: WiredDaemonHandle;
  let httpUrl: string;
  let authToken: string;

  async function invokeCli(
    args: string[],
    opts?: {
      url?: string;
      tokenMode?: 'file' | 'none' | 'wrong';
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
    delete env.LIBREDIVE_CONFIG_FILE;

    const fullArgs = ['--url', opts?.url ?? httpUrl];
    if (tokenMode === 'file') {
      fullArgs.push('--token-file', tokenFilePath);
    } else if (tokenMode === 'wrong') {
      fullArgs.push('--token', 'wrong-w20-bearer-token-99999999');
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

    expect(stdout).not.toContain(authToken);
    expect(stderr).not.toContain(authToken);

    return { code, stdout, stderr };
  }

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'libredive-cli-w20-'));
    tokenFilePath = join(tempDir, '.libredive', 'daemon-token');
    authToken = 'cli-wave20-bearer-secret-token-cafebabe12345678';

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

  it('detects and scrubs embedded secrets while allowing safe metadata fields', () => {
    const safeObj = {
      schemaVersion: 1,
      daemon: { host: '127.0.0.1', port: 43120, tokenFile: '~/.libredive/daemon-token' },
      provider: { id: 'openai', apiKeyEnvVar: 'OPENAI_API_KEY' },
    };
    expect(detectEmbeddedSecrets(safeObj)).toEqual([]);

    const taintedObj = {
      apiKey: 'sk-proj-supersecret1234567890',
      nested: {
        password: 'my-secret-password',
        headers: { Authorization: 'Bearer abcdef1234567890' },
        note: 'Use key AIzaSySecretGoogleKey12345678901234',
      },
    };
    const violations = detectEmbeddedSecrets(taintedObj);
    expect(violations.length).toBeGreaterThanOrEqual(4);
    expect(violations.some((v) => v.path === 'apiKey')).toBe(true);
    expect(violations.some((v) => v.path === 'nested.password')).toBe(true);
    expect(violations.some((v) => v.path === 'nested.headers.Authorization')).toBe(true);
    expect(violations.some((v) => v.path === 'nested.note')).toBe(true);
    // Violation descriptions NEVER echo raw secrets!
    const serializedViolations = JSON.stringify(violations);
    expect(serializedViolations).not.toContain('sk-proj-supersecret1234567890');
    expect(serializedViolations).not.toContain('my-secret-password');
    expect(serializedViolations).not.toContain('abcdef1234567890');

    const scrubbed = scrubConfigSecretsDeep(taintedObj) as Record<string, unknown>;
    expect('apiKey' in scrubbed).toBe(false);
    expect(detectEmbeddedSecrets(scrubbed)).toEqual([]);
  });

  it('exports secret-free config (0600) and imports it back cleanly against live daemon', async () => {
    // Reject unauthenticated export against running daemon
    const unauth = await invokeCli(['config', 'export', '--json'], { tokenMode: 'none' });
    expect(unauth.code).toBe(1);
    expect(unauth.stdout).toContain('401');

    // Configure custom hotkey, safety preset, privacy instructions, and custom routine on daemon
    await wired.orchestrator.updateSettings({
      openShortcut: 'Alt+Shift+L',
      safetyPreset: 'strict',
      customInstructions: 'Always explain before clicking.',
      controlMode: 'guide',
    });
    wired.orchestrator.routines.save({
      id: 'team-export-macro',
      name: 'Team Export Macro',
      description: 'Reusable team routine',
      voiceTrigger: 'run team export',
      mode: 'guide',
      actions: [
        {
          kind: 'guide_callout',
          text: 'Click Export in the toolbar',
          x: 200,
          y: 120,
        },
      ],
    });

    const exportedPath = join(tempDir, 'exported-config.json');
    const expRun = await invokeCli(['config', 'export', '--out', exportedPath, '--json']);
    expect(expRun.code).toBe(0);
    expect(existsSync(exportedPath)).toBe(true);

    if (process.platform !== 'win32') {
      const mode = statSync(exportedPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    const rawBundle = readFileSync(exportedPath, 'utf8');
    expect(rawBundle).not.toContain(authToken);
    const bundle = JSON.parse(rawBundle) as PortableConfigBundle;
    expect(bundle.kind).toBe('libredive-config');
    expect(bundle.secretFree).toBe(true);
    expect(bundle.source).toBe('daemon');
    expect(bundle.hotkeys.openShortcut).toBe('Alt+Shift+L');
    expect(bundle.safety.safetyPreset).toBe('strict');
    expect(bundle.privacy.customInstructions).toBe('Always explain before clicking.');
    expect(bundle.customRoutines.some((r) => r.id === 'team-export-macro')).toBe(true);
    expect(detectEmbeddedSecrets(bundle)).toEqual([]);

    // Mutate daemon settings, then re-import the exported bundle to verify round-trip restore!
    await wired.orchestrator.updateSettings({
      openShortcut: 'Control+Space',
      safetyPreset: 'balanced',
      customInstructions: '',
      controlMode: 'auto',
    });

    const targetLocalCfg = join(tempDir, 'imported-local', 'config.json');
    const impRun = await invokeCli([
      'config',
      'import',
      exportedPath,
      '--config-file',
      targetLocalCfg,
      '--json',
    ]);
    expect(impRun.code).toBe(0);
    const impJson = JSON.parse(impRun.stdout) as {
      ok: boolean;
      appliedToDaemon: boolean;
      configPath: string;
    };
    expect(impJson.ok).toBe(true);
    expect(impJson.appliedToDaemon).toBe(true);
    expect(existsSync(targetLocalCfg)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(targetLocalCfg).mode & 0o777).toBe(0o600);
    }

    const restoredSettings = wired.orchestrator.getState().settings;
    expect(restoredSettings.openShortcut).toBe('Alt+Shift+L');
    expect(restoredSettings.safetyPreset).toBe('strict');
    expect(restoredSettings.customInstructions).toBe('Always explain before clicking.');
  });

  it('refuses config import with non-zero exit code when file contains embedded secrets', async () => {
    const secretCanaries = [
      'sk-ant-canary-refuse-import-111122223333',
      'Bearer super-secret-auth-header-444455556666',
      'top-secret-password-77778888',
    ];
    const taintedFile = join(tempDir, 'tainted-config.json');
    const untouchedConfig = join(tempDir, 'should-not-be-created.json');
    writeFileSync(
      taintedFile,
      JSON.stringify({
        schemaVersion: 1,
        kind: 'libredive-config',
        routing: { activePresetId: 'byok-frontier-hybrid' },
        apiKey: secretCanaries[0],
        headers: { Authorization: secretCanaries[1] },
        password: secretCanaries[2],
      }),
      'utf8',
    );

    const refusedJson = await invokeCli([
      'config',
      'import',
      taintedFile,
      '--config-file',
      untouchedConfig,
      '--json',
    ]);
    expect(refusedJson.code).toBe(1);
    expect(existsSync(untouchedConfig)).toBe(false);
    const payload = JSON.parse(refusedJson.stdout) as {
      ok: boolean;
      refused: boolean;
      reason: string;
      violations: Array<{ path: string }>;
    };
    expect(payload.ok).toBe(false);
    expect(payload.refused).toBe(true);
    expect(payload.reason).toBe('EMBEDDED_SECRETS_DETECTED');
    expect(payload.violations.length).toBeGreaterThanOrEqual(3);

    // Zero raw secret values echoed anywhere!
    for (const secret of secretCanaries) {
      expect(refusedJson.stdout).not.toContain(secret);
      expect(refusedJson.stderr).not.toContain(secret);
    }

    // Human-readable refusal also exits 1 cleanly without echoing secrets
    const refusedText = await invokeCli([
      'config',
      'import',
      taintedFile,
      '--config-file',
      untouchedConfig,
    ]);
    expect(refusedText.code).toBe(1);
    expect(refusedText.stderr).toContain('Security Refusal');
    for (const secret of secretCanaries) {
      expect(refusedText.stdout).not.toContain(secret);
      expect(refusedText.stderr).not.toContain(secret);
    }
  });

  it('lists and idempotently installs Starter Routine Templates via live daemon AND offline fallback', async () => {
    // 1. Live daemon enforces 401 when unauthenticated
    const unauth = await invokeCli(['routines', 'templates', '--json'], { tokenMode: 'none' });
    expect(unauth.code).toBe(1);
    expect(unauth.stdout).toContain('401');

    // 2. Live daemon lists all 6 curated starter templates
    const listDaemon = await invokeCli(['routines', 'templates', '--json']);
    expect(listDaemon.code).toBe(0);
    const listData = JSON.parse(listDaemon.stdout) as {
      ok: boolean;
      source: string;
      count: number;
      templates: Array<{ id: string; installed?: boolean }>;
    };
    expect(listData.ok).toBe(true);
    expect(listData.source).toBe('daemon');
    expect(listData.count).toBe(6);
    expect(listData.templates.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        'morning-inbox-triage',
        'photo-color-balance',
        'budget-outlier-audit',
        'screenshot-to-markdown',
        'safe-tab-declutter',
        'local-lfm3-health',
      ]),
    );

    // 3. Pretty table output
    const prettyTemplates = await invokeCli(['routines', 'templates']);
    expect(prettyTemplates.code).toBe(0);
    expect(prettyTemplates.stdout).toContain('Starter Routine Templates');
    expect(prettyTemplates.stdout).toContain('morning-inbox-triage');

    // 4. First install succeeds (alreadyInstalled: false), second install is idempotent (alreadyInstalled: true)
    const firstInstall = await invokeCli(['routines', 'install', 'morning-inbox-triage', '--json']);
    expect(firstInstall.code).toBe(0);
    const firstData = JSON.parse(firstInstall.stdout) as {
      ok: boolean;
      source: string;
      alreadyInstalled: boolean;
      routine: { id: string };
    };
    expect(firstData.ok).toBe(true);
    expect(firstData.source).toBe('daemon');
    expect(firstData.alreadyInstalled).toBe(false);
    expect(firstData.routine.id).toBe('morning-inbox-triage');

    const secondInstall = await invokeCli(['routines', 'install', 'morning-inbox-triage', '--json']);
    expect(secondInstall.code).toBe(0);
    const secondData = JSON.parse(secondInstall.stdout) as {
      ok: boolean;
      alreadyInstalled: boolean;
    };
    expect(secondData.ok).toBe(true);
    expect(secondData.alreadyInstalled).toBe(true);

    // 5. Unknown template returns exit code 1 (404)
    const unknownInstall = await invokeCli(['routines', 'install', 'does-not-exist', '--json']);
    expect(unknownInstall.code).toBe(1);

    // 6. Offline fallback to STARTER_ROUTINE_TEMPLATES from @libredive/core when daemon is unreachable
    const offlineCfg = join(tempDir, 'offline-templates-config.json');
    const offlineList = await invokeCli(
      ['routines', 'templates', '--config-file', offlineCfg, '--json'],
      { url: 'http://127.0.0.1:1', tokenMode: 'none' },
    );
    expect(offlineList.code).toBe(0);
    const offlineListData = JSON.parse(offlineList.stdout) as {
      source: string;
      count: number;
    };
    expect(offlineListData.source).toBe('offline');
    expect(offlineListData.count).toBe(6);

    const offlineInstall1 = await invokeCli(
      ['routines', 'install', 'photo-color-balance', '--config-file', offlineCfg, '--json'],
      { url: 'http://127.0.0.1:1', tokenMode: 'none' },
    );
    expect(offlineInstall1.code).toBe(0);
    const off1 = JSON.parse(offlineInstall1.stdout) as {
      ok: boolean;
      source: string;
      alreadyInstalled: boolean;
    };
    expect(off1.ok).toBe(true);
    expect(off1.source).toBe('offline');
    expect(off1.alreadyInstalled).toBe(false);

    const offlineInstall2 = await invokeCli(
      ['routines', 'install', 'photo-color-balance', '--config-file', offlineCfg, '--json'],
      { url: 'http://127.0.0.1:1', tokenMode: 'none' },
    );
    expect(offlineInstall2.code).toBe(0);
    expect(
      (JSON.parse(offlineInstall2.stdout) as { alreadyInstalled: boolean }).alreadyInstalled,
    ).toBe(true);
  });

  it('runs compiled `dist/bin.js` for `routines templates --json` and `config export --json`', async () => {
    const distBin = resolve(__dirname, '../../dist/bin.js');
    if (!existsSync(distBin)) {
      return;
    }

    const tplRes = await execFileAsync(
      process.execPath,
      [distBin, 'routines', 'templates', '--json', '--url', httpUrl, '--token-file', tokenFilePath],
      { env: { ...process.env, NO_COLOR: '1' } },
    );
    expect(tplRes.stdout).not.toContain(authToken);
    const tplJson = JSON.parse(tplRes.stdout) as { ok: boolean; count: number; source: string };
    expect(tplJson.ok).toBe(true);
    expect(tplJson.source).toBe('daemon');
    expect(tplJson.count).toBe(6);

    const cfgRes = await execFileAsync(
      process.execPath,
      [distBin, 'config', 'export', '--json', '--url', httpUrl, '--token-file', tokenFilePath],
      { env: { ...process.env, NO_COLOR: '1' } },
    );
    expect(cfgRes.stdout).not.toContain(authToken);
    const cfgJson = JSON.parse(cfgRes.stdout) as PortableConfigBundle;
    expect(cfgJson.kind).toBe('libredive-config');
    expect(cfgJson.secretFree).toBe(true);
  });
});
