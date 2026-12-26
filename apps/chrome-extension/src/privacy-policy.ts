import type { OriginPolicy } from '@libredive/browser-bridge';

const PRIVILEGED_BLOCKED_SCHEMES = [
  'chrome:',
  'chrome-extension:',
  'chrome-search:',
  'chrome-untrusted:',
  'edge:',
  'brave:',
  'vivaldi:',
  'opera:',
  'about:',
  'devtools:',
  'view-source:',
  'moz-extension:',
  'javascript:',
  'data:',
] as const;

export type PrivacyCategoryId = 'banking' | 'passwordManagers' | 'authOAuth';

export interface PrivacyBlackoutConfig {
  categories: Record<PrivacyCategoryId, boolean>;
  customDomains: string[];
}

export const PRIVACY_CATEGORY_LABELS: Record<PrivacyCategoryId, string> = {
  banking: 'Banking',
  passwordManagers: 'Vaults',
  authOAuth: 'Auth / OAuth',
};

export const PRIVACY_CATEGORY_DOMAINS: Record<PrivacyCategoryId, readonly string[]> = {
  banking: [
    '*.bankofamerica.com',
    '*.chase.com',
    '*.wellsfargo.com',
    '*.citibank.com',
    '*.paypal.com',
    '*.stripe.com',
    '*.americanexpress.com',
    '*.capitalone.com',
    '*.schwab.com',
    '*.fidelity.com',
    '*.vanguard.com',
    '*.venmo.com',
    '*.coinbase.com',
    '*.wise.com',
    '*.revolut.com',
    '*.discover.com',
    '*.usbank.com',
    '*.pnc.com',
    '*.ally.com',
    '*.hsbc.com',
    '*.barclays.co.uk',
    '*.td.com',
    '*.rbcroyalbank.com',
    '*.icicibank.com',
  ],
  passwordManagers: [
    'vault.bitwarden.com',
    '*.bitwarden.com',
    'my.1password.com',
    '*.1password.com',
    '*.lastpass.com',
    '*.dashlane.com',
    '*.nordpass.com',
    'pass.proton.me',
    '*.keepersecurity.com',
  ],
  authOAuth: [
    'accounts.google.com',
    'login.microsoftonline.com',
    'login.live.com',
    'appleid.apple.com',
    'id.apple.com',
    '*.okta.com',
    '*.auth0.com',
    'login.yahoo.com',
    'signin.aws.amazon.com',
  ],
};

export const DEFAULT_PRIVACY_BLACKOUT_CONFIG: PrivacyBlackoutConfig = {
  categories: {
    banking: true,
    passwordManagers: true,
    authOAuth: true,
  },
  customDomains: [],
};

const VALID_DOMAIN_PATTERN_RE =
  /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/**
 * Normalizes user-entered domain or URL strings into a safe host/wildcard pattern:
 * - "https://portal.corp.internal/login" -> "portal.corp.internal"
 * - "*.mybank.local" -> "*.mybank.local"
 * - "127.0.0.1:8080" -> "127.0.0.1"
 * Rejects blank inputs, bare wildcards ("*", "*.*"), or malformed hostnames.
 */
export function normalizeCustomDomainPattern(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return null;

  let candidate = trimmed;

  // If user pasted a full URL, extract its hostname safely.
  if (candidate.includes('://')) {
    try {
      const parsed = new URL(candidate);
      candidate = parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    // Strip path/query/hash and optional :port
    candidate = candidate.split(/[/?#]/, 1)[0] ?? '';
    candidate = candidate.replace(/:\d+$/, '');
  }

  candidate = candidate.replace(/\.+$/, '');
  if (!candidate || candidate === '*' || candidate === '*.*') return null;

  // Allow optional single leading "*." wildcard plus valid host / IPv4 tokens
  if (!VALID_DOMAIN_PATTERN_RE.test(candidate)) {
    return null;
  }

  // Require at least one dot (or explicit localhost / IPv4) unless wildcarded
  if (candidate.startsWith('*.') && !candidate.slice(2).includes('.')) {
    return null;
  }

  return candidate;
}

/**
 * Safely hydrates a persisted PrivacyBlackoutConfig from chrome.storage.local.
 */
export function sanitizePrivacyBlackoutConfig(raw: unknown): PrivacyBlackoutConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      categories: { ...DEFAULT_PRIVACY_BLACKOUT_CONFIG.categories },
      customDomains: [],
    };
  }

  const obj = raw as Record<string, unknown>;
  const rawCats =
    obj.categories && typeof obj.categories === 'object'
      ? (obj.categories as Record<string, unknown>)
      : {};

  const categories: Record<PrivacyCategoryId, boolean> = {
    banking:
      typeof rawCats.banking === 'boolean'
        ? rawCats.banking
        : DEFAULT_PRIVACY_BLACKOUT_CONFIG.categories.banking,
    passwordManagers:
      typeof rawCats.passwordManagers === 'boolean'
        ? rawCats.passwordManagers
        : DEFAULT_PRIVACY_BLACKOUT_CONFIG.categories.passwordManagers,
    authOAuth:
      typeof rawCats.authOAuth === 'boolean'
        ? rawCats.authOAuth
        : DEFAULT_PRIVACY_BLACKOUT_CONFIG.categories.authOAuth,
  };

  const seen = new Set<string>();
  const customDomains: string[] = [];
  if (Array.isArray(obj.customDomains)) {
    for (const item of obj.customDomains) {
      if (typeof item !== 'string') continue;
      const normalized = normalizeCustomDomainPattern(item);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        customDomains.push(normalized);
      }
    }
  }

  return { categories, customDomains };
}

export function togglePrivacyCategory(
  config: PrivacyBlackoutConfig,
  category: PrivacyCategoryId,
  enabled: boolean,
): PrivacyBlackoutConfig {
  return {
    categories: {
      ...config.categories,
      [category]: enabled,
    },
    customDomains: [...config.customDomains],
  };
}

export function addCustomBlackoutDomain(
  config: PrivacyBlackoutConfig,
  rawPattern: string,
): { config: PrivacyBlackoutConfig; added: string | null; error?: string } {
  const normalized = normalizeCustomDomainPattern(rawPattern);
  if (!normalized) {
    return {
      config,
      added: null,
      error: 'Enter a valid domain (e.g. *.internal.bank or portal.corp.com)',
    };
  }

  if (config.customDomains.includes(normalized)) {
    return {
      config,
      added: null,
      error: `"${normalized}" is already in your blackout list`,
    };
  }

  return {
    config: {
      categories: { ...config.categories },
      customDomains: [...config.customDomains, normalized],
    },
    added: normalized,
  };
}

export function removeCustomBlackoutDomain(
  config: PrivacyBlackoutConfig,
  pattern: string,
): PrivacyBlackoutConfig {
  const target = pattern.trim().toLowerCase();
  return {
    categories: { ...config.categories },
    customDomains: config.customDomains.filter((d) => d.toLowerCase() !== target),
  };
}

/**
 * Composes an `@libredive/browser-bridge` `OriginPolicy` from the user's
 * Privacy Shield toggle, category toggles, and custom blackout domains.
 *
 * Privileged browser schemes (`chrome://`, `edge://`, `brave://`, `file://`, etc.)
 * ALWAYS remain blocked regardless of category toggles.
 */
export function buildOriginPolicyFromConfig(
  config: PrivacyBlackoutConfig,
  shieldEnabled = true,
): OriginPolicy {
  if (!shieldEnabled) {
    return {
      blocklist: [],
      blockedSchemes: PRIVILEGED_BLOCKED_SCHEMES,
    };
  }

  const patterns = new Set<string>();
  const categoryIds: PrivacyCategoryId[] = ['banking', 'passwordManagers', 'authOAuth'];
  for (const id of categoryIds) {
    if (config.categories[id]) {
      for (const domain of PRIVACY_CATEGORY_DOMAINS[id]) {
        patterns.add(domain);
      }
    }
  }

  for (const custom of config.customDomains) {
    const normalized = normalizeCustomDomainPattern(custom);
    if (normalized) {
      patterns.add(normalized);
    }
  }

  return {
    blocklist: Array.from(patterns),
    blockedSchemes: PRIVILEGED_BLOCKED_SCHEMES,
  };
}

export function countActiveBlackoutPatterns(config: PrivacyBlackoutConfig): number {
  const policy = buildOriginPolicyFromConfig(config, true);
  return policy.blocklist?.length ?? 0;
}
