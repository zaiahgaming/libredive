import type { AccessibilityElement, BlackoutZone, Rect } from '@libredive/shared';
import {
  evaluateOriginPrivacy,
  type OriginPolicy,
  type ViewportMetrics,
} from './bridge-protocol.js';

// ============================================================================
// Types
// ============================================================================

export type SensitiveFieldReason =
  | 'password-input'
  | 'autocomplete-cc'
  | 'autocomplete-password'
  | 'autocomplete-otp'
  | 'credit-card-pattern'
  | 'cvv-pattern'
  | 'ssn-pattern'
  | 'secret-pattern'
  | 'value-luhn-card'
  | 'value-ssn'
  | 'value-secret-token';

export interface ExtractedDomElement extends AccessibilityElement {
  /** Stable CSS or ARIA-based selector targeting this element. */
  selector: string;
  /** Lowercased HTML tag name (e.g. 'button', 'input', 'a'). */
  tagName: string;
  /** Lowercased <input type="..."> if applicable. */
  inputType?: string;
  /** Checkbox / radio / switch checked state. */
  checked?: boolean;
  /** Option / tab selected state. */
  selected?: boolean;
  /** True when the control is disabled or aria-disabled="true". */
  disabled: boolean;
  /** Why this element was redacted (set only when isSensitive === true). */
  sensitiveReason?: SensitiveFieldReason;
}

export interface DomExtractionOptions {
  /** Maximum number of interactive elements to return (default: 250). */
  maxElements?: number;
  /** Only include elements intersecting the visible viewport +/- marginPx (default: true). */
  inViewportOnly?: boolean;
  /** Viewport visibility margin in px when inViewportOnly is true (default: 40). */
  viewportMarginPx?: number;
  /** Traverse open Shadow DOM roots (default: true). */
  includeShadowDom?: boolean;
  /** Stamp `data-libredive-id` onto extracted elements for O(1) action lookup (default: true). */
  stampIds?: boolean;
  /** Override page URL (useful in headless / unit tests). */
  url?: string;
  /** Origin allowlist / blocklist policy (default: built-in banking/vault/chrome:// protection). */
  originPolicy?: OriginPolicy;
  /** Application name stamped on AccessibilityElement.appName (default: 'Chrome'). */
  appName?: string;
}

export interface DomExtractionResult {
  url: string;
  title: string;
  viewport: ViewportMetrics;
  /** Rich extracted DOM elements including stable selectors and states. */
  elements: ExtractedDomElement[];
  /** Canonical `@libredive/shared` AccessibilityElement[] array. */
  accessibilityElements: AccessibilityElement[];
  /** Lookup map of stringified element id -> stable CSS/ARIA selector. */
  selectors: Record<string, string>;
  /** Redaction zones for sensitive inputs and blacked-out domains. */
  blackoutZones: BlackoutZone[];
  /** True when the entire page is on a sensitive/blocked domain (banking, vault, chrome://). */
  pageBlackedOut: boolean;
  pageBlackoutReason?: string;
  /** Total extraction time in milliseconds. */
  extractionMs: number;
}

export const REDACTED_VALUE = '[REDACTED]' as const;
export const LIBREDIVE_ID_ATTR = 'data-libredive-id' as const;

// ============================================================================
// Interactive Element Query & Sensitivity Classifiers
// ============================================================================

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'textarea',
  'select',
  'summary',
  'details',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const AUTOCOMPLETE_CC_TOKENS = new Set([
  'cc-name',
  'cc-given-name',
  'cc-additional-name',
  'cc-family-name',
  'cc-number',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'cc-csc',
  'cc-type',
]);

/** Tracks elements ever observed as `<input type="password">` so "Show Password" toggles never leak plaintext. */
const SEEN_PASSWORD_ELEMENTS = new WeakSet<Element>();

const ZERO_WIDTH_AND_FORMAT_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;

/**
 * Normalizes field hints (name, id, placeholder, aria-label, label text) so
 * fullwidth Unicode, zero-width characters, and camelCase/PascalCase names
 * cannot evade sensitive field detection.
 */
export function normalizeSensitiveHintText(raw: string): string {
  if (!raw) return '';
  return raw
    .normalize('NFKC')
    .replace(ZERO_WIDTH_AND_FORMAT_RE, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

const PASSWORD_PATTERN =
  /(?:^|[\s._-])(pass(?:word|wd|phrase|code)?|pwd|pin(?:code)?)(?:$|[\s._-])/i;
const CREDIT_CARD_PATTERN =
  /(?:^|[\s._-])(card[\s._-]?num(?:ber)?|cardnumber|credit[\s._-]?card|debit[\s._-]?card|cc[\s._-]?num(?:ber)?|ccnum|cc[\s._-]?exp(?:iry|iration)?|card[\s._-]?exp|pan|iban|routing[\s._-]?num(?:ber)?|bank[\s._-]?account)(?:$|[\s._-])/i;
const CVV_PATTERN =
  /(?:^|[\s._-])(cvv2?|cvc2?|csc|cid|security[\s._-]?code|card[\s._-]?code|verification[\s._-]?code)(?:$|[\s._-])/i;
const SSN_PATTERN =
  /(?:^|[\s._-])(ssn|social[\s._-]?security|sin|tin|tax[\s._-]?id|national[\s._-]?id)(?:$|[\s._-])/i;
const SECRET_PATTERN =
  /(?:^|[\s._-])(secret|api[\s._-]?key|access[\s._-]?token|private[\s._-]?key|seed[\s._-]?phrase|recovery[\s._-]?(?:key|code|phrase)|mnemonic|otp|2fa|mfa|totp|auth[\s._-]?code)(?:$|[\s._-])/i;

const SSN_VALUE_REGEX = /^\s*\d{3}[-\s]\d{2}[-\s]\d{4}\s*$/;

const SECRET_TOKEN_VALUE_PATTERNS: readonly RegExp[] = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, // AWS Access Key ID
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/, // GitHub PAT / OAuth / Refresh
  /\b[srp]k_(?:live|test)_[A-Za-z0-9]{12,}\b/, // Stripe live/test/restricted keys
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/, // Anthropic API key
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/, // OpenAI / sk-* API key
  /\bAIza[0-9A-Za-z_-]{20,}\b/, // Google / Gemini API key
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, // Slack tokens
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/, // JWT
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, // PEM Private Key
];

/** Returns true if a generic text/textarea input value contains a known cloud API key, PAT, JWT, or PEM key. */
export function containsLeakedSecretToken(raw: string): boolean {
  if (!raw || raw.length < 16) return false;
  const normalized = raw.normalize('NFKC').replace(ZERO_WIDTH_AND_FORMAT_RE, '');
  for (const pattern of SECRET_TOKEN_VALUE_PATTERNS) {
    if (pattern.test(normalized)) {
      return true;
    }
  }
  return false;
}

/** Luhn checksum validator for defense-in-depth credit-card number detection. */
export function isLikelyLuhnCardNumber(raw: string): boolean {
  const digitsOnly = raw.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(digitsOnly)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digitsOnly.length - 1; i >= 0; i -= 1) {
    let digit = digitsOnly.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Inspects an HTML element to determine whether it handles passwords, credit cards,
 * CVV/CVC, SSNs, or other secrets that MUST be redacted and blacked out.
 */
export function detectSensitiveField(
  el: Element,
  accessibleName = '',
): SensitiveFieldReason | null {
  const tag = el.tagName.toLowerCase();
  const isTextInput =
    tag === 'input' ||
    tag === 'textarea' ||
    el.getAttribute('role') === 'textbox' ||
    el.getAttribute('contenteditable') === 'true' ||
    el.getAttribute('contenteditable') === '';

  if (SEEN_PASSWORD_ELEMENTS.has(el)) {
    return 'password-input';
  }

  if (tag === 'input') {
    const inputType = (el.getAttribute('type') ?? 'text').trim().toLowerCase();
    if (inputType === 'password') {
      SEEN_PASSWORD_ELEMENTS.add(el);
      return 'password-input';
    }
    if (inputType === 'hidden' || inputType === 'submit' || inputType === 'button' || inputType === 'reset') {
      return null;
    }
  }

  // Check HTML autocomplete tokens (may be space-separated, e.g. "billing cc-number")
  const autocompleteRaw = normalizeSensitiveHintText(el.getAttribute('autocomplete') ?? '').toLowerCase();
  if (autocompleteRaw) {
    const tokens = autocompleteRaw.split(/\s+/);
    for (const token of tokens) {
      if (token.startsWith('cc-') || AUTOCOMPLETE_CC_TOKENS.has(token)) {
        return 'autocomplete-cc';
      }
      if (token === 'current-password' || token === 'new-password') {
        return 'autocomplete-password';
      }
      if (token === 'one-time-code') {
        return 'autocomplete-otp';
      }
    }
  }

  if (!isTextInput) {
    return null;
  }

  // Gather and normalize attribute + label metadata (NFKC + strip zero-width + split camelCase)
  const hints = normalizeSensitiveHintText(
    [
      el.getAttribute('name') ?? '',
      el.getAttribute('id') ?? '',
      el.getAttribute('placeholder') ?? '',
      el.getAttribute('aria-label') ?? '',
      el.getAttribute('data-testid') ?? '',
      el.getAttribute('data-qa') ?? '',
      el.getAttribute('data-field') ?? '',
      accessibleName,
    ]
      .filter(Boolean)
      .join(' '),
  );

  if (hints) {
    if (CVV_PATTERN.test(hints)) return 'cvv-pattern';
    if (CREDIT_CARD_PATTERN.test(hints)) return 'credit-card-pattern';
    if (SSN_PATTERN.test(hints)) return 'ssn-pattern';
    if (PASSWORD_PATTERN.test(hints)) return 'password-input';
    if (SECRET_PATTERN.test(hints)) return 'secret-pattern';
  }

  // Defense-in-depth: inspect live input value ONLY for card/SSN/API-key/JWT pattern matching (never returned)
  const rawValue = getRawElementValue(el);
  if (rawValue) {
    if (SSN_VALUE_REGEX.test(rawValue)) {
      return 'value-ssn';
    }
    if (isLikelyLuhnCardNumber(rawValue)) {
      return 'value-luhn-card';
    }
    if (containsLeakedSecretToken(rawValue)) {
      return 'value-secret-token';
    }
  }

  return null;
}

// ============================================================================
// DOM Introspection Helpers
// ============================================================================

function getNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getRawElementValue(el: Element): string | undefined {
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const val = (el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value;
    return typeof val === 'string' ? val : undefined;
  }
  const contentEditable = el.getAttribute('contenteditable');
  if (contentEditable === 'true' || contentEditable === '') {
    return (el.textContent ?? '').trim();
  }
  return undefined;
}

function getViewportMetrics(doc: Document): ViewportMetrics {
  const win = doc.defaultView;
  const docEl = doc.documentElement;
  const width =
    (win && typeof win.innerWidth === 'number' && win.innerWidth > 0
      ? win.innerWidth
      : docEl?.clientWidth) || 1280;
  const height =
    (win && typeof win.innerHeight === 'number' && win.innerHeight > 0
      ? win.innerHeight
      : docEl?.clientHeight) || 800;
  const scrollX = win && typeof win.scrollX === 'number' ? win.scrollX : docEl?.scrollLeft ?? 0;
  const scrollY = win && typeof win.scrollY === 'number' ? win.scrollY : docEl?.scrollTop ?? 0;
  const devicePixelRatio =
    win && typeof win.devicePixelRatio === 'number' && win.devicePixelRatio > 0
      ? win.devicePixelRatio
      : 1;

  return { width, height, scrollX, scrollY, devicePixelRatio };
}

function getElementRect(el: Element): Rect {
  if (typeof el.getBoundingClientRect !== 'function') {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.max(0, Math.round(r.width)),
    height: Math.max(0, Math.round(r.height)),
  };
}

function isElementVisible(
  el: Element,
  rect: Rect,
  doc: Document,
  viewport: ViewportMetrics,
  inViewportOnly: boolean,
  marginPx: number,
): boolean {
  // Ignore LibreDive's own injected overlay elements
  if (el.getAttribute('data-libredive-overlay') === 'true') return false;
  if (typeof el.closest === 'function' && el.closest('[data-libredive-overlay="true"]')) {
    return false;
  }

  const tag = el.tagName.toLowerCase();
  if (tag === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'hidden') {
    return false;
  }
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
    return false;
  }

  const win = doc.defaultView;
  if (win && typeof win.getComputedStyle === 'function') {
    const style = win.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      style.opacity === '0'
    ) {
      return false;
    }
  } else {
    const inlineStyle = (el.getAttribute('style') ?? '').toLowerCase();
    if (
      /display\s*:\s*none/.test(inlineStyle) ||
      /visibility\s*:\s*hidden/.test(inlineStyle)
    ) {
      return false;
    }
  }

  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }

  if (inViewportOnly) {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    if (
      right < -marginPx ||
      bottom < -marginPx ||
      rect.x > viewport.width + marginPx ||
      rect.y > viewport.height + marginPx
    ) {
      return false;
    }
  }

  return true;
}

function computeSemanticRole(el: Element, isSensitive: boolean): string {
  if (isSensitive) {
    return 'password';
  }

  const explicitRole = el.getAttribute('role')?.trim().toLowerCase();
  if (explicitRole) return explicitRole;

  const tag = el.tagName.toLowerCase();
  switch (tag) {
    case 'button':
    case 'summary':
      return 'button';
    case 'a':
      return 'link';
    case 'textarea':
      return 'textfield';
    case 'select':
      return 'combobox';
    case 'input': {
      const type = (el.getAttribute('type') ?? 'text').trim().toLowerCase();
      switch (type) {
        case 'button':
        case 'submit':
        case 'reset':
          return 'button';
        case 'checkbox':
          return 'checkbox';
        case 'radio':
          return 'radio';
        case 'range':
          return 'slider';
        case 'search':
          return 'searchbox';
        case 'password':
          return 'password';
        default:
          return 'textfield';
      }
    }
    default: {
      const ce = el.getAttribute('contenteditable');
      if (ce === 'true' || ce === '') return 'textfield';
      return 'generic';
    }
  }
}

const MAX_ACCESSIBLE_NAME_LENGTH = 120;

function sanitizeAccessibleName(raw: string): string {
  const cleaned = raw
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= MAX_ACCESSIBLE_NAME_LENGTH) return cleaned;
  return `${cleaned.slice(0, MAX_ACCESSIBLE_NAME_LENGTH - 3)}...`;
}

export function computeAccessibleName(el: Element, doc: Document): string {
  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) return sanitizeAccessibleName(ariaLabel);

  const labelledBy = el.getAttribute('aria-labelledby')?.trim();
  if (labelledBy) {
    const parts = labelledBy
      .split(/\s+/)
      .map((id) => doc.getElementById?.(id)?.textContent?.trim() ?? '')
      .filter(Boolean);
    if (parts.length > 0) return sanitizeAccessibleName(parts.join(' '));
  }

  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const htmlInput = el as HTMLInputElement;
    if (htmlInput.labels && htmlInput.labels.length > 0) {
      const labelText = Array.from(htmlInput.labels)
        .map((lbl) => lbl.textContent?.trim() ?? '')
        .filter(Boolean)
        .join(' ');
      if (labelText) return sanitizeAccessibleName(labelText);
    }

    const id = el.getAttribute('id');
    if (id && typeof doc.querySelector === 'function') {
      const escapedId = escapeCssAttrValue(id);
      const explicitLabel = doc.querySelector(`label[for="${escapedId}"]`);
      const labelText = explicitLabel?.textContent?.trim();
      if (labelText) return sanitizeAccessibleName(labelText);
    }

    if (typeof el.closest === 'function') {
      const wrappingLabel = el.closest('label');
      const labelText = wrappingLabel?.textContent?.trim();
      if (labelText) return sanitizeAccessibleName(labelText);
    }

    const placeholder = el.getAttribute('placeholder')?.trim();
    if (placeholder) return sanitizeAccessibleName(placeholder);

    const inputType = (el.getAttribute('type') ?? 'text').toLowerCase();
    if ((inputType === 'submit' || inputType === 'button' || inputType === 'reset') && htmlInput.value) {
      return sanitizeAccessibleName(htmlInput.value);
    }

    const nameAttr = el.getAttribute('name')?.trim();
    if (nameAttr) return sanitizeAccessibleName(nameAttr);
  }

  const title = el.getAttribute('title')?.trim();
  const textContent = (el.textContent ?? '').trim();
  if (textContent) {
    return sanitizeAccessibleName(textContent);
  }
  if (title) return sanitizeAccessibleName(title);

  const alt = el.getAttribute('alt')?.trim();
  if (alt) return sanitizeAccessibleName(alt);

  return tag;
}

function escapeCssIdentifier(id: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(id);
  }
  return id.replace(/([^\w-])/g, '\\$1');
}

function escapeCssAttrValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function isUniqueSelector(doc: Document, selector: string, target: Element): boolean {
  try {
    if (typeof doc.querySelectorAll !== 'function') return true;
    const matches = doc.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === target;
  } catch {
    return false;
  }
}

/**
 * Builds a deterministic, resilient CSS/ARIA selector for an element:
 * 1. `#id` (when unique)
 * 2. `[data-testid="..."]` (when unique)
 * 3. `tag[aria-label="..."]` (when unique)
 * 4. `tag[name="..."]` (when unique)
 * 5. Concise structural `tag:nth-of-type(k)` ancestor path
 */
export function buildStableSelector(el: Element, doc: Document): string {
  const tag = el.tagName.toLowerCase();

  const id = el.getAttribute('id')?.trim();
  if (id && !/^\d/.test(id)) {
    const candidate = `#${escapeCssIdentifier(id)}`;
    if (
      (typeof doc.getElementById === 'function' && doc.getElementById(id) === el) ||
      isUniqueSelector(doc, candidate, el)
    ) {
      return candidate;
    }
  }

  const testId = el.getAttribute('data-testid')?.trim();
  if (testId) {
    const candidate = `[data-testid="${escapeCssAttrValue(testId)}"]`;
    if (isUniqueSelector(doc, candidate, el)) return candidate;
  }

  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel && ariaLabel.length <= 80) {
    const candidate = `${tag}[aria-label="${escapeCssAttrValue(ariaLabel)}"]`;
    if (isUniqueSelector(doc, candidate, el)) return candidate;
  }

  const name = el.getAttribute('name')?.trim();
  if (name) {
    const candidate = `${tag}[name="${escapeCssAttrValue(name)}"]`;
    if (isUniqueSelector(doc, candidate, el)) return candidate;
  }

  const segments: string[] = [];
  let current: Element | null = el;
  let depth = 0;

  while (current && depth < 5) {
    const currTag = current.tagName.toLowerCase();
    if (currTag === 'html' || currTag === 'body') break;

    const currId = current.getAttribute('id')?.trim();
    if (currId && !/^\d/.test(currId)) {
      segments.unshift(`#${escapeCssIdentifier(currId)}`);
      break;
    }

    const parent: Element | null = current.parentElement;
    if (!parent) {
      segments.unshift(currTag);
      break;
    }

    const siblingsOfTag = Array.from(parent.children).filter(
      (child) => child.tagName.toLowerCase() === currTag,
    );
    if (siblingsOfTag.length > 1) {
      const idx = siblingsOfTag.indexOf(current) + 1;
      segments.unshift(`${currTag}:nth-of-type(${idx})`);
    } else {
      segments.unshift(currTag);
    }

    current = parent;
    depth += 1;
  }

  return segments.length > 0 ? segments.join(' > ') : tag;
}

function collectCandidateElements(root: Document | ShadowRoot, includeShadowDom: boolean): Element[] {
  const results: Element[] = [];
  const seen = new Set<Element>();

  const walk = (node: Document | ShadowRoot): void => {
    const matched = node.querySelectorAll(INTERACTIVE_SELECTOR);
    for (let i = 0; i < matched.length; i += 1) {
      const el = matched[i];
      if (el && !seen.has(el)) {
        seen.add(el);
        results.push(el);
      }
    }

    if (includeShadowDom) {
      const all = node.querySelectorAll('*');
      for (let i = 0; i < all.length; i += 1) {
        const el = all[i];
        const shadow = (el as HTMLElement | undefined)?.shadowRoot;
        if (shadow) {
          walk(shadow);
        }
      }
    }
  };

  walk(root);
  return results;
}

function computeSupportedActions(el: Element, role: string, disabled: boolean): string[] {
  if (disabled) return [];
  const tag = el.tagName.toLowerCase();
  if (role === 'textfield' || role === 'searchbox' || role === 'password') {
    return ['focus', 'press', 'setValue'];
  }
  if (tag === 'select' || role === 'combobox') {
    return ['focus', 'press', 'selectOption'];
  }
  if (role === 'checkbox' || role === 'radio' || role === 'switch') {
    return ['focus', 'press'];
  }
  return ['focus', 'press'];
}

// ============================================================================
// Main Public API: extractInteractiveDomElements
// ============================================================================

/**
 * Extracts visible interactive DOM/ARIA elements from a Document in `<8 ms`,
 * strictly redacting all password / credit-card / CVV / SSN / secret fields
 * (`value: "[REDACTED]"`, `isSensitive: true`) and emitting `BlackoutZone` rects.
 *
 * Banking domains, password vaults, and `chrome://` pages are automatically
 * blacked out at the page level with zero DOM leakage.
 */
export function extractInteractiveDomElements(
  doc: Document,
  options: DomExtractionOptions = {},
): DomExtractionResult {
  const startMs = getNowMs();
  const url = options.url ?? doc.location?.href ?? doc.URL ?? '';
  const title = doc.title ?? '';
  const viewport = getViewportMetrics(doc);
  const maxElements = options.maxElements ?? 250;
  const inViewportOnly = options.inViewportOnly ?? true;
  const viewportMarginPx = options.viewportMarginPx ?? 40;
  const includeShadowDom = options.includeShadowDom ?? true;
  const stampIds = options.stampIds ?? true;
  const appName = options.appName ?? 'Chrome';

  // 1. Origin-level Privacy Shield check (banking, password managers, chrome://)
  const originDecision = evaluateOriginPrivacy(url, options.originPolicy);
  if (originDecision.blackedOut) {
    const domainBlackout: BlackoutZone = {
      id: `domain-blackout-${originDecision.hostname ?? 'blocked'}`,
      kind: 'domain',
      label: originDecision.reason ?? 'Protected sensitive domain',
      pattern: originDecision.matchedPattern ?? originDecision.hostname,
      rect: { x: 0, y: 0, width: viewport.width, height: viewport.height },
      enabled: true,
    };

    return {
      url,
      title,
      viewport,
      elements: [],
      accessibilityElements: [],
      selectors: {},
      blackoutZones: [domainBlackout],
      pageBlackedOut: true,
      pageBlackoutReason: originDecision.reason,
      extractionMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
    };
  }

  // 2. Collect interactive DOM candidates
  const candidates = collectCandidateElements(doc, includeShadowDom);
  const activeElement = doc.activeElement ?? null;

  const elements: ExtractedDomElement[] = [];
  const accessibilityElements: AccessibilityElement[] = [];
  const selectors: Record<string, string> = {};
  const blackoutZones: BlackoutZone[] = [];

  let nextId = 1;

  for (let i = 0; i < candidates.length && elements.length < maxElements; i += 1) {
    const el = candidates[i];
    if (!el) continue;

    const bounds = getElementRect(el);
    if (!isElementVisible(el, bounds, doc, viewport, inViewportOnly, viewportMarginPx)) {
      continue;
    }

    const name = computeAccessibleName(el, doc);
    const sensitiveReason = detectSensitiveField(el, name);
    const isSensitive = sensitiveReason !== null;
    const role = computeSemanticRole(el, isSensitive);
    const tagName = el.tagName.toLowerCase();
    const inputType =
      tagName === 'input' ? (el.getAttribute('type') ?? 'text').toLowerCase() : undefined;

    const disabled =
      el.hasAttribute('disabled') ||
      el.getAttribute('aria-disabled') === 'true' ||
      Boolean((el as HTMLButtonElement).disabled);

    const focused = activeElement === el;

    let checked: boolean | undefined;
    if (
      (tagName === 'input' && (inputType === 'checkbox' || inputType === 'radio')) ||
      role === 'checkbox' ||
      role === 'radio' ||
      role === 'switch'
    ) {
      const ariaChecked = el.getAttribute('aria-checked');
      checked =
        ariaChecked !== null
          ? ariaChecked === 'true'
          : Boolean((el as HTMLInputElement).checked);
    }

    let selected: boolean | undefined;
    if (role === 'tab' || role === 'option') {
      const ariaSelected = el.getAttribute('aria-selected');
      selected =
        ariaSelected !== null
          ? ariaSelected === 'true'
          : Boolean((el as HTMLOptionElement).selected);
    }

    // CRITICAL PRIVACY INVARIANT: Sensitive fields ALWAYS have value: "[REDACTED]"
    let value: string | undefined;
    if (isSensitive) {
      value = REDACTED_VALUE;
    } else if (tagName === 'select') {
      const selectEl = el as HTMLSelectElement;
      const selectedOpt = selectEl.selectedOptions?.[0];
      value = selectedOpt?.textContent?.trim() || selectEl.value || undefined;
    } else if (tagName === 'input' || tagName === 'textarea') {
      if (inputType !== 'checkbox' && inputType !== 'radio' && inputType !== 'button' && inputType !== 'submit') {
        const rawVal = getRawElementValue(el);
        if (rawVal !== undefined && rawVal.length > 0) {
          value = rawVal.length > 200 ? `${rawVal.slice(0, 197)}...` : rawVal;
        }
      }
    } else if (el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') {
      const rawVal = getRawElementValue(el);
      if (rawVal) {
        value = rawVal.length > 200 ? `${rawVal.slice(0, 197)}...` : rawVal;
      }
    }

    const id = nextId;
    nextId += 1;

    if (stampIds && typeof el.setAttribute === 'function') {
      el.setAttribute(LIBREDIVE_ID_ATTR, String(id));
    }

    const selector = buildStableSelector(el, doc);
    selectors[String(id)] = selector;

    const actions = computeSupportedActions(el, role, disabled);

    const a11yEl: AccessibilityElement = {
      id,
      role,
      name,
      ...(value !== undefined ? { value } : {}),
      bounds,
      enabled: !disabled,
      ...(focused ? { focused: true } : {}),
      actions,
      appName,
      ...(isSensitive ? { isSensitive: true } : {}),
    };

    const extracted: ExtractedDomElement = {
      ...a11yEl,
      selector,
      tagName,
      ...(inputType !== undefined ? { inputType } : {}),
      ...(checked !== undefined ? { checked } : {}),
      ...(selected !== undefined ? { selected } : {}),
      disabled,
      ...(sensitiveReason !== null ? { sensitiveReason } : {}),
    };

    elements.push(extracted);
    accessibilityElements.push(a11yEl);

    if (isSensitive) {
      blackoutZones.push({
        id: `dom-sensitive-${id}`,
        kind: 'password-field',
        label: `Sensitive field (${sensitiveReason}): ${name}`,
        pattern: selector,
        rect: bounds,
        enabled: true,
      });
    }
  }

  return {
    url,
    title,
    viewport,
    elements,
    accessibilityElements,
    selectors,
    blackoutZones,
    pageBlackedOut: false,
    extractionMs: Math.max(0, Number((getNowMs() - startMs).toFixed(3))),
  };
}

/**
 * Resolves a DOM element by `elementId` (`data-libredive-id`), CSS `selector`,
 * or viewport coordinates `(x, y)` via `document.elementFromPoint`.
 */
export function findElementByTarget(
  doc: Document,
  target: { elementId?: number; selector?: string; x?: number; y?: number },
): Element | null {
  if (target.elementId !== undefined) {
    const byStampedId = doc.querySelector(`[${LIBREDIVE_ID_ATTR}="${target.elementId}"]`);
    if (byStampedId) return byStampedId;
  }

  if (target.selector) {
    try {
      const bySelector = doc.querySelector(target.selector);
      if (bySelector) return bySelector;
    } catch {
      // Invalid selector; fall through to coordinates if available.
    }
  }

  if (
    target.x !== undefined &&
    target.y !== undefined &&
    typeof doc.elementFromPoint === 'function'
  ) {
    const hit = doc.elementFromPoint(target.x, target.y);
    if (hit) return hit;
  }

  return null;
}
