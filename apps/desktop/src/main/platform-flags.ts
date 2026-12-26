import fs from 'node:fs';
import {
  DEFAULT_DAEMON_HTTP_URL,
  DEFAULT_DAEMON_WS_URL,
  type PermissionsReport,
  type PlatformKind,
} from '@libredive/shared';
import type { DesktopPlatformInfo } from '../shared-types.js';
import { getDefaultShortcutsForPlatform } from './shortcuts.js';

/** Windows DWM SetWindowDisplayAffinity constant: exclude window from screen capture (Win10 2004+). */
export const WDA_EXCLUDEFROMCAPTURE = 0x00000011 as const;

export interface DesktopCliOptions {
  xvfbTest: boolean;
  demo: boolean;
  smokeScreenshotPath: string | null;
  smokeDelayMs: number;
  softwareGl: boolean;
  noSpawnDaemon: boolean;
  daemonWsUrl: string;
  daemonHttpUrl: string;
  authToken: string | null;
  tokenFilePath: string | null;
  devMode: boolean;
}

export interface CommandLineSwitch {
  name: string;
  value?: string;
}

export interface ElectronAppCommandLineLike {
  appendSwitch(switchName: string, value?: string): void;
}

export interface ContentProtectableWindowLike {
  setContentProtection(enable: boolean): void;
  getNativeWindowHandle?(): Buffer;
}

export interface MacSystemPreferencesLike {
  isTrustedAccessibilityClient?(prompt: boolean): boolean;
  getMediaAccessStatus?(mediaType: 'screen' | 'microphone' | 'camera'): string;
}

/**
 * Parses desktop CLI flags including automated verification flags:
 * `--xvfb-test`, `--demo`, `--smoke-screenshot <path>`, `--software-gl`, `--no-spawn-daemon`,
 * `--auth-token <token>`, `--token-file <path>`.
 */
export function parseDesktopCliFlags(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): DesktopCliOptions {
  let xvfbTest = env.LIBREDIVE_XVFB_TEST === '1';
  let demo = env.LIBREDIVE_DEMO === '1';
  let smokeScreenshotPath: string | null = env.LIBREDIVE_SMOKE_SCREENSHOT ?? null;
  let smokeDelayMs = 1200;
  let softwareGl = env.LIBREDIVE_SOFTWARE_GL === '1';
  let noSpawnDaemon = env.LIBREDIVE_NO_SPAWN_DAEMON === '1';
  let daemonWsUrl: string = env.LIBREDIVE_DAEMON_WS_URL ?? DEFAULT_DAEMON_WS_URL;
  let daemonHttpUrl: string = env.LIBREDIVE_DAEMON_HTTP_URL ?? DEFAULT_DAEMON_HTTP_URL;
  let authToken: string | null = env.LIBREDIVE_AUTH_TOKEN ?? env.LIBREDIVE_DAEMON_TOKEN ?? null;
  let tokenFilePath: string | null = env.LIBREDIVE_TOKEN_FILE ?? null;
  let devMode = Boolean(env.VITE_DEV_SERVER_URL);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg) continue;

    if (arg === '--xvfb-test') {
      xvfbTest = true;
      softwareGl = true;
    } else if (arg === '--demo') {
      demo = true;
    } else if (arg === '--software-gl') {
      softwareGl = true;
    } else if (arg === '--no-spawn-daemon') {
      noSpawnDaemon = true;
    } else if (arg === '--dev') {
      devMode = true;
    } else if (arg === '--smoke-screenshot') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        smokeScreenshotPath = next;
        i += 1;
      }
    } else if (arg.startsWith('--smoke-screenshot=')) {
      smokeScreenshotPath = arg.slice('--smoke-screenshot='.length) || null;
    } else if (arg === '--smoke-delay-ms') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next >= 0) {
        smokeDelayMs = next;
        i += 1;
      }
    } else if (arg.startsWith('--daemon-ws=')) {
      daemonWsUrl = arg.slice('--daemon-ws='.length);
    } else if (arg === '--daemon-ws') {
      const next = argv[i + 1];
      if (next) {
        daemonWsUrl = next;
        i += 1;
      }
    } else if (arg.startsWith('--daemon-http=')) {
      daemonHttpUrl = arg.slice('--daemon-http='.length);
    } else if (arg === '--daemon-http') {
      const next = argv[i + 1];
      if (next) {
        daemonHttpUrl = next;
        i += 1;
      }
    } else if (arg.startsWith('--auth-token=')) {
      authToken = arg.slice('--auth-token='.length) || null;
    } else if (arg === '--auth-token') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        authToken = next;
        i += 1;
      }
    } else if (arg.startsWith('--token-file=')) {
      tokenFilePath = arg.slice('--token-file='.length) || null;
    } else if (arg === '--token-file') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        tokenFilePath = next;
        i += 1;
      }
    }
  }

  return {
    xvfbTest,
    demo,
    smokeScreenshotPath,
    smokeDelayMs,
    softwareGl,
    noSpawnDaemon,
    daemonWsUrl,
    daemonHttpUrl,
    authToken,
    tokenFilePath,
    devMode,
  };
}

export function normalizePlatformKind(platform: NodeJS.Platform = process.platform): PlatformKind {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux') {
    return platform;
  }
  return 'linux';
}

export function detectLinuxSoftwareGl(
  options: Pick<DesktopCliOptions, 'xvfbTest' | 'softwareGl'>,
  env: Record<string, string | undefined> = process.env,
  hasDrmDevice: () => boolean = () => fs.existsSync('/dev/dri/renderD128'),
): boolean {
  if (options.xvfbTest || options.softwareGl) {
    return true;
  }
  if (env.LIBGL_ALWAYS_SOFTWARE === '1' || env.CI === 'true') {
    return true;
  }
  const display = env.DISPLAY ?? '';
  if (/^:(99|100)(\.\d+)?$/.test(display)) {
    return true;
  }
  try {
    return !hasDrmDevice();
  } catch {
    return true;
  }
}

/**
 * Computes Chromium command-line switches required for transparent overlays on Linux X11/XWayland
 * and CPU-only SwiftShader/ANGLE fallback on headless VMs.
 */
export function computePlatformChromiumSwitches(
  platform: NodeJS.Platform,
  cli: Pick<DesktopCliOptions, 'xvfbTest' | 'softwareGl'>,
  env: Record<string, string | undefined> = process.env,
  hasDrmDevice?: () => boolean,
): CommandLineSwitch[] {
  const switches: CommandLineSwitch[] = [];

  if (platform === 'linux') {
    // Native Wayland forbids client-controlled always-on-top & screen positioning.
    // Force X11/XWayland Ozone backend + ARGB transparent visuals.
    switches.push({ name: 'ozone-platform', value: 'x11' });
    switches.push({ name: 'enable-transparent-visuals' });

    const useSoftwareGl = detectLinuxSoftwareGl(cli, env, hasDrmDevice);
    if (useSoftwareGl) {
      switches.push({ name: 'use-gl', value: 'angle' });
      switches.push({ name: 'use-angle', value: 'swiftshader' });
      switches.push({ name: 'enable-unsafe-swiftshader' });
    } else {
      // Maximize GPU compositing & rasterization on Linux hardware GPUs (e.g. AMD RADV / NVIDIA / Intel).
      switches.push({ name: 'ignore-gpu-blocklist' });
      switches.push({ name: 'enable-gpu-rasterization' });
      switches.push({ name: 'enable-zero-copy' });
    }
    if (cli.xvfbTest) {
      switches.push({ name: 'no-sandbox' });
    }
  } else if (platform === 'win32') {
    // Keep crisp hardware-accelerated transparent compositing on Windows DWM.
    switches.push({ name: 'enable-features', value: 'UseSkiaRenderer' });
  }

  return switches;
}

/**
 * Applies platform-specific Chromium flags BEFORE `app.whenReady()`.
 */
export function applyPlatformCommandLineFlags(
  commandLine: ElectronAppCommandLineLike,
  cli: Pick<DesktopCliOptions, 'xvfbTest' | 'softwareGl'>,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): CommandLineSwitch[] {
  const switches = computePlatformChromiumSwitches(platform, cli, env);
  for (const sw of switches) {
    if (sw.value !== undefined) {
      commandLine.appendSwitch(sw.name, sw.value);
    } else {
      commandLine.appendSwitch(sw.name);
    }
  }
  return switches;
}

export interface ContentProtectionResult {
  applied: boolean;
  mode: DesktopPlatformInfo['contentProtectionMode'];
  win32AffinityFlag?: number;
  note: string;
}

/**
 * Enables self-exclusion so LibreDive's 3 windows NEVER appear in AI screenshots:
 * - Windows: Electron's `setContentProtection(true)` invokes `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE = 0x11)`.
 * - macOS: Sets `NSWindowSharingNone` cleanly WITHOUT touching raw SkyLight `CGSSetWindowTags`.
 * - Linux X11: Electron's call is a no-op; caller must sync window rects to the daemon mask-out / XComposite filter.
 */
export function applyWindowContentProtection(
  win: ContentProtectableWindowLike,
  platform: NodeJS.Platform = process.platform,
): ContentProtectionResult {
  win.setContentProtection(true);

  if (platform === 'win32') {
    return {
      applied: true,
      mode: 'wda-exclude-from-capture',
      win32AffinityFlag: WDA_EXCLUDEFROMCAPTURE,
      note: 'Win32 WDA_EXCLUDEFROMCAPTURE (0x11) active via setContentProtection(true).',
    };
  }

  if (platform === 'darwin') {
    return {
      applied: true,
      mode: 'ns-window-sharing-none',
      note: 'macOS NSWindowSharingNone active via setContentProtection(true) with hasShadow:false.',
    };
  }

  return {
    applied: false,
    mode: 'x11-mask-fallback',
    note: 'Linux X11 setContentProtection is a no-op; active window rects are synced for capture masking.',
  };
}

/**
 * Checks OS Accessibility, Screen Recording, and Microphone permissions cleanly.
 */
export function checkPlatformPermissions(
  platform: NodeJS.Platform = process.platform,
  systemPreferences?: MacSystemPreferencesLike,
  env: Record<string, string | undefined> = process.env,
): PermissionsReport {
  const notes: string[] = [];

  if (platform === 'darwin') {
    const accessibility = systemPreferences?.isTrustedAccessibilityClient?.(false) ?? false;
    const screenStatus = systemPreferences?.getMediaAccessStatus?.('screen') ?? 'unknown';
    const micStatus = systemPreferences?.getMediaAccessStatus?.('microphone') ?? 'unknown';
    const screen = screenStatus === 'granted';
    const microphone = micStatus === 'granted';

    if (!accessibility) {
      notes.push(
        'macOS Accessibility permission required: System Settings -> Privacy & Security -> Accessibility -> enable LibreDive.',
      );
    }
    if (!screen) {
      notes.push(
        'macOS Screen Recording permission required: System Settings -> Privacy & Security -> Screen & System Audio Recording -> enable LibreDive.',
      );
    }
    if (!microphone) {
      notes.push(
        'macOS Microphone permission needed for live voice control: System Settings -> Privacy & Security -> Microphone.',
      );
    }

    return { screen, accessibility, microphone, notes };
  }

  if (platform === 'win32') {
    notes.push('Windows UI Automation and WGC screen capture available without elevated privileges for standard apps.');
    return { screen: true, accessibility: true, microphone: true, notes };
  }

  // Linux X11 / XWayland
  const isWayland = env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
  const display = env.DISPLAY;
  if (!display) {
    notes.push('DISPLAY is not set; X11 overlay requires an active X11 or XWayland display.');
  }
  if (isWayland) {
    notes.push('Wayland session detected: running overlay under XWayland (--ozone-platform=x11) for top-most placement.');
  }
  return {
    screen: Boolean(display),
    accessibility: true,
    microphone: true,
    notes,
  };
}

export function buildDesktopPlatformInfo(params: {
  cli: DesktopCliOptions;
  electronVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: Record<string, string | undefined>;
  systemPreferences?: MacSystemPreferencesLike;
}): DesktopPlatformInfo {
  const platform = params.platform ?? process.platform;
  const env = params.env ?? process.env;
  const normalized = normalizePlatformKind(platform);
  const shortcuts = getDefaultShortcutsForPlatform(platform);
  const isWayland = platform === 'linux' && (env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY));
  const softwareGl = platform === 'linux' ? detectLinuxSoftwareGl(params.cli, env) : false;

  const contentProtectionMode: DesktopPlatformInfo['contentProtectionMode'] =
    platform === 'win32'
      ? 'wda-exclude-from-capture'
      : platform === 'darwin'
        ? 'ns-window-sharing-none'
        : 'x11-mask-fallback';

  return {
    platform: normalized,
    arch: params.arch ?? process.arch,
    electronVersion: params.electronVersion ?? process.versions.electron ?? '34.x',
    isWayland,
    isXvfb: params.cli.xvfbTest || /^:(99|100)(\.\d+)?$/.test(env.DISPLAY ?? ''),
    softwareGl,
    contentProtectionMode,
    hasNonActivatingPanel: platform === 'darwin',
    openShortcut: shortcuts.open,
    voiceShortcut: shortcuts.toggleVoice,
    emergencyStopShortcut: shortcuts.emergencyStop,
    permissions: checkPlatformPermissions(platform, params.systemPreferences, env),
    daemonWsUrl: params.cli.daemonWsUrl,
    daemonHttpUrl: params.cli.daemonHttpUrl,
    demoMode: params.cli.demo,
  };
}
