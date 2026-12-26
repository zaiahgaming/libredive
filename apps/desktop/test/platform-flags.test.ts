import { describe, expect, it, vi } from 'vitest';
import {
  applyWindowContentProtection,
  buildDesktopPlatformInfo,
  checkPlatformPermissions,
  computePlatformChromiumSwitches,
  parseDesktopCliFlags,
  WDA_EXCLUDEFROMCAPTURE,
} from '../src/main/platform-flags.js';

describe('Platform Flags, Content Protection & Permissions', () => {
  it('parses automated verification CLI flags cleanly', () => {
    const parsed = parseDesktopCliFlags(
      [
        'electron',
        '.',
        '--xvfb-test',
        '--demo',
        '--smoke-screenshot',
        '/tmp/libredive-smoke.png',
        '--smoke-delay-ms',
        '800',
        '--no-spawn-daemon',
      ],
      {},
    );

    expect(parsed.xvfbTest).toBe(true);
    expect(parsed.softwareGl).toBe(true);
    expect(parsed.demo).toBe(true);
    expect(parsed.smokeScreenshotPath).toBe('/tmp/libredive-smoke.png');
    expect(parsed.smokeDelayMs).toBe(800);
    expect(parsed.noSpawnDaemon).toBe(true);
  });

  it('adds Linux X11 transparent visuals + SwiftShader/ANGLE switches on CPU-only/Xvfb hosts', () => {
    const switches = computePlatformChromiumSwitches(
      'linux',
      { xvfbTest: true, softwareGl: true },
      { DISPLAY: ':100' },
      () => false,
    );

    expect(switches).toContainEqual({ name: 'ozone-platform', value: 'x11' });
    expect(switches).toContainEqual({ name: 'enable-transparent-visuals' });
    expect(switches).toContainEqual({ name: 'use-gl', value: 'angle' });
    expect(switches).toContainEqual({ name: 'use-angle', value: 'swiftshader' });
    expect(switches).toContainEqual({ name: 'enable-unsafe-swiftshader' });
    expect(switches).toContainEqual({ name: 'no-sandbox' });
  });

  it('omits SwiftShader switches on Linux hosts with hardware GPU DRM device', () => {
    const switches = computePlatformChromiumSwitches(
      'linux',
      { xvfbTest: false, softwareGl: false },
      { DISPLAY: ':0' },
      () => true,
    );

    expect(switches).toContainEqual({ name: 'ozone-platform', value: 'x11' });
    expect(switches).toContainEqual({ name: 'enable-transparent-visuals' });
    expect(switches.some((s) => s.name === 'use-angle')).toBe(false);
  });

  it('applies Windows WDA_EXCLUDEFROMCAPTURE (0x11) and macOS NSWindowSharingNone via setContentProtection', () => {
    const setContentProtection = vi.fn();

    const winResult = applyWindowContentProtection({ setContentProtection }, 'win32');
    expect(setContentProtection).toHaveBeenCalledWith(true);
    expect(winResult.applied).toBe(true);
    expect(winResult.mode).toBe('wda-exclude-from-capture');
    expect(winResult.win32AffinityFlag).toBe(WDA_EXCLUDEFROMCAPTURE);
    expect(WDA_EXCLUDEFROMCAPTURE).toBe(0x11);

    const macResult = applyWindowContentProtection({ setContentProtection }, 'darwin');
    expect(macResult.applied).toBe(true);
    expect(macResult.mode).toBe('ns-window-sharing-none');

    const linuxResult = applyWindowContentProtection({ setContentProtection }, 'linux');
    expect(linuxResult.applied).toBe(false);
    expect(linuxResult.mode).toBe('x11-mask-fallback');
  });

  it('checks macOS Accessibility, Screen Recording, and Microphone permissions', () => {
    const report = checkPlatformPermissions('darwin', {
      isTrustedAccessibilityClient: () => false,
      getMediaAccessStatus: (type) => (type === 'microphone' ? 'granted' : 'denied'),
    });

    expect(report.accessibility).toBe(false);
    expect(report.screen).toBe(false);
    expect(report.microphone).toBe(true);
    expect(report.notes.length).toBeGreaterThanOrEqual(2);

    const info = buildDesktopPlatformInfo({
      cli: parseDesktopCliFlags([], {}),
      platform: 'darwin',
      electronVersion: '34.5.8',
      systemPreferences: {
        isTrustedAccessibilityClient: () => true,
        getMediaAccessStatus: () => 'granted',
      },
    });
    expect(info.hasNonActivatingPanel).toBe(true);
    expect(info.openShortcut).toBe('Control+Space');
    expect(info.permissions.accessibility).toBe(true);
    expect(info.permissions.screen).toBe(true);
  });
});
