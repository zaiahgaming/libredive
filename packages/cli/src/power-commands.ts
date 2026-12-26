import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, release } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectCloudProviderEnv, type RoutingChainEntry } from '@libredive/providers';
import {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  LOCAL_PROVIDER_PORTS,
  RouterPresetIdSchema,
  type ControlMode,
  type RouterPresetId,
} from '@libredive/shared';
import {
  DaemonApiError,
  type DaemonAdvisorResponse,
  type DaemonClient,
  type DaemonDisplayInfo,
  type DaemonProviderRuntimeStats,
  type DaemonRankedProvider,
} from './client.js';
import {
  formatDuration,
  formatProviderBadge,
  formatUsd,
  redactSecrets,
  renderTable,
  type AnsiStyler,
} from './format.js';
import {
  collectEnvSecretsFromCloudScan,
  fetchAutoDiscoveryReport,
  formatDiscoveryReport,
  type CliDiscoverAllReport,
} from './discover-command.js';

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorLocalProbeResult {
  id: 'lfm3-omni' | 'lfm3-vl' | 'ollama' | 'lm-studio';
  label: string;
  url: string;
  reachable: boolean;
  latencyMs: number;
  modelsCount: number;
  note?: string;
  fixHint?: string;
}

export interface DoctorToolPrereq {
  tool: string;
  found: boolean;
  path?: string;
}

export interface DoctorOsDriverPrereqs {
  status: DoctorCheckStatus;
  platform: NodeJS.Platform;
  tools: DoctorToolPrereq[];
  hint: string;
  fixHint?: string;
}

export interface DoctorCloudEnvCheck {
  status: DoctorCheckStatus;
  configuredCount: number;
  totalCount: number;
  freeTierConfiguredCount: number;
  configuredProviders: Array<{
    providerId: string;
    envVar: string | null;
    isFreeTier: boolean;
    recommendedRole: string;
  }>;
  note: string;
}

export interface DoctorElectronDesktopCheck {
  status: DoctorCheckStatus;
  packagedBinaryFound: boolean;
  packagedBinaryPath?: string;
  distBuilt: boolean;
  distMainPath?: string;
  electronBinFound: boolean;
  note: string;
  fixHint?: string;
}

export interface DoctorReport {
  ok: boolean;
  checkedAtMs: number;
  summary: {
    pass: number;
    warn: number;
    fail: number;
  };
  checks: {
    node: {
      status: DoctorCheckStatus;
      version: string;
      required: string;
      os: NodeJS.Platform;
      arch: string;
      osRelease: string;
    };
    daemon: {
      status: DoctorCheckStatus;
      url: string;
      reachable: boolean;
      authenticated: boolean;
      statusEndpointOk: boolean;
      authRequired?: boolean;
      version?: string;
      platform?: string;
      mode?: ControlMode;
      phase?: string;
      activeProvider?: string;
      providerCount?: number;
      uptimeMs?: number;
      note?: string;
      fixHint?: string;
    };
    tokenFile: {
      status: DoctorCheckStatus;
      path: string;
      exists: boolean;
      mode?: string;
      secure: boolean;
      groupOrWorldReadable?: boolean;
      note?: string;
      fixHint?: string;
    };
    localModels: DoctorLocalProbeResult[];
    cloudEnv: DoctorCloudEnvCheck;
    osDriverPrereqs: DoctorOsDriverPrereqs;
    chromeExtension: {
      status: DoctorCheckStatus;
      built: boolean;
      manifestVersion?: number;
      extensionVersion?: string;
      path: string;
      note?: string;
      fixHint?: string;
    };
    electronDesktop: DoctorElectronDesktopCheck;
    displayDriver: {
      status: DoctorCheckStatus;
      osPlatform: string;
      driverPlatform?: string;
      displayCount: number;
      displays: DaemonDisplayInfo[];
      note?: string;
      fixHint?: string;
    };
  };
  actionableHints: string[];
}

export interface StarterConfig {
  version: 1;
  preset: RouterPresetId;
  mode: ControlMode;
  daemon: {
    host: string;
    port: number;
    tokenFile: string;
  };
  voice: {
    wakePhrase: string;
    echoGate: boolean;
    noiseFloorCalibration: boolean;
  };
  safety: {
    preset: 'strict' | 'balanced' | 'power-user';
    yubikeySafeLoginMode: boolean;
    hardTakeoverLock: boolean;
  };
  autoSetup?: {
    source: 'daemon' | 'local';
    recommendedPresetTitle: string;
    estimatedMonthlyCostUsd: number;
    isDualLocalCascade: boolean;
    reason: string;
    routingChain: RoutingChainEntry[];
  };
  createdAt: string;
}

export interface PowerCommandContext {
  client: DaemonClient;
  json: boolean;
  isTTY: boolean;
  env: NodeJS.ProcessEnv;
  cwd: string;
  styler: AnsiStyler;
  writeOut: (text: string) => void;
  writeErr: (text: string) => void;
  promptLine: (question: string) => Promise<string>;
}

const LOCAL_DOCTOR_PROBES: ReadonlyArray<{
  id: DoctorLocalProbeResult['id'];
  label: string;
  url: string;
  fixHint: string;
}> = [
  {
    id: 'lfm3-omni',
    label: `LFM3-Omni-2B (:${LOCAL_PROVIDER_PORTS.llamaCppPrimary})`,
    url: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.llamaCppPrimary}/v1/models`,
    fixHint: 'Boot local LFM3-Omni-2B + LFM3-VL-2B: `./scripts/setup-lfm3.sh --with-vl`',
  },
  {
    id: 'lfm3-vl',
    label: 'LFM3-VL-2B (:9932)',
    url: 'http://127.0.0.1:9932/v1/models',
    fixHint: 'Boot local LFM3-VL-2B precision grounder: `./scripts/setup-lfm3.sh --with-vl`',
  },
  {
    id: 'ollama',
    label: `Ollama (:${LOCAL_PROVIDER_PORTS.ollama})`,
    url: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.ollama}/api/tags`,
    fixHint: 'Start Ollama locally: `ollama serve && ollama pull qwen3-vl:8b`',
  },
  {
    id: 'lm-studio',
    label: `LM Studio (:${LOCAL_PROVIDER_PORTS.lmStudio})`,
    url: `http://127.0.0.1:${LOCAL_PROVIDER_PORTS.lmStudio}/v1/models`,
    fixHint: 'Open LM Studio -> Developer tab -> Start Server on port 1234',
  },
];

async function probeLocalEndpoint(target: {
  id: DoctorLocalProbeResult['id'];
  label: string;
  url: string;
  fixHint: string;
}): Promise<DoctorLocalProbeResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 250);
  if (typeof timer.unref === 'function') timer.unref();

  try {
    const res = await fetch(target.url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Date.now() - started);
    if (!res.ok) {
      return {
        id: target.id,
        label: target.label,
        url: target.url,
        reachable: false,
        latencyMs,
        modelsCount: 0,
        note: `HTTP ${res.status}`,
        fixHint: target.fixHint,
      };
    }

    let modelsCount = 0;
    try {
      const parsed = (await res.json()) as { data?: unknown[]; models?: unknown[] };
      if (Array.isArray(parsed.data)) modelsCount = parsed.data.length;
      else if (Array.isArray(parsed.models)) modelsCount = parsed.models.length;
    } catch {
      // Non-JSON health response still counts as reachable
    }

    return {
      id: target.id,
      label: target.label,
      url: target.url,
      reachable: true,
      latencyMs,
      modelsCount,
    };
  } catch {
    return {
      id: target.id,
      label: target.label,
      url: target.url,
      reachable: false,
      latencyMs: Math.max(0, Date.now() - started),
      modelsCount: 0,
      note: 'not running',
      fixHint: target.fixHint,
    };
  } finally {
    clearTimeout(timer);
  }
}

function getRepoRootCandidates(cwd: string): string[] {
  const candidates: string[] = [];
  let cur = resolve(cwd);
  for (let depth = 0; depth < 5; depth++) {
    candidates.push(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  try {
    const modDir = dirname(fileURLToPath(import.meta.url));
    candidates.push(resolve(modDir, '../../..'));
    candidates.push(resolve(modDir, '../..'));
  } catch {
    // Ignore
  }
  return [...new Set(candidates)];
}

function findChromeExtensionManifest(cwd: string): string {
  const rel = join('apps', 'chrome-extension', 'dist', 'manifest.json');
  for (const root of getRepoRootCandidates(cwd)) {
    const candidate = join(root, rel);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return join(resolve(cwd), rel);
}

/**
 * Pure-Node executable lookup on `env.PATH` (zero child process spawning).
 */
export function findBinaryOnPath(
  binaryName: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const rawPath = env.PATH ?? env.Path ?? '';
  if (!rawPath) return null;
  const dirs = rawPath.split(delimiter).filter(Boolean);
  const exts =
    platform === 'win32'
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${binaryName}${ext}`);
      if (!existsSync(candidate)) continue;
      try {
        const st = statSync(candidate);
        if (!st.isFile()) continue;
        if (platform !== 'win32') {
          accessSync(candidate, fsConstants.X_OK);
        }
        return candidate;
      } catch {
        // Not executable or inaccessible
      }
    }
  }
  return null;
}

export function checkOsDriverPrerequisites(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): DoctorOsDriverPrereqs {
  if (platform === 'linux') {
    const requiredTools = ['xdotool', 'ffmpeg', 'python3'] as const;
    const tools: DoctorToolPrereq[] = requiredTools.map((tool) => {
      const foundPath = findBinaryOnPath(tool, env, platform);
      return foundPath ? { tool, found: true, path: foundPath } : { tool, found: false };
    });
    const missing = tools.filter((t) => !t.found).map((t) => t.tool);
    if (missing.length === 0) {
      return {
        status: 'pass',
        platform,
        tools,
        hint: 'Linux X11/AT-SPI desktop tools ready (xdotool, ffmpeg, python3 detected)',
      };
    }
    return {
      status: 'warn',
      platform,
      tools,
      hint: `Missing Linux desktop driver tool(s): ${missing.join(', ')}`,
      fixHint: `Install missing Linux desktop driver packages: \`sudo apt-get install -y ${missing.join(' ')}\``,
    };
  }

  if (platform === 'darwin') {
    return {
      status: 'pass',
      platform,
      tools: [],
      hint: 'macOS CGEvent/Accessibility driver supported (ensure TCC Accessibility & Screen Recording permissions are granted)',
      fixHint:
        'Grant macOS TCC permissions in System Settings -> Privacy & Security -> Accessibility & Screen Recording.',
    };
  }

  if (platform === 'win32') {
    const ps = findBinaryOnPath('powershell', env, platform) ?? findBinaryOnPath('pwsh', env, platform);
    return {
      status: ps ? 'pass' : 'warn',
      platform,
      tools: [{ tool: 'powershell', found: Boolean(ps), ...(ps ? { path: ps } : {}) }],
      hint: ps
        ? 'Windows UI Automation (UIA) / SendInput driver ready (run in an interactive desktop session, not Session 0)'
        : 'PowerShell not detected on PATH for Windows UIA helper',
      fixHint:
        'Ensure LibreDive runs in an interactive Windows desktop session with UI Automation (UIA) access.',
    };
  }

  return {
    status: 'warn',
    platform,
    tools: [],
    hint: `Platform "${platform}" uses simulated desktop driver fallback`,
  };
}

export function checkElectronDesktopStatus(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): DoctorElectronDesktopCheck {
  const roots = getRepoRootCandidates(cwd);
  const packagedRelCandidates =
    platform === 'darwin'
      ? [
          join('apps', 'desktop', 'release', 'mac-arm64', 'LibreDive.app'),
          join('apps', 'desktop', 'release', 'mac', 'LibreDive.app'),
        ]
      : platform === 'win32'
        ? [join('apps', 'desktop', 'release', 'win-unpacked', 'LibreDive.exe')]
        : [
            join('apps', 'desktop', 'release', 'linux-unpacked', 'libredive'),
            join('apps', 'desktop', 'release', 'libredive-linux-x64.tar.gz'),
          ];

  let packagedBinaryPath: string | undefined;
  let distMainPath: string | undefined;
  let electronBinFound = false;

  for (const root of roots) {
    if (!packagedBinaryPath) {
      for (const rel of packagedRelCandidates) {
        const candidate = join(root, rel);
        if (existsSync(candidate)) {
          packagedBinaryPath = candidate;
          break;
        }
      }
    }
    if (!distMainPath) {
      const distCandidate = join(root, 'apps', 'desktop', 'dist', 'main.js');
      if (existsSync(distCandidate)) {
        distMainPath = distCandidate;
      }
    }
    if (!electronBinFound) {
      const binName = platform === 'win32' ? 'electron.cmd' : 'electron';
      if (
        existsSync(join(root, 'node_modules', '.bin', binName)) ||
        existsSync(join(root, 'apps', 'desktop', 'node_modules', '.bin', binName))
      ) {
        electronBinFound = true;
      }
    }
  }

  const packagedBinaryFound = Boolean(packagedBinaryPath);
  const distBuilt = Boolean(distMainPath);
  const ready = packagedBinaryFound || (distBuilt && electronBinFound);

  const note = packagedBinaryFound
    ? `Packaged binary ready (${packagedBinaryPath})`
    : distBuilt && electronBinFound
      ? `Desktop build + Electron runtime ready (${distMainPath})`
      : distBuilt
        ? 'Desktop dist built, but Electron binary not installed'
        : 'Desktop Electron bundle not built yet';

  return {
    status: ready ? 'pass' : 'warn',
    packagedBinaryFound,
    ...(packagedBinaryPath ? { packagedBinaryPath } : {}),
    distBuilt,
    ...(distMainPath ? { distMainPath } : {}),
    electronBinFound,
    note,
    ...(!ready
      ? { fixHint: 'Build Electron desktop app: `npm run build --workspace=@libredive/desktop`' }
      : {}),
  };
}

function formatStatusBadge(status: DoctorCheckStatus, styler: AnsiStyler): string {
  switch (status) {
    case 'pass':
      return styler.green('[PASS]');
    case 'warn':
      return styler.yellow('[WARN]');
    case 'fail':
      return styler.red('[FAIL]');
  }
}

export interface DoctorCommandOptions {
  platformOverride?: NodeJS.Platform;
}

// ============================================================================
// Command 9: doctor
// ============================================================================

export async function runDoctorCommand(
  ctx: PowerCommandContext,
  opts: DoctorCommandOptions = {},
): Promise<number> {
  const { client, json, env, cwd, styler } = ctx;
  const platform = opts.platformOverride ?? process.platform;

  // Scan cloud provider env vars strictly zero-leak (only boolean configured + env var name)
  const cloudScan = inspectCloudProviderEnv(env);
  const secrets = collectEnvSecretsFromCloudScan(env, cloudScan, [client.connection.token]);
  const writeOut = (text: string) => ctx.writeOut(redactSecrets(text, secrets));

  // 1. Node.js version (>= 20) & OS/arch check
  const nodeVersion = process.versions.node;
  const major = Number(nodeVersion.split('.')[0] ?? '0');
  const nodeCheck: DoctorReport['checks']['node'] = {
    status: Number.isFinite(major) && major >= 20 ? 'pass' : 'fail',
    version: nodeVersion,
    required: '>=20.0.0',
    os: platform,
    arch: process.arch,
    osRelease: release(),
  };

  // 2. Token file existence & strict 0600 permissions check
  const tokenPath = client.connection.tokenFilePath;
  let tokenCheck: DoctorReport['checks']['tokenFile'];
  if (!existsSync(tokenPath)) {
    tokenCheck = {
      status: 'warn',
      path: tokenPath,
      exists: false,
      secure: false,
      note: 'Token file not found (start daemon or pass --token / LIBREDIVE_AUTH_TOKEN)',
      fixHint: 'Start the daemon (`npm run dev:daemon`) to auto-create a strict 0600 `~/.libredive/daemon-token`.',
    };
  } else {
    try {
      const st = statSync(tokenPath);
      const perms = st.mode & 0o777;
      const modeStr = `0${perms.toString(8).padStart(3, '0')}`;
      const isWin = platform === 'win32';
      const groupOrWorldReadable = !isWin && (perms & 0o077) !== 0;
      const secure = isWin || perms === 0o600 || perms === 0o400;
      const content = readFileSync(tokenPath, 'utf8').trim();
      if (!content) {
        tokenCheck = {
          status: 'warn',
          path: tokenPath,
          exists: true,
          mode: modeStr,
          secure: false,
          groupOrWorldReadable,
          note: 'Token file is empty',
          fixHint: `Restart the daemon or write a 32-byte token and run \`chmod 600 ${tokenPath}\`.`,
        };
      } else {
        tokenCheck = {
          status: secure ? 'pass' : 'warn',
          path: tokenPath,
          exists: true,
          mode: modeStr,
          secure,
          groupOrWorldReadable,
          note: secure
            ? 'Strict 0600 permissions verified'
            : `Permissions ${modeStr} are group/world-accessible (expected 0600)`,
          ...(!secure ? { fixHint: `Lock down token permissions immediately: \`chmod 600 ${tokenPath}\`` } : {}),
        };
      }
    } catch (err) {
      tokenCheck = {
        status: 'fail',
        path: tokenPath,
        exists: true,
        secure: false,
        note: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // 3 & 4. Run daemon /health + /api/status AND local model probes concurrently
  const [daemonHealthOutcome, localModels] = await Promise.all([
    (async (): Promise<DoctorReport['checks']['daemon']> => {
      try {
        const health = await client.getHealth();
        const authenticated = Boolean(health.version !== undefined || health.platform !== undefined);
        let statusEndpointOk = false;
        let statusData: Awaited<ReturnType<DaemonClient['getStatus']>> | null = null;
        if (health.ok && authenticated) {
          try {
            statusData = await client.getStatus();
            statusEndpointOk = Boolean(statusData.ok);
          } catch {
            statusEndpointOk = false;
          }
        }
        return {
          status: health.ok && authenticated ? 'pass' : 'warn',
          url: client.connection.httpUrl,
          reachable: Boolean(health.ok),
          authenticated,
          statusEndpointOk,
          authRequired: health.authRequired,
          version: statusData?.version ?? health.version,
          platform: statusData?.platform ?? health.platform,
          mode: statusData?.mode ?? health.controlMode,
          phase: statusData?.phase ?? health.phase,
          activeProvider: statusData?.activeProvider,
          providerCount: statusData?.providerCount,
          uptimeMs: statusData?.uptimeMs ?? health.uptimeMs,
          note: authenticated
            ? statusEndpointOk
              ? undefined
              : '/health authenticated, but /api/status did not respond'
            : 'Daemon reachable, but token was not accepted (minimal /health response)',
          ...(!authenticated
            ? {
                fixHint: `Verify token matches running daemon (\`${tokenPath}\`) or set LIBREDIVE_AUTH_TOKEN.`,
              }
            : {}),
        };
      } catch (err) {
        return {
          status: 'warn',
          url: client.connection.httpUrl,
          reachable: false,
          authenticated: false,
          statusEndpointOk: false,
          note:
            err instanceof DaemonApiError
              ? err.message
              : `Daemon not running at ${client.connection.httpUrl}`,
          fixHint: 'Start the hardened daemon: `npm run dev:daemon` (or run `libredive init --auto`).',
        };
      }
    })(),
    Promise.all(LOCAL_DOCTOR_PROBES.map((target) => probeLocalEndpoint(target))),
  ]);

  // 5. Zero-leak configured cloud env vars count
  const configuredCloud = cloudScan.filter((c) => c.configured);
  const freeTierConfiguredCount = configuredCloud.filter((c) => c.isFreeTier).length;
  const cloudEnvCheck: DoctorCloudEnvCheck = {
    status: configuredCloud.length > 0 ? 'pass' : 'warn',
    configuredCount: configuredCloud.length,
    totalCount: cloudScan.length,
    freeTierConfiguredCount,
    configuredProviders: configuredCloud.map((c) => ({
      providerId: c.providerId,
      envVar: c.envVar,
      isFreeTier: c.isFreeTier,
      recommendedRole: c.recommendedRole,
    })),
    note:
      configuredCloud.length > 0
        ? `${configuredCloud.length}/${cloudScan.length} cloud API keys configured (${configuredCloud.map((c) => c.providerId).join(', ')}) — zero secrets printed`
        : `0/${cloudScan.length} cloud API keys set (100% local LFM3-Omni or offline Demo Mode still works free)`,
  };

  // 6. Cross-platform OS desktop-driver prerequisites (Linux xdotool/ffmpeg/python3, macOS TCC, Windows UIA)
  const osDriverPrereqs = checkOsDriverPrerequisites(env, platform);

  // 7. Chrome MV3 Companion Extension build + Electron desktop binary status
  const manifestPath = findChromeExtensionManifest(cwd);
  let chromeCheck: DoctorReport['checks']['chromeExtension'];
  if (!existsSync(manifestPath)) {
    chromeCheck = {
      status: 'warn',
      built: false,
      path: manifestPath,
      note: 'Not built yet',
      fixHint: 'Build the Chrome MV3 Companion Extension: `npm run build:extension`',
    };
  } else {
    try {
      const parsedManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        manifest_version?: number;
        version?: string;
      };
      const isMv3 = parsedManifest.manifest_version === 3;
      chromeCheck = {
        status: isMv3 ? 'pass' : 'fail',
        built: true,
        manifestVersion: parsedManifest.manifest_version,
        extensionVersion: parsedManifest.version,
        path: manifestPath,
        note: isMv3 ? `MV3 v${parsedManifest.version ?? '0.1.0'} ready` : 'Expected manifest_version 3',
        ...(!isMv3 ? { fixHint: 'Rebuild Chrome MV3 extension: `npm run build:extension`' } : {}),
      };
    } catch (err) {
      chromeCheck = {
        status: 'fail',
        built: false,
        path: manifestPath,
        note: `Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}`,
        fixHint: 'Rebuild Chrome MV3 extension: `npm run build:extension`',
      };
    }
  }

  const electronDesktop = checkElectronDesktopStatus(cwd, platform);

  // 8. OS Display & Driver readiness
  let displayCheck: DoctorReport['checks']['displayDriver'];
  if (daemonHealthOutcome.reachable && daemonHealthOutcome.authenticated) {
    try {
      const disp = await client.getDisplays();
      const count = disp.displays.length;
      displayCheck = {
        status: count > 0 ? 'pass' : 'warn',
        osPlatform: platform,
        driverPlatform: disp.platform,
        displayCount: count,
        displays: disp.displays,
        note:
          count > 0
            ? `${disp.platform} driver active (${count} display${count === 1 ? '' : 's'})`
            : 'No displays reported by daemon driver',
      };
    } catch (err) {
      displayCheck = {
        status: 'warn',
        osPlatform: platform,
        displayCount: 0,
        displays: [],
        note: err instanceof Error ? err.message : String(err),
      };
    }
  } else {
    const hasLinuxDisplay = Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
    const osReady = platform !== 'linux' || hasLinuxDisplay;
    displayCheck = {
      status: osReady ? 'pass' : 'warn',
      osPlatform: platform,
      displayCount: 0,
      displays: [],
      note:
        platform === 'linux'
          ? hasLinuxDisplay
            ? `Linux display session detected (${env.WAYLAND_DISPLAY ? `Wayland ${env.WAYLAND_DISPLAY}` : `X11 ${env.DISPLAY}`})`
            : 'No DISPLAY/WAYLAND_DISPLAY set (use simulated driver or Xvfb in headless Linux)'
          : `OS ${platform} ready (start daemon to query active display topology)`,
      ...(!osReady
        ? { fixHint: 'Run under a desktop session or start virtual display: `Xvfb :100 -screen 0 1440x900x24 &`' }
        : {}),
    };
  }

  const reachableLocalCount = localModels.filter((m) => m.reachable).length;
  const statuses: DoctorCheckStatus[] = [
    nodeCheck.status,
    daemonHealthOutcome.status,
    tokenCheck.status,
    reachableLocalCount > 0 ? 'pass' : 'warn',
    cloudEnvCheck.status,
    osDriverPrereqs.status,
    chromeCheck.status,
    electronDesktop.status,
    displayCheck.status,
  ];

  const summary = {
    pass: statuses.filter((s) => s === 'pass').length,
    warn: statuses.filter((s) => s === 'warn').length,
    fail: statuses.filter((s) => s === 'fail').length,
  };

  // Collect deduplicated actionable fix hints
  const actionableHints: string[] = [];
  const pushHint = (h?: string) => {
    if (h && !actionableHints.includes(h)) actionableHints.push(h);
  };
  pushHint(tokenCheck.fixHint);
  pushHint(daemonHealthOutcome.fixHint);
  const lfm3Offline = localModels.some(
    (m) => (m.id === 'lfm3-omni' || m.id === 'lfm3-vl') && !m.reachable,
  );
  if (lfm3Offline) {
    pushHint('Boot local LFM3-Omni-2B (:9931) + LFM3-VL-2B (:9932): `./scripts/setup-lfm3.sh --with-vl`');
  }
  pushHint(osDriverPrereqs.fixHint);
  pushHint(chromeCheck.fixHint);
  pushHint(electronDesktop.fixHint);
  pushHint(displayCheck.fixHint);

  const report: DoctorReport = {
    ok: summary.fail === 0,
    checkedAtMs: Date.now(),
    summary,
    checks: {
      node: nodeCheck,
      daemon: daemonHealthOutcome,
      tokenFile: tokenCheck,
      localModels,
      cloudEnv: cloudEnvCheck,
      osDriverPrereqs,
      chromeExtension: chromeCheck,
      electronDesktop,
      displayDriver: displayCheck,
    },
    actionableHints,
  };

  if (json) {
    writeOut(`${JSON.stringify(report, null, 2)}\n`);
    return report.ok ? 0 : 1;
  }

  const lines: string[] = [
    `${styler.bold(styler.cyan('LibreDive System Doctor'))}  ${
      report.ok ? styler.green('READY') : styler.red('ISSUES FOUND')
    }  ${styler.dim(`(pass=${summary.pass}, warn=${summary.warn}, fail=${summary.fail})`)}`,
    styler.dim('─'.repeat(74)),
    `${formatStatusBadge(nodeCheck.status, styler)} ${styler.bold('Node.js / OS:')}     v${nodeCheck.version} (${nodeCheck.os}/${nodeCheck.arch}) ${styler.dim(`required ${nodeCheck.required}`)}`,
    `${formatStatusBadge(daemonHealthOutcome.status, styler)} ${styler.bold('Daemon Health:')}    ${
      daemonHealthOutcome.reachable
        ? `${daemonHealthOutcome.url} v${daemonHealthOutcome.version ?? '?'} (${daemonHealthOutcome.platform ?? 'unknown'}, /api/status=${daemonHealthOutcome.statusEndpointOk ? 'OK' : 'n/a'}, uptime ${formatDuration(daemonHealthOutcome.uptimeMs ?? 0)})`
        : redactSecrets(daemonHealthOutcome.note ?? 'unreachable', secrets)
    }`,
    `${formatStatusBadge(tokenCheck.status, styler)} ${styler.bold('Token File:')}       ${tokenCheck.path} ${styler.dim(
      tokenCheck.exists ? `mode=${tokenCheck.mode ?? '?'} — ${tokenCheck.note ?? ''}` : tokenCheck.note ?? 'missing',
    )}`,
    `${formatStatusBadge(cloudEnvCheck.status, styler)} ${styler.bold('Cloud Env Keys:')}   ${cloudEnvCheck.note}`,
    `${formatStatusBadge(osDriverPrereqs.status, styler)} ${styler.bold('OS Driver Tools:')}  ${osDriverPrereqs.hint}`,
    `${formatStatusBadge(chromeCheck.status, styler)} ${styler.bold('Chrome MV3 Ext:')}   ${chromeCheck.note ?? chromeCheck.path}`,
    `${formatStatusBadge(electronDesktop.status, styler)} ${styler.bold('Electron Desktop:')} ${electronDesktop.note}`,
    `${formatStatusBadge(displayCheck.status, styler)} ${styler.bold('Display/Driver:')}   ${displayCheck.note ?? displayCheck.osPlatform}`,
    '',
    styler.bold('Local Inference Servers:'),
  ];

  const probeRows = localModels.map((m) => [
    styler.bold(m.label),
    m.reachable ? styler.green('ONLINE') : styler.dim('offline'),
    `${m.modelsCount}`,
    `${m.latencyMs}ms`,
    styler.dim(m.url),
  ]);
  lines.push(renderTable(['Server', 'State', 'Models', 'Latency', 'Endpoint'], probeRows, styler));

  if (actionableHints.length > 0) {
    lines.push('');
    lines.push(styler.bold('Actionable Fix Hints:'));
    for (const hint of actionableHints) {
      lines.push(`  ${styler.yellow('•')} ${hint}`);
    }
  }
  lines.push('');

  writeOut(`${lines.join('\n')}\n`);
  return report.ok ? 0 : 1;
}

// ============================================================================
// Command 10: advisor
// ============================================================================

function formatMoney(usd: number): string {
  if (!Number.isFinite(usd)) return '$0.00';
  return `$${usd.toFixed(2)}`;
}

function normalizeProviderStats(
  stats: DaemonAdvisorResponse['providerStats'],
): DaemonProviderRuntimeStats[] {
  if (Array.isArray(stats)) return stats;
  if (stats && typeof stats === 'object') return Object.values(stats);
  return [];
}

function extractRoleRankings(
  entry: DaemonAdvisorResponse['rankings']['voice'] | undefined,
): { best: DaemonRankedProvider | null; ranked: DaemonRankedProvider[] } {
  if (!entry) return { best: null, ranked: [] };
  if (Array.isArray(entry)) {
    return { best: entry[0] ?? null, ranked: entry };
  }
  const ranked = Array.isArray(entry.ranked) ? entry.ranked : [];
  return { best: entry.best ?? ranked[0] ?? null, ranked };
}

export async function runAdvisorCommand(ctx: PowerCommandContext): Promise<number> {
  const { client, json, styler, writeOut } = ctx;
  const data = await client.getAdvisor();

  if (json) {
    writeOut(`${JSON.stringify(data, null, 2)}\n`);
    return 0;
  }

  const roleEntries = [
    { roleLabel: 'Voice', ...extractRoleRankings(data.rankings?.voice) },
    { roleLabel: 'Planner', ...extractRoleRankings(data.rankings?.planner) },
    { roleLabel: 'Grounder', ...extractRoleRankings(data.rankings?.grounder) },
  ];

  const roleRows: string[][] = [];
  for (const { roleLabel, best, ranked } of roleEntries) {
    const top = best ?? ranked[0] ?? null;
    if (!top) {
      roleRows.push([styler.bold(roleLabel), styler.dim('(none)'), '—', '—', '—', '—', '—', '—']);
      continue;
    }
    const runner = ranked.find((r) => r.providerId !== top.providerId);
    const runnerUp = runner ? styler.dim(` (2nd: ${runner.providerId})`) : '';
    roleRows.push([
      styler.bold(roleLabel),
      `${styler.cyan(top.providerId)}${runnerUp}`,
      top.model,
      formatProviderBadge(top.providerKind, styler),
      `${Math.round(top.estimatedTtftMs)}ms`,
      `${Math.round(top.estimatedTokensPerSec)} tok/s`,
      `${Math.round(top.successRate * 100)}%`,
      top.isFree ? styler.green('$0.0000') : formatUsd(top.estimatedCostPer1kTurnsUsd),
    ]);
  }

  const { savings } = data;
  const lines: string[] = [
    `${styler.bold(styler.cyan('LibreDive Speed & Cost Advisor'))}${
      savings ? `  ${styler.dim(`(session spend: ${formatUsd(savings.libreDiveSessionCostUsd)})`)}` : ''
    }`,
    '',
    styler.bold('Fastest Healthy Providers by Role:'),
    renderTable(
      ['Role', 'Recommended', 'Model', 'Tier', 'TTFT', 'Speed', 'Success', '$/1k Turns'],
      roleRows,
      styler,
    ),
  ];

  if (savings) {
    const tierList = [savings.tiers.pro100, savings.tiers.pro200, savings.tiers.pro500];
    const savingsRows = tierList.map((t) => [
      styler.bold(t.label),
      formatMoney(t.skydiveMonthlyUsd),
      styler.green(formatMoney(savings.libreDiveProjectedMonthlyCostUsd)),
      styler.green(styler.bold(`${formatMoney(t.monthlySavingsUsd)}/mo`)),
      styler.green(`${formatMoney(t.annualSavingsUsd)}/yr`),
      styler.cyan(`${t.savingsPercent.toFixed(1)}%`),
      `${Math.round(t.creditsAvoided).toLocaleString('en-US')} cr`,
    ]);
    lines.push(
      '',
      styler.bold('Savings vs. OpenAI Skydive Pro (100 / 200 / 500):'),
      renderTable(
        ['Skydive Plan', 'Skydive/mo', 'LibreDive/mo', 'Monthly Saved', 'Annual Saved', 'Saved %', 'Credits Avoided'],
        savingsRows,
        styler,
      ),
      '',
      `${styler.green('★')} ${styler.bold(savings.headline)}`,
      `${styler.dim(`  Zero-Silent-Burn idle minutes saved: ${savings.zeroSilentBurnMinutesSaved.toFixed(1)} min (${savings.totalMinutesAnalyzed.toFixed(1)} min analyzed)`)}`,
    );
  }

  const statsList = normalizeProviderStats(data.providerStats).filter((s) => s.totalCalls > 0);
  if (statsList.length > 0) {
    lines.push('');
    lines.push(styler.bold('Recorded Session Provider Telemetry:'));
    const statRows = statsList.map((s) => [
      styler.bold(s.providerId),
      `${s.totalCalls}`,
      `${Math.round(s.successRate * 100)}%`,
      s.emaTtftMs !== null ? `${Math.round(s.emaTtftMs)}ms` : '—',
      s.emaTokensPerSec !== null ? `${Math.round(s.emaTokensPerSec)} tok/s` : '—',
      formatUsd(s.totalCostUsd),
    ]);
    lines.push(renderTable(['Provider', 'Calls', 'Success', 'EMA TTFT', 'EMA Speed', 'Spend'], statRows, styler));
  }

  lines.push('');
  writeOut(`${lines.join('\n')}\n`);
  return 0;
}

// ============================================================================
// Command 11: init
// ============================================================================

const INIT_PRESET_CHOICES: ReadonlyArray<{
  id: Exclude<RouterPresetId, 'custom'>;
  label: string;
  tier: string;
}> = [
  {
    id: 'free-local-lfm3-omni',
    label: '100% Free Local — LFM3-Omni-2B + LFM3-VL-2B (Zero API keys, private)',
    tier: '[Local]',
  },
  {
    id: 'free-local-modular',
    label: '100% Free Local Modular — Ollama/MLX + Moonshine STT + Kokoro TTS',
    tier: '[Local]',
  },
  {
    id: 'free-cloud-turbo',
    label: 'Free Cloud Turbo — Gemini Live + Groq (Free cloud tier)',
    tier: '[Free]',
  },
  {
    id: 'openrouter-free',
    label: 'OpenRouter Zero-Cost — Gemma 4 31B & Nemotron VL (:free models)',
    tier: '[Free]',
  },
  {
    id: 'byok-frontier-hybrid',
    label: 'Ultra Accuracy BYOK Hybrid — Claude Sonnet 5.6 + GPT-Live / Gemini Live',
    tier: '[BYOK]',
  },
];

const INIT_PRESET_ALIASES: Record<string, RouterPresetId> = {
  '1': 'free-local-lfm3-omni',
  '2': 'free-local-modular',
  '3': 'free-cloud-turbo',
  '4': 'openrouter-free',
  '5': 'byok-frontier-hybrid',
  'free-local-lfm3': 'free-local-lfm3-omni',
  'free-local-lfm3-omni': 'free-local-lfm3-omni',
  lfm3: 'free-local-lfm3-omni',
  local: 'free-local-lfm3-omni',
  'free-local-modular': 'free-local-modular',
  modular: 'free-local-modular',
  'free-cloud-turbo': 'free-cloud-turbo',
  turbo: 'free-cloud-turbo',
  'openrouter-free': 'openrouter-free',
  openrouter: 'openrouter-free',
  'byok-frontier-hybrid': 'byok-frontier-hybrid',
  byok: 'byok-frontier-hybrid',
  hybrid: 'byok-frontier-hybrid',
  custom: 'custom',
};

export interface InitCommandOptions {
  preset?: string;
  mode?: ControlMode;
  configFile?: string;
  nonInteractive: boolean;
  auto?: boolean;
  timeoutMs?: number;
}

export async function runInitCommand(
  ctx: PowerCommandContext,
  opts: InitCommandOptions,
): Promise<number> {
  const { json, isTTY, env, cwd, styler, promptLine } = ctx;
  let secrets: string[] = ctx.client.connection.token ? [ctx.client.connection.token] : [];
  const writeOut = (text: string) => ctx.writeOut(redactSecrets(text, secrets));
  const writeErr = (text: string) => ctx.writeErr(redactSecrets(text, secrets));

  let discovery: CliDiscoverAllReport | undefined;
  let chosenRaw = opts.preset?.trim();

  if (opts.auto) {
    discovery = await fetchAutoDiscoveryReport(ctx, {
      allowAuthFallback: true,
      timeoutMs: opts.timeoutMs,
    });
    secrets = collectEnvSecretsFromCloudScan(env, discovery.cloudEnv, [
      ctx.client.connection.token,
    ]);
    if (!chosenRaw) {
      chosenRaw = discovery.recommendedPreset.presetId;
    }
  }

  if (!chosenRaw && !opts.nonInteractive && isTTY) {
    if (!json) {
      writeOut(`${styler.bold(styler.cyan('LibreDive Quickstart Setup'))}\n\nSelect a default router preset:\n`);
      INIT_PRESET_CHOICES.forEach((choice, idx) => {
        writeOut(`  ${styler.bold(`${idx + 1}.`)} ${choice.id} ${styler.dim(choice.tier)} — ${choice.label}\n`);
      });
      writeOut('\n');
    }
    const answer = (
      await promptLine('Choose preset [1-5 or id] (default: 1 free-local-lfm3-omni): ')
    ).trim();
    chosenRaw = answer || 'free-local-lfm3-omni';
  }

  if (!chosenRaw) {
    chosenRaw = 'free-local-lfm3-omni';
  }

  const normalized = INIT_PRESET_ALIASES[chosenRaw.toLowerCase()] ?? chosenRaw;
  const parsedPreset = RouterPresetIdSchema.safeParse(normalized);
  if (!parsedPreset.success) {
    writeErr(
      `Invalid --preset "${chosenRaw}". Expected one of: free-local-lfm3-omni, free-local-modular, free-cloud-turbo, openrouter-free, byok-frontier-hybrid, custom\n`,
    );
    return 1;
  }

  const presetId = parsedPreset.data;
  const home = env.HOME || env.USERPROFILE || homedir();
  const defaultConfigPath = env.LIBREDIVE_CONFIG_FILE?.trim() || join(home, '.libredive', 'config.json');
  const configPath = opts.configFile?.trim() ? resolve(cwd, opts.configFile.trim()) : defaultConfigPath;

  const config: StarterConfig = {
    version: 1,
    preset: presetId,
    mode: opts.mode ?? 'auto',
    daemon: {
      host: env.LIBREDIVE_HOST?.trim() || DEFAULT_DAEMON_HOST,
      port:
        env.LIBREDIVE_PORT && Number.isFinite(Number(env.LIBREDIVE_PORT))
          ? Number(env.LIBREDIVE_PORT)
          : DEFAULT_DAEMON_PORT,
      tokenFile: join(home, '.libredive', 'daemon-token'),
    },
    voice: {
      wakePhrase: 'hey skydive',
      echoGate: true,
      noiseFloorCalibration: true,
    },
    safety: {
      preset: 'balanced',
      yubikeySafeLoginMode: true,
      hardTakeoverLock: true,
    },
    ...(discovery
      ? {
          autoSetup: {
            source: discovery.source,
            recommendedPresetTitle: discovery.recommendedPreset.title,
            estimatedMonthlyCostUsd: discovery.recommendedPreset.estimatedMonthlyCostUsd,
            isDualLocalCascade: discovery.recommendedPreset.isDualLocalCascade,
            reason: discovery.recommendedPreset.reason,
            routingChain: discovery.routingChain,
          },
        }
      : {}),
    createdAt: new Date().toISOString(),
  };

  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    chmodSync(configPath, 0o600);
  } catch {
    // Non-fatal on filesystems without POSIX chmod
  }

  const nextSteps: string[] = [];
  if (presetId === 'free-local-lfm3-omni') {
    nextSteps.push('1. Boot local LFM3-Omni-2B + LFM3-VL-2B:  ./scripts/setup-lfm3.sh --with-vl');
  } else if (presetId === 'free-local-modular') {
    nextSteps.push('1. Start Ollama locally:  ollama serve && ollama pull qwen3-vl:8b');
  } else if (presetId === 'free-cloud-turbo') {
    nextSteps.push('1. Export free cloud keys:  export GEMINI_API_KEY=... GROQ_API_KEY=...');
  } else if (presetId === 'openrouter-free') {
    nextSteps.push('1. Export OpenRouter key:  export OPENROUTER_API_KEY=...');
  } else if (presetId === 'byok-frontier-hybrid') {
    nextSteps.push('1. Export frontier keys:  export ANTHROPIC_API_KEY=... OPENAI_API_KEY=...');
  }
  nextSteps.push(
    `2. Start the hardened daemon:  npm run dev:daemon -- --preset=${presetId}`,
    '3. Verify setup health:        libredive doctor',
    '4. Check speed & savings:      libredive advisor',
    '5. Try read-only Guide Mode:   libredive guide "Show me how to export this chart"',
  );

  if (json) {
    writeOut(
      `${JSON.stringify(
        {
          ok: true,
          configPath,
          config,
          ...(discovery ? { discovery } : {}),
          nextSteps,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  const lines: string[] = [];
  if (discovery) {
    lines.push(formatDiscoveryReport(discovery, styler));
  }
  lines.push(
    `${styler.green('✓')} Initialized LibreDive starter config at ${styler.bold(configPath)}`,
    `  Preset: ${styler.cyan(config.preset)}  Mode: ${styler.bold(config.mode)}  Daemon: http://${config.daemon.host}:${config.daemon.port}`,
    '',
    styler.bold('Next Steps:'),
    ...nextSteps.map((s) => `  ${s}`),
    '',
  );
  writeOut(`${lines.join('\n')}\n`);
  return 0;
}
