import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_EVENT_MAGIC } from '@libredive/shared';
import {
  buildMacOsAxHelperArgs,
  buildMacOsCgEventArgs,
  buildWindowsSendInputArgs,
  buildWindowsUiaHelperArgs,
  MacOSDesktopDriver,
  mapKeysToWindowsVkCodes,
  mapMacOsHotkeyArgs,
  parseMacOsDisplays,
  parseNativeAccessibilityJson,
  parseWindowsDisplays,
  resolveMacOsNativeHelperPaths,
  resolveWindowsNativeHelperPaths,
  WDA_EXCLUDEFROMCAPTURE,
  WindowsDesktopDriver,
} from '../index.js';

describe('Wave 9 standalone native helpers (macOS Swift + Windows PowerShell)', () => {
  it('resolves all 4 standalone native helper source files on disk', () => {
    const macPaths = resolveMacOsNativeHelperPaths();
    const winPaths = resolveWindowsNativeHelperPaths();

    expect(macPaths.axHelperSwift).toMatch(/native\/macos_ax_helper\.swift$/);
    expect(macPaths.cgEventSwift).toMatch(/native\/macos_cgevent\.swift$/);
    expect(winPaths.uiaHelperPs1).toMatch(/native\/windows_uia_helper\.ps1$/);
    expect(winPaths.sendInputPs1).toMatch(/native\/windows_sendinput\.ps1$/);

    expect(existsSync(macPaths.axHelperSwift)).toBe(true);
    expect(existsSync(macPaths.cgEventSwift)).toBe(true);
    expect(existsSync(winPaths.uiaHelperPs1)).toBe(true);
    expect(existsSync(winPaths.sendInputPs1)).toBe(true);

    const macDriver = new MacOSDesktopDriver();
    const winDriver = new WindowsDesktopDriver();
    expect(macDriver.nativeHelperPaths).toEqual(macPaths);
    expect(winDriver.nativeHelperPaths).toEqual(winPaths);
  });

  it('stamps AGENT_EVENT_MAGIC (0x534B5944), Keep Focus APIs, and password redaction in native sources', () => {
    const macPaths = resolveMacOsNativeHelperPaths();
    const winPaths = resolveWindowsNativeHelperPaths();
    const magicHex = `0x${AGENT_EVENT_MAGIC.toString(16).toUpperCase()}`; // 0x534B5944

    const macAxSrc = readFileSync(macPaths.axHelperSwift, 'utf8');
    expect(macAxSrc).toContain('AXUIElementCreateSystemWide');
    expect(macAxSrc).toContain('AXSecureTextField');
    expect(macAxSrc).toContain('NSScreen.screens');
    expect(macAxSrc).toContain('backingScaleFactor');

    const macCgSrc = readFileSync(macPaths.cgEventSwift, 'utf8');
    expect(macCgSrc).toContain(magicHex);
    expect(macCgSrc).toContain('.eventSourceUserData');
    expect(macCgSrc).toContain('postToPid');
    expect(macCgSrc).toContain('keyboardSetUnicodeString');

    const winUiaSrc = readFileSync(winPaths.uiaHelperPs1, 'utf8');
    expect(winUiaSrc).toContain('System.Windows.Automation');
    expect(winUiaSrc).toContain('IsPassword');
    expect(winUiaSrc).toContain('Screen]::AllScreens');
    expect(winUiaSrc).toContain('GetDpiForMonitor');

    const winSendSrc = readFileSync(winPaths.sendInputPs1, 'utf8');
    expect(winSendSrc).toContain(magicHex);
    expect(winSendSrc).toContain('dwExtraInfo');
    expect(winSendSrc).toContain('PostMessage');
    expect(winSendSrc).toContain('SetWindowDisplayAffinity');
    expect(winSendSrc).toContain(`WDA_EXCLUDEFROMCAPTURE = 0x${WDA_EXCLUDEFROMCAPTURE.toString(16)}`);
  });

  it('builds injection-proof macOS & Windows argv arrays using Base64 text encoding and integer sanitization', () => {
    const hostilePayload = `"; Start-Process calc.exe; $(rm -rf /) \`whoami\` '\n🔥"`;

    const macArgs = buildMacOsCgEventArgs({
      op: 'type',
      text: hostilePayload,
      targetPid: 4242.9,
    });
    expect(macArgs).toContain('--op');
    expect(macArgs).toContain('type');
    expect(macArgs).toContain('--target-pid');
    expect(macArgs).toContain('4242');
    const macB64Idx = macArgs.indexOf('--text-base64');
    expect(macB64Idx).toBeGreaterThan(-1);
    const macEncoded = macArgs[macB64Idx + 1]!;
    expect(macEncoded).not.toContain(';');
    expect(macEncoded).not.toContain('$(');
    expect(macEncoded).not.toContain('`');
    expect(Buffer.from(macEncoded, 'base64').toString('utf8')).toBe(hostilePayload);

    const winArgs = buildWindowsSendInputArgs({
      op: 'type',
      text: hostilePayload,
      x: Number.NaN,
      y: Number.POSITIVE_INFINITY,
    });
    expect(winArgs).toContain('-File');
    expect(winArgs).toContain('-Op');
    expect(winArgs).toContain('type');
    // NaN / Infinity sanitize cleanly to '0'
    expect(winArgs[winArgs.indexOf('-X') + 1]).toBe('0');
    expect(winArgs[winArgs.indexOf('-Y') + 1]).toBe('0');
    const winB64Idx = winArgs.indexOf('-TextBase64');
    expect(winB64Idx).toBeGreaterThan(-1);
    const winEncoded = winArgs[winB64Idx + 1]!;
    expect(winEncoded).not.toContain('Start-Process');
    expect(winEncoded).not.toContain('"');
    expect(Buffer.from(winEncoded, 'base64').toString('utf8')).toBe(hostilePayload);

    // Hotkey builders map chords cleanly into integer key codes / flags
    const macHotkey = mapMacOsHotkeyArgs(['cmd', 'shift', 'z']);
    expect(macHotkey.flagsMask).toBe(0x100000 | 0x20000);
    expect(macHotkey.keyCodes).toContain(6); // 'z'

    const winVks = mapKeysToWindowsVkCodes(['ctrl', 'shift', 'a']);
    expect(winVks).toEqual([0x11, 0x10, 0x41]);

    const macAxArgs = buildMacOsAxHelperArgs({ mode: 'tree', pid: 777, maxDepth: 6 });
    expect(macAxArgs).toEqual(['--mode', 'tree', '--pid', '777', '--max-depth', '6']);

    const winUiaArgs = buildWindowsUiaHelperArgs({
      mode: 'displays',
      maxElements: 80,
    });
    expect(winUiaArgs).toContain('-Mode');
    expect(winUiaArgs).toContain('displays');
    expect(winUiaArgs).toContain('-MaxElements');
    expect(winUiaArgs).toContain('80');
  });

  it('enforces defense-in-depth password redaction and parses Swift/PowerShell JSON outputs cleanly', () => {
    // Even if an upstream native helper emitted a password value, parser MUST scrub it!
    const rawTree = JSON.stringify([
      {
        id: 1,
        role: 'button',
        name: 'Sign In',
        bounds: { x: 420, y: 500, width: 140, height: 40 },
        enabled: true,
        focused: false,
        actions: ['press'],
        pid: 1234,
        appName: 'Safari',
        isSensitive: false,
      },
      {
        id: 2,
        role: 'AXSecureTextField',
        name: 'Master Password',
        value: 'LEAKED_SECRET_VALUE_MUST_BE_SCRUBBED',
        bounds: { x: 300, y: 420, width: 260, height: 36 },
        enabled: true,
        focused: true,
        pid: 1234,
        appName: 'Safari',
        isSensitive: true,
      },
      {
        id: 3,
        role: 'textfield',
        name: 'Account Passcode',
        value: '998877',
        bounds: { x: 300, y: 360, width: 260, height: 36 },
        enabled: true,
      },
    ]);

    const parsed = parseNativeAccessibilityJson(rawTree);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({ id: 1, role: 'button', name: 'Sign In', isSensitive: false });
    expect(parsed[1]).toMatchObject({ id: 2, role: 'password', isSensitive: true, value: undefined });
    expect(parsed[2]).toMatchObject({ id: 3, role: 'password', isSensitive: true, value: undefined });

    // PowerShell single-object JSON (non-array) is also handled safely
    const singleObj = JSON.stringify({
      id: 1,
      role: 'textfield',
      name: 'Search',
      value: 'hello',
      bounds: { x: 10, y: 10, width: 200, height: 30 },
    });
    const parsedSingle = parseNativeAccessibilityJson(singleObj);
    expect(parsedSingle).toHaveLength(1);
    expect(parsedSingle[0]?.value).toBe('hello');

    // Swift --mode displays JSON round-trips through parseMacOsDisplays()
    const swiftDisplaysJson = JSON.stringify([
      {
        id: '1',
        name: 'Built-in Retina Display',
        primary: true,
        frame: { x: 0, y: 0, width: 1512, height: 982 },
        visibleFrame: { x: 0, y: 38, width: 1512, height: 944 },
        backingScaleFactor: 2,
      },
    ]);
    const macDisplays = parseMacOsDisplays(swiftDisplaysJson);
    expect(macDisplays).toHaveLength(1);
    expect(macDisplays[0]?.dpiScale).toBe(2);
    expect(macDisplays[0]?.physicalBounds.width).toBe(3024);

    // PowerShell -Mode displays JSON round-trips through parseWindowsDisplays()
    const psDisplaysJson = JSON.stringify([
      {
        DeviceName: '\\\\.\\DISPLAY1',
        Primary: true,
        Bounds: { X: 0, Y: 0, Width: 2560, Height: 1440 },
        WorkingArea: { X: 0, Y: 0, Width: 2560, Height: 1400 },
        DpiX: 144,
        DpiScale: 1.5,
      },
    ]);
    const winDisplays = parseWindowsDisplays(psDisplaysJson);
    expect(winDisplays).toHaveLength(1);
    expect(winDisplays[0]?.dpiScale).toBe(1.5);
    expect(winDisplays[0]?.physicalBounds.width).toBe(3840);
  });
});
