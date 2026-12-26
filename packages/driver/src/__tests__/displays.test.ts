import { describe, expect, it } from 'vitest';
import {
  computeVirtualDesktopBounds,
  logicalRectToPhysical,
  logicalToPhysical,
  parseMacOsDisplays,
  parseWindowsDisplays,
  parseXrandrDisplays,
  physicalToLogical,
  resolveDisplayForPoint,
  SimulatedDesktopDriver,
  type DisplayInfo,
} from '../index.js';

const SAMPLE_XRANDR_OUTPUT = `
Screen 0: minimum 320 x 200, current 5560 x 1920, maximum 16384 x 16384
DP-1 connected primary 2560x1440+0+0 (normal left inverted right x axis y axis) 597mm x 336mm
   2560x1440     59.95 + 144.00*
   1920x1080     60.00
eDP-1 connected 3840x2160+2560+0 (normal left inverted right x axis y axis) 344mm x 194mm
   3840x2160     60.00*+
HDMI-1 connected 1080x1920-1080+0 left (normal left inverted right x axis y axis) 527mm x 296mm
   1920x1080     60.00*+
DP-2 disconnected (normal left inverted right x axis y axis)
`;

describe('platforms/displays multi-monitor & High-DPI topology', () => {
  it('parses Linux xrandr --query output including primary, HiDPI scale, negative offsets, and rotation', () => {
    const displays = parseXrandrDisplays(SAMPLE_XRANDR_OUTPUT);
    expect(displays).toHaveLength(3);

    const dp1 = displays.find((d) => d.id === 'DP-1')!;
    expect(dp1.primary).toBe(true);
    expect(dp1.dpiScale).toBe(1);
    expect(dp1.bounds).toEqual({ x: 0, y: 0, width: 2560, height: 1440 });
    expect(dp1.physicalBounds).toEqual({ x: 0, y: 0, width: 2560, height: 1440 });
    expect(dp1.refreshRateHz).toBe(144);
    expect(dp1.rotation).toBe(0);

    // 3840px across 344mm (~283 PPI) auto-snaps to 2x HiDPI
    const edp1 = displays.find((d) => d.id === 'eDP-1')!;
    expect(edp1.primary).toBe(false);
    expect(edp1.dpiScale).toBe(2);
    expect(edp1.physicalBounds).toEqual({ x: 2560, y: 0, width: 3840, height: 2160 });
    expect(edp1.bounds).toEqual({ x: 1280, y: 0, width: 1920, height: 1080 });
    expect(edp1.refreshRateHz).toBe(60);

    // Rotated portrait left monitor with negative X offset
    const hdmi1 = displays.find((d) => d.id === 'HDMI-1')!;
    expect(hdmi1.rotation).toBe(270);
    expect(hdmi1.bounds.x).toBe(-1080);
    expect(hdmi1.bounds.width).toBe(1080);
    expect(hdmi1.bounds.height).toBe(1920);
  });

  it('parses macOS SPDisplaysDataType JSON and NSScreen descriptor arrays', () => {
    const spJson = JSON.stringify({
      SPDisplaysDataType: [
        {
          spdisplays_ndrvs: [
            {
              _name: 'Color LCD',
              _spdisplays_displayID: '1',
              _spdisplays_pixels: '3024 x 1964',
              _spdisplays_resolution: '1512 x 982 @ 120.00Hz',
              spdisplays_main: 'spdisplays_yes',
              spdisplays_retina: 'spdisplays_yes',
            },
            {
              _name: 'Studio Display',
              _spdisplays_displayID: '2',
              _spdisplays_pixels: '5120 x 2880',
              _spdisplays_resolution: '2560 x 1440 @ 60.00Hz',
              spdisplays_retina: 'spdisplays_yes',
            },
          ],
        },
      ],
    });

    const spDisplays = parseMacOsDisplays(spJson);
    expect(spDisplays).toHaveLength(2);
    expect(spDisplays[0]).toMatchObject({
      id: '1',
      name: 'Color LCD',
      primary: true,
      dpiScale: 2,
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      physicalBounds: { x: 0, y: 0, width: 3024, height: 1964 },
      refreshRateHz: 120,
    });
    expect(spDisplays[1]).toMatchObject({
      id: '2',
      name: 'Studio Display',
      primary: false,
      dpiScale: 2,
      bounds: { x: 1512, y: 0, width: 2560, height: 1440 },
      physicalBounds: { x: 3024, y: 0, width: 5120, height: 2880 },
    });

    // NSScreen format with negative left monitor
    const nsDisplays = parseMacOsDisplays([
      {
        id: 'main',
        name: 'Built-in Retina',
        primary: true,
        frame: { x: 0, y: 0, width: 1728, height: 1117 },
        visibleFrame: { x: 0, y: 38, width: 1728, height: 1079 },
        backingScaleFactor: 2,
      },
      {
        id: 'left-ext',
        name: 'Dell 4K',
        primary: false,
        frame: { x: -1920, y: 0, width: 1920, height: 1080 },
        backingScaleFactor: 1.5,
      },
    ]);
    expect(nsDisplays).toHaveLength(2);
    expect(nsDisplays[1]?.bounds.x).toBe(-1920);
    expect(nsDisplays[1]?.physicalBounds.width).toBe(2880);
  });

  it('parses Windows .NET Screen.AllScreens JSON (single object and multi-monitor array)', () => {
    const multiWinJson = JSON.stringify([
      {
        DeviceName: '\\\\.\\DISPLAY1',
        Primary: true,
        Bounds: { X: 0, Y: 0, Width: 1920, Height: 1080 },
        WorkingArea: { X: 0, Y: 0, Width: 1920, Height: 1040 },
        DpiX: 144, // 150% Windows scaling
      },
      {
        DeviceName: '\\\\.\\DISPLAY2',
        Primary: false,
        Bounds: { X: 1920, Y: 0, Width: 2560, Height: 1440 },
        WorkingArea: { X: 1920, Y: 0, Width: 2560, Height: 1400 },
        DpiScale: 1.25,
      },
    ]);

    const displays = parseWindowsDisplays(multiWinJson);
    expect(displays).toHaveLength(2);
    expect(displays[0]).toMatchObject({
      id: '\\\\.\\DISPLAY1',
      primary: true,
      dpiScale: 1.5,
      physicalBounds: { x: 0, y: 0, width: 2880, height: 1620 },
    });
    expect(displays[1]).toMatchObject({
      id: '\\\\.\\DISPLAY2',
      primary: false,
      dpiScale: 1.25,
      physicalBounds: { x: 2400, y: 0, width: 3200, height: 1800 },
    });

    // Single PowerShell object (non-array)
    const single = parseWindowsDisplays({
      DeviceName: '\\\\.\\DISPLAY1',
      Primary: true,
      Bounds: { X: 0, Y: 0, Width: 1280, Height: 720 },
    });
    expect(single).toHaveLength(1);
    expect(single[0]?.dpiScale).toBe(1);
  });

  it('resolves displays for points across negative/adjacent boundaries and converts logical <-> physical coordinates accurately', () => {
    const displays: DisplayInfo[] = [
      {
        id: 'left-1080p',
        name: 'Left Monitor',
        primary: false,
        bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
        workArea: { x: -1920, y: 0, width: 1920, height: 1040 },
        physicalBounds: { x: -1920, y: 0, width: 1920, height: 1080 },
        dpiScale: 1,
        rotation: 0,
        connected: true,
      },
      {
        id: 'primary-retina',
        name: 'Primary Retina',
        primary: true,
        bounds: { x: 0, y: 0, width: 1512, height: 982 },
        workArea: { x: 0, y: 32, width: 1512, height: 950 },
        physicalBounds: { x: 0, y: 0, width: 3024, height: 1964 },
        dpiScale: 2,
        rotation: 0,
        connected: true,
      },
      {
        id: 'right-4k',
        name: 'Right 4K',
        primary: false,
        bounds: { x: 1512, y: 0, width: 2560, height: 1440 },
        workArea: { x: 1512, y: 0, width: 2560, height: 1400 },
        physicalBounds: { x: 3024, y: 0, width: 3840, height: 2160 },
        dpiScale: 1.5,
        rotation: 0,
        connected: true,
      },
    ];

    // Left monitor negative X
    expect(resolveDisplayForPoint(-500, 400, displays)?.id).toBe('left-1080p');
    // Shared seam x=0 belongs to primary [0, 1512)
    expect(resolveDisplayForPoint(0, 500, displays)?.id).toBe('primary-retina');
    // Shared seam x=1512 belongs to right monitor [1512, 4072)
    expect(resolveDisplayForPoint(1512, 500, displays)?.id).toBe('right-4k');
    // Dead corner below primary (x=500, y=1200) -> null by default, nearest when requested
    expect(resolveDisplayForPoint(500, 1200, displays)).toBeNull();
    expect(
      resolveDisplayForPoint(500, 1200, displays, { fallbackToNearest: true })?.id,
    ).toBe('primary-retina');

    // Logical <-> Physical conversion on Retina 2x primary
    const primary = displays[1]!;
    const physPrimary = logicalToPhysical({ x: 300, y: 200 }, primary);
    expect(physPrimary).toEqual({ x: 600, y: 400 });
    expect(physicalToLogical(physPrimary, primary)).toEqual({ x: 300, y: 200 });

    // Logical <-> Physical conversion on offset 1.5x right monitor
    const right = displays[2]!;
    const physRight = logicalToPhysical({ x: 1712, y: 400 }, right); // +200 logical X -> +300 phys X from 3024
    expect(physRight).toEqual({ x: 3324, y: 600 });
    expect(physicalToLogical(physRight, right)).toEqual({ x: 1712, y: 400 });

    expect(logicalRectToPhysical({ x: 1612, y: 100, width: 200, height: 100 }, right)).toEqual({
      x: 3174,
      y: 150,
      width: 300,
      height: 150,
    });

    // Virtual desktop bounding box spans [-1920..4072] x [0..1440]
    expect(computeVirtualDesktopBounds(displays)).toEqual({
      x: -1920,
      y: 0,
      width: 5992,
      height: 1440,
    });
  });

  it('supports multi-display topology inside SimulatedDesktopDriver', () => {
    const dualDisplays: DisplayInfo[] = [
      {
        id: 'sim-main',
        name: 'Main Retina',
        primary: true,
        bounds: { x: 0, y: 0, width: 1280, height: 800 },
        workArea: { x: 0, y: 28, width: 1280, height: 772 },
        physicalBounds: { x: 0, y: 0, width: 2560, height: 1600 },
        dpiScale: 2,
        rotation: 0,
        connected: true,
      },
      {
        id: 'sim-side',
        name: 'Side 1080p',
        primary: false,
        bounds: { x: 1280, y: 0, width: 1920, height: 1080 },
        workArea: { x: 1280, y: 0, width: 1920, height: 1080 },
        physicalBounds: { x: 2560, y: 0, width: 1920, height: 1080 },
        dpiScale: 1,
        rotation: 0,
        connected: true,
      },
    ];

    const driver = new SimulatedDesktopDriver({ displays: dualDisplays });
    expect(driver.getDisplays()).toHaveLength(2);
    expect(driver.resolveDisplayAt({ x: 400, y: 300 })?.id).toBe('sim-main');
    expect(driver.resolveDisplayAt({ x: 1600, y: 300 })?.id).toBe('sim-side');
    expect(driver.toPhysicalPoint({ x: 400, y: 300 })).toEqual({ x: 800, y: 600 });
    expect(driver.toPhysicalPoint({ x: 1600, y: 300 })).toEqual({ x: 2880, y: 300 });
  });
});
