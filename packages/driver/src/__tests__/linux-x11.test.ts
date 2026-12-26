import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BLACKOUT_FILL_RGBA,
  decodePng,
  getPixelRgba,
  LinuxDesktopDriver,
} from '../index.js';

const execFileAsync = promisify(execFile);

async function hasBinary(bin: string): Promise<boolean> {
  try {
    await execFileAsync('which', [bin], { timeout: 1000 });
    return true;
  } catch {
    return false;
  }
}

async function isDisplayReady(display: string): Promise<boolean> {
  try {
    await execFileAsync('xdotool', ['getdisplaygeometry'], {
      env: { ...process.env, DISPLAY: display },
      timeout: 1500,
    });
    return true;
  } catch {
    return false;
  }
}

const isLinux = process.platform === 'linux';
const TEST_DISPLAY = ':100';

describe.skipIf(!isLinux)('LinuxDesktopDriver real X11 Xvfb :100 smoke test', () => {
  let xvfbProc: ChildProcess | null = null;
  let x11Available = false;
  let driver: LinuxDesktopDriver;

  beforeAll(async () => {
    const [hasXvfb, hasFfmpeg, hasXdotool] = await Promise.all([
      hasBinary('Xvfb'),
      hasBinary('ffmpeg'),
      hasBinary('xdotool'),
    ]);
    if (!hasFfmpeg || !hasXdotool) {
      return;
    }

    if (await isDisplayReady(TEST_DISPLAY)) {
      x11Available = true;
    } else if (hasXvfb) {
      // Dedicated Xvfb :100 so we NEVER collide with VM's existing :99 display
      xvfbProc = spawn(
        'Xvfb',
        [
          TEST_DISPLAY,
          '-screen',
          '0',
          '1280x800x24',
          '+extension',
          'COMPOSITE',
          '+extension',
          'RANDR',
          '-ac',
          '-noreset',
        ],
        { stdio: 'ignore' },
      );

      for (let attempt = 0; attempt < 25; attempt += 1) {
        if (await isDisplayReady(TEST_DISPLAY)) {
          x11Available = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    driver = new LinuxDesktopDriver({
      display: TEST_DISPLAY,
      mouseSpeed: 'fast',
      enableCdpBridge: false,
    });
  }, 15_000);

  afterAll(async () => {
    driver?.stopTakeoverMonitor();
    if (xvfbProc && !xvfbProc.killed) {
      xvfbProc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 150));
    }
  });

  it('captures a real PNG frame on Xvfb :100, applies blackout mask, and moves/verifies cursor coordinates', async () => {
    if (!x11Available) {
      return;
    }

    const perms = await driver.checkPermissions();
    expect(perms.screen).toBe(true);
    expect(perms.accessibility).toBe(true);

    // 1. Capture a real frame from Xvfb :100 via ffmpeg x11grab with a blackout region
    const frame = await driver.captureFrame({
      blackoutZones: [
        {
          id: 'x11-smoke-mask',
          kind: 'region',
          label: 'Smoke Mask',
          rect: { x: 40, y: 40, width: 120, height: 80 },
          enabled: true,
        },
      ],
    });

    expect(frame.width).toBe(1280);
    expect(frame.height).toBe(800);
    expect(frame.logicalWidth).toBe(1280);
    expect(frame.logicalHeight).toBe(800);
    expect(frame.dHash).toHaveLength(16);
    expect(frame.lumaGrid64x36?.length).toBe(64 * 36);
    expect(frame.redactedZones).toHaveLength(1);

    const decoded = decodePng(Buffer.from(frame.base64, 'base64'));
    expect(decoded.width).toBe(1280);
    expect(decoded.height).toBe(800);
    expect(getPixelRgba(decoded, 80, 70)).toEqual(BLACKOUT_FILL_RGBA);

    // 2. Move mouse to (320, 240) and verify exact X11 cursor coordinates
    const move1 = await driver.moveCursor(320, 240);
    expect(move1.ok).toBe(true);
    const pos1 = await driver.getCursorPosition();
    expect(pos1).toEqual({ x: 320, y: 240 });

    // 3. Move mouse to (640, 480) via instant speed and verify
    driver.setMouseSpeed('instant');
    const move2 = await driver.moveCursor(640, 480);
    expect(move2.ok).toBe(true);
    const pos2 = await driver.getCursorPosition();
    expect(pos2).toEqual({ x: 640, y: 480 });

    // 4. Click and verify accessibility + releaseAllHeldInputs succeed cleanly
    const clickRes = await driver.click(640, 480);
    expect(clickRes.ok).toBe(true);

    const axTree = await driver.getAccessibilityTree();
    expect(Array.isArray(axTree)).toBe(true);

    await expect(driver.releaseAllHeldInputs()).resolves.toBeUndefined();
  }, 15_000);
});
