import { describe, expect, it } from 'vitest';
import { evaluateOriginPrivacy } from '@libredive/browser-bridge';
import {
  addCustomBlackoutDomain,
  buildOriginPolicyFromConfig,
  countActiveBlackoutPatterns,
  DEFAULT_PRIVACY_BLACKOUT_CONFIG,
  normalizeCustomDomainPattern,
  removeCustomBlackoutDomain,
  sanitizePrivacyBlackoutConfig,
  togglePrivacyCategory,
} from '../privacy-policy.js';
import {
  formatBlackoutRuleCount,
  formatPushFeedback,
  formatTabDomainNote,
  getCategoryDomainCount,
} from '../popup/privacy-controls.js';

describe('Privacy Auto-Blackout Domain Controls (privacy-policy.ts)', () => {
  it('normalizes URLs, ports, trailing dots, and wildcard domains while rejecting unsafe/invalid inputs', () => {
    expect(normalizeCustomDomainPattern('https://Portal.Acme.Internal/login?next=/')).toBe(
      'portal.acme.internal',
    );
    expect(normalizeCustomDomainPattern('*.Corp.Bank.')).toBe('*.corp.bank');
    expect(normalizeCustomDomainPattern('127.0.0.1:43120')).toBe('127.0.0.1');
    expect(normalizeCustomDomainPattern('localhost')).toBe('localhost');

    expect(normalizeCustomDomainPattern('')).toBeNull();
    expect(normalizeCustomDomainPattern('   ')).toBeNull();
    expect(normalizeCustomDomainPattern('*')).toBeNull();
    expect(normalizeCustomDomainPattern('*.*')).toBeNull();
    expect(normalizeCustomDomainPattern('*.com')).toBeNull();
    expect(normalizeCustomDomainPattern('not a valid domain!')).toBeNull();
  });

  it('toggles Banking, Password Managers, and Auth/OAuth categories and enforces them dynamically', () => {
    // Default config protects all 3 categories
    const defaultPolicy = buildOriginPolicyFromConfig(DEFAULT_PRIVACY_BLACKOUT_CONFIG, true);
    expect(evaluateOriginPrivacy('https://online.chase.com/accounts', defaultPolicy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://vault.bitwarden.com/', defaultPolicy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://accounts.google.com/signin', defaultPolicy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://docs.example.com/guide', defaultPolicy).blackedOut).toBe(false);

    // Turning off Auth/OAuth permits accounts.google.com while keeping Banking & Vaults blacked out
    const noAuth = togglePrivacyCategory(DEFAULT_PRIVACY_BLACKOUT_CONFIG, 'authOAuth', false);
    const noAuthPolicy = buildOriginPolicyFromConfig(noAuth, true);
    expect(evaluateOriginPrivacy('https://accounts.google.com/signin', noAuthPolicy).blackedOut).toBe(false);
    expect(evaluateOriginPrivacy('https://online.chase.com/accounts', noAuthPolicy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://my.1password.com/vault', noAuthPolicy).blackedOut).toBe(true);

    // Turning off Banking permits chase.com while keeping Password Managers & chrome:// blocked
    const noBanking = togglePrivacyCategory(noAuth, 'banking', false);
    const noBankingPolicy = buildOriginPolicyFromConfig(noBanking, true);
    expect(evaluateOriginPrivacy('https://online.chase.com/accounts', noBankingPolicy).blackedOut).toBe(false);
    expect(evaluateOriginPrivacy('https://vault.bitwarden.com/', noBankingPolicy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('chrome://settings', noBankingPolicy).blackedOut).toBe(true);
  });

  it('adds, deduplicates, sanitizes, and removes custom blackout domains with live enforcement', () => {
    const added1 = addCustomBlackoutDomain(
      DEFAULT_PRIVACY_BLACKOUT_CONFIG,
      'https://payroll.acme.internal/dashboard',
    );
    expect(added1.added).toBe('payroll.acme.internal');
    expect(added1.error).toBeUndefined();

    // Duplicate rejected cleanly
    const dup = addCustomBlackoutDomain(added1.config, 'PAYROLL.ACME.INTERNAL');
    expect(dup.added).toBeNull();
    expect(dup.error).toContain('already');

    // Wildcard custom domain added
    const added2 = addCustomBlackoutDomain(added1.config, '*.vault.local');
    expect(added2.added).toBe('*.vault.local');
    expect(added2.config.customDomains).toEqual(['payroll.acme.internal', '*.vault.local']);

    const policy = buildOriginPolicyFromConfig(added2.config, true);
    expect(evaluateOriginPrivacy('https://payroll.acme.internal/run', policy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://eu.vault.local/keys', policy).blackedOut).toBe(true);

    // Removing custom domain re-enables grounding immediately
    const afterRemove = removeCustomBlackoutDomain(added2.config, 'payroll.acme.internal');
    expect(afterRemove.customDomains).toEqual(['*.vault.local']);
    const afterPolicy = buildOriginPolicyFromConfig(afterRemove, true);
    expect(evaluateOriginPrivacy('https://payroll.acme.internal/run', afterPolicy).blackedOut).toBe(false);
    expect(evaluateOriginPrivacy('https://eu.vault.local/keys', afterPolicy).blackedOut).toBe(true);

    // Sanitizer handles malformed persisted storage gracefully
    const hydrated = sanitizePrivacyBlackoutConfig({
      categories: { banking: false, passwordManagers: 'bad', authOAuth: true },
      customDomains: ['https://secret.corp.io/x', '*', 'secret.corp.io', 42],
    });
    expect(hydrated.categories).toEqual({
      banking: false,
      passwordManagers: true,
      authOAuth: true,
    });
    expect(hydrated.customDomains).toEqual(['secret.corp.io']);
  });

  it('keeps chrome:// privileged schemes blocked even when Privacy Shield toggle is paused', () => {
    const pausedPolicy = buildOriginPolicyFromConfig(DEFAULT_PRIVACY_BLACKOUT_CONFIG, false);
    expect(evaluateOriginPrivacy('chrome://extensions', pausedPolicy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('edge://settings', pausedPolicy).blackedOut).toBe(true);
    expect(evaluateOriginPrivacy('https://online.chase.com/', pausedPolicy).blackedOut).toBe(false);
  });
});

describe('Popup UI Formatters & One-Click Context Push Feedback', () => {
  it('formats rule counts, tab notes, and one-click push feedback accurately', () => {
    expect(getCategoryDomainCount('banking')).toBeGreaterThan(10);
    expect(countActiveBlackoutPatterns(DEFAULT_PRIVACY_BLACKOUT_CONFIG)).toBeGreaterThan(30);

    const withCustom = addCustomBlackoutDomain(DEFAULT_PRIVACY_BLACKOUT_CONFIG, '*.internal.fin').config;
    expect(formatBlackoutRuleCount(withCustom)).toContain('(1 custom)');

    const pushedSuccess = formatPushFeedback({
      ok: true,
      pushedToDaemon: true,
      pushedAtMs: Date.now(),
      stats: {
        tabId: 1,
        url: 'https://app.example.com/checkout',
        title: 'Checkout',
        elementCount: 14,
        sensitiveCount: 4,
        blackoutZoneCount: 4,
        pageBlackedOut: false,
        extractionMs: 1.8,
        updatedAtMs: Date.now(),
      },
    });
    expect(pushedSuccess.tone).toBe('success');
    expect(pushedSuccess.text).toContain('Pushed to LibreDive');
    expect(pushedSuccess.text).toContain('14 elements');
    expect(pushedSuccess.text).toContain('4 redacted');

    const offlineCapture = formatPushFeedback({
      ok: true,
      pushedToDaemon: false,
      pushedAtMs: Date.now(),
      stats: {
        tabId: 1,
        url: 'https://app.example.com/checkout',
        title: 'Checkout',
        elementCount: 14,
        sensitiveCount: 4,
        blackoutZoneCount: 4,
        pageBlackedOut: false,
        extractionMs: 1.8,
        updatedAtMs: Date.now(),
      },
    });
    expect(offlineCapture.tone).toBe('warning');
    expect(offlineCapture.text).toContain('daemon offline');

    const blackoutPush = formatPushFeedback({
      ok: true,
      pushedToDaemon: true,
      pushedAtMs: Date.now(),
      stats: {
        tabId: 2,
        url: 'https://online.chase.com/',
        title: 'Chase',
        elementCount: 0,
        sensitiveCount: 0,
        blackoutZoneCount: 1,
        pageBlackedOut: true,
        pageBlackoutReason: 'Protected sensitive domain',
        extractionMs: 0,
        updatedAtMs: Date.now(),
      },
    });
    expect(blackoutPush.tone).toBe('success');
    expect(blackoutPush.text).toContain('0 elements leaked');

    const note = formatTabDomainNote({
      tabId: 2,
      url: 'https://online.chase.com/',
      title: 'Chase',
      elementCount: 0,
      sensitiveCount: 0,
      blackoutZoneCount: 1,
      pageBlackedOut: true,
      pageBlackoutReason: 'Sensitive domain',
      extractionMs: 0,
      updatedAtMs: Date.now(),
    });
    expect(note.blackedOut).toBe(true);
    expect(note.text).toContain('Shield Active');
  });
});
