import { randomUUID } from 'node:crypto';
import type {
  ComputerAction,
  SafetyConfirmDecision,
  SafetyConfirmRequest,
  SafetyRiskLevel,
} from '@libredive/shared';
import { DEFAULT_BLACKOUT_APPS, DEFAULT_BLACKOUT_DOMAINS } from '@libredive/shared';
import type {
  ExtendedSafetyDecision,
  SafetyAuditEntry,
  SafetyEvaluationContext,
  SafetyEvaluationResult,
  SafetyGateResolution,
} from './types.js';

const GUIDE_ALLOWED_KINDS = new Set<ComputerAction['kind']>([
  'guide_highlight',
  'guide_callout',
  'guide_chart_bands',
  'guide_checklist',
  'guide_clear',
  'screenshot',
  'zoom',
  'cursor_position',
  'wait',
]);

const OS_MUTATION_KINDS = new Set<ComputerAction['kind']>([
  'click',
  'move',
  'drag',
  'mouse_down',
  'mouse_up',
  'scroll',
  'type',
  'key',
  'open_url',
  'focus_app',
]);

interface BuiltinDetector {
  id: string;
  riskLevel: SafetyRiskLevel;
  title: string;
  description: string;
  patterns: RegExp[];
  scope: 'ui' | 'shell' | 'both';
}

/**
 * Decodes bash/zsh ANSI-C `$'...'` strings (`\xNN`, `\uNNNN`, `\NNN` octal, `\t`, `\n`, `\\`, `\'`).
 */
function decodeAnsiCStrings(input: string): string {
  return input.replace(/\$'((?:\\.|[^'\\])*)'/g, (_full, body: string) =>
    body.replace(
      /\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|0?([0-7]{1,3})|([nrt\\'"abfv]))/g,
      (
        _esc,
        hex: string | undefined,
        uni: string | undefined,
        oct: string | undefined,
        simple: string | undefined,
      ) => {
        if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));
        if (uni !== undefined) return String.fromCharCode(parseInt(uni, 16));
        if (oct !== undefined) return String.fromCharCode(parseInt(oct, 8) & 0xff);
        switch (simple) {
          case 'n':
            return ' ';
          case 'r':
            return ' ';
          case 't':
            return ' ';
          case '\\':
            return '\\';
          case "'":
            return "'";
          case '"':
            return '"';
          default:
            return '';
        }
      },
    ),
  );
}

/**
 * Normalizes obfuscated shell & SQL commands before deterministic pattern matching:
 * - Decodes ANSI-C `$'...'` hex (`\xNN`) and octal (`\NNN`) escapes (`$'\x72\x6d' -rf /` -> `rm -rf /`)
 * - Strips empty quote pairs (`''`, `""`) and single-token quote-splitting (`r''m`, `r'm'`, `"rm"`)
 * - Strips backslash escapes inside command words (`\rm`, `r\m` -> `rm`)
 * - Strips SQL block comments (`/\*...\*\/`) and collapses whitespace/tabs/newlines
 */
export function normalizeShellCommand(raw: string): string {
  if (!raw) return '';
  let out = raw;
  // Decode ANSI-C $'...' hex/octal escapes first (P2-R2-3)
  out = decodeAnsiCStrings(out);
  // Strip SQL block comments (e.g. DROP/**/TABLE -> DROP TABLE)
  out = out.replace(/\/\*[\s\S]*?\*\//g, ' ');
  // Strip empty quote pairs (e.g. r''m -> rm, r""m -> rm)
  out = out.replace(/''|""/g, '');
  // Strip quote-splitting inside command words (e.g. r'm' -> rm, 'r'm -> rm, "su"do -> sudo)
  out = out.replace(/(?<=[a-zA-Z0-9_./-])['"](?=[a-zA-Z0-9_./-])|['"](?=[a-zA-Z0-9_./-]+['"])/g, '');
  // Unescape backslashes immediately preceding alphanumeric or slash characters (\rm, r\m -> rm)
  out = out.replace(/\\([a-zA-Z0-9_./-])/g, '$1');
  // Collapse tabs, newlines, and repeated whitespace to single spaces
  out = out.replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return out;
}

const BUILTIN_DETECTORS: BuiltinDetector[] = [
  {
    id: 'destructive-shell-command',
    riskLevel: 'critical',
    title: 'Confirm Destructive Terminal Command',
    description: 'This command could permanently modify or destroy files, disks, or system state.',
    patterns: [
      // Recursive/forced rm variants (including rm -r without -f, split flags, GNU long flags)
      /\brm\s+-[a-zA-Z]*[rR]/i,
      /\brm\b(?=.*(?:-r\b|-R\b|--recursive\b|-[a-zA-Z]*[rR]))/i,
      /\brm\b.*--no-preserve-root\b/i,
      /\bfind\b[^|;\n]*\s-delete\b/i,
      // Privilege escalation & disk/filesystem destroyers
      /\bsudo\s+/i,
      /\bmkfs(?:\.[a-z0-9]+)?\b/i,
      /\b(?:fdisk|parted|wipefs|shred)\b/i,
      /\bdd\b[^|;\n]*\b(?:if|of)=/i,
      /\bformat\s+[a-z]:/i,
      // Dangerous recursive permissions (777, 0777, a+rwx, o+w, setuid)
      /\bchmod\b[^|;\n]*(?:-[a-zA-Z]*R|--recursive)\b[^|;\n]*(?:0?777|a\+rwx|o\+w|\+s)/i,
      // Pipe-to-shell, decoded execution, & process substitution
      /curl\s+[^|]+\|\s*(ba|z)?sh/i,
      /wget\s+[^|]+\|\s*(ba|z)?sh/i,
      /\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?bin\/|env\s+)?(?:ba|z|da|k|a)?sh\b/i,
      /\bbase64\s+(?:-d|--decode)\b.*\|/i,
      /<\(\s*(?:curl|wget)\b/i,
      // Inline interpreters & subshell execution
      /\b(?:python\d*(?:\.\d+)?|pypy\d*)\b[^|;\n]*\s-c\b/i,
      /\b(?:node|bun|deno)\b[^|;\n]*\s(?:-e|--eval|-p)\b/i,
      /\b(?:perl|ruby)\b[^|;\n]*\s-e\b/i,
      /\bphp\b[^|;\n]*\s-r\b/i,
      /\bawk\b[^|;\n]*\bsystem\s*\(/i,
      /\b(?:\/(?:usr\/)?bin\/)?(?:ba|z|da|k|a)?sh\s+[^|;\n]*-c\b/i,
      /\beval\s+/i,
      /\$\([^)]+\)/,
      /`[^`]+`/,
      // Fork bombs & recursive background shell functions
      /:\(\)\s*\{/,
      /\b([a-zA-Z_]\w*)\s*\(\)\s*\{[^}]*\b\1\b[^}]*&/,
      // Destructive SQL (including after comment stripping)
      /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+(?:TABLE\s+)?\w+|DELETE\s+FROM\s+\w+)/i,
      // Destructive git operations
      /\bgit\s+push\b[^|;\n]*(?:--force(?:-with-lease)?|\s-f\b|\s\+[^\s]+)/i,
      /\bgit\s+reset\s+--hard\b/i,
      // Outbound data exfiltration
      /\bcurl\b[^|;\n]*(?:-d\s*@|--data(?:-[a-z]+)?\s*@|--upload-file|-T\s|-F\s+[^=]*=@)/i,
      /\b(?:nc|ncat|netcat|socat)\b/i,
      /\/dev\/tcp\//i,
      /\bscp\b/i,
    ],
    scope: 'shell',
  },
  {
    id: 'permanent-delete',
    riskLevel: 'critical',
    title: 'Confirm Permanent Deletion',
    description: 'This action deletes or permanently erases data.',
    patterns: [
      /\b(delete|delete permanently|remove permanently|empty trash|erase disk|factory reset|wipe|destroy|purge)\b/i,
    ],
    scope: 'ui',
  },
  {
    id: 'financial-checkout',
    riskLevel: 'critical',
    title: 'Confirm Purchase or Financial Transfer',
    description: 'This action could spend money, submit an order, or transfer funds.',
    patterns: [
      /\b(checkout|pay now|buy now|place order|submit order|complete purchase|wire transfer|transfer funds|send money|authorize payment|submit payment|confirm payment|complete payment|make payment|process payment|pay\s+\$?\d)/i,
    ],
    scope: 'ui',
  },
  {
    id: 'send-communication',
    riskLevel: 'high',
    title: 'Confirm Sending Message or Email',
    description: 'This action sends an external email or message that cannot be unsent.',
    patterns: [
      /\b(send email|send message|send reply|send now|dispatch email)\b/i,
      /^send$/i,
    ],
    scope: 'ui',
  },
  {
    id: 'publish-public-content',
    riskLevel: 'high',
    title: 'Confirm Publishing Content',
    description: 'This action publishes content publicly (article, post, deploy, or release).',
    patterns: [
      /\b(publish|publish post|publish article|post publicly|tweet|submit form|deploy to prod)\b/i,
    ],
    scope: 'ui',
  },
];

const YUBIKEY_SAFE_LOGIN_RE =
  /\b(yubikey|security key|passkey|hardware key|webauthn|sign in with sso|continue with google|continue with github|continue with apple)\b/i;

const PASSWORD_ROLE_RE = /\b(password|securetext|passwordbox|credential|secret)\b/i;

function safeCompileRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function wildcardDomainMatches(urlOrTitle: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const re = safeCompileRegex(escaped);
  return re ? re.test(urlOrTitle) : false;
}

interface PendingConfirmEntry {
  request: SafetyConfirmRequest;
  resolve: (resolution: SafetyGateResolution) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface SafetyGateOptions {
  /** Default confirmation timeout before auto-denying. Default: 30,000 ms. */
  confirmTimeoutMs?: number;
  onConfirmRequest?: (request: SafetyConfirmRequest) => void;
  onConfirmResolved?: (
    requestId: string,
    decision: 'approve' | 'deny' | 'always-allow-session',
  ) => void;
  onAlwaysBlockRuleAdded?: (pattern: string) => void;
}

/**
 * Deterministic Pre-Execution Safety Gate.
 * Runs entirely in TypeScript outside the LLM prompt (immune to prompt injection).
 */
export class SafetyGate {
  private readonly confirmTimeoutMs: number;
  private onConfirmRequest?: SafetyGateOptions['onConfirmRequest'];
  private onConfirmResolved?: SafetyGateOptions['onConfirmResolved'];
  private onAlwaysBlockRuleAdded?: SafetyGateOptions['onAlwaysBlockRuleAdded'];

  private readonly pending = new Map<string, PendingConfirmEntry>();
  private readonly sessionAllowlist = new Set<string>();
  private readonly runtimeNeverPatterns = new Set<string>();
  private readonly auditLog: SafetyAuditEntry[] = [];

  constructor(options: SafetyGateOptions = {}) {
    this.confirmTimeoutMs = options.confirmTimeoutMs ?? 30_000;
    this.onConfirmRequest = options.onConfirmRequest;
    this.onConfirmResolved = options.onConfirmResolved;
    this.onAlwaysBlockRuleAdded = options.onAlwaysBlockRuleAdded;
  }

  public addNeverListPattern(pattern: string): void {
    if (pattern.trim().length > 0) {
      this.runtimeNeverPatterns.add(pattern.trim());
    }
  }

  public removeNeverListPattern(pattern: string): boolean {
    return this.runtimeNeverPatterns.delete(pattern.trim());
  }

  public getRuntimeNeverPatterns(): string[] {
    return [...this.runtimeNeverPatterns];
  }

  public clearSessionAllowlist(): void {
    this.sessionAllowlist.clear();
  }

  public getPendingRequests(): SafetyConfirmRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  public getAuditLog(limit = 200): SafetyAuditEntry[] {
    if (this.auditLog.length <= limit) return [...this.auditLog];
    return this.auditLog.slice(this.auditLog.length - limit);
  }

  public clearAuditLog(): void {
    this.auditLog.length = 0;
  }

  /**
   * Deterministically evaluates a single ComputerAction BEFORE OS dispatch.
   */
  public evaluateAction(
    action: ComputerAction,
    ctx: SafetyEvaluationContext,
  ): SafetyEvaluationResult {
    const appName = ctx.foregroundWindow?.appName ?? ctx.targetElement?.appName;
    const targetLabel =
      ctx.targetElement?.name ??
      ('targetDescription' in action ? action.targetDescription : undefined) ??
      action.intent;

    // 1. GUIDE MODE HARD LOCK (Read-Only Guarantee)
    // Physically blocks ALL OS mutation actions; ONLY allows guide_* and read-only actions!
    if (ctx.controlMode === 'guide') {
      if (GUIDE_ALLOWED_KINDS.has(action.kind)) {
        return {
          verdict: 'allow',
          riskLevel: 'low',
          matchedRule: 'guide-mode-annotation-allowed',
          title: 'Guide annotation allowed',
          description: 'Read-only guide annotation action is allowed in Guide mode.',
          targetApp: appName,
          targetElementLabel: targetLabel,
        };
      }
      return {
        verdict: 'block',
        riskLevel: 'high',
        matchedRule: 'guide-mode-readonly-lock',
        title: 'Blocked by Guide Mode Read-Only Lock',
        description: `OS mutation action "${action.kind}" is hard-blocked while Guide Mode is active.`,
        targetApp: appName,
        targetElementLabel: targetLabel,
        blockedByGuideLock: true,
      };
    }

    // Read-only / guide overlay actions are always safe
    if (GUIDE_ALLOWED_KINDS.has(action.kind)) {
      return {
        verdict: 'allow',
        riskLevel: 'low',
        matchedRule: 'readonly-action',
        title: 'Read-only action',
        description: 'Non-mutating action allowed.',
        targetApp: appName,
        targetElementLabel: targetLabel,
      };
    }

    // 2. DRY-RUN MODE — preview target without firing OS input
    if (ctx.controlMode === 'dry-run' && OS_MUTATION_KINDS.has(action.kind)) {
      return {
        verdict: 'dry-run-preview',
        riskLevel: 'low',
        matchedRule: 'dry-run-preview',
        title: 'Dry-run preview',
        description: `Previewing "${action.kind}" without dispatching OS input.`,
        targetApp: appName,
        targetElementLabel: targetLabel,
      };
    }

    // Gather text surfaces to inspect deterministically
    const uiCorpus = [
      ctx.targetElement?.name ?? '',
      ctx.targetElement?.role ?? '',
      'targetDescription' in action ? (action.targetDescription ?? '') : '',
      action.intent ?? '',
      action.kind === 'open_url' ? action.url : '',
      action.kind === 'focus_app' ? action.appName : '',
    ]
      .filter(Boolean)
      .join(' | ');

    const shellCorpus = [
      action.kind === 'type' ? action.text : '',
      action.kind === 'key' ? action.combo : '',
      action.intent ?? '',
    ]
      .filter(Boolean)
      .join(' | ');
    const normalizedShellCorpus = normalizeShellCommand(shellCorpus);

    // 3. Credential / Password Field & Blackout App / Banking Domain Protection (ALWAYS before YubiKey!)
    const isPasswordElement =
      Boolean(ctx.targetElement?.isSensitive) ||
      PASSWORD_ROLE_RE.test(ctx.targetElement?.role ?? '') ||
      PASSWORD_ROLE_RE.test(ctx.targetElement?.name ?? '') ||
      (action.kind === 'type' &&
        Boolean(ctx.activeElements?.some((el) => el.focused && el.isSensitive)));

    if (isPasswordElement) {
      return this.applySessionAllowlistOrConfirm(
        {
          verdict: ctx.settings.safetyPreset === 'strict' ? 'block' : 'confirm',
          riskLevel: 'critical',
          matchedRule: 'credential-password-field',
          title: 'Confirm Password or Credential Entry',
          description:
            'Action targets a sensitive password or credential field. Manual confirmation is required.',
          targetApp: appName,
          targetElementLabel: targetLabel ?? 'Password field',
        },
        action.kind,
        appName,
        targetLabel,
      );
    }

    const blackoutMatch = this.checkBlackoutMatch(ctx, action);
    if (blackoutMatch) {
      return this.applySessionAllowlistOrConfirm(
        {
          verdict: ctx.settings.safetyPreset === 'strict' ? 'block' : 'confirm',
          riskLevel: 'critical',
          matchedRule: `blackout-zone:${blackoutMatch}`,
          title: 'Protected Privacy Blackout Zone',
          description: `Target "${blackoutMatch}" is protected by a privacy blackout rule.`,
          targetApp: appName,
          targetElementLabel: targetLabel,
        },
        action.kind,
        appName,
        targetLabel,
      );
    }

    // 4. Runtime "Always Block" Rules (added when user clicks Always Block)
    for (const pattern of this.runtimeNeverPatterns) {
      const re = safeCompileRegex(pattern);
      if (re && (re.test(uiCorpus) || re.test(shellCorpus) || re.test(normalizedShellCorpus))) {
        return {
          verdict: 'block',
          riskLevel: 'critical',
          matchedRule: `always-block:${pattern}`,
          title: 'Blocked by Never List',
          description: `Action matched permanent Never List rule "${pattern}".`,
          targetApp: appName,
          targetElementLabel: targetLabel,
        };
      }
    }

    // 5. Built-in High-Risk Deterministic Detectors (shell destructive, delete, checkout, send, publish)
    for (const detector of BUILTIN_DETECTORS) {
      const surfaces =
        detector.scope === 'shell'
          ? [shellCorpus, normalizedShellCorpus]
          : detector.scope === 'ui'
            ? [uiCorpus]
            : [uiCorpus, shellCorpus, normalizedShellCorpus];

      for (const pattern of detector.patterns) {
        if (surfaces.some((s) => Boolean(s) && pattern.test(s))) {
          return this.applySessionAllowlistOrConfirm(
            {
              verdict: 'confirm',
              riskLevel: detector.riskLevel,
              matchedRule: detector.id,
              title: detector.title,
              description: detector.description,
              targetApp: appName,
              targetElementLabel: targetLabel,
            },
            action.kind,
            appName,
            targetLabel,
          );
        }
      }
    }

    // 6. User-Editable Settings Never List (UI labels & shell commands)
    for (const pattern of ctx.settings.neverListShellPatterns) {
      const re = safeCompileRegex(pattern);
      if (re && ((shellCorpus && re.test(shellCorpus)) || (normalizedShellCorpus && re.test(normalizedShellCorpus)))) {
        return this.applySessionAllowlistOrConfirm(
          {
            verdict: 'confirm',
            riskLevel: 'critical',
            matchedRule: `never-list-shell:${pattern}`,
            title: 'Confirm Blocked Shell Command',
            description: `Command matched Never List shell pattern: ${pattern}`,
            targetApp: appName,
            targetElementLabel: targetLabel,
          },
          action.kind,
          appName,
          targetLabel,
        );
      }
    }

    for (const pattern of ctx.settings.neverListUiPatterns) {
      const re = safeCompileRegex(pattern);
      if (re && uiCorpus && re.test(uiCorpus)) {
        return this.applySessionAllowlistOrConfirm(
          {
            verdict: 'confirm',
            riskLevel: 'high',
            matchedRule: `never-list-ui:${pattern}`,
            title: 'Confirm Sensitive UI Action',
            description: `Action matched Never List UI pattern.`,
            targetApp: appName,
            targetElementLabel: targetLabel,
          },
          action.kind,
          appName,
          targetLabel,
        );
      }
    }

    // 7. Destructive keyboard shortcuts (Cmd+Backspace / Shift+Delete / Cmd+Enter in mail apps)
    if (action.kind === 'key') {
      const comboLower = action.combo.toLowerCase();
      if (
        comboLower.includes('shift+delete') ||
        (comboLower.includes('enter') &&
          (comboLower.includes('cmd') || comboLower.includes('ctrl') || comboLower.includes('meta')) &&
          Boolean(appName && /mail|gmail|outlook|slack|messages|discord/i.test(appName)))
      ) {
        return this.applySessionAllowlistOrConfirm(
          {
            verdict: 'confirm',
            riskLevel: 'high',
            matchedRule: 'sensitive-hotkey-combo',
            title: 'Confirm Sensitive Keyboard Shortcut',
            description: `Hotkey "${action.combo}" in ${appName ?? 'active app'} may send or permanently delete data.`,
            targetApp: appName,
            targetElementLabel: action.combo,
          },
          action.kind,
          appName,
          action.combo,
        );
      }
    }

    // 8. YubiKey / Hardware-MFA Safe Login Exemption (runs ONLY AFTER all security gates above!)
    // Never trusts LLM-supplied action.intent alone — checks targetElement.name or targetDescription.
    const yubikeySurface =
      ctx.targetElement?.name ??
      ('targetDescription' in action ? (action.targetDescription ?? '') : '');
    const isBenignYubikeyClick =
      ctx.settings.yubikeySafeLoginMode &&
      action.kind === 'click' &&
      !ctx.targetElement?.isSensitive &&
      !PASSWORD_ROLE_RE.test(ctx.targetElement?.role ?? '') &&
      Boolean(yubikeySurface) &&
      YUBIKEY_SAFE_LOGIN_RE.test(yubikeySurface);

    if (isBenignYubikeyClick) {
      return {
        verdict: 'allow',
        riskLevel: 'low',
        matchedRule: 'yubikey-safe-login-allowed',
        title: 'Safe hardware MFA / SSO button allowed',
        description: 'Non-credential YubiKey/SSO login button allowed by YubiKey Safe Login Mode.',
        targetApp: appName,
        targetElementLabel: targetLabel,
      };
    }

    return {
      verdict: 'allow',
      riskLevel: 'low',
      matchedRule: 'allowed',
      title: 'Action allowed',
      description: 'Passed deterministic safety policy.',
      targetApp: appName,
      targetElementLabel: targetLabel,
    };
  }

  /**
   * Pauses execution, emits a `SafetyConfirmRequest` to the UI (`ConfirmWindow`),
   * and awaits an explicit user decision (`approve` / `deny` / `always-allow-session` / `always-block`).
   * Automatically falls back to `deny` on timeout so unanswered prompts never execute.
   */
  public requestConfirmation(
    action: ComputerAction,
    evaluation: SafetyEvaluationResult,
    timeoutMs?: number,
  ): Promise<SafetyGateResolution> {
    const effectiveTimeout = timeoutMs ?? this.confirmTimeoutMs;
    const requestId = `confirm-${randomUUID().slice(0, 8)}`;

    const request: SafetyConfirmRequest = {
      id: requestId,
      title: evaluation.title,
      description: evaluation.description,
      action,
      riskLevel: evaluation.riskLevel,
      matchedRule: evaluation.matchedRule,
      targetApp: evaluation.targetApp,
      targetElementLabel: evaluation.targetElementLabel,
      countdownSeconds: Math.max(1, Math.ceil(effectiveTimeout / 1000)),
      createdAtMs: Date.now(),
    };

    return new Promise<SafetyGateResolution>((resolve) => {
      const timer =
        effectiveTimeout > 0
          ? setTimeout(() => {
              this.finalizePending(requestId, {
                requestId,
                decision: 'deny',
                source: 'timeout',
                timedOut: true,
              });
            }, effectiveTimeout)
          : null;

      if (timer && typeof timer.unref === 'function') {
        timer.unref();
      }

      this.pending.set(requestId, { request, resolve, timer });
      this.onConfirmRequest?.(request);
    });
  }

  /**
   * Resolves an active confirmation request from the protocol (`SafetyConfirmDecision`)
   * or an extended `'always-block'` decision.
   */
  public resolveDecision(
    decision:
      | SafetyConfirmDecision
      | {
          requestId: string;
          decision: ExtendedSafetyDecision;
          source?: 'click' | 'keyboard' | 'voice';
        },
  ): boolean {
    const entry = this.pending.get(decision.requestId);
    if (!entry) return false;

    const source = decision.source ?? 'click';

    if (decision.decision === 'always-allow-session') {
      // NEVER session-auto-allow critical actions (destructive shell, credentials, blackout, financial, delete)
      // and NEVER create wildcard *::* allowlist keys (P1-CORE-5)!
      if (entry.request.riskLevel !== 'critical') {
        const allowKey = this.buildSessionAllowKey(
          entry.request.matchedRule,
          entry.request.action.kind,
          entry.request.targetApp,
          entry.request.targetElementLabel,
        );
        if (allowKey) {
          this.sessionAllowlist.add(allowKey);
        }
      }
    } else if (decision.decision === 'always-block') {
      const pattern = this.deriveBlockPattern(entry.request);
      if (pattern) {
        this.addNeverListPattern(pattern);
        this.onAlwaysBlockRuleAdded?.(pattern);
      }
    }

    this.finalizePending(decision.requestId, {
      requestId: decision.requestId,
      decision: decision.decision,
      source,
    });
    return true;
  }

  /**
   * Cancels all pending confirmation requests (e.g. on emergency stop / barge-in),
   * resolving every pending promise safely to `'deny'`.
   */
  public cancelAllPending(): void {
    for (const requestId of [...this.pending.keys()]) {
      this.finalizePending(requestId, {
        requestId,
        decision: 'deny',
        source: 'keyboard',
      });
    }
  }

  /**
   * Records an evaluated/resolved action into the local deterministic audit log.
   */
  public recordAudit(
    action: ComputerAction,
    evaluation: SafetyEvaluationResult,
    resolution?: SafetyGateResolution,
  ): SafetyAuditEntry {
    const entry: SafetyAuditEntry = {
      id: `audit-${randomUUID().slice(0, 8)}`,
      timestampMs: Date.now(),
      action,
      verdict: evaluation.verdict,
      riskLevel: evaluation.riskLevel,
      matchedRule: evaluation.matchedRule,
      decision: resolution?.decision,
      source: resolution?.source,
      targetApp: evaluation.targetApp,
      targetElementLabel: evaluation.targetElementLabel,
    };
    this.auditLog.push(entry);
    if (this.auditLog.length > 500) {
      this.auditLog.shift();
    }
    return entry;
  }

  private finalizePending(requestId: string, resolution: SafetyGateResolution): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
    }
    this.pending.delete(requestId);
    const protocolDecision: 'approve' | 'deny' | 'always-allow-session' =
      resolution.decision === 'always-block' ? 'deny' : resolution.decision;
    this.onConfirmResolved?.(requestId, protocolDecision);
    entry.resolve(resolution);
  }

  private applySessionAllowlistOrConfirm(
    evaluation: SafetyEvaluationResult,
    actionKind: ComputerAction['kind'],
    appName?: string,
    targetLabel?: string,
  ): SafetyEvaluationResult {
    if (evaluation.verdict !== 'confirm' || evaluation.riskLevel === 'critical') {
      return evaluation;
    }
    const allowKey = this.buildSessionAllowKey(evaluation.matchedRule, actionKind, appName, targetLabel);
    if (allowKey && this.sessionAllowlist.has(allowKey)) {
      return {
        ...evaluation,
        verdict: 'allow',
        matchedRule: `${evaluation.matchedRule}:session-allowed`,
        description: 'Previously approved for this session.',
      };
    }
    return evaluation;
  }

  /**
   * Builds a strictly scoped session allowlist key (requires explicit non-empty appName AND targetLabel,
   * never falling back to wildcard `*`).
   */
  private buildSessionAllowKey(
    rule: string,
    actionKind: ComputerAction['kind'],
    appName?: string,
    label?: string,
  ): string | null {
    const cleanApp = appName?.trim().toLowerCase();
    const cleanLabel = label?.trim().toLowerCase();
    if (!cleanApp || !cleanLabel) return null;
    return `${rule}::${actionKind}::${cleanApp}::${cleanLabel}`;
  }

  private deriveBlockPattern(request: SafetyConfirmRequest): string | null {
    if (request.targetElementLabel && request.targetElementLabel.trim().length >= 2) {
      return request.targetElementLabel.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    if (request.action.kind === 'type' && request.action.text.trim().length >= 2) {
      return request.action.text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return null;
  }

  private checkBlackoutMatch(ctx: SafetyEvaluationContext, action: ComputerAction): string | null {
    const appName = ctx.foregroundWindow?.appName ?? ctx.targetElement?.appName ?? '';
    const windowUrl = ctx.foregroundWindow?.url ?? '';
    const windowTitle = ctx.foregroundWindow?.title ?? '';
    const openUrl = action.kind === 'open_url' ? action.url : '';
    const focusApp = action.kind === 'focus_app' ? action.appName : '';

    if (ctx.foregroundWindow?.isSensitive) {
      return appName || 'Sensitive Window';
    }

    const appTargets = [appName, focusApp].filter(Boolean).map((s) => s.toLowerCase());
    const urlTargets = [windowUrl, windowTitle, openUrl].filter(Boolean);

    // Check configured blackoutZones first
    for (const zone of ctx.settings.blackoutZones) {
      if (!zone.enabled || !zone.pattern) continue;
      if (zone.kind === 'app') {
        const pat = zone.pattern.toLowerCase();
        if (appTargets.some((a) => a.includes(pat))) {
          return zone.label;
        }
      } else if (zone.kind === 'domain') {
        if (urlTargets.some((u) => wildcardDomainMatches(u, zone.pattern!))) {
          return zone.label;
        }
      }
    }

    // Fallback default password managers & banking domains
    for (const defaultApp of DEFAULT_BLACKOUT_APPS) {
      const pat = defaultApp.toLowerCase();
      if (appTargets.some((a) => a.includes(pat))) {
        return defaultApp;
      }
    }
    for (const domain of DEFAULT_BLACKOUT_DOMAINS) {
      if (urlTargets.some((u) => wildcardDomainMatches(u, domain))) {
        return domain;
      }
    }

    return null;
  }
}
