#!/usr/bin/env node
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  ControlModeSchema,
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  type ControlMode,
} from '@libredive/shared';
import {
  createWiredDaemon,
  type DriverChoice,
  type WiredDaemonHandle,
} from './wired-daemon.js';

export interface CoreCliArgs {
  host: string;
  port: number;
  authToken?: string;
  tokenFilePath?: string;
  driver: DriverChoice;
  preset: string;
  mode?: ControlMode;
  memoryFilePath?: string;
  workspaceRoot?: string;
  enableDemoMcp: boolean;
  enableDemoFallback: boolean;
  autoStartVision: boolean;
  runInitialDiscovery: boolean;
  help: boolean;
}

const VALID_DRIVERS = new Set<DriverChoice>([
  'auto',
  'linux',
  'macos',
  'darwin',
  'windows',
  'win32',
  'simulated',
  'sandbox',
]);

function readFlagValue(argv: string[], index: number): { value?: string; consumedNext: boolean } {
  const arg = argv[index] ?? '';
  const eqIdx = arg.indexOf('=');
  if (eqIdx !== -1) {
    return { value: arg.slice(eqIdx + 1), consumedNext: false };
  }
  const next = argv[index + 1];
  if (next && !next.startsWith('--')) {
    return { value: next, consumedNext: true };
  }
  return { value: undefined, consumedNext: false };
}

export function parseCoreCliArgs(argv: string[]): CoreCliArgs {
  const host = process.env.LIBREDIVE_HOST ?? DEFAULT_DAEMON_HOST;
  const envPort = process.env.LIBREDIVE_PORT
    ? Number(process.env.LIBREDIVE_PORT)
    : DEFAULT_DAEMON_PORT;
  const envDriver = (process.env.LIBREDIVE_DRIVER?.toLowerCase() ?? 'auto') as DriverChoice;
  const envPreset = process.env.LIBREDIVE_PRESET ?? 'free-local-lfm3-omni';

  const result: CoreCliArgs = {
    host,
    port: Number.isFinite(envPort) && envPort >= 0 ? envPort : DEFAULT_DAEMON_PORT,
    authToken: process.env.LIBREDIVE_AUTH_TOKEN ?? process.env.LIBREDIVE_DAEMON_TOKEN,
    tokenFilePath:
      process.env.LIBREDIVE_TOKEN_FILE ?? join(homedir(), '.libredive', 'daemon-token'),
    driver: VALID_DRIVERS.has(envDriver) ? envDriver : 'auto',
    preset: envPreset,
    workspaceRoot: process.env.LIBREDIVE_WORKSPACE_ROOT,
    enableDemoMcp: process.env.LIBREDIVE_DEMO_MCP === '1',
    enableDemoFallback: process.env.LIBREDIVE_DEMO_FALLBACK === '1',
    // Capture vision on-demand during prompts/voice instead of burning CPU with 1fps ffmpeg while idle.
    autoStartVision: process.env.LIBREDIVE_AUTO_VISION === '1',
    runInitialDiscovery: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const flag = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;

    if (flag === '--help' || flag === '-h') {
      result.help = true;
      continue;
    }
    if (flag === '--demo-mcp') {
      result.enableDemoMcp = true;
      continue;
    }
    if (flag === '--demo-fallback') {
      result.enableDemoFallback = true;
      continue;
    }
    if (flag === '--no-demo-fallback') {
      result.enableDemoFallback = false;
      continue;
    }
    if (flag === '--no-vision') {
      result.autoStartVision = false;
      continue;
    }
    if (flag === '--discover') {
      result.runInitialDiscovery = true;
      continue;
    }

    const { value, consumedNext } = readFlagValue(argv, i);
    if (consumedNext) i++;
    if (!value) continue;

    switch (flag) {
      case '--host':
        result.host = value;
        break;
      case '--port': {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 0) {
          result.port = parsed;
        }
        break;
      }
      case '--auth-token':
        result.authToken = value;
        break;
      case '--token-file':
        result.tokenFilePath = value;
        break;
      case '--driver': {
        const lower = value.toLowerCase() as DriverChoice;
        if (VALID_DRIVERS.has(lower)) {
          result.driver = lower;
        }
        break;
      }
      case '--preset':
        result.preset = value;
        break;
      case '--mode': {
        const parsedMode = ControlModeSchema.safeParse(value);
        if (parsedMode.success) {
          result.mode = parsedMode.data;
        }
        break;
      }
      case '--memory-file':
        result.memoryFilePath = value;
        break;
      case '--workspace-root':
        result.workspaceRoot = value;
        break;
    }
  }

  return result;
}

function printHelp(): void {
  console.log(`LibreDive Wired Core Daemon

Usage:
  node packages/core/dist/cli.js [options]
  npx tsx packages/core/src/cli.ts [options]

Options:
  --host=<ip>              Bind address (default: ${DEFAULT_DAEMON_HOST}, env: LIBREDIVE_HOST)
  --port=<num>             HTTP/WS port (default: ${DEFAULT_DAEMON_PORT}, env: LIBREDIVE_PORT)
  --auth-token=<token>     Fallback CLI bearer token (prefer LIBREDIVE_AUTH_TOKEN env to avoid ps/cmdline exposure; default: CSPRNG)
  --token-file=<path>      Write 0600 auth token file (default: ~/.libredive/daemon-token)
  --driver=<kind>          auto | linux | macos | windows | simulated (default: auto)
  --preset=<id>            free-local-lfm3-omni | free-local-modular | free-cloud-turbo |
                           openrouter-free | byok-frontier-hybrid (default: free-local-lfm3-omni)
  --mode=<mode>            act | guide | auto | dry-run
  --workspace-root=<path>  Workspace jail directory for sandboxed local fs/shell tools
  --memory-file=<path>     Optional local JSON file for persistent session memory
  --demo-mcp               Spawn & connect built-in real stdio Demo MCP server (demo)
  --discover               Probe local inference servers (llama.cpp, Ollama, LM Studio...) on boot
  --no-demo-fallback       Disable automatic zero-key DemoMockAdapter fallback
  --no-vision              Disable background vision capture ring buffer
  -h, --help               Show this help message
`);
}

export async function runCoreCli(
  argv: string[] = process.argv.slice(2),
): Promise<WiredDaemonHandle | null> {
  const args = parseCoreCliArgs(argv);
  if (args.help) {
    printHelp();
    return null;
  }

  const wired = createWiredDaemon({
    host: args.host,
    port: args.port,
    authToken: args.authToken,
    tokenFilePath: args.tokenFilePath,
    driverChoice: args.driver,
    initialPreset: args.preset,
    memoryFilePath: args.memoryFilePath,
    workspaceRoot: args.workspaceRoot,
    enableDemoMcp: args.enableDemoMcp,
    initialSettings: args.mode ? { controlMode: args.mode } : undefined,
    enableDemoFallback: args.enableDemoFallback,
    autoStartVision: args.autoStartVision,
    onFailover: (event) => {
      console.warn(
        `[libredive-core] Provider failover: ${event.from.providerId}/${event.from.model} -> ${event.to.providerId}/${event.to.model} (${event.reason})`,
      );
    },
  });

  const info = await wired.start();
  const activeProfile = wired.router.getActiveProfile();
  const providerCount = wired.router.listRegisteredProviders().length;
  const toolServers = await wired.orchestrator.listToolServers();

  console.log(
    `[libredive-core] Wired daemon listening on ${info.httpUrl} (WS: ${info.wsUrl}, authRequired: true, tokenFile: ${args.tokenFilePath ?? 'memory-only'}, driver: ${wired.driver.platform}, preset: ${activeProfile.id}, providers: ${providerCount}, toolServers: ${toolServers.length}, demoMcp: ${args.enableDemoMcp}, demoFallback: ${args.enableDemoFallback})`,
  );

  if (args.runInitialDiscovery) {
    const disc = await wired.orchestrator.discoverProviders(false);
    const live = disc.health.filter((h) => h.ok).map((h) => `${h.providerId}(${h.modelsCount})`);
    console.log(
      `[libredive-core] Local discovery complete: ${live.length > 0 ? live.join(', ') : 'no local servers detected (DemoMockAdapter fallback ready)'}`,
    );
  }

  const shutdown = async (signalName: string) => {
    console.log(`[libredive-core] Received ${signalName}, shutting down...`);
    await wired.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  return wired;
}

const isMainModule =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('/cli.ts') ||
    process.argv[1].endsWith('/cli.js') ||
    process.argv[1].endsWith('\\cli.ts') ||
    process.argv[1].endsWith('\\cli.js'));

if (isMainModule) {
  runCoreCli().catch((err) => {
    console.error('[libredive-core] Fatal startup error:', err);
    process.exit(1);
  });
}
