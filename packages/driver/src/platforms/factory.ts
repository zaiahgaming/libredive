import type { DesktopDriver, PlatformKind } from '@libredive/shared';
import { LinuxDesktopDriver, type LinuxDriverOptions } from './linux.js';
import { MacOSDesktopDriver, type MacOSDriverOptions } from './macos.js';
import { SimulatedDesktopDriver, type SimulatedDriverOptions } from './simulated.js';
import { WindowsDesktopDriver, type WindowsDriverOptions } from './windows.js';

export interface CreateDesktopDriverOptions {
  /** Override auto-detected platform ('linux' | 'darwin' | 'win32' | 'sandbox'). */
  platform?: PlatformKind;
  /** Fall back to SimulatedDesktopDriver when running headless without DISPLAY on Linux. */
  fallbackToSimulated?: boolean;
  linux?: LinuxDriverOptions;
  macos?: MacOSDriverOptions;
  windows?: WindowsDriverOptions;
  simulated?: SimulatedDriverOptions;
}

export function detectHostPlatform(): PlatformKind {
  switch (process.platform) {
    case 'darwin':
      return 'darwin';
    case 'win32':
      return 'win32';
    case 'linux':
      return 'linux';
    default:
      return 'sandbox';
  }
}

/**
 * Factory creating the appropriate DesktopDriver for Linux, macOS, Windows, or Simulated Sandbox.
 */
export function createDesktopDriver(options: CreateDesktopDriverOptions = {}): DesktopDriver {
  const targetPlatform = options.platform ?? detectHostPlatform();

  if (targetPlatform === 'sandbox') {
    return new SimulatedDesktopDriver(options.simulated);
  }

  if (targetPlatform === 'linux') {
    const display = options.linux?.display ?? process.env.DISPLAY;
    if (!display && options.fallbackToSimulated) {
      return new SimulatedDesktopDriver(options.simulated);
    }
    return new LinuxDesktopDriver(options.linux);
  }

  if (targetPlatform === 'darwin') {
    return new MacOSDesktopDriver(options.macos);
  }

  if (targetPlatform === 'win32') {
    return new WindowsDesktopDriver(options.windows);
  }

  return new SimulatedDesktopDriver(options.simulated);
}
