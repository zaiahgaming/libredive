import {
  DEFAULT_BLACKOUT_APPS,
  DEFAULT_BLACKOUT_DOMAINS,
  type AccessibilityElement,
  type BlackoutZone,
  type ForegroundWindowInfo,
  type Rect,
} from '@libredive/shared';
import {
  cloneRgba,
  drawFilledRect,
  drawText5x7,
  encodePng,
  ensureRgbaImage,
  hexToRgba,
  measureText5x7,
  type RawRgbaImage,
} from './png.js';

/** Canonical LibreDive privacy mask fill color (#0A0B0E). */
export const BLACKOUT_FILL_HEX = '#0A0B0E' as const;
export const BLACKOUT_FILL_RGBA = hexToRgba(BLACKOUT_FILL_HEX, 255);
const WATERMARK_RGBA = hexToRgba('#252A36', 255);

const INCOGNITO_TITLE_PATTERNS = [
  /\bincognito\b/i,
  /\binprivate\b/i,
  /\bprivate browsing\b/i,
  /\bprivate window\b/i,
];

const SENSITIVE_A11Y_ROLES = new Set([
  'password',
  'password text',
  'axsecuretextfield',
  'passwordbox',
  'secure-text',
  'securetextfield',
]);

export interface WindowRectSnapshot {
  appName: string;
  title: string;
  url?: string;
  bounds?: Rect;
  isSensitive?: boolean;
}

export interface BlackoutRedactionOptions {
  /** User-configured blackout zones (apps, domains, explicit screen regions, password fields). */
  zones?: readonly BlackoutZone[];
  /** Visible windows (or foreground window) used to resolve app/domain/incognito blackout rects. */
  windows?: readonly (WindowRectSnapshot | ForegroundWindowInfo)[];
  /** Accessibility elements used to mask password / sensitive fields automatically. */
  elements?: readonly AccessibilityElement[];
  /** Include DEFAULT_BLACKOUT_APPS, DEFAULT_BLACKOUT_DOMAINS, and Incognito detection. Default: true. */
  includeDefaultZones?: boolean;
  /** Optional subtle "REDACTED LOCALLY" watermark painted at center of large blackout rects. Default: false. */
  watermark?: boolean;
  /** Also return a PNG-encoded buffer of the redacted image. Default: false. */
  encodeOutputPng?: boolean;
}

export interface BlackoutRedactionResult {
  readonly image: RawRgbaImage;
  readonly pngBuffer?: Buffer;
  readonly redactedZones: Rect[];
  readonly matchedRules: string[];
}

function wildcardPatternToRegExp(pattern: string): RegExp {
  const escaped = pattern.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i');
}

/** Matches an app name or window title against an app blackout pattern. */
export function matchesBlackoutApp(appName: string, title: string, pattern: string): boolean {
  const clean = pattern.trim();
  if (!clean) return false;
  const hay = `${appName} ${title}`.toLowerCase();
  if (clean.includes('*')) {
    return wildcardPatternToRegExp(clean).test(hay);
  }
  return hay.includes(clean.toLowerCase());
}

const DOMAIN_TITLE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  bankofamerica: ['bank of america', 'bankofamerica'],
  wellsfargo: ['wells fargo', 'wellsfargo'],
  citibank: ['citibank', 'citi bank', 'citi online'],
  chase: ['chase'],
  paypal: ['paypal'],
  stripe: ['stripe'],
  bitwarden: ['bitwarden'],
  '1password': ['1password'],
  capitalone: ['capital one', 'capitalone'],
  americanexpress: ['american express'],
  schwab: ['charles schwab', 'schwab'],
  fidelity: ['fidelity'],
  vanguard: ['vanguard'],
  coinbase: ['coinbase'],
  robinhood: ['robinhood'],
};

const SECOND_LEVEL_TLDS = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']);

function escapeRegExp(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTitleForMatching(title: string): string {
  return title
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, '')
    .toLowerCase();
}

function extractRegistrableBrand(normalizedDomain: string): string {
  const parts = normalizedDomain.split('.').filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0] ?? '';
  const secondLast = parts[parts.length - 2] ?? '';
  if (parts.length >= 3 && SECOND_LEVEL_TLDS.has(secondLast)) {
    return parts[parts.length - 3] ?? secondLast;
  }
  return secondLast;
}

function hasWordBoundaryToken(haystack: string, token: string): boolean {
  if (!token) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(token)}(?:$|[^a-z0-9])`, 'i');
  return re.test(haystack);
}

/** Matches a window URL or title against a domain wildcard pattern (e.g., "*.chase.com"). */
export function matchesBlackoutDomain(
  url: string | undefined,
  title: string,
  pattern: string,
): boolean {
  const clean = pattern.trim().toLowerCase();
  if (!clean) return false;

  const hostCandidates: string[] = [];
  if (url) {
    try {
      const parsed = new URL(url.includes('://') ? url : `https://${url}`);
      hostCandidates.push(parsed.hostname.toLowerCase());
    } catch {
      hostCandidates.push(url.toLowerCase());
    }
  }

  const normalizedDomain = clean.replace(/^\*\./, '');
  for (const host of hostCandidates) {
    if (clean.startsWith('*.')) {
      if (host === normalizedDomain || host.endsWith(`.${normalizedDomain}`)) {
        return true;
      }
    } else if (host === clean || host.endsWith(`.${clean}`) || host.includes(clean)) {
      return true;
    }
  }

  // Fallback check against window title when native OS drivers have no browser URL
  // (e.g., "Chase Online Banking - Google Chrome", "Bank of America | Account Summary")
  const normTitle = normalizeTitleForMatching(title);
  if (!normTitle) return false;

  if (normTitle.includes(normalizedDomain)) {
    return true;
  }

  const registrableBrand = extractRegistrableBrand(normalizedDomain);
  if (!registrableBrand) return false;

  const aliases = DOMAIN_TITLE_ALIASES[registrableBrand];
  if (aliases) {
    for (const alias of aliases) {
      if (hasWordBoundaryToken(normTitle, alias)) {
        return true;
      }
    }
  }

  if (registrableBrand.length >= 4 && hasWordBoundaryToken(normTitle, registrableBrand)) {
    return true;
  }

  // Handle spaced titles for compound custom domains (e.g., "Acme Vault" vs "acmevault.com")
  if (registrableBrand.length >= 6) {
    const compactTitle = normTitle.replace(/[^a-z0-9]+/g, '');
    if (compactTitle.includes(registrableBrand)) {
      return true;
    }
  }

  return false;
}

export function isIncognitoWindow(title: string): boolean {
  return INCOGNITO_TITLE_PATTERNS.some((re) => re.test(title));
}

export function isSensitiveElement(el: AccessibilityElement): boolean {
  if (el.isSensitive) return true;
  const role = el.role.trim().toLowerCase();
  if (SENSITIVE_A11Y_ROLES.has(role)) return true;
  if (role.includes('password') || role.includes('secure')) return true;
  return false;
}

function clampRectToFrame(rect: Rect, width: number, height: number): Rect | null {
  const x = Math.max(0, Math.floor(rect.x));
  const y = Math.max(0, Math.floor(rect.y));
  const x2 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y2 = Math.min(height, Math.ceil(rect.y + rect.height));
  if (x2 <= x || y2 <= y) return null;
  return { x, y, width: x2 - x, height: y2 - y };
}

/**
 * Resolves all concrete screen rectangles that must be masked before a frame
 * leaves capture memory, combining explicit region zones, app/domain/incognito
 * windows, and sensitive password accessibility fields.
 */
export function resolveBlackoutRects(
  frameWidth: number,
  frameHeight: number,
  opts: Omit<BlackoutRedactionOptions, 'watermark' | 'encodeOutputPng'> = {},
): { rects: Rect[]; matchedRules: string[] } {
  const includeDefaults = opts.includeDefaultZones ?? true;
  const zones: BlackoutZone[] = [...(opts.zones ?? [])];

  if (includeDefaults) {
    for (const app of DEFAULT_BLACKOUT_APPS) {
      zones.push({
        id: `default-app-${app.toLowerCase().replace(/\s+/g, '-')}`,
        kind: 'app',
        label: app,
        pattern: app,
        enabled: true,
      });
    }
    for (const domain of DEFAULT_BLACKOUT_DOMAINS) {
      zones.push({
        id: `default-domain-${domain}`,
        kind: 'domain',
        label: domain,
        pattern: domain,
        enabled: true,
      });
    }
    zones.push({
      id: 'default-password-fields',
      kind: 'password-field',
      label: 'Sensitive Password Fields',
      enabled: true,
    });
  }

  const rects: Rect[] = [];
  const matchedRules: string[] = [];
  const windows = opts.windows ?? [];
  const elements = opts.elements ?? [];
  const fullFrameRect: Rect = { x: 0, y: 0, width: frameWidth, height: frameHeight };

  // 1. Explicit blackout zones
  let redactPasswordFields = false;
  for (const zone of zones) {
    if (!zone.enabled) continue;

    // P0-DRIVER-1: ALWAYS honor explicit zone.rect regardless of kind
    // (covers 'region', browser-extension 'password-field', 'domain', and 'app' rects!)
    if (zone.rect) {
      const clamped = clampRectToFrame(zone.rect, frameWidth, frameHeight);
      if (clamped) {
        rects.push(clamped);
        matchedRules.push(`${zone.kind}:${zone.label}`);
      }
    }

    if (zone.kind === 'region') {
      continue;
    }

    if (zone.kind === 'password-field') {
      redactPasswordFields = true;
      continue;
    }

    if (zone.kind === 'app' && zone.pattern) {
      for (const win of windows) {
        if (matchesBlackoutApp(win.appName, win.title, zone.pattern)) {
          const clamped = clampRectToFrame(win.bounds ?? fullFrameRect, frameWidth, frameHeight);
          if (clamped) {
            rects.push(clamped);
            matchedRules.push(`app:${zone.label}`);
          }
        }
      }
      continue;
    }

    if (zone.kind === 'domain' && zone.pattern) {
      for (const win of windows) {
        if (matchesBlackoutDomain(win.url, win.title, zone.pattern)) {
          const clamped = clampRectToFrame(win.bounds ?? fullFrameRect, frameWidth, frameHeight);
          if (clamped) {
            rects.push(clamped);
            matchedRules.push(`domain:${zone.label}`);
          }
        }
      }
    }
  }

  // 2. Incognito / Private browsing & sensitive-flagged windows
  if (includeDefaults) {
    for (const win of windows) {
      if (win.isSensitive || isIncognitoWindow(win.title)) {
        const clamped = clampRectToFrame(win.bounds ?? fullFrameRect, frameWidth, frameHeight);
        if (clamped) {
          rects.push(clamped);
          matchedRules.push(`sensitive-window:${win.appName || win.title}`);
        }
      }
    }
  }

  // 3. Password / sensitive accessibility element bounding boxes
  if (redactPasswordFields) {
    for (const el of elements) {
      if (isSensitiveElement(el)) {
        const clamped = clampRectToFrame(el.bounds, frameWidth, frameHeight);
        if (clamped) {
          rects.push(clamped);
          matchedRules.push(`password-field:${el.name || el.role}`);
        }
      }
    }
  }

  return { rects: deduplicateRects(rects), matchedRules: Array.from(new Set(matchedRules)) };
}

function deduplicateRects(rects: readonly Rect[]): Rect[] {
  const seen = new Set<string>();
  const out: Rect[] = [];
  for (const r of rects) {
    const key = `${r.x},${r.y},${r.width},${r.height}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

/**
 * On-Device Blackout Zone Redactor:
 * Deterministically paints solid #0A0B0E privacy masks (and optional subtle
 * "REDACTED LOCALLY" watermark) onto a cloned RGBA/PNG frame BEFORE it leaves the driver.
 */
export function redactBlackoutZones(
  input: RawRgbaImage | Uint8Array | Buffer,
  opts: BlackoutRedactionOptions = {},
): BlackoutRedactionResult {
  const source = ensureRgbaImage(input);
  const redacted = cloneRgba(source);
  const { rects, matchedRules } = resolveBlackoutRects(redacted.width, redacted.height, opts);

  for (const rect of rects) {
    drawFilledRect(redacted, rect, BLACKOUT_FILL_RGBA);

    if (opts.watermark) {
      const label = 'REDACTED LOCALLY';
      const scale = rect.width >= 260 && rect.height >= 40 ? 2 : 1;
      const metrics = measureText5x7(label, scale);
      if (rect.width >= metrics.width + 8 && rect.height >= metrics.height + 6) {
        const tx = Math.floor(rect.x + (rect.width - metrics.width) / 2);
        const ty = Math.floor(rect.y + (rect.height - metrics.height) / 2);
        drawText5x7(redacted, label, tx, ty, WATERMARK_RGBA, scale);
      }
    }
  }

  return {
    image: redacted,
    pngBuffer: opts.encodeOutputPng ? encodePng(redacted) : undefined,
    redactedZones: rects,
    matchedRules,
  };
}
