import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AGENT_EVENT_MAGIC } from '@libredive/shared';
import {
  buildLinuxLaunchCommand,
  buildLinuxTypeArgs,
  buildLinuxWindowSearchArgs,
  buildMacOsCgEventArgs,
  buildMacOsJxaHotkeyScript,
  buildMacOsJxaTypeTextScript,
  buildMacOsLaunchArgs,
  buildWindowsLaunchArgs,
  buildWindowsSendInputArgs,
  clampPointToDisplay,
  formatLinuxPermissionDiagnostics,
  formatMacOsPermissionDiagnostics,
  formatWindowsPermissionDiagnostics,
  logicalRectToPhysical,
  logicalToPhysical,
  physicalToLogical,
  resolveDisplayForPoint,
  resolveMacOsNativeHelperPaths,
  resolveWindowsNativeHelperPaths,
  sanitizeLinuxTypeText,
  shouldUseLinuxClipboardPaste,
  WDA_EXCLUDEFROMCAPTURE,
  type DisplayInfo,
} from '../index.js';

const HOSTILE_TEXT = `it's "quoted" \`whoami\` $(rm -rf /) $HOME\r\nline2\t🔥🚀日本語\0end`;
const CLEAN_EXPECTED_TEXT = `it's "quoted" \`whoami\` $(rm -rf /) $HOME\r\nline2\t🔥🚀日本語end`;

describe('Wave 16 Cross-Platform Native Helper Audit — Injection & Escaping Safety', () => {
  it('isolates hostile shell/quote/newline/Unicode/NUL payloads via Base64 or stdin on macOS', () => {
    const swiftArgs = buildMacOsCgEventArgs({
      op: 'type',
      text: HOSTILE_TEXT,
      targetPid: 31337,
    });
    const b64 = swiftArgs[swiftArgs.indexOf('--text-base64') + 1]!;
    expect(b64).not.toContain('"');
    expect(b64).not.toContain("'");
    expect(b64).not.toContain('$(');
    expect(b64).not.toContain('`');
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe(CLEAN_EXPECTED_TEXT);

    // --text-stdin transport omits argv payload entirely for large text blocks
    const stdinArgs = buildMacOsCgEventArgs({ op: 'type', useStdin: true, targetPid: 99 });
    expect(stdinArgs).toContain('--text-stdin');
    expect(stdinArgs).not.toContain('--text-base64');

    // JXA fallback uses Base64 + CGEventKeyboardSetUnicodeString + AGENT_EVENT_MAGIC + CGEventPostToPid
    const jxaType = buildMacOsJxaTypeTextScript(HOSTILE_TEXT, 4040);
    expect(jxaType).not.toContain('System Events');
    expect(jxaType).not.toContain('rm -rf');
    expect(jxaType).not.toContain('whoami');
    expect(jxaType).toContain(String(AGENT_EVENT_MAGIC));
    expect(jxaType).toContain('kCGEventSourceUserData');
    expect(jxaType).toContain('CGEventPostToPid(4040');
    expect(jxaType).toContain('CGEventKeyboardSetUnicodeString');

    // JXA hotkey fallback preserves CGEventFlags bitmasks + magic tag
    const jxaHotkey = buildMacOsJxaHotkeyScript(['cmd', 'shift', 'c'], 4040);
    expect(jxaHotkey).toContain(`CGEventSetFlags(down, ${0x100000 | 0x20000})`);
    expect(jxaHotkey).toContain(`CGEventSetFlags(up, ${0x100000 | 0x20000})`);
    expect(jxaHotkey).toContain(String(AGENT_EVENT_MAGIC));
    expect(jxaHotkey).toContain('CGEventPostToPid(4040');
  });

  it('isolates hostile shell/quote/newline/Unicode/NUL payloads on Windows with zero inline -Command', () => {
    const winArgs = buildWindowsSendInputArgs({ op: 'type', text: HOSTILE_TEXT });
    const b64 = winArgs[winArgs.indexOf('-TextBase64') + 1]!;
    expect(winArgs).toContain('-File');
    expect(winArgs).not.toContain('-Command');
    expect(Buffer.from(b64, 'base64').toString('utf8')).toBe(CLEAN_EXPECTED_TEXT);

    const stdinArgs = buildWindowsSendInputArgs({ op: 'type', useStdin: true });
    expect(stdinArgs).toContain('-TextStdin');
    expect(stdinArgs).not.toContain('-TextBase64');

    // Windows launchApp uses standalone -File windows_sendinput.ps1 -Op launch -TextBase64
    const launch = buildWindowsLaunchArgs('https://example.com/path?a=1&b=$(calc)');
    expect(launch.actionKind).toBe('open_url');
    expect(launch.args).toContain('-File');
    expect(launch.args).toContain('launch');
    expect(launch.args).not.toContain('-Command');
    expect(() => buildWindowsLaunchArgs('ms-msdt:/id PCWDiagnostic')).toThrow(/disallowed URI scheme/i);
    expect(() => buildWindowsLaunchArgs('javascript:alert(1)')).toThrow(/disallowed URI scheme/i);
    expect(() => buildWindowsLaunchArgs('notepad.exe\ncalc.exe')).toThrow(/control characters/i);
  });

  it('blocks flag/regex/scheme injection and routes Unicode/emoji to xclip on Linux', () => {
    expect(sanitizeLinuxTypeText('hello\r\nworld\0!')).toBe('hello\nworld!');
    expect(shouldUseLinuxClipboardPaste('plain ascii')).toBe(false);
    expect(shouldUseLinuxClipboardPaste('emoji 🔥')).toBe(true);
    expect(shouldUseLinuxClipboardPaste('line1\nline2')).toBe(true);
    expect(shouldUseLinuxClipboardPaste('a'.repeat(81))).toBe(true);

    // Leading-dash text is protected by `--` option terminator
    const typeArgs = buildLinuxTypeArgs('--clearmodifiers -evil');
    expect(typeArgs).toEqual(['type', '--clearmodifiers', '--delay', '4', '--', '--clearmodifiers -evil']);

    // Window search escapes regex metacharacters and adds `--` terminator
    const searchArgs = buildLinuxWindowSearchArgs('--name (Chrome).*');
    expect(searchArgs).toEqual(['search', '--onlyvisible', '--name', '--', '--name \\(Chrome\\)\\.\\*']);

    // Launch validation across Linux and macOS
    expect(buildLinuxLaunchCommand('https://libredive.dev')).toMatchObject({
      kind: 'open_url',
      command: 'xdg-open',
      args: ['https://libredive.dev'],
    });
    expect(() => buildLinuxLaunchCommand('--help')).toThrow(/must not start with "-"/i);
    expect(() => buildLinuxLaunchCommand('file:///etc/passwd')).toThrow(/disallowed URI scheme/i);
    expect(() => buildMacOsLaunchArgs('-a Evil')).toThrow(/must not start with "-"/i);
    expect(() => buildMacOsLaunchArgs('applescript://evil')).toThrow(/disallowed URI scheme/i);
    expect(buildMacOsLaunchArgs('https://libredive.dev')).toEqual({
      args: ['--', 'https://libredive.dev'],
      actionKind: 'open_url',
    });
  });
});

describe('Wave 16 Native Helper Source Invariants (Magic Tag, WDA, Surrogate Pairs, DPI)', () => {
  it('verifies AGENT_EVENT_MAGIC, WDA_EXCLUDEFROMCAPTURE, DPI awareness v2, and Unicode handling in native scripts', () => {
    const macPaths = resolveMacOsNativeHelperPaths();
    const winPaths = resolveWindowsNativeHelperPaths();
    const atspiPath = resolve(dirname(fileURLToPath(import.meta.url)), '../platforms/atspi_dump.py');
    const magicHex = `0x${AGENT_EVENT_MAGIC.toString(16).toUpperCase()}`;

    const macCg = readFileSync(macPaths.cgEventSwift, 'utf8');
    expect(macCg).toContain(`let AGENT_EVENT_MAGIC: Int64 = ${magicHex}`);
    expect(macCg).toContain('.eventSourceUserData');
    expect(macCg).toContain('postToPid');
    expect(macCg).toContain('--text-stdin');
    // Surrogate-pair split guard + real Return/Tab virtual keys
    expect(macCg).toContain('0xD800 && lastUnit <= 0xDBFF');
    expect(macCg).toContain('sendVirtualKey(36');
    expect(macCg).toContain('sendVirtualKey(48');

    const winSend = readFileSync(winPaths.sendInputPs1, 'utf8');
    expect(winSend).toContain(`AGENT_EVENT_MAGIC = ${magicHex}UL`);
    expect(winSend).toContain('dwExtraInfo = new UIntPtr(AGENT_EVENT_MAGIC)');
    expect(winSend).toContain(`WDA_EXCLUDEFROMCAPTURE = 0x${WDA_EXCLUDEFROMCAPTURE.toString(16)}`);
    expect(winSend).toContain('SetWindowDisplayAffinity');
    expect(winSend).toContain('SetProcessDpiAwarenessContext');
    expect(winSend).toContain('VK_RETURN');
    expect(winSend).toContain('VK_TAB');
    expect(winSend).toContain('$TextStdin');
    expect(winSend).toContain("((hiWord & 0xFFFF) << 16)");

    const winUia = readFileSync(winPaths.uiaHelperPs1, 'utf8');
    expect(winUia).toContain('SetProcessDpiAwarenessContext');
    expect(winUia).toContain('IsPassword');
    expect(winUia).toContain('GetDpiForMonitor');

    const atspiPy = readFileSync(atspiPath, 'utf8');
    expect(atspiPy).toContain('Atspi');
    expect(atspiPy).toContain('password text');
    expect(atspiPy).toContain('not is_sensitive');
  });
});

describe('Wave 16 HiDPI Multi-Monitor Math & Permission-Denied Diagnostics', () => {
  const mixedDpiDisplays: DisplayInfo[] = [
    {
      id: 'top-left-125',
      name: 'Top-Left 125%',
      primary: false,
      bounds: { x: -1536, y: -864, width: 1536, height: 864 },
      workArea: { x: -1536, y: -864, width: 1536, height: 832 },
      physicalBounds: { x: -1920, y: -1080, width: 1920, height: 1080 },
      dpiScale: 1.25,
      rotation: 0,
      connected: true,
    },
    {
      id: 'primary-250',
      name: 'Primary 4K 250%',
      primary: true,
      bounds: { x: 0, y: 0, width: 1536, height: 864 },
      workArea: { x: 0, y: 0, width: 1536, height: 824 },
      physicalBounds: { x: 0, y: 0, width: 3840, height: 2160 },
      dpiScale: 2.5,
      rotation: 0,
      connected: true,
    },
  ];

  it('handles negative offsets, fractional 1.25x/2.5x DPI round-trips, clamping, and NaN/Infinity guards', () => {
    const left = mixedDpiDisplays[0]!;
    const primary = mixedDpiDisplays[1]!;

    expect(resolveDisplayForPoint(-768, -432, mixedDpiDisplays)?.id).toBe('top-left-125');
    expect(resolveDisplayForPoint(Number.NaN, 100, mixedDpiDisplays)).toBeNull();
    expect(resolveDisplayForPoint(100, Number.POSITIVE_INFINITY, mixedDpiDisplays)).toBeNull();

    // Negative origin 1.25x round-trip
    const physLeft = logicalToPhysical({ x: -1136, y: -464 }, left); // +400, +400 logical -> +500, +500 phys
    expect(physLeft).toEqual({ x: -1420, y: -580 });
    expect(physicalToLogical(physLeft, left)).toEqual({ x: -1136, y: -464 });

    // Primary 2.5x rect conversion
    expect(logicalRectToPhysical({ x: 100, y: 200, width: 300, height: 100 }, primary)).toEqual({
      x: 250,
      y: 500,
      width: 750,
      height: 250,
    });

    // Clamping strictly inside negative monitor bounds
    expect(clampPointToDisplay({ x: -5000, y: 9999 }, left)).toEqual({ x: -1536, y: -1 });
    expect(() => logicalToPhysical({ x: Number.NaN, y: 0 }, primary)).toThrow(RangeError);
    expect(() => physicalToLogical({ x: 0, y: Number.NEGATIVE_INFINITY }, primary)).toThrow(RangeError);
  });

  it('produces actionable permission-denied diagnostics across macOS, Windows, and Linux', () => {
    const macDenied = formatMacOsPermissionDiagnostics({ screen: false, accessibility: false });
    expect(macDenied.some((n) => n.includes('Accessibility') && n.includes('tccutil'))).toBe(true);
    expect(macDenied.some((n) => n.includes('Screen Recording'))).toBe(true);

    const winUipi = formatWindowsPermissionDiagnostics({
      helpersReady: true,
      uipiElevatedTarget: true,
    });
    expect(winUipi.some((n) => n.includes('UIPI') && n.includes('Administrator'))).toBe(true);

    const linuxWayland = formatLinuxPermissionDiagnostics({
      display: '',
      waylandDisplay: 'wayland-0',
      hasFfmpeg: false,
      hasXdotool: false,
      hasPython: true,
      hasXclip: false,
      displayReachable: false,
    });
    expect(linuxWayland.some((n) => n.includes('Wayland') && n.includes('XWayland'))).toBe(true);
    expect(linuxWayland.some((n) => n.includes('ffmpeg'))).toBe(true);
    expect(linuxWayland.some((n) => n.includes('xdotool'))).toBe(true);
    expect(linuxWayland.some((n) => n.includes('xclip'))).toBe(true);

    const linuxXhost = formatLinuxPermissionDiagnostics({
      display: ':0',
      hasFfmpeg: true,
      hasXdotool: true,
      hasPython: true,
      displayReachable: false,
      displayError: 'Authorization required',
    });
    expect(linuxXhost.some((n) => n.includes('XAUTHORITY') && n.includes('Authorization required'))).toBe(true);
  });
});
