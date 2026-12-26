import { z } from 'zod';
import {
  ControlModeSchema,
  MouseSpeedSchema,
  type ControlMode,
  type ForegroundWindowInfo,
  type MouseSpeed,
  type SkydiveSettings,
} from '@libredive/shared';

export const AppProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  matchApps: z.array(z.string().min(1)).default([]),
  matchTitles: z.array(z.string().min(1)).default([]),
  customInstructions: z.string().default(''),
  recommendedMouseSpeed: MouseSpeedSchema.default('balanced'),
  recommendedControlMode: ControlModeSchema.optional(),
  extraNeverUiPatterns: z.array(z.string().min(1)).default([]),
  extraNeverShellPatterns: z.array(z.string().min(1)).default([]),
  shortcutHints: z.record(z.string()).default({}),
  isPrivacySensitive: z.boolean().default(false),
  builtIn: z.boolean().optional(),
  enabled: z.boolean().default(true),
});
export type AppProfile = z.infer<typeof AppProfileSchema>;

export const UpsertAppProfileInputSchema = AppProfileSchema.partial({
  matchApps: true,
  matchTitles: true,
  customInstructions: true,
  recommendedMouseSpeed: true,
  extraNeverUiPatterns: true,
  extraNeverShellPatterns: true,
  shortcutHints: true,
  isPrivacySensitive: true,
  enabled: true,
});
export type UpsertAppProfileInput = z.infer<typeof UpsertAppProfileInputSchema>;

export interface ResolvedAppProfileOverlay {
  profile: AppProfile | null;
  mergedInstructions: string;
  effectiveMouseSpeed: MouseSpeed;
  recommendedControlMode?: ControlMode;
  extraNeverUiPatterns: string[];
  extraNeverShellPatterns: string[];
  shortcutHintsText: string;
}

export function createBuiltInAppProfiles(): AppProfile[] {
  return [
    {
      id: 'banking-vault',
      name: 'Banking & Password Vaults',
      matchApps: [
        '1Password',
        'Bitwarden',
        'KeePassXC',
        'Keychain Access',
        'Dashlane',
        'LastPass',
        'Proton Pass',
        'Passwords',
        'Vault',
      ],
      matchTitles: [
        'bankofamerica',
        'chase.com',
        'wellsfargo',
        'citibank',
        'paypal.com',
        'stripe.com',
        'vault.bitwarden',
        '1password',
        'banking',
        'online bank',
      ],
      customInstructions:
        'PRIVACY-CRITICAL APP: Never read, copy, or type passwords, PINs, account numbers, or payment authorizations without explicit human confirmation. Prefer Guide Mode.',
      recommendedMouseSpeed: 'step-by-step',
      recommendedControlMode: 'guide',
      extraNeverUiPatterns: [
        '\\b(reveal password|copy password|show secret|wire transfer|confirm transfer|approve transaction)\\b',
      ],
      extraNeverShellPatterns: [],
      shortcutHints: {
        'Lock Vault': 'Cmd/Ctrl+Shift+L',
      },
      isPrivacySensitive: true,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'photoshop',
      name: 'Photoshop & Photo Studio',
      matchApps: ['Adobe Photoshop', 'Photoshop', 'Photo Studio', 'GIMP', 'Affinity Photo'],
      matchTitles: ['Photoshop', 'Photo Studio', '.psd'],
      customInstructions:
        'Use smooth drags on adjustment sliders (Exposure, Contrast, Vibrance, Saturation, Warmth). Prefer non-destructive adjustment layers and verify canvas changes between steps.',
      recommendedMouseSpeed: 'fast',
      extraNeverUiPatterns: ['\\b(flatten and overwrite|delete all layers)\\b'],
      extraNeverShellPatterns: [],
      shortcutHints: {
        'Zoom In': 'Cmd/Ctrl++',
        'Zoom Out': 'Cmd/Ctrl+-',
        'Fit on Screen': 'Cmd/Ctrl+0',
        Undo: 'Cmd/Ctrl+Z',
        Export: 'Cmd/Ctrl+Shift+Alt+W',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'premiere',
      name: 'Premiere Pro & Timeline Studio',
      matchApps: ['Adobe Premiere Pro', 'Premiere Pro', 'Timeline Studio', 'DaVinci Resolve', 'Final Cut Pro'],
      matchTitles: ['Premiere', 'Timeline Studio', '.prproj'],
      customInstructions:
        'Use keyboard transport and timeline shortcuts where faster. Confirm export codec, resolution, and output path before launching final render.',
      recommendedMouseSpeed: 'fast',
      extraNeverUiPatterns: ['\\b(overwrite render|delete sequence)\\b'],
      extraNeverShellPatterns: [],
      shortcutHints: {
        'Play/Pause': 'Space',
        'Export Media': 'Cmd/Ctrl+M',
        'Razor Tool': 'C',
        'Selection Tool': 'V',
        'Zoom Timeline In': '=',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'vscode',
      name: 'VS Code & Cursor',
      matchApps: ['Visual Studio Code', 'Code', 'Cursor', 'Windsurf', 'Zed'],
      matchTitles: ['Visual Studio Code', 'Cursor'],
      customInstructions:
        'Prefer Command Palette shortcuts, Quick Open, and MCP/filesystem fast-path tools over slow pixel clicking. Never run destructive git force-push or rm commands without confirmation.',
      recommendedMouseSpeed: 'balanced',
      extraNeverUiPatterns: ['\\b(discard all changes|force push|delete branch)\\b'],
      extraNeverShellPatterns: ['\\bgit\\s+reset\\s+--hard\\b', '\\bgit\\s+clean\\s+-[a-zA-Z]*f'],
      shortcutHints: {
        'Command Palette': 'Cmd/Ctrl+Shift+P',
        'Quick Open': 'Cmd/Ctrl+P',
        'Toggle Terminal': 'Ctrl+`',
        'Global Search': 'Cmd/Ctrl+Shift+F',
        Save: 'Cmd/Ctrl+S',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'browser',
      name: 'Web Browsers (Chrome / Safari / Firefox)',
      matchApps: ['Google Chrome', 'Chrome', 'Safari', 'Firefox', 'Arc', 'Brave Browser', 'Microsoft Edge'],
      matchTitles: ['Google Chrome', 'Safari', 'Firefox', 'Mozilla Firefox'],
      customInstructions:
        'Use Accessibility/DOM refs when available. Always pause for explicit human approval before submitting orders, payments, public posts, or external forms.',
      recommendedMouseSpeed: 'balanced',
      extraNeverUiPatterns: ['\\b(complete order|confirm purchase|publish now|submit application)\\b'],
      extraNeverShellPatterns: [],
      shortcutHints: {
        'Focus Address Bar': 'Cmd/Ctrl+L',
        'New Tab': 'Cmd/Ctrl+T',
        'Find in Page': 'Cmd/Ctrl+F',
        Reload: 'Cmd/Ctrl+R',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'mail',
      name: 'Email Clients (Mail / Outlook / Gmail)',
      matchApps: ['Mail', 'Apple Mail', 'Microsoft Outlook', 'Outlook', 'Thunderbird', 'Mail Composer'],
      matchTitles: ['Gmail', 'Inbox', 'Outlook', 'Mail Composer', 'Compose'],
      customInstructions:
        'Draft replies cleanly and double-check recipients and attachments. ALWAYS pause for user confirmation before clicking Send, Reply All, or Forward.',
      recommendedMouseSpeed: 'deliberate',
      extraNeverUiPatterns: ['\\b(reply all|forward message|send email|send now|delete forever)\\b'],
      extraNeverShellPatterns: [],
      shortcutHints: {
        'New Message': 'Cmd/Ctrl+N',
        Reply: 'Cmd/Ctrl+R',
        Search: 'Cmd/Ctrl+F',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'chat',
      name: 'Team Chat (Slack / Discord)',
      matchApps: ['Slack', 'Discord', 'Messages', 'Microsoft Teams'],
      matchTitles: ['Slack', 'Discord', 'Teams'],
      customInstructions:
        'Verify the active channel or DM recipient before composing. Never post to @channel/@here or send external messages without confirmation.',
      recommendedMouseSpeed: 'deliberate',
      extraNeverUiPatterns: ['\\b(@channel|@here|@everyone|send message|post message)\\b'],
      extraNeverShellPatterns: [],
      shortcutHints: {
        'Quick Switcher': 'Cmd/Ctrl+K',
        'Search Messages': 'Cmd/Ctrl+F',
        'Mark Unread': 'Alt+Click',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'terminal',
      name: 'Terminal & Shell Emulators',
      matchApps: ['Terminal', 'iTerm2', 'iTerm', 'Warp', 'Alacritty', 'Kitty', 'WezTerm', 'GNOME Terminal'],
      matchTitles: ['bash', 'zsh', 'fish', 'Terminal', 'iTerm'],
      customInstructions:
        'Prefer dry-run flags and read-only inspection first. Never run destructive recursive deletes, privilege escalation, piped shell scripts, or force pushes without confirmation.',
      recommendedMouseSpeed: 'deliberate',
      extraNeverUiPatterns: [],
      extraNeverShellPatterns: [
        '\\bsystemctl\\s+(stop|disable|reboot|poweroff)\\b',
        '\\bkill\\s+-9\\s+-1\\b',
        '\\bshutdown\\b',
      ],
      shortcutHints: {
        Interrupt: 'Ctrl+C',
        'Clear Screen': 'Ctrl+L',
        'Reverse Search': 'Ctrl+R',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
    {
      id: 'spreadsheets',
      name: 'Spreadsheets (Excel / Google Sheets)',
      matchApps: ['Microsoft Excel', 'Excel', 'Numbers', 'LibreOffice Calc', 'Budget & Hike Sheet', 'Budget Sheet'],
      matchTitles: ['Google Sheets', '.xlsx', '.csv', 'Budget', 'Spreadsheet'],
      customInstructions:
        'Verify exact cell coordinates (e.g. D8) before entering formulas. Use standard formula syntax (=SUM, =AVERAGE) and press Enter cleanly.',
      recommendedMouseSpeed: 'balanced',
      extraNeverUiPatterns: ['\\b(delete sheet|clear entire workbook)\\b'],
      extraNeverShellPatterns: [],
      shortcutHints: {
        'Edit Cell': 'F2',
        'Fill Down': 'Cmd/Ctrl+D',
        'Insert Function': 'Shift+F3',
        Undo: 'Cmd/Ctrl+Z',
      },
      isPrivacySensitive: false,
      builtIn: true,
      enabled: true,
    },
  ];
}

function matchesPattern(haystack: string, pattern: string): boolean {
  if (!haystack || !pattern) return false;
  const lowerHaystack = haystack.toLowerCase();
  const lowerPat = pattern.toLowerCase();
  if (lowerHaystack.includes(lowerPat)) return true;
  try {
    return new RegExp(pattern, 'i').test(haystack);
  } catch {
    return false;
  }
}

export function formatShortcutHints(hints: Record<string, string>): string {
  const entries = Object.entries(hints);
  if (entries.length === 0) return '';
  return entries.map(([action, keys]) => `${action}: ${keys}`).join(' | ');
}

/**
 * Manages built-in and user-customized Per-App Smart Profiles.
 */
export class AppProfileManager {
  private readonly profiles = new Map<string, AppProfile>();

  constructor(opts?: { includeBuiltIns?: boolean; initialProfiles?: AppProfile[] }) {
    if (opts?.includeBuiltIns !== false) {
      for (const profile of createBuiltInAppProfiles()) {
        this.profiles.set(profile.id, profile);
      }
    }
    if (opts?.initialProfiles) {
      for (const profile of opts.initialProfiles) {
        this.upsert(profile);
      }
    }
  }

  public list(): AppProfile[] {
    return [...this.profiles.values()].map((p) => structuredClone(p));
  }

  public get(id: string): AppProfile | null {
    const found = this.profiles.get(id);
    return found ? structuredClone(found) : null;
  }

  public upsert(input: UpsertAppProfileInput): AppProfile {
    const existing = this.profiles.get(input.id);
    const merged = AppProfileSchema.parse({
      ...(existing ?? {}),
      ...input,
      builtIn: existing?.builtIn ?? input.builtIn ?? false,
    });
    this.profiles.set(merged.id, merged);
    return structuredClone(merged);
  }

  public delete(id: string): boolean {
    return this.profiles.delete(id);
  }

  /**
   * Auto-detects the best matching enabled profile for the active window.
   * Privacy-sensitive profiles (Banking / 1Password / Vaults) ALWAYS take precedence
   * over generic browser profiles when e.g. Chrome is viewing a banking domain!
   */
  public detectProfile(
    windowInfo?: Partial<ForegroundWindowInfo> | string | null,
  ): AppProfile | null {
    if (!windowInfo) return null;

    const appName = typeof windowInfo === 'string' ? windowInfo : (windowInfo.appName ?? '');
    const titleAndUrl =
      typeof windowInfo === 'string'
        ? ''
        : [windowInfo.title ?? '', windowInfo.url ?? ''].filter(Boolean).join(' ');

    if (!appName && !titleAndUrl) return null;

    let best: { profile: AppProfile; score: number } | null = null;

    for (const profile of this.profiles.values()) {
      if (!profile.enabled) continue;

      let score = 0;
      for (const appPat of profile.matchApps) {
        if (matchesPattern(appName, appPat)) {
          score = Math.max(
            score,
            appName.toLowerCase() === appPat.toLowerCase() ? 100 : 75,
          );
        }
      }
      for (const titlePat of profile.matchTitles) {
        if (matchesPattern(titleAndUrl, titlePat) || matchesPattern(appName, titlePat)) {
          score = Math.max(score, 85);
        }
      }

      if (score > 0) {
        // Specific web-app profiles (e.g. Google Sheets, Gmail, Banking) inside Chrome/Safari/Firefox
        // should beat the generic 'browser' container profile; privacy-sensitive profiles always win!
        const isGenericBrowser = profile.id === 'browser';
        const baseWeighted = isGenericBrowser ? Math.min(score, 65) : score;
        const weightedScore = baseWeighted + (profile.isPrivacySensitive ? 100 : 0);
        if (!best || weightedScore > best.score) {
          best = { profile, score: weightedScore };
        }
      }
    }

    return best ? structuredClone(best.profile) : null;
  }

  /**
   * Computes the dynamic per-app overlay (merged instructions, recommended MouseSpeed,
   * extra SafetyGate rules, and formatted shortcut hints) for the active window.
   */
  public resolveOverlay(
    windowInfo: Partial<ForegroundWindowInfo> | string | null | undefined,
    baseSettings: SkydiveSettings,
  ): ResolvedAppProfileOverlay {
    const profile = this.detectProfile(windowInfo);
    if (!profile) {
      return {
        profile: null,
        mergedInstructions: '',
        effectiveMouseSpeed: baseSettings.mouseSpeed,
        extraNeverUiPatterns: [],
        extraNeverShellPatterns: [],
        shortcutHintsText: '',
      };
    }

    const shortcutHintsText = formatShortcutHints(profile.shortcutHints);
    const instructionSections = [
      `Smart App Profile (${profile.name}):`,
      profile.customInstructions,
      shortcutHintsText ? `Shortcut Hints: ${shortcutHintsText}` : '',
    ].filter(Boolean);

    return {
      profile,
      mergedInstructions: instructionSections.join('\n'),
      effectiveMouseSpeed: profile.recommendedMouseSpeed,
      recommendedControlMode: profile.recommendedControlMode,
      extraNeverUiPatterns: [...profile.extraNeverUiPatterns],
      extraNeverShellPatterns: [...profile.extraNeverShellPatterns],
      shortcutHintsText,
    };
  }
}
