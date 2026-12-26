import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWiredDaemon, type WiredDaemonHandle } from '@libredive/core/wired-daemon';
import { runCli, type CliIo } from '../commands.js';
import { redactSecrets } from '../format.js';

const execFileAsync = promisify(execFile);

interface CapturedRun {
  code: number;
  stdout: string;
  stderr: string;
}

describe('@libredive/cli live hardened daemon integration', () => {
  let tempDir: string;
  let tokenFilePath: string;
  let wired: WiredDaemonHandle;
  let httpUrl: string;
  let authToken: string;

  async function invokeCli(
    args: string[],
    opts?: {
      tokenMode?: 'file' | 'env' | 'flag' | 'none' | 'wrong';
      isTTY?: boolean;
      promptLine?: (question: string) => Promise<string>;
      extraEnv?: Record<string, string>;
    },
  ): Promise<CapturedRun> {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const tokenMode = opts?.tokenMode ?? 'file';

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: tempDir,
      NO_COLOR: '1',
      ...(opts?.extraEnv ?? {}),
    };
    delete env.LIBREDIVE_AUTH_TOKEN;
    delete env.LIBREDIVE_DAEMON_TOKEN;
    delete env.LIBREDIVE_TOKEN_FILE;
    delete env.LIBREDIVE_URL;
    delete env.LIBREDIVE_HOST;
    delete env.LIBREDIVE_PORT;

    const fullArgs = ['--url', httpUrl];
    if (tokenMode === 'file') {
      fullArgs.push('--token-file', tokenFilePath);
    } else if (tokenMode === 'env') {
      env.LIBREDIVE_AUTH_TOKEN = authToken;
      fullArgs.push('--token-file', join(tempDir, 'nonexistent-token'));
    } else if (tokenMode === 'flag') {
      fullArgs.push('--token', authToken);
      fullArgs.push('--token-file', join(tempDir, 'nonexistent-token'));
    } else if (tokenMode === 'wrong') {
      fullArgs.push('--token', 'wrong-secret-token-value-1234567890');
      fullArgs.push('--token-file', join(tempDir, 'nonexistent-token'));
    } else if (tokenMode === 'none') {
      fullArgs.push('--token-file', join(tempDir, 'nonexistent-token'));
    }

    fullArgs.push(...args);

    const io: CliIo = {
      stdout: (chunk) => stdoutChunks.push(chunk),
      stderr: (chunk) => stderrChunks.push(chunk),
      isTTY: opts?.isTTY ?? false,
      env,
      cwd: tempDir,
      promptLine: opts?.promptLine,
    };

    const code = await runCli(fullArgs, io);
    const stdout = stdoutChunks.join('');
    const stderr = stderrChunks.join('');

    // Hard security invariant: raw auth token MUST NEVER appear in stdout or stderr!
    expect(stdout).not.toContain(authToken);
    expect(stderr).not.toContain(authToken);

    return { code, stdout, stderr };
  }

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'libredive-cli-test-'));
    tokenFilePath = join(tempDir, '.libredive', 'daemon-token');
    authToken = 'cli-test-super-secret-bearer-token-9f8e7d6c5b4a3210';

    writeFileSync(join(tempDir, 'readme.txt'), 'hello from libredive cli test\n', 'utf8');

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
      confirmTimeoutMs: 5_000,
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

  it('enforces P0-CORE-1 bearer auth and never leaks raw tokens on errors', async () => {
    const unauth = await invokeCli(['status'], { tokenMode: 'none' });
    expect(unauth.code).toBe(1);
    expect(unauth.stderr).toContain('401');

    const wrong = await invokeCli(['status'], { tokenMode: 'wrong' });
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain('401');
    expect(wrong.stderr).not.toContain('wrong-secret-token-value-1234567890');

    // Secret redactor scrubs Bearer, ?token=, and raw tokens cleanly
    const scrubbed = redactSecrets(
      `Failed ws://127.0.0.1:43120/ws?token=${authToken} with Authorization: Bearer ${authToken}`,
      [authToken],
    );
    expect(scrubbed).not.toContain(authToken);
    expect(scrubbed).toContain('[REDACTED]');
  });

  it('fetches status dashboard and status --json across all 7 daemon endpoints via token file, env, and flag', async () => {
    const jsonRun = await invokeCli(['status', '--json'], { tokenMode: 'file' });
    expect(jsonRun.code).toBe(0);
    const payload = JSON.parse(jsonRun.stdout) as {
      health: { ok: boolean; authRequired: boolean };
      state: { controlMode: string };
      providers: { providers: unknown[]; activePresetId: string };
      browser: { wsPath: string; connectedClients: number };
      displays: { displays: unknown[] };
      profiles: { profiles: unknown[] };
      tools: { servers: unknown[]; tools: unknown[] };
    };

    expect(payload.health.ok).toBe(true);
    expect(payload.health.authRequired).toBe(true);
    expect(payload.state.controlMode).toBeTruthy();
    expect(payload.providers.providers.length).toBeGreaterThanOrEqual(29);
    expect(payload.browser.wsPath).toBe('/ws/browser');
    expect(payload.displays.displays.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(payload.profiles.profiles)).toBe(true);
    expect(payload.tools.tools.length).toBeGreaterThan(0);

    // Formatted dashboard via env token
    const prettyRun = await invokeCli(['status'], { tokenMode: 'env' });
    expect(prettyRun.code).toBe(0);
    expect(prettyRun.stdout).toContain('LibreDive Daemon Status');
    expect(prettyRun.stdout).toContain('ONLINE');
    expect(prettyRun.stdout).toContain('Providers:');
    expect(prettyRun.stdout).toContain('Displays:');
    expect(prettyRun.stdout).toContain('MCP/Tools:');

    // Also works with explicit --token flag without leaking
    const flagRun = await invokeCli(['status', '--json'], { tokenMode: 'flag' });
    expect(flagRun.code).toBe(0);
  });

  it('lists all 29 providers with Local/Free/BYOK badges, runs discovery, and switches preset live', async () => {
    const listText = await invokeCli(['providers', 'list']);
    expect(listText.code).toBe(0);
    expect(listText.stdout).toContain('[Local]');
    expect(listText.stdout).toContain('[Free]');
    expect(listText.stdout).toContain('[BYOK]');
    expect(listText.stdout).toContain('llama-cpp-local');
    expect(listText.stdout).toContain('anthropic');

    const listJson = await invokeCli(['providers', 'list', '--json']);
    expect(listJson.code).toBe(0);
    const parsedList = JSON.parse(listJson.stdout) as {
      totalProviders: number;
      providers: Array<{ id: string; tier: string }>;
    };
    expect(parsedList.totalProviders).toBeGreaterThanOrEqual(29);
    expect(parsedList.providers.some((p) => p.tier === 'LOCAL')).toBe(true);
    expect(parsedList.providers.some((p) => p.tier === 'FREE')).toBe(true);
    expect(parsedList.providers.some((p) => p.tier === 'BYOK')).toBe(true);

    const discoverRun = await invokeCli(['providers', 'discover', '--json']);
    expect(discoverRun.code).toBe(0);
    const disc = JSON.parse(discoverRun.stdout) as {
      ok: boolean;
      health: Array<{ providerId: string }>;
    };
    expect(disc.ok).toBe(true);
    expect(disc.health.some((h) => h.providerId === 'llama-cpp-local')).toBe(true);
    expect(disc.health.some((h) => h.providerId === 'llama-cpp-vl')).toBe(true);
    expect(disc.health.some((h) => h.providerId === 'ollama-local')).toBe(true);
    expect(disc.health.some((h) => h.providerId === 'lm-studio-local')).toBe(true);

    const switchRun = await invokeCli(['providers', 'preset', 'free-cloud-turbo', '--json']);
    expect(switchRun.code).toBe(0);
    const switched = JSON.parse(switchRun.stdout) as { ok: boolean; activePresetId: string };
    expect(switched.ok).toBe(true);
    expect(switched.activePresetId).toBe('free-cloud-turbo');

    // Switch back to default local preset
    const revertRun = await invokeCli(['providers', 'preset', 'free-local-lfm3-omni']);
    expect(revertRun.code).toBe(0);
    expect(revertRun.stdout).toContain('free-local-lfm3-omni');
  });

  it('lists, compiles (with SafetyGate preview + --save), and runs routines', async () => {
    const listRun = await invokeCli(['routines', 'list', '--json']);
    expect(listRun.code).toBe(0);
    const listed = JSON.parse(listRun.stdout) as { routines: Array<{ id: string }> };
    expect(listed.routines.some((r) => r.id === 'photo-warmth-zoom')).toBe(true);

    const compileRun = await invokeCli([
      'routines',
      'compile',
      'Click Search Box, then type {{query}}, then press enter',
      '--id',
      'cli-search-macro',
      '--name',
      'CLI Search Macro',
      '--save',
      '--json',
    ]);
    expect(compileRun.code).toBe(0);
    const compiled = JSON.parse(compileRun.stdout) as {
      ok: boolean;
      routine: { id: string; actions: unknown[] };
      extractedVariables: string[];
      safetyPreview: { overallVerdict: string; stepChecks: unknown[] };
    };
    expect(compiled.ok).toBe(true);
    expect(compiled.routine.id).toBe('cli-search-macro');
    expect(compiled.extractedVariables).toContain('query');
    expect(compiled.safetyPreview.stepChecks.length).toBeGreaterThanOrEqual(2);

    // Confirm saved routine appears in list
    const listAfter = await invokeCli(['routines', 'list']);
    expect(listAfter.code).toBe(0);
    expect(listAfter.stdout).toContain('cli-search-macro');

    // Dangerous routine compile surfaces SafetyGate preview warning/confirmation
    const dangerCompile = await invokeCli([
      'routines',
      'compile',
      'Type "rm -rf /" and press enter',
    ]);
    expect(dangerCompile.code).toBe(0);
    expect(dangerCompile.stdout).toContain('SafetyGate Preview:');
    expect(dangerCompile.stdout).toMatch(/REQUIRES CONFIRMATION|BLOCKED|CONFIRM|BLOCK/);

    // Execute routine in dry-run mode
    const execRun = await invokeCli([
      'routines',
      'run',
      'photo-warmth-zoom',
      '--mode',
      'dry-run',
      '--json',
    ]);
    expect(execRun.code).toBe(0);
    const ran = JSON.parse(execRun.stdout) as { ok: boolean; routineId: string };
    expect(ran.ok).toBe(true);
    expect(ran.routineId).toBe('photo-warmth-zoom');
  });

  it('lists MCP/local tools and invokes tools through SafetyGate', async () => {
    const listPretty = await invokeCli(['mcp', 'list']);
    expect(listPretty.code).toBe(0);
    expect(listPretty.stdout).toContain('MCP & Sandboxed Local Tool Servers');
    expect(listPretty.stdout).toContain('fs_list');

    const listRun = await invokeCli(['mcp', 'list', '--json']);
    expect(listRun.code).toBe(0);
    const data = JSON.parse(listRun.stdout) as {
      servers: Array<{ id: string; connected: boolean }>;
      tools: Array<{ name: string }>;
    };
    expect(data.servers.length).toBeGreaterThanOrEqual(1);
    expect(data.tools.some((t) => t.name === 'fs_list')).toBe(true);
    expect(data.tools.some((t) => t.name === 'fs_read')).toBe(true);

    // Safe read-only tool calls succeed
    const callOk = await invokeCli([
      'mcp',
      'call',
      'fs_list',
      '--args',
      '{"path":"."}',
      '--json',
    ]);
    expect(callOk.code).toBe(0);
    const okRes = JSON.parse(callOk.stdout) as { ok: boolean; output: unknown };
    expect(okRes.ok).toBe(true);
    expect(JSON.stringify(okRes.output)).toContain('readme.txt');

    const readOk = await invokeCli([
      'mcp',
      'call',
      'fs_read',
      '--args',
      '{"path":"readme.txt"}',
    ]);
    expect(readOk.code).toBe(0);
    expect(readOk.stdout).toContain('hello from libredive cli test');

    // Mutating shell command in Guide Mode is hard-blocked by SafetyGate
    const callBlocked = await invokeCli([
      'mcp',
      'call',
      'shell_exec',
      '--args',
      '{"command":"rm -rf /"}',
      '--mode',
      'guide',
      '--json',
    ]);
    expect(callBlocked.code).toBe(1);
    const blockedRes = JSON.parse(callBlocked.stdout) as {
      ok: boolean;
      blockedBySafety?: boolean;
    };
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.blockedBySafety).toBe(true);
  });

  it('streams guide mode callouts read-only and handles ask SafetyGate block, approve, and never-list', async () => {
    // 1. Guide mode shorthand (true read-only lock)
    const guideRun = await invokeCli([
      'guide',
      'Show me how to analyze this revenue chart',
      '--json',
    ]);
    expect(guideRun.code).toBe(0);
    const guideData = JSON.parse(guideRun.stdout) as {
      ok: boolean;
      mode: string;
      reply: string;
      callouts: unknown[];
      annotations: unknown[];
    };
    expect(guideData.ok).toBe(true);
    expect(guideData.mode).toBe('guide');
    expect(guideData.reply.length).toBeGreaterThan(0);
    expect(guideData.callouts.length + guideData.annotations.length).toBeGreaterThan(0);

    // 2. Ask triggering SafetyGate with --auto-deny
    const denyRun = await invokeCli([
      'ask',
      'Send this email to the team',
      '--mode',
      'act',
      '--auto-deny',
    ]);
    expect(denyRun.code).toBe(0);
    expect(denyRun.stdout).toContain('SAFETY GATE CONFIRMATION');
    expect(denyRun.stdout).toContain('Auto-denied');
    expect(denyRun.stdout).toContain('✗');

    // 3. Ask triggering SafetyGate with interactive Approve ('a')
    const approvePrompts: string[] = [];
    const approveRun = await invokeCli(
      ['ask', 'Send this email to the team', '--mode', 'act', '--json'],
      {
        isTTY: true,
        promptLine: async (q) => {
          approvePrompts.push(q);
          return 'a';
        },
      },
    );
    expect(approveRun.code).toBe(0);
    expect(approvePrompts.length).toBe(1);
    const approveData = JSON.parse(approveRun.stdout) as {
      ok: boolean;
      safetyRequests: Array<{ id: string }>;
      safetyDecisions: Array<{ decision: string }>;
      actions: Array<{ ok: boolean }>;
    };
    expect(approveData.safetyRequests.length).toBe(1);
    expect(approveData.safetyDecisions[0]?.decision).toBe('approve');
    expect(approveData.actions.some((a) => a.ok)).toBe(true);

    // 4. Ask triggering SafetyGate with interactive Never-list ('n')
    const neverRun = await invokeCli(
      ['ask', 'Delete permanently all draft items', '--mode', 'act'],
      {
        isTTY: true,
        promptLine: async () => 'n',
      },
    );
    expect(neverRun.code).toBe(0);
    expect(neverRun.stdout).toContain('Never-List');
    const stateAfterNever = wired.orchestrator.getState();
    expect(
      stateAfterNever.settings.neverListUiPatterns.some((p) => p.includes('Delete Permanently')),
    ).toBe(true);
  });

  it('exports redacted .libredive-session.json and resets memory cleanly', async () => {
    const outFile = join(tempDir, 'exported.libredive-session.json');
    const exportRun = await invokeCli(['session', 'export', outFile]);
    expect(exportRun.code).toBe(0);
    expect(existsSync(outFile)).toBe(true);

    const rawBundle = readFileSync(outFile, 'utf8');
    expect(rawBundle).not.toContain(authToken);
    const bundle = JSON.parse(rawBundle) as { sessionId: string; version: number };
    expect(bundle.sessionId).toBeTruthy();
    expect(bundle.version).toBe(1);

    // Stdout export when no output filename is given
    const stdoutExport = await invokeCli(['session', 'export']);
    expect(stdoutExport.code).toBe(0);
    const stdoutBundle = JSON.parse(stdoutExport.stdout) as { sessionId: string };
    expect(stdoutBundle.sessionId).toBeTruthy();

    // Memory reset
    const resetRun = await invokeCli(['memory', 'reset', '--json']);
    expect(resetRun.code).toBe(0);
    const resetData = JSON.parse(resetRun.stdout) as { ok: boolean; resetCount: number };
    expect(resetData.ok).toBe(true);
    expect(resetData.resetCount).toBeGreaterThanOrEqual(1);
  });

  it('runs doctor and doctor --json checking Node, daemon, 0600 token, local servers, Chrome MV3, and displays', async () => {
    const jsonRun = await invokeCli(['doctor', '--json']);
    expect(jsonRun.code).toBe(0);
    const report = JSON.parse(jsonRun.stdout) as {
      ok: boolean;
      summary: { pass: number; warn: number; fail: number };
      checks: {
        node: { status: string; version: string };
        daemon: { status: string; reachable: boolean; authenticated: boolean };
        tokenFile: { status: string; exists: boolean; mode?: string; secure: boolean };
        localModels: Array<{ id: string; url: string; reachable: boolean }>;
        chromeExtension: { status: string; built: boolean; manifestVersion?: number };
        displayDriver: { status: string; displayCount: number };
      };
    };

    expect(report.ok).toBe(true);
    expect(report.summary.fail).toBe(0);
    expect(report.checks.node.status).toBe('pass');
    expect(report.checks.daemon.status).toBe('pass');
    expect(report.checks.daemon.reachable).toBe(true);
    expect(report.checks.daemon.authenticated).toBe(true);
    expect(report.checks.tokenFile.status).toBe('pass');
    expect(report.checks.tokenFile.exists).toBe(true);
    expect(report.checks.tokenFile.secure).toBe(true);
    if (process.platform !== 'win32') {
      expect(report.checks.tokenFile.mode).toBe('0600');
    }

    const probeIds = report.checks.localModels.map((m) => m.id);
    expect(probeIds).toEqual(['lfm3-omni', 'lfm3-vl', 'ollama', 'lm-studio']);
    expect(report.checks.chromeExtension.built).toBe(true);
    expect(report.checks.chromeExtension.manifestVersion).toBe(3);
    expect(report.checks.displayDriver.status).toBe('pass');
    expect(report.checks.displayDriver.displayCount).toBeGreaterThanOrEqual(1);

    const prettyRun = await invokeCli(['doctor']);
    expect(prettyRun.code).toBe(0);
    expect(prettyRun.stdout).toContain('LibreDive System Doctor');
    expect(prettyRun.stdout).toContain('LFM3-Omni-2B (:9931)');
    expect(prettyRun.stdout).toContain('LFM3-VL-2B (:9932)');
    expect(prettyRun.stdout).toContain('Ollama (:11434)');
    expect(prettyRun.stdout).toContain('LM Studio (:1234)');
    expect(prettyRun.stdout).toContain('Chrome MV3 Ext:');
  });

  it('fetches authenticated GET /api/advisor and renders role rankings + Skydive Pro 100/200/500 savings', async () => {
    const unauthRun = await invokeCli(['advisor', '--json'], { tokenMode: 'none' });
    expect(unauthRun.code).toBe(1);

    const jsonRun = await invokeCli(['advisor', '--json']);
    expect(jsonRun.code).toBe(0);
    const data = JSON.parse(jsonRun.stdout) as {
      ok?: boolean;
      rankings: {
        voice: { best: { providerId: string } | null; ranked: unknown[] };
        planner: { best: { providerId: string } | null; ranked: unknown[] };
        grounder: { best: { providerId: string } | null; ranked: unknown[] };
      };
      savings: {
        tiers: {
          pro100: { skydiveMonthlyUsd: number; monthlySavingsUsd: number; annualSavingsUsd: number };
          pro200: { skydiveMonthlyUsd: number; monthlySavingsUsd: number; annualSavingsUsd: number };
          pro500: { skydiveMonthlyUsd: number; monthlySavingsUsd: number; annualSavingsUsd: number };
        };
        headline: string;
      };
      providerStats: unknown[];
    };

    expect(data.rankings.voice.best?.providerId).toBeTruthy();
    expect(data.rankings.planner.best?.providerId).toBeTruthy();
    expect(data.rankings.grounder.best?.providerId).toBeTruthy();
    expect(data.savings.tiers.pro100.skydiveMonthlyUsd).toBe(100);
    expect(data.savings.tiers.pro200.skydiveMonthlyUsd).toBe(200);
    expect(data.savings.tiers.pro500.skydiveMonthlyUsd).toBe(500);
    expect(data.savings.tiers.pro500.monthlySavingsUsd).toBeGreaterThan(0);
    expect(data.savings.tiers.pro500.annualSavingsUsd).toBeGreaterThan(0);

    const prettyRun = await invokeCli(['advisor']);
    expect(prettyRun.code).toBe(0);
    expect(prettyRun.stdout).toContain('LibreDive Speed & Cost Advisor');
    expect(prettyRun.stdout).toContain('Voice');
    expect(prettyRun.stdout).toContain('Planner');
    expect(prettyRun.stdout).toContain('Grounder');
    expect(prettyRun.stdout).toContain('Savings vs. OpenAI Skydive Pro');
    expect(prettyRun.stdout).toContain('$100.00');
    expect(prettyRun.stdout).toContain('$200.00');
    expect(prettyRun.stdout).toContain('$500.00');
  });

  it('initializes starter config via init --non-interactive --config-file and interactive mode', async () => {
    const configPath = join(tempDir, 'starter-config', 'config.json');
    const nonInteractiveRun = await invokeCli([
      'init',
      '--non-interactive',
      '--preset',
      'free-cloud-turbo',
      '--mode',
      'guide',
      '--config-file',
      configPath,
    ]);
    expect(nonInteractiveRun.code).toBe(0);
    expect(existsSync(configPath)).toBe(true);
    expect(nonInteractiveRun.stdout).toContain('Initialized LibreDive starter config');
    expect(nonInteractiveRun.stdout).toContain('free-cloud-turbo');
    expect(nonInteractiveRun.stdout).toContain('Next Steps:');
    expect(nonInteractiveRun.stdout).toContain('libredive doctor');

    const written = JSON.parse(readFileSync(configPath, 'utf8')) as {
      version: number;
      preset: string;
      mode: string;
      daemon: { host: string; port: number };
      voice: { wakePhrase: string; echoGate: boolean };
    };
    expect(written.version).toBe(1);
    expect(written.preset).toBe('free-cloud-turbo');
    expect(written.mode).toBe('guide');
    expect(written.voice.echoGate).toBe(true);

    // JSON output + interactive selection test
    const interactivePath = join(tempDir, 'interactive-config.json');
    const interactiveRun = await invokeCli(
      ['init', '--config-file', interactivePath, '--json'],
      {
        isTTY: true,
        promptLine: async () => '4',
      },
    );
    expect(interactiveRun.code).toBe(0);
    const parsedInit = JSON.parse(interactiveRun.stdout) as {
      ok: boolean;
      configPath: string;
      config: { preset: string };
      nextSteps: string[];
    };
    expect(parsedInit.ok).toBe(true);
    expect(parsedInit.configPath).toBe(interactivePath);
    expect(parsedInit.config.preset).toBe('openrouter-free');
    expect(parsedInit.nextSteps.length).toBeGreaterThanOrEqual(4);
  });

  it('runs the compiled esbuild dist/bin.js binary against the live daemon without leaking tokens', async () => {
    const distBin = resolve(__dirname, '../../dist/bin.js');
    if (!existsSync(distBin)) {
      return;
    }

    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [distBin, 'status', '--json', '--url', httpUrl, '--token-file', tokenFilePath],
      {
        env: {
          ...process.env,
          NO_COLOR: '1',
        },
      },
    );

    expect(stdout).not.toContain(authToken);
    expect(stderr).not.toContain(authToken);
    const data = JSON.parse(stdout) as { health: { ok: boolean } };
    expect(data.health.ok).toBe(true);
  });
});
