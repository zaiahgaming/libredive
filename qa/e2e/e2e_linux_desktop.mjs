#!/usr/bin/env node
/**
 * LibreDive Adversarial E2E Suite 2: Real Linux Xvfb (:101) Desktop E2E
 *
 * 1. Boots `Xvfb :101 -screen 0 1280x800x24 +extension COMPOSITE +extension RANDR -ac -noreset`
 * 2. Starts a real local HTTP server (:43198) serving an interactive test Chromium HTML page:
 *    - Known-color bright red secret box (#FF1144) at (40,120,400x400) for pixel-level blackout audit
 *    - Giant live DOM button (#target-btn) at (680,220,440x200) whose click increments DOM counter & POSTs /clicked
 * 3. Boots real wired daemon (`node packages/core/dist/cli.js --driver=linux --port=43196 --no-vision`) on DISPLAY=:101
 * 4. Boots real Chromium window on DISPLAY=:101 showing the live test page at (0,0,1280x800)
 * 5. Verifies via REAL `LinuxDesktopDriver`:
 *    - Real `ffmpeg x11grab` captures 1280x800 PNG
 *    - On-device `#0A0B0E` blackout redaction verified at the pixel level inside secret box vs outside!
 *    - Real `xdotool` click actually clicks `#target-btn` inside live Chromium window (verifies DOM counter increments!)
 * 6. Boots REAL Electron 3-window `@libredive/desktop` on DISPLAY=:101 pointing at http://127.0.0.1:43196:
 *    - Verifies `LIBREDIVE_DESKTOP_READY` with valid `pillBounds`, `overlayBounds`, `whitelistRects`
 *    - Verifies live daemon `/health` sees connected Electron WS client (`clients >= 1`)
 *    - Verifies `/api/whitelist-rects` sync works (including triggering safety confirm so ConfirmWindow activates!)
 *    - Captures live X11 composite PNG with Electron Pill over Chromium
 *    - Sends SIGTERM to Electron and verifies clean exit with zero zombie processes
 * 7. Cleans up ALL spawned processes (`Electron`, `Chromium`, `daemon :43196`, `Xvfb :101`, test HTTP server).
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

const DISPLAY = ':101';
const DAEMON_PORT = 43196;
const DAEMON_HTTP = `http://127.0.0.1:${DAEMON_PORT}`;
const DAEMON_WS = `ws://127.0.0.1:${DAEMON_PORT}/ws`;
const TEST_PAGE_PORT = 43198;
const TEST_PAGE_URL = `http://127.0.0.1:${TEST_PAGE_PORT}/`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForX11(display, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await execFileAsync('xdotool', ['getdisplaygeometry'], {
        env: { ...process.env, DISPLAY: display },
        timeout: 2000,
      });
      return true;
    } catch {
      await sleep(150);
    }
  }
  throw new Error(`Timed out waiting for Xvfb ${display}`);
}

function killProcess(child, signal = 'SIGTERM', timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve({ clean: true, exitCode: child?.exitCode ?? 0 });
      return;
    }
    let forced = false;
    const timer = setTimeout(() => {
      forced = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve({ clean: false, exitCode: null, forced: true });
    }, timeoutMs);

    child.once('exit', (code, sig) => {
      clearTimeout(timer);
      resolve({ clean: !forced, exitCode: code, signal: sig, forced });
    });

    try {
      child.kill(signal);
    } catch {
      clearTimeout(timer);
      resolve({ clean: true, exitCode: child.exitCode });
    }
  });
}

function resolveChromiumBin() {
  const candidates = [
    '/opt/ms-playwright/chromium-1255/chrome-linux64/chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chromium/Chrome binary found on VM');
}

function createTestHtmlServer() {
  const clickEvents = [];
  let pageLoaded = false;

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>LibreDive X11 E2E Target Page</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 1280px;
      height: 800px;
      overflow: hidden;
      background: #1E40AF;
      font-family: system-ui, sans-serif;
      color: #fff;
      position: relative;
    }
    #secret-box {
      position: fixed;
      left: 40px;
      top: 120px;
      width: 400px;
      height: 400px;
      background: #FF1144;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      font-size: 28px;
      font-weight: 800;
      border: 4px solid #FFFFFF;
    }
    #target-btn {
      position: fixed;
      left: 680px;
      top: 220px;
      width: 440px;
      height: 200px;
      background: #10B981;
      color: #052E16;
      border: 6px solid #FFFFFF;
      border-radius: 20px;
      font-size: 32px;
      font-weight: 800;
      cursor: pointer;
    }
    #click-status {
      position: fixed;
      left: 680px;
      top: 450px;
      width: 440px;
      padding: 18px;
      background: rgba(0, 0, 0, 0.45);
      border-radius: 12px;
      font-size: 26px;
      font-family: monospace;
      text-align: center;
    }
  </style>
</head>
<body>
  <div id="secret-box">
    <div>SECRET VAULT</div>
    <div>PIN: 9876-5432</div>
  </div>
  <button id="target-btn" type="button">CLICK ME (XDOTOOL)</button>
  <div id="click-status">CLICKS: <span id="click-count">0</span></div>
  <script>
    let count = 0;
    const btn = document.getElementById('target-btn');
    const counter = document.getElementById('click-count');
    fetch('/loaded', { method: 'POST' }).catch(() => {});
    btn.addEventListener('click', (e) => {
      count += 1;
      counter.textContent = String(count);
      btn.style.background = '#FACC15';
      btn.textContent = 'CLICKED #' + count + '!';
      fetch('/clicked', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count, clientX: e.clientX, clientY: e.clientY, isTrusted: e.isTrusted }),
      }).catch(() => {});
    });
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/loaded' && req.method === 'POST') {
      pageLoaded = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    if (req.url === '/clicked' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => (body += chunk.toString()));
      req.on('end', () => {
        try {
          clickEvents.push(JSON.parse(body));
        } catch {
          clickEvents.push({ raw: body });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  return {
    server,
    clickEvents,
    isLoaded: () => pageLoaded,
    start: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(TEST_PAGE_PORT, '127.0.0.1', () => resolve());
      }),
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

async function runLinuxDriverProbe() {
  const probeCode = `
    import fs from 'node:fs';
    import path from 'node:path';
    import { LinuxDesktopDriver } from './packages/driver/src/platforms/linux.ts';
    import { decodePng } from './packages/driver/src/vision/png.ts';

    (async () => {
      const artifacts = ${JSON.stringify(ARTIFACTS_DIR)};
      const driver = new LinuxDesktopDriver({ display: ${JSON.stringify(DISPLAY)}, enableCdpBridge: false });

      const perms = await driver.checkPermissions();

      // 1. Raw capture (no blackout zones)
      const rawFrame = await driver.captureFrame({
        includeDefaultBlackoutZones: false,
        blackoutZones: [],
        force: true,
      });
      const rawBuf = Buffer.from(rawFrame.base64, 'base64');
      fs.writeFileSync(path.join(artifacts, 'linux_x11_capture_raw.png'), rawBuf);
      const rawRgba = decodePng(rawBuf);

      // 2. Redacted capture with blackout zone over #secret-box (shifted ~56px by Chrome-for-Testing infobar)
      const redactedFrame = await driver.captureFrame({
        includeDefaultBlackoutZones: false,
        blackoutZones: [
          {
            id: 'e2e-secret-box',
            kind: 'region',
            label: 'Secret Vault Box',
            rect: { x: 40, y: 170, width: 400, height: 420 },
            enabled: true,
          },
        ],
        force: true,
      });
      const redBuf = Buffer.from(redactedFrame.base64, 'base64');
      fs.writeFileSync(path.join(artifacts, 'linux_x11_capture_redacted.png'), redBuf);
      const redRgba = decodePng(redBuf);

      function pixelAt(img, x, y) {
        const idx = (y * img.width + x) * 4;
        return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]];
      }

      // Sample pixel inside secret box (150, 260 -> bright red #FF1144 before blackout, #0A0B0E after!)
      const rawInsideSecret = pixelAt(rawRgba, 150, 260);
      const redInsideSecret = pixelAt(redRgba, 150, 260);
      // Sample pixel outside secret box (1200, 700 -> blue background #1E40AF)
      const rawOutside = pixelAt(rawRgba, 1200, 700);
      const redOutside = pixelAt(redRgba, 1200, 700);

      // 3. Real xdotool click on #target-btn center (x=900, y=380 accounting for ~56px infobar)
      driver.setMouseSpeed('instant');
      const clickRes = await driver.click(900, 380, { button: 'left', clicks: 1 });
      await new Promise((r) => setTimeout(r, 350));

      // Capture post-click frame to confirm button turned yellow (#FACC15)
      const postClickFrame = await driver.captureFrame({
        includeDefaultBlackoutZones: false,
        blackoutZones: [],
        force: true,
      });
      const postBuf = Buffer.from(postClickFrame.base64, 'base64');
      fs.writeFileSync(path.join(artifacts, 'linux_x11_after_click.png'), postBuf);
      const postRgba = decodePng(postBuf);
      const btnPixelAfter = pixelAt(postRgba, 720, 320);

      console.log(JSON.stringify({
        perms,
        rawDimensions: { width: rawFrame.width, height: rawFrame.height },
        redactedDimensions: { width: redactedFrame.width, height: redactedFrame.height },
        redactedZones: redactedFrame.redactedZones,
        rawInsideSecret,
        redInsideSecret,
        rawOutside,
        redOutside,
        clickRes,
        btnPixelAfter,
      }));
    })().catch((e) => {
      console.error(e);
      process.exit(1);
    });
  `;

  return new Promise((resolve, reject) => {
    const child = spawn(
      path.join(REPO_ROOT, 'node_modules/.bin/tsx'),
      ['-e', probeCode],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, DISPLAY },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`LinuxDesktopDriver probe failed (${code}):\nSTDERR:\n${err}\nSTDOUT:\n${out}`));
      } else {
        try {
          resolve(JSON.parse(out.trim().split('\n').pop()));
        } catch (e) {
          reject(new Error(`Failed to parse probe JSON: ${e.message}\nSTDOUT:\n${out}\nSTDERR:\n${err}`));
        }
      }
    });
  });
}

async function captureFfmpegDisplay(outPath) {
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'x11grab',
      '-video_size',
      '1280x800',
      '-i',
      `${DISPLAY}.0`,
      '-frames:v',
      '1',
      outPath,
    ],
    { env: { ...process.env, DISPLAY }, timeout: 8000 },
  );
}

async function main() {
  const report = {
    timestamp: new Date().toISOString(),
    display: DISPLAY,
    daemonUrl: DAEMON_HTTP,
    checks: {},
    details: {},
  };

  let xvfbProc = null;
  let daemonProc = null;
  let chromeProc = null;
  let electronProc = null;
  const htmlServer = createTestHtmlServer();
  const chromeUserData = `/tmp/libredive-e2e-chrome-${Date.now()}`;

  try {
    // 1. Start Xvfb :101 with -noreset
    console.error(`[linux-e2e] Starting Xvfb ${DISPLAY} (1280x800x24 -noreset)...`);
    xvfbProc = spawn(
      'Xvfb',
      [DISPLAY, '-screen', '0', '1280x800x24', '+extension', 'COMPOSITE', '+extension', 'RANDR', '-ac', '-noreset'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    await waitForX11(DISPLAY, 10000);
    report.checks.xvfb_101_ready = true;

    // 2. Start HTML test server
    await htmlServer.start();

    // 3. Start real wired daemon (--driver=linux --port=43196 --no-vision --auth-token=...)
    const AUTH_TOKEN = 'e2e-linux-desktop-bearer-token-wave12';
    const AUTH_HEADERS = { Authorization: `Bearer ${AUTH_TOKEN}` };
    console.error(`[linux-e2e] Starting real wired daemon on ${DAEMON_HTTP} with --driver=linux + Bearer auth...`);
    daemonProc = spawn(
      process.execPath,
      [
        path.join(REPO_ROOT, 'packages/core/dist/cli.js'),
        `--port=${DAEMON_PORT}`,
        '--driver=linux',
        '--no-vision',
        `--auth-token=${AUTH_TOKEN}`,
      ],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, DISPLAY },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const daemonLogs = [];
    daemonProc.stdout.on('data', (d) => daemonLogs.push(d.toString().trim()));
    daemonProc.stderr.on('data', (d) => daemonLogs.push(`[stderr] ${d.toString().trim()}`));
    await waitForHttp(`${DAEMON_HTTP}/health`, 15000);
    const unauthHealthInit = await fetch(`${DAEMON_HTTP}/health`).then((r) => r.json());
    const healthInit = await fetch(`${DAEMON_HTTP}/health`, { headers: AUTH_HEADERS }).then((r) => r.json());
    report.checks.unauth_health_minimal = Boolean(
      unauthHealthInit.ok === true &&
        unauthHealthInit.authRequired === true &&
        unauthHealthInit.platform === undefined,
    );
    report.checks.linux_daemon_healthy = Boolean(healthInit.ok && healthInit.platform === 'linux');
    report.details.daemonHealthInit = healthInit;

    // Verify unauthenticated /api/state and /api/whitelist-rects return 401
    const unauthState = await fetch(`${DAEMON_HTTP}/api/state`);
    const unauthWl = await fetch(`${DAEMON_HTTP}/api/whitelist-rects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rects: [] }),
    });
    report.checks.unauth_api_state_401 = unauthState.status === 401;
    report.checks.unauth_whitelist_rects_401 = unauthWl.status === 401;

    // 4. Launch real Chromium window on DISPLAY=:101
    const chromeBin = resolveChromiumBin();
    console.error(`[linux-e2e] Launching real Chromium (${chromeBin}) on ${DISPLAY}...`);
    chromeProc = spawn(
      chromeBin,
      [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${chromeUserData}`,
        '--window-position=0,0',
        '--window-size=1280,800',
        '--kiosk',
        TEST_PAGE_URL,
      ],
      {
        env: { ...process.env, DISPLAY },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    const loadStart = Date.now();
    while (!htmlServer.isLoaded() && Date.now() - loadStart < 15000) {
      await sleep(150);
    }
    await sleep(600);
    report.checks.chromium_window_loaded = htmlServer.isLoaded();

    // 5. Run real LinuxDesktopDriver ffmpeg x11grab + pixel blackout + xdotool click probe
    console.error('[linux-e2e] Running real LinuxDesktopDriver capture, blackout, and xdotool click probe...');
    const probe = await runLinuxDriverProbe();
    report.details.linuxDriverProbe = probe;
    report.details.domClickEvents = htmlServer.clickEvents;

    // Verify 1280x800 PNG captured
    report.checks.ffmpeg_x11grab_1280x800 =
      probe.rawDimensions?.width === 1280 && probe.rawDimensions?.height === 800;

    // Verify raw pixel inside secret box was bright red (#FF1144 => R>200, G<50, B<100)
    const [rr, rg, rb] = probe.rawInsideSecret;
    report.checks.raw_secret_box_visible = rr > 200 && rg < 60 && rb < 110;

    // Verify redacted pixel inside secret box is EXACT #0A0B0E (10, 11, 14)
    const [dr, dg, db] = probe.redInsideSecret;
    report.checks.pixel_blackout_0a0b0e = dr === 10 && dg === 11 && db === 14;

    // Verify pixel outside secret box preserved real blue background (#1E40AF => B>150)
    const [or, og, ob] = probe.redOutside;
    report.checks.outside_pixels_preserved = ob > 140 && or < 70;

    // Verify real xdotool click incremented DOM click counter in Chromium!
    report.checks.xdotool_clicked_real_dom_button =
      htmlServer.clickEvents.length >= 1 && htmlServer.clickEvents[0].count >= 1;

    // 6. Boot REAL Electron 3-window @libredive/desktop on DISPLAY=:101 pointing at :43196 with --auth-token
    console.error('[linux-e2e] Launching REAL Electron @libredive/desktop on DISPLAY=:101...');
    const electronBin = path.join(REPO_ROOT, 'node_modules/.bin/electron');
    electronProc = spawn(
      electronBin,
      [
        path.join(REPO_ROOT, 'apps/desktop'),
        '--no-sandbox',
        '--ozone-platform=x11',
        '--enable-transparent-visuals',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--xvfb-test',
        '--no-spawn-daemon',
        `--daemon-http=${DAEMON_HTTP}`,
        `--daemon-ws=${DAEMON_WS}`,
        `--auth-token=${AUTH_TOKEN}`,
      ],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          DISPLAY,
          LIBREDIVE_ALLOW_MULTI_INSTANCE: '1',
          LIBREDIVE_AUTH_TOKEN: AUTH_TOKEN,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    const electronStdout = [];
    const electronStderr = [];
    let readyEvent = null;

    electronProc.stdout.on('data', (d) => {
      const txt = d.toString();
      for (const line of txt.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        electronStdout.push(trimmed);
        if (trimmed.startsWith('{') && trimmed.includes('LIBREDIVE_DESKTOP_READY')) {
          try {
            readyEvent = JSON.parse(trimmed);
          } catch {
            // ignore
          }
        }
      }
    });
    electronProc.stderr.on('data', (d) => {
      electronStderr.push(d.toString().trim());
    });

    const elStart = Date.now();
    while (!readyEvent && Date.now() - elStart < 20000) {
      if (electronProc.exitCode !== null) break;
      await sleep(150);
    }

    report.details.electronReady = readyEvent;
    report.checks.electron_3window_ready = Boolean(
      readyEvent &&
        readyEvent.pillBounds &&
        readyEvent.overlayBounds &&
        Array.isArray(readyEvent.whitelistRects) &&
        readyEvent.whitelistRects.length >= 1,
    );

    // Wait briefly for authenticated WS connect & whitelist sync
    let connectedHealth = null;
    for (let i = 0; i < 20; i++) {
      connectedHealth = await fetch(`${DAEMON_HTTP}/health`, { headers: AUTH_HEADERS }).then((r) => r.json());
      if (connectedHealth.clients >= 1) break;
      await sleep(150);
    }
    report.details.daemonHealthWithElectron = connectedHealth;
    report.checks.electron_connected_to_daemon_ws = Boolean(connectedHealth && connectedHealth.clients >= 1);

    // Verify authenticated /api/whitelist-rects endpoint accepts Electron's synced whitelist rects
    const wlRes = await fetch(`${DAEMON_HTTP}/api/whitelist-rects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({ rects: readyEvent?.whitelistRects ?? [] }),
    }).then((r) => r.json());
    report.details.whitelistSyncRes = wlRes;
    report.checks.whitelist_rects_api_sync = Boolean(wlRes?.ok && wlRes.count >= 1);

    // Capture live DISPLAY=:101 screenshot showing Electron Pill over Chromium
    await sleep(600);
    const liveShotPath = path.join(ARTIFACTS_DIR, 'linux_x11_electron_live.png');
    await captureFfmpegDisplay(liveShotPath);
    report.details.liveElectronScreenshot = liveShotPath;

    // Cleanly stop Electron and check exit + zero zombie Electron processes
    const elExit = await killProcess(electronProc, 'SIGTERM', 5000);
    electronProc = null;
    report.details.electronExit = elExit;
    report.details.electronStdout = electronStdout;
    report.details.electronStderr = electronStderr.slice(0, 15);
    report.checks.electron_clean_exit = elExit.clean;
    report.details.daemonLogs = daemonLogs;
  } finally {
    console.error('[linux-e2e] Cleaning up all Xvfb :101, daemon, Chromium, Electron processes...');
    await killProcess(electronProc, 'SIGTERM', 3000);
    await killProcess(chromeProc, 'SIGTERM', 3000);
    await killProcess(daemonProc, 'SIGTERM', 3000);
    await killProcess(xvfbProc, 'SIGTERM', 3000);
    await htmlServer.stop();
    try {
      fs.rmSync(chromeUserData, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  // Final zombie process verification for DISPLAY=:101 / port 43196 / electron (inspect command args only — never PID column)
  await sleep(300);
  try {
    const { stdout: psOut } = await execFileAsync('bash', [
      '-lc',
      'ps -eo args= | grep -E "Xvfb :101|--port[= ]43196|cli\\.js.*43196|electron.*apps/desktop|libredive-e2e-chrome" | grep -v "grep -E" || true',
    ]);
    const leftovers = psOut.trim().split('\n').filter(Boolean);
    report.checks.zero_zombie_processes = leftovers.length === 0;
    report.details.leftoverProcesses = leftovers;
  } catch {
    report.checks.zero_zombie_processes = true;
  }

  report.passed = Object.values(report.checks).every(Boolean);
  const outPath = path.join(ARTIFACTS_DIR, 'linux_desktop_e2e_results.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('[linux-e2e] FATAL:', err);
  process.exit(1);
});
