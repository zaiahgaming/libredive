import type { ActiveTabStats, PushSnapshotResult } from '../messages.js';
import {
  countActiveBlackoutPatterns,
  PRIVACY_CATEGORY_DOMAINS,
  type PrivacyBlackoutConfig,
  type PrivacyCategoryId,
} from '../privacy-policy.js';

export interface PushFeedbackBanner {
  tone: 'idle' | 'success' | 'warning' | 'error';
  text: string;
}

/**
 * Formats concise status feedback after clicking "Push Page Snapshot to LibreDive".
 */
export function formatPushFeedback(result: PushSnapshotResult | null | undefined): PushFeedbackBanner {
  if (!result) {
    return {
      tone: 'idle',
      text: 'Ready to push sanitized DOM & blackout rects to LibreDive',
    };
  }

  if (!result.ok) {
    return {
      tone: 'error',
      text: result.error || 'Snapshot push failed',
    };
  }

  const stats = result.stats;
  if (!stats) {
    return {
      tone: 'warning',
      text: 'No active web tab available to snapshot',
    };
  }

  if (stats.pageBlackedOut) {
    return {
      tone: result.pushedToDaemon ? 'success' : 'warning',
      text: result.pushedToDaemon
        ? 'Pushed page-blackout shield to daemon (0 elements leaked)'
        : 'Page blacked out locally (daemon disconnected)',
    };
  }

  const summary = `${stats.elementCount} elements · ${stats.sensitiveCount} redacted · ${stats.extractionMs.toFixed(1)} ms`;
  if (result.pushedToDaemon) {
    return {
      tone: 'success',
      text: `Pushed to LibreDive (${summary})`,
    };
  }

  return {
    tone: 'warning',
    text: `Captured locally — daemon offline (${summary})`,
  };
}

/**
 * Summarizes active tab grounding note cleanly for the popup.
 */
export function formatTabDomainNote(stats: ActiveTabStats | null): {
  blackedOut: boolean;
  text: string;
} {
  if (!stats) {
    return {
      blackedOut: false,
      text: 'Click "Push Page Snapshot to LibreDive" to inspect active tab',
    };
  }

  if (stats.pageBlackedOut) {
    return {
      blackedOut: true,
      text: `Shield Active: ${stats.pageBlackoutReason ?? 'Sensitive domain'}`,
    };
  }

  try {
    const host = new URL(stats.url).hostname || stats.url;
    return {
      blackedOut: false,
      text: `Grounded ${host} · ${stats.blackoutZoneCount} blackout zone(s)`,
    };
  } catch {
    return {
      blackedOut: false,
      text: stats.title || 'Active tab grounded',
    };
  }
}

export function formatBlackoutRuleCount(config: PrivacyBlackoutConfig): string {
  const total = countActiveBlackoutPatterns(config);
  const custom = config.customDomains.length;
  return custom > 0 ? `${total} rules (${custom} custom)` : `${total} rules`;
}

export function getCategoryDomainCount(category: PrivacyCategoryId): number {
  return PRIVACY_CATEGORY_DOMAINS[category].length;
}
