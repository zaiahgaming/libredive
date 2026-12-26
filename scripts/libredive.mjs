#!/usr/bin/env node
/**
 * LibreDive Unified Developer & Runtime CLI
 *
 * Commands:
 *   node scripts/libredive.mjs dev [daemon flags]     Start wired daemon + web sandbox together
 *   node scripts/libredive.mjs daemon [flags]         Start wired @libredive/core daemon
 *   node scripts/libredive.mjs sandbox                Start @libredive/web-sandbox Vite dev server
 *   node scripts/libredive.mjs desktop [flags]        Build & launch @libredive/desktop Electron shell
 *   node scripts/libredive.mjs check                  Run full monorepo typecheck, test, and build
 *   node scripts/libredive.mjs doctor                 Check toolchain, X11/AT-SPI2, Electron & local AI ports
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');

function runSync(cmd, args, opts = {}) {
  const res = spawn(cmd, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    ...opts,
  });
  return new Promise((resolve, reject) => {
    res.on('error', reject);
    res.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code ?? 1}`));
    });
  });
}

function resolveDaemonCommand(extraArgs) {
  const distCli = path.join(ROOT_DIR, 'packages/core/dist/cli.js');
  const srcCli = path.join(ROOT_DIR, 'packages/core/src/cli.ts');
  if (fs.existsSync(distCli)) {
    return { cmd: process.execPath, args: [distCli, ...extraArgs] };
  }
  const tsxBin = path.join(
    ROOT_DIR,
    'node_modules/.bin',
    process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
  );
  if (fs.existsSync(tsxBin)) {
    return { cmd: tsxBin, args: [srcCli, ...extraArgs] };
  }
  return { cmd: 'npx', args: ['tsx', srcCli, ...extraArgs] };
}

function hasBin(name) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function probeUrl(url, timeoutMs = 350) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function runDoctor() {
  console.log('=== LibreDive Environment Doctor ===\n');
  console.log(`Node.js:      ${process.version} (required >= 22.0.0)`);
  console.log(`Platform:     ${process.platform} (${process.arch})`);
  console.log(`DISPLAY:      ${process.env.DISPLAY ?? '(unset — auto driver will fall back to SimulatedDesktopDriver)'}`);

  const bins = ['ffmpeg', 'xdotool', 'Xvfb', 'python3'];
  console.log('\nSystem Tools:');
  for (const bin of bins) {
    console.log(`  - ${bin.padEnd(10)} ${hasBin(bin) ? 'OK' : 'missing'}`);
  }

  if (process.platform === 'linux' && fs.existsSync('/usr/bin/python3')) {
    let atspiOk = false;
    try {
      execFileSync('/usr/bin/python3', ['-c', 'import gi; gi.require_version("Atspi", "2.0"); from gi.repository import Atspi'], {
        stdio: 'ignore',
      });
      atspiOk = true;
    } catch {
      atspiOk = false;
    }
    console.log(`  - AT-SPI2    ${atspiOk ? 'OK (/usr/bin/python3 gi)' : 'not installed (xdotool/CDP fallback active)'}`);
  }

  console.log('\nBuilt Artifacts:');
  const artifacts = [
    'packages/core/dist/cli.js',
    'apps/web-sandbox/dist/index.html',
    'apps/desktop/dist/main.js',
    'apps/desktop/dist/preload.cjs',
  ];
  for (const rel of artifacts) {
    const full = path.join(ROOT_DIR, rel);
    console.log(`  - ${rel.padEnd(36)} ${fs.existsSync(full) ? 'BUILT' : 'not built (run npm run build)'}`);
  }

  console.log('\nLocal AI Servers & Daemon:');
  const endpoints = [
    ['LibreDive Daemon (:43120)', 'http://127.0.0.1:43120/health'],
    ['llama.cpp LFM3-Omni (:9931)', 'http://127.0.0.1:9931/props'],
    ['llama.cpp LFM3-VL (:9932)', 'http://127.0.0.1:9932/props'],
    ['llama.cpp Legacy (:8080)', 'http://127.0.0.1:8080/props'],
    ['Ollama (:11434)', 'http://127.0.0.1:11434/api/tags'],
    ['LM Studio (:1234)', 'http://127.0.0.1:1234/v1/models'],
    ['MLX / vLLM (:8000)', 'http://127.0.0.1:8000/v1/models'],
  ];
  const results = await Promise.all(endpoints.map(async ([label, url]) => [label, await probeUrl(url)]));
  for (const [label, res] of results) {
    console.log(`  - ${label.padEnd(30)} ${res.ok ? `ONLINE (HTTP ${res.status})` : 'offline'}`);
  }
  console.log('');
}

function extractAuthTokenFromArgs(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg.startsWith('--auth-token=')) {
      const val = arg.slice('--auth-token='.length).trim();
      if (val) return val;
    } else if (arg === '--auth-token') {
      const next = (args[i + 1] ?? '').trim();
      if (next && !next.startsWith('--')) return next;
    }
  }
  return null;
}

function redactCliArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg.startsWith('--auth-token=')) {
      out.push('--auth-token=[REDACTED]');
    } else if (arg === '--auth-token') {
      out.push('--auth-token', '[REDACTED]');
      if (i + 1 < args.length) i++;
    } else {
      out.push(arg);
    }
  }
  return out;
}

async function runDev(extraArgs) {
  const explicitArgToken = extractAuthTokenFromArgs(extraArgs);
  const authToken =
    explicitArgToken ||
    process.env.LIBREDIVE_AUTH_TOKEN?.trim() ||
    randomBytes(32).toString('hex');

  const daemonArgs = explicitArgToken
    ? extraArgs
    : [...extraArgs, '--auth-token', authToken];
  const daemonCmd = resolveDaemonCommand(daemonArgs);
  const children = [];

  const shutdown = (sig) => {
    for (const child of children) {
      if (!child.killed) {
        try {
          child.kill(sig);
        } catch {
          // ignore
        }
      }
    }
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  const tokenSource = explicitArgToken
    ? '--auth-token flag'
    : process.env.LIBREDIVE_AUTH_TOKEN?.trim()
      ? 'LIBREDIVE_AUTH_TOKEN env'
      : 'per-run CSPRNG (32-byte hex)';
  console.log(
    `[libredive] Daemon auth active (${tokenSource}; shared with Web Sandbox via VITE_LIBREDIVE_TOKEN, token redacted from logs)`,
  );
  console.log(
    `[libredive] Starting wired daemon: ${daemonCmd.cmd} ${redactCliArgs(daemonCmd.args).join(' ')}`,
  );
  const daemonProc = spawn(daemonCmd.cmd, daemonCmd.args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      LIBREDIVE_AUTH_TOKEN: authToken,
    },
  });
  children.push(daemonProc);

  console.log('[libredive] Starting web sandbox: npm run dev --workspace=@libredive/web-sandbox');
  const sandboxProc = spawn('npm', ['run', 'dev', '--workspace=@libredive/web-sandbox'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_LIBREDIVE_TOKEN: authToken,
    },
  });
  children.push(sandboxProc);

  await new Promise((resolve) => {
    let settled = false;
    const onExit = () => {
      if (settled) return;
      settled = true;
      shutdown('SIGTERM');
      resolve();
    };
    daemonProc.once('exit', onExit);
    sandboxProc.once('exit', onExit);
  });
}

function printUsage() {
  console.log(`LibreDive Unified CLI

Usage:
  node scripts/libredive.mjs <command> [args...]

Commands:
  dev [daemon-flags]      Run wired core daemon + web sandbox together
  daemon [flags]          Run wired core daemon (--driver=auto|simulated|linux|macos|windows, --port=43120, --preset=...)
  sandbox                 Run interactive Web Sandbox (Vite dev server on :5173)
  desktop [flags]         Build and run Electron 3-window desktop shell
  check                   Run full monorepo typecheck, unit/integration tests, and production builds
  doctor                  Inspect system dependencies, built artifacts, and live local AI servers
`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);

  switch (command) {
    case 'daemon': {
      const { cmd, args } = resolveDaemonCommand(rest);
      await runSync(cmd, args);
      break;
    }
    case 'sandbox': {
      await runSync('npm', ['run', 'dev', '--workspace=@libredive/web-sandbox', ...rest]);
      break;
    }
    case 'desktop': {
      await runSync('npm', ['run', 'build', '--workspace=@libredive/core']);
      await runSync('npm', ['run', 'build', '--workspace=@libredive/desktop']);
      const electronBin = path.join(ROOT_DIR, 'node_modules/.bin/electron');
      await runSync(electronBin, ['apps/desktop', ...rest]);
      break;
    }
    case 'dev': {
      await runDev(rest);
      break;
    }
    case 'check': {
      await runSync('npm', ['run', 'typecheck']);
      await runSync('npm', ['test']);
      await runSync('npm', ['run', 'build']);
      break;
    }
    case 'doctor': {
      await runDoctor();
      break;
    }
    case '--help':
    case '-h':
    case undefined:
      printUsage();
      break;
    default:
      console.error(`Unknown command: ${command}\n`);
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error('[libredive] Error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
