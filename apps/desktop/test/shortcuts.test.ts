import { describe, expect, it, vi } from 'vitest';
import {
  buildTrayMenuTemplate,
  createTrayIconSvgDataUrl,
  DoubleEscDetector,
  getDefaultShortcutsForPlatform,
  normalizeAccelerator,
  ShortcutAndTrayManager,
  type GlobalShortcutApiLike,
  type ShortcutCallbacks,
} from '../src/main/shortcuts.js';

describe('Global Shortcuts & Tray Mapping', () => {
  it('selects canonical platform shortcuts (Control+Space on macOS, Control+Shift+Space on Win/Linux)', () => {
    expect(getDefaultShortcutsForPlatform('darwin')).toMatchObject({
      open: 'Control+Space',
      toggleVoice: 'CommandOrControl+D',
      emergencyStop: 'CommandOrControl+Shift+.',
    });

    expect(getDefaultShortcutsForPlatform('win32')).toMatchObject({
      open: 'Control+Shift+Space',
      toggleVoice: 'CommandOrControl+D',
      emergencyStop: 'CommandOrControl+Shift+.',
    });

    expect(getDefaultShortcutsForPlatform('linux')).toMatchObject({
      open: 'Control+Shift+Space',
      toggleVoice: 'CommandOrControl+D',
      emergencyStop: 'CommandOrControl+Shift+.',
    });
  });

  it('normalizes macOS glyphs and human-readable accelerator strings cleanly', () => {
    expect(normalizeAccelerator('⌃Space', 'darwin')).toBe('Control+Space');
    expect(normalizeAccelerator('⌘D', 'darwin')).toBe('CommandOrControl+D');
    expect(normalizeAccelerator('Ctrl+Shift+Space', 'linux')).toBe('Control+Shift+Space');
    expect(normalizeAccelerator('opt+space', 'darwin')).toBe('Alt+Space');
    expect(normalizeAccelerator('cmd+shift+esc', 'darwin')).toBe('Command+Shift+Escape');
    expect(normalizeAccelerator('', 'linux')).toBe('Control+Shift+Space');
  });

  it('detects Double-Escape emergency stop within the 1000ms window', () => {
    const detector = new DoubleEscDetector(1000);
    expect(detector.recordEscape(1000)).toBe(false);
    expect(detector.recordEscape(2500)).toBe(false); // outside 1000ms window -> resets baseline
    expect(detector.recordEscape(3100)).toBe(true); // 600ms after 2500 -> triggered!
    expect(detector.recordEscape(3200)).toBe(false); // cleared after trigger
  });

  it('builds the complete LibreDive tray menu with mode radio buttons and callbacks', () => {
    const callbacks: ShortcutCallbacks = {
      onToggleHud: vi.fn(),
      onToggleVoice: vi.fn(),
      onEmergencyStop: vi.fn(),
      onSetControlMode: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenOnboarding: vi.fn(),
      onOpenTimeline: vi.fn(),
      onOpenShortcuts: vi.fn(),
      onQuit: vi.fn(),
    };

    const menu = buildTrayMenuTemplate(
      {
        hudVisible: true,
        controlMode: 'guide',
        daemonConnected: true,
        openShortcut: 'Control+Shift+Space',
      },
      callbacks,
    );

    const labels = menu.filter((item) => item.label).map((item) => item.label);
    expect(labels).toContain('Hide Skydive');
    expect(labels).toContain('Guide Mode (Read-Only)');
    expect(labels).toContain('Act Mode');
    expect(labels).toContain('Setup Wizard');
    expect(labels).toContain('Timeline & Routines');
    expect(labels).toContain('Keyboard Shortcuts');
    expect(labels).toContain('Settings…');
    expect(labels).toContain('Emergency Stop');
    expect(labels).toContain('Quit LibreDive');

    const guideItem = menu.find((item) => item.label === 'Guide Mode (Read-Only)');
    const actItem = menu.find((item) => item.label === 'Act Mode');
    expect(guideItem?.checked).toBe(true);
    expect(actItem?.checked).toBe(false);

    // Invoke menu click handlers
    (actItem?.click as (() => void) | undefined)?.();
    expect(callbacks.onSetControlMode).toHaveBeenCalledWith('act');

    const wizardItem = menu.find((item) => item.label === 'Setup Wizard');
    (wizardItem?.click as (() => void) | undefined)?.();
    expect(callbacks.onOpenOnboarding).toHaveBeenCalledTimes(1);

    const timelineItem = menu.find((item) => item.label === 'Timeline & Routines');
    (timelineItem?.click as (() => void) | undefined)?.();
    expect(callbacks.onOpenTimeline).toHaveBeenCalledTimes(1);

    const shortcutsItem = menu.find((item) => item.label === 'Keyboard Shortcuts');
    expect(shortcutsItem?.accelerator).toBe('CommandOrControl+/');
    (shortcutsItem?.click as (() => void) | undefined)?.();
    expect(callbacks.onOpenShortcuts).toHaveBeenCalledTimes(1);

    const stopItem = menu.find((item) => item.label === 'Emergency Stop');
    (stopItem?.click as (() => void) | undefined)?.();
    expect(callbacks.onEmergencyStop).toHaveBeenCalledWith('tray-menu');
  });

  it('generates a valid base64 SVG tray icon data URL using the 6-lobed Skydive cloud', () => {
    const dataUrl = createTrayIconSvgDataUrl(false);
    expect(dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);
    const decoded = Buffer.from(dataUrl.split(',')[1]!, 'base64').toString('utf8');
    expect(decoded).toContain('viewBox="107 108 809 809"');
    expect(decoded).toContain('fill-rule="evenodd"');
  });

  it('dynamically re-registers openShortcut on Settings update and gracefully falls back if OS rejects chord', async () => {
    const callbacks: ShortcutCallbacks = {
      onToggleHud: vi.fn(),
      onToggleVoice: vi.fn(),
      onEmergencyStop: vi.fn(),
      onSetControlMode: vi.fn(),
      onOpenSettings: vi.fn(),
      onQuit: vi.fn(),
    };

    const registered = new Map<string, () => void>();
    const rejectedChords = new Set<string>(['Super+L']);

    const fakeGlobalShortcut: GlobalShortcutApiLike = {
      register: vi.fn((accel: string, cb: () => void) => {
        if (rejectedChords.has(accel)) {
          return false;
        }
        registered.set(accel, cb);
        return true;
      }),
      unregister: vi.fn((accel: string) => {
        registered.delete(accel);
      }),
    };

    const manager = new ShortcutAndTrayManager(callbacks, {
      platform: 'linux',
      globalShortcut: fakeGlobalShortcut,
    });

    await manager.registerShortcuts();
    expect(manager.getOpenShortcut()).toBe('Control+Shift+Space');
    expect(registered.has('Control+Shift+Space')).toBe(true);

    // 1. Valid new chord from Hotkey Recorder ("Alt+K") succeeds & unregisters previous
    const okRes = await manager.rebindOpenShortcut('Alt+K');
    expect(okRes).toEqual({
      ok: true,
      requestedShortcut: 'Alt+K',
      activeShortcut: 'Alt+K',
      fellBack: false,
    });
    expect(manager.getOpenShortcut()).toBe('Alt+K');
    expect(registered.has('Control+Shift+Space')).toBe(false);
    expect(registered.has('Alt+K')).toBe(true);

    // Triggering the new chord invokes onToggleHud with the updated shortcut
    registered.get('Alt+K')?.();
    expect(callbacks.onToggleHud).toHaveBeenCalledWith('Alt+K');

    // 2. OS-rejected chord ("Super+L") gracefully falls back to previous working shortcut ("Alt+K")
    const failRes = await manager.rebindOpenShortcut('Super+L');
    expect(failRes).toEqual({
      ok: false,
      requestedShortcut: 'Super+L',
      activeShortcut: 'Alt+K',
      fellBack: true,
    });
    expect(manager.getOpenShortcut()).toBe('Alt+K');
    expect(registered.has('Alt+K')).toBe(true);
    expect(registered.has('Super+L')).toBe(false);

    await manager.dispose();
    expect(registered.size).toBe(0);
  });
});
