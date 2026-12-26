import { describe, expect, it } from 'vitest';
import type { AccessibilityElement, BlackoutZone } from '@libredive/shared';
import {
  BLACKOUT_FILL_RGBA,
  checkStalePixelGuard,
  computeDHash,
  createSolidRgba,
  decodePng,
  diffFrames,
  drawFilledRect,
  encodePng,
  extractRoiZoomCrop,
  extractStaleGuardPatch,
  FrameRingBuffer,
  getPixelRgba,
  hammingDistance64,
  hexToRgba,
  mapRoiPointToSource,
  matchesBlackoutDomain,
  redactBlackoutZones,
  renderSomOverlay,
} from '../index.js';

describe('vision/png codec', () => {
  it('round-trips RGBA images cleanly through PNG encode and decode', () => {
    const img = createSolidRgba(64, 48, hexToRgba('#2563EB', 255));
    drawFilledRect(img, { x: 10, y: 8, width: 20, height: 14 }, hexToRgba('#F59E0B', 255));

    const png = encodePng(img);
    expect(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);

    const decoded = decodePng(png);
    expect(decoded.width).toBe(64);
    expect(decoded.height).toBe(48);
    expect(getPixelRgba(decoded, 2, 2)).toEqual({ r: 37, g: 99, b: 235, a: 255 });
    expect(getPixelRgba(decoded, 15, 12)).toEqual({ r: 245, g: 158, b: 11, a: 255 });
  });
});

describe('vision/diff perceptual frame differ', () => {
  it('detects idle frames with diffRatio === 0 so model calls are skipped', () => {
    const frameA = createSolidRgba(320, 180, hexToRgba('#1E293B', 255));
    drawFilledRect(frameA, { x: 40, y: 30, width: 120, height: 60 }, hexToRgba('#E2E8F0', 255));
    const frameB = decodePng(encodePng(frameA));

    const diff = diffFrames(frameA, frameB);
    expect(diff.changed).toBe(false);
    expect(diff.diffRatio).toBe(0);
    expect(diff.mse).toBe(0);
    expect(diff.dHashDistance).toBe(0);
    expect(diff.dirtyRects).toHaveLength(0);
    expect(diff.lumaGrid64x36.length).toBe(64 * 36);
  });

  it('detects localized UI changes and reports accurate dirtyRects & dHash', () => {
    const frameA = createSolidRgba(640, 360, hexToRgba('#0F172A', 255));
    const frameB = createSolidRgba(640, 360, hexToRgba('#0F172A', 255));
    drawFilledRect(frameB, { x: 200, y: 120, width: 120, height: 80 }, hexToRgba('#F8FAFC', 255));

    const diff = diffFrames(frameA, frameB);
    expect(diff.changed).toBe(true);
    expect(diff.diffRatio).toBeGreaterThan(0.02);
    expect(diff.mse).toBeGreaterThan(100);
    expect(diff.dirtyRects.length).toBeGreaterThanOrEqual(1);

    const first = diff.dirtyRects[0]!;
    expect(first.x).toBeLessThanOrEqual(210);
    expect(first.y).toBeLessThanOrEqual(130);
    expect(first.x + first.width).toBeGreaterThanOrEqual(310);
    expect(first.y + first.height).toBeGreaterThanOrEqual(190);

    const hashA = computeDHash(frameA);
    const hashB = computeDHash(frameB);
    expect(hashA).toHaveLength(16);
    expect(hammingDistance64(hashA, hashB)).toBeGreaterThan(0);
  });

  it('ignores changes inside excludeRects (e.g., PillWindow on Linux X11)', () => {
    const frameA = createSolidRgba(640, 360, hexToRgba('#1E293B', 255));
    const frameB = createSolidRgba(640, 360, hexToRgba('#1E293B', 255));
    const pillRect = { x: 200, y: 10, width: 240, height: 48 };
    drawFilledRect(frameB, pillRect, hexToRgba('#FFFFFF', 255));

    const diff = diffFrames(frameA, frameB, { excludeRects: [pillRect] });
    expect(diff.changed).toBe(false);
    expect(diff.diffRatio).toBe(0);
    expect(diff.dirtyRects).toHaveLength(0);
  });

  it('tracks settled frames in FrameRingBuffer', () => {
    const ring = new FrameRingBuffer(3);
    ring.push({
      id: '1',
      timestampMs: 1,
      base64: '',
      mimeType: 'image/png',
      width: 100,
      height: 100,
      logicalWidth: 100,
      logicalHeight: 100,
      dpiScale: 1,
      dHash: '0000000000000000',
      diffRatio: 0.5,
      dirtyRects: [],
      redactedZones: [],
    });
    expect(ring.isSettled()).toBe(false);
    ring.push({
      id: '2',
      timestampMs: 2,
      base64: '',
      mimeType: 'image/png',
      width: 100,
      height: 100,
      logicalWidth: 100,
      logicalHeight: 100,
      dpiScale: 1,
      dHash: '0000000000000000',
      diffRatio: 0.001,
      dirtyRects: [],
      redactedZones: [],
    });
    expect(ring.isSettled()).toBe(true);
  });
});

describe('vision/blackout on-device privacy redactor', () => {
  it('paints solid #0A0B0E pixels inside blackout region, app, domain, incognito, and password fields', () => {
    const img = createSolidRgba(400, 300, hexToRgba('#FAFAFA', 255));
    const customZone: BlackoutZone = {
      id: 'z-region',
      kind: 'region',
      label: 'Secret Sidebar',
      rect: { x: 20, y: 20, width: 80, height: 60 },
      enabled: true,
    };

    const passwordEl: AccessibilityElement = {
      id: 1,
      role: 'password',
      name: 'Account Password',
      bounds: { x: 220, y: 160, width: 120, height: 30 },
      enabled: true,
      isSensitive: true,
    };

    const result = redactBlackoutZones(img, {
      zones: [customZone],
      windows: [
        {
          appName: '1Password',
          title: '1Password Vault',
          bounds: { x: 120, y: 20, width: 100, height: 80 },
        },
        {
          appName: 'Google Chrome',
          title: 'Account Summary - Chase',
          url: 'https://secure.chase.com/dashboard',
          bounds: { x: 20, y: 120, width: 120, height: 80 },
        },
      ],
      elements: [passwordEl],
      encodeOutputPng: true,
    });

    expect(result.redactedZones.length).toBe(4);
    expect(result.pngBuffer).toBeDefined();

    // Inside explicit region -> exact #0A0B0E
    expect(getPixelRgba(result.image, 50, 50)).toEqual(BLACKOUT_FILL_RGBA);
    // Inside 1Password window -> exact #0A0B0E
    expect(getPixelRgba(result.image, 150, 50)).toEqual(BLACKOUT_FILL_RGBA);
    // Inside Chase banking domain -> exact #0A0B0E
    expect(getPixelRgba(result.image, 60, 150)).toEqual(BLACKOUT_FILL_RGBA);
    // Inside password field -> exact #0A0B0E
    expect(getPixelRgba(result.image, 260, 175)).toEqual(BLACKOUT_FILL_RGBA);
    // Outside all blackout zones -> untouched #FAFAFA
    expect(getPixelRgba(result.image, 380, 280)).toEqual({ r: 250, g: 250, b: 250, a: 255 });
  });

  it('supports optional subtle REDACTED LOCALLY watermark on large blackout zones', () => {
    const img = createSolidRgba(400, 200, hexToRgba('#FFFFFF', 255));
    const result = redactBlackoutZones(img, {
      zones: [
        {
          id: 'large-zone',
          kind: 'region',
          label: 'Vault',
          rect: { x: 20, y: 20, width: 320, height: 120 },
          enabled: true,
        },
      ],
      watermark: true,
    });

    // Corner inside zone is #0A0B0E
    expect(getPixelRgba(result.image, 22, 22)).toEqual(BLACKOUT_FILL_RGBA);
    // Center band contains subtle watermark pixels (distinct from pure #0A0B0E)
    let watermarkPixels = 0;
    for (let y = 70; y < 95; y += 1) {
      for (let x = 60; x < 300; x += 1) {
        const px = getPixelRgba(result.image, x, y);
        if (px.r !== BLACKOUT_FILL_RGBA.r || px.g !== BLACKOUT_FILL_RGBA.g) {
          watermarkPixels += 1;
        }
      }
    }
    expect(watermarkPixels).toBeGreaterThan(30);
  });

  it('P0-DRIVER-1: paints solid #0A0B0E on explicit zone.rect for password-field, domain, and app zones', () => {
    const img = createSolidRgba(500, 300, hexToRgba('#F8FAFC', 255));
    const result = redactBlackoutZones(img, {
      includeDefaultZones: false,
      zones: [
        {
          id: 'browser-ext:dom-sensitive-1',
          kind: 'password-field',
          label: 'Browser Password Input',
          rect: { x: 40, y: 50, width: 160, height: 34 },
          enabled: true,
        },
        {
          id: 'browser-ext:dom-domain-1',
          kind: 'domain',
          label: 'Banking Viewport',
          pattern: '*.chase.com',
          rect: { x: 250, y: 120, width: 180, height: 90 },
          enabled: true,
        },
      ],
    });

    expect(result.redactedZones).toHaveLength(2);
    // Pixels inside browser-extension password-field rect MUST be solid #0A0B0E
    expect(getPixelRgba(result.image, 100, 65)).toEqual(BLACKOUT_FILL_RGBA);
    // Pixels inside explicit domain rect MUST be solid #0A0B0E
    expect(getPixelRgba(result.image, 320, 160)).toEqual(BLACKOUT_FILL_RGBA);
    // Pixels outside remain untouched #F8FAFC
    expect(getPixelRgba(result.image, 10, 10)).toEqual({ r: 248, g: 250, b: 252, a: 255 });
  });

  it('P1-DRIVER-2: blackouts native URL-less banking/vault windows by title brand tokens without substring false positives', () => {
    expect(matchesBlackoutDomain(undefined, 'Chase Online Banking - Google Chrome', '*.chase.com')).toBe(true);
    expect(matchesBlackoutDomain(undefined, 'Bank of America | Account Summary', '*.bankofamerica.com')).toBe(true);
    expect(matchesBlackoutDomain(undefined, 'Wells Fargo - Sign On', '*.wellsfargo.com')).toBe(true);
    expect(matchesBlackoutDomain(undefined, 'PayPal: Summary - Firefox', '*.paypal.com')).toBe(true);
    expect(matchesBlackoutDomain(undefined, 'Stripe Dashboard - Chrome', '*.stripe.com')).toBe(true);
    expect(matchesBlackoutDomain(undefined, 'Bitwarden Web Vault', 'vault.bitwarden.com')).toBe(true);
    expect(matchesBlackoutDomain(undefined, '1Password Account', 'my.1password.com')).toBe(true);
    // Word-boundary guard: "Purchase History" must NOT falsely match "chase"
    expect(matchesBlackoutDomain(undefined, 'Purchase History - Store', '*.chase.com')).toBe(false);

    // Full-window #0A0B0E pixel verification on URL-less "Chase Online Banking" window
    const img = createSolidRgba(400, 300, hexToRgba('#FFFFFF', 255));
    const redacted = redactBlackoutZones(img, {
      windows: [
        {
          appName: 'Google Chrome',
          title: 'Chase Online Banking - Google Chrome',
          // No url field (native X11 / macOS / Windows foreground window case)
        },
      ],
    });

    expect(redacted.redactedZones).toEqual([{ x: 0, y: 0, width: 400, height: 300 }]);
    expect(getPixelRgba(redacted.image, 0, 0)).toEqual(BLACKOUT_FILL_RGBA);
    expect(getPixelRgba(redacted.image, 200, 150)).toEqual(BLACKOUT_FILL_RGBA);
    expect(getPixelRgba(redacted.image, 399, 299)).toEqual(BLACKOUT_FILL_RGBA);
  });
});

describe('vision/som Set-of-Mark, 768x768 ROI crop, and 48x48 stale-pixel guard', () => {
  it('stamps numbered SoM badges ([1], [2]) onto element rects', () => {
    const img = createSolidRgba(400, 300, hexToRgba('#F1F5F9', 255));
    const elements: AccessibilityElement[] = [
      {
        id: 1,
        role: 'button',
        name: 'Save',
        bounds: { x: 50, y: 60, width: 80, height: 32 },
        enabled: true,
      },
      {
        id: 2,
        role: 'textfield',
        name: 'Search',
        bounds: { x: 180, y: 60, width: 160, height: 32 },
        enabled: true,
      },
    ];

    const result = renderSomOverlay(img, elements, { encodeOutputPng: true });
    expect(result.badges).toHaveLength(2);
    expect(result.badges[0]?.label).toBe('[1]');
    expect(result.badges[1]?.label).toBe('[2]');
    expect(result.pngBuffer).toBeDefined();

    // Badge background pixels differ from original light background
    const b1 = result.badges[0]!.badgeRect;
    const badgePx = getPixelRgba(result.image, b1.x + 2, b1.y + 2);
    expect(badgePx.r).toBeLessThan(80);
  });

  it('extracts native 768x768 ROI zoom crop and maps refined coordinates back losslessly', () => {
    const img = createSolidRgba(1920, 1080, hexToRgba('#1E293B', 255));
    const target = { x: 1400, y: 600 };
    drawFilledRect(img, { x: target.x - 4, y: target.y - 4, width: 9, height: 9 }, hexToRgba('#22C55E', 255));

    const crop = extractRoiZoomCrop(img, target);
    expect(crop.image.width).toBe(768);
    expect(crop.image.height).toBe(768);
    expect(crop.cropRect.width).toBe(768);
    expect(crop.cropRect.height).toBe(768);

    // Target pixel inside crop is green
    expect(getPixelRgba(crop.image, crop.targetInCrop.x, crop.targetInCrop.y)).toEqual({
      r: 34,
      g: 197,
      b: 94,
      a: 255,
    });

    // Mapping crop point back to source restores exact original target
    expect(mapRoiPointToSource(crop.targetInCrop, crop.cropRect)).toEqual(target);

    // Clamps cleanly near top-left corner
    const cornerCrop = extractRoiZoomCrop(img, { x: 20, y: 15 });
    expect(cornerCrop.cropRect.x).toBe(0);
    expect(cornerCrop.cropRect.y).toBe(0);
    expect(cornerCrop.image.width).toBe(768);
    expect(cornerCrop.image.height).toBe(768);
  });

  it('aborts stale clicks via 48x48 pre-dispatch stale-pixel guard when layout shifts', () => {
    const observed = createSolidRgba(400, 300, hexToRgba('#0F172A', 255));
    const target = { x: 200, y: 150 };
    drawFilledRect(observed, { x: 170, y: 130, width: 60, height: 40 }, hexToRgba('#2563EB', 255));

    const patch = extractStaleGuardPatch(observed, target);
    expect(patch.patchRect.width).toBe(48);
    expect(patch.patchRect.height).toBe(48);
    expect(patch.luma.length).toBe(48 * 48);

    // Identical live frame -> NOT stale
    const freshCheck = checkStalePixelGuard(patch, observed, target);
    expect(freshCheck.stale).toBe(false);
    expect(freshCheck.mad).toBe(0);
    expect(freshCheck.observedHash).toBe(freshCheck.liveHash);

    // Unexpected modal pops over target -> STALE!
    const shifted = createSolidRgba(400, 300, hexToRgba('#0F172A', 255));
    drawFilledRect(shifted, { x: 150, y: 100, width: 120, height: 100 }, hexToRgba('#FFFFFF', 255));

    const staleCheck = checkStalePixelGuard(patch, shifted, target);
    expect(staleCheck.stale).toBe(true);
    expect(staleCheck.mad).toBeGreaterThan(18);
    expect(staleCheck.observedHash).not.toBe(staleCheck.liveHash);
  });
});
