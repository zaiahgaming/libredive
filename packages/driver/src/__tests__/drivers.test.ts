import { describe, expect, it } from 'vitest';
import { AGENT_EVENT_MAGIC } from '@libredive/shared';
import {
  BLACKOUT_FILL_RGBA,
  buildMacOsAxDumpScript,
  buildMacOsCgEventMouseScript,
  buildWindowsUiaDumpScript,
  createDesktopDriver,
  decodePng,
  getPixelRgba,
  LinuxDesktopDriver,
  MacOSDesktopDriver,
  mapKeysToXdotoolCombo,
  parseCdpAxNodes,
  SimulatedDesktopDriver,
  WDA_EXCLUDEFROMCAPTURE,
  WindowsDesktopDriver,
} from '../index.js';

describe('SimulatedDesktopDriver end-to-end virtual desktop', () => {
  it('captures PNG frames with automatic password blackout masking and tracks diffRatio', async () => {
    const driver = new SimulatedDesktopDriver({ width: 1280, height: 800 });

    const frame1 = await driver.captureFrame();
    expect(frame1.width).toBe(1280);
    expect(frame1.height).toBe(800);
    expect(frame1.redactedZones.length).toBeGreaterThanOrEqual(1); // default password element redacted

    const decoded = decodePng(Buffer.from(frame1.base64, 'base64'));
    // Master Password element at (180, 200, 260, 36) must be masked in solid #0A0B0E
    expect(getPixelRgba(decoded, 220, 215)).toEqual(BLACKOUT_FILL_RGBA);

    // Consecutive idle capture has 0 diffRatio
    const frame2 = await driver.captureFrame();
    expect(frame2.diffRatio).toBe(0);
  });

  it('executes accessibility, input, whitelist, takeover, and kill-switch flows cleanly', async () => {
    const driver = new SimulatedDesktopDriver({ mouseSpeed: 'fast' });

    const tree = await driver.getAccessibilityTree();
    expect(tree.length).toBe(4);
    const pw = tree.find((e) => e.role === 'password');
    expect(pw?.isSensitive).toBe(true);
    expect(pw?.value).toBeUndefined();

    // Invoke textfield setValue & typeText
    const setRes = await driver.invokeElement(1, 'setValue', 'hello');
    expect(setRes.ok).toBe(true);
    await driver.typeText(' world');
    const updatedTree = await driver.getAccessibilityTree();
    expect(updatedTree.find((e) => e.id === 1)?.value).toBe('hello world');

    // Click and drag update virtual cursor without triggering takeover
    const takeoverEvents: string[] = [];
    driver.onPhysicalTakeover((ev) => takeoverEvents.push(ev.reason));
    await driver.click(300, 220);
    expect(await driver.getCursorPosition()).toEqual({ x: 300, y: 220 });
    expect(takeoverEvents).toHaveLength(0);

    // Whitelisted ConfirmWindow click does NOT trigger takeover
    driver.setTakeoverWhitelistRects([{ x: 450, y: 300, width: 380, height: 210 }]);
    expect(driver.simulateHumanPointer(520, 380, Date.now() + 500)).toBeNull();
    expect(takeoverEvents).toHaveLength(0);

    // Double-Esc triggers kill switch and calls releaseAllHeldInputs()
    driver.simulateHumanKey('Escape', 1000);
    const esc2 = driver.simulateHumanKey('Escape', 1300);
    expect(esc2?.reason).toBe('double-esc');
    expect(driver.getHeldInputsReleasedCount()).toBe(1);
  });
});

describe('CDP A11y parser and cross-platform driver contracts', () => {
  it('parses Chrome CDP Accessibility.getFullAXTree nodes and redacts password inputs', () => {
    const bounds = new Map([
      [101, { x: 20, y: 40, width: 120, height: 36 }],
      [102, { x: 20, y: 90, width: 220, height: 32 }],
      [103, { x: 20, y: 140, width: 220, height: 32 }],
    ]);

    const elements = parseCdpAxNodes(
      [
        {
          nodeId: 'n1',
          role: { value: 'button' },
          name: { value: 'Submit' },
          backendDOMNodeId: 101,
        },
        {
          nodeId: 'n2',
          role: { value: 'textbox' },
          name: { value: 'Email' },
          value: { value: 'user@example.com' },
          backendDOMNodeId: 102,
        },
        {
          nodeId: 'n3',
          role: { value: 'textbox' },
          name: { value: 'Password' },
          value: { value: 'super-secret-123' },
          properties: [{ name: 'type', value: { value: 'password' } }],
          backendDOMNodeId: 103,
        },
        {
          nodeId: 'n4',
          ignored: true,
          role: { value: 'button' },
          name: { value: 'Hidden' },
          backendDOMNodeId: 101,
        },
      ],
      bounds,
      { viewportOrigin: { x: 100, y: 80 } },
    );

    expect(elements).toHaveLength(3);
    expect(elements[0]).toMatchObject({
      id: 1,
      role: 'button',
      name: 'Submit',
      bounds: { x: 120, y: 120, width: 120, height: 36 },
      isSensitive: false,
    });
    expect(elements[1]?.value).toBe('user@example.com');
    expect(elements[2]).toMatchObject({
      id: 3,
      role: 'password',
      isSensitive: true,
      value: undefined,
    });
  });

  it('stamps AGENT_EVENT_MAGIC on macOS CGEvent and Windows SendInput helpers & maps xdotool keys', () => {
    const macScript = buildMacOsCgEventMouseScript({
      x: 250,
      y: 350,
      action: 'click',
      targetPid: 4242,
    });
    expect(macScript).toContain(String(AGENT_EVENT_MAGIC));
    expect(macScript).toContain('CGEventPostToPid(4242');

    const macAx = buildMacOsAxDumpScript();
    expect(macAx).toContain('AXSecureTextField');

    const winUia = buildWindowsUiaDumpScript();
    expect(winUia).toContain('System.Windows.Automation');
    expect(WDA_EXCLUDEFROMCAPTURE).toBe(0x11);

    expect(mapKeysToXdotoolCombo(['ctrl', 'shift', 'enter'])).toBe('Control_L+Shift_L+Return');
  });

  it('selects correct driver implementation via createDesktopDriver factory', () => {
    expect(createDesktopDriver({ platform: 'sandbox' })).toBeInstanceOf(SimulatedDesktopDriver);
    expect(createDesktopDriver({ platform: 'linux', linux: { display: ':100' } })).toBeInstanceOf(
      LinuxDesktopDriver,
    );
    expect(createDesktopDriver({ platform: 'darwin' })).toBeInstanceOf(MacOSDesktopDriver);
    expect(createDesktopDriver({ platform: 'win32' })).toBeInstanceOf(WindowsDesktopDriver);
  });
});
