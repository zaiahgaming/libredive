import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import type { LocalToolDefinition, ToolRiskMetadata } from './types.js';

// ============================================================================
// 1. Custom Security Errors
// ============================================================================

export class PathTraversalError extends Error {
  public readonly requestedPath: string;
  public readonly workspaceRoot: string;

  constructor(requestedPath: string, workspaceRoot: string, detail?: string) {
    super(
      `Path traversal denied: "${requestedPath}" escapes workspace root "${workspaceRoot}"${detail ? ` (${detail})` : ''}`,
    );
    this.name = 'PathTraversalError';
    this.requestedPath = requestedPath;
    this.workspaceRoot = workspaceRoot;
  }
}

export class SsrfBlockedError extends Error {
  public readonly url: string;
  public readonly reason: string;

  constructor(url: string, reason: string) {
    super(`SSRF protection blocked request to "${url}": ${reason}`);
    this.name = 'SsrfBlockedError';
    this.url = url;
    this.reason = reason;
  }
}

// ============================================================================
// 2. Shell Risk Classification (Aligned with @libredive/core SafetyGate)
// ============================================================================

interface ShellRiskRule {
  id: string;
  riskLevel: 'critical' | 'high' | 'medium';
  reason: string;
  patterns: RegExp[];
}

/**
 * Normalizes a shell/SQL command string before deterministic risk pattern matching:
 * - Strips empty quote-splitting pairs (`r''m`, `s""udo`)
 * - Strips single-char backslash escapes inside words (`\rm`, `r\m`, `\sudo`)
 * - Strips SQL block comments (`DROP\/\*...*\*\/TABLE` -> `DROP TABLE`)
 * - Collapses tabs/newlines/runs of whitespace to single spaces
 */
export function normalizeShellCommand(command: string): string {
  return command
    .replace(/''|""/g, '')
    .replace(/\\([a-zA-Z0-9_./-])/g, '$1')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const SHELL_RISK_RULES: ShellRiskRule[] = [
  {
    id: 'destructive-shell-command',
    riskLevel: 'critical',
    reason: 'Destructive terminal command that can permanently destroy files, disks, or system state.',
    patterns: [
      /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f/i,
      /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r/i,
      /\brm\b(?=.*(?:-r\b|-R\b|--recursive\b|-[a-zA-Z]*[rR]))(?=.*(?:-f\b|--force\b|-[a-zA-Z]*f))/i,
      /\brm\b.*--no-preserve-root\b/i,
      /\b(?:sudo|doas)\s+/i,
      /\bsu\s+(?:-\s*)?root\b/i,
      /\bmkfs(?:\.[a-z0-9]+)?\b/i,
      /\bwipefs\b/i,
      /\bdd\b(?=.*\b(?:if|of)=)/i,
      /\bchmod\s+[^|]*-[a-zA-Z]*R[^|]*(?:\b0?777\b|\ba\+rwx\b|\bo\+w\b)/i,
      /\bfind\b.*\s-delete\b/i,
      /curl\s+[^|]+\|\s*(?:ba|z|da|k|a)?sh\b/i,
      /wget\s+[^|]+\|\s*(?:ba|z|da|k|a)?sh\b/i,
      /\|\s*(?:sudo\s+)?(?:\/(?:usr\/)?bin\/|env\s+)?(?:ba|z|da|k|a)?sh\b/i,
      /\b(?:ba|z|da|k|a)?sh\s+<\(\s*(?:curl|wget)\b/i,
      /\bbase64\s+(?:-d|--decode)\b.*\|/i,
      /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+(?:TABLE\s+)?\w+|DELETE\s+FROM\s+\w+)/i,
      /\bgit\s+push\b.*(?:--force(?:-with-lease)?\b|\s-f\b|\s\+\S+:\S+)/i,
      /\bformat\s+[a-z]:/i,
      />\s*\/dev\/(?:sd[a-z]|nvme\d+n\d+|disk\d+)/i,
      /(?:^|[;\s])(?::|[a-zA-Z_][a-zA-Z0-9_]*)\s*\(\s*\)\s*\{[^}]*\|\s*(?::|[a-zA-Z_][a-zA-Z0-9_]*)\s*&/i,
    ],
  },
  {
    id: 'high-risk-shell-command',
    riskLevel: 'high',
    reason: 'High-impact system, recursive delete, inline interpreter, subshell, exfiltration, or deployment command.',
    patterns: [
      /\brm\b(?=.*(?:-r\b|-R\b|--recursive\b|-[a-zA-Z]*[rR]))/i,
      /\bshred\s+/i,
      /\b(?:python\d*(?:\.\d+)?|pypy\d*)\s+[^|]*-[a-zA-Z]*c\b/i,
      /\b(?:node|nodejs|bun|deno)\s+[^|]*(?:-e\b|--eval\b|-p\b|--print\b|\beval\s+)/i,
      /\b(?:perl|ruby|irb)\s+[^|]*-[a-zA-Z]*e\b/i,
      /\bphp\s+[^|]*-r\b/i,
      /\b(?:ba|z|da|k|a)?sh\s+[^|]*-[a-zA-Z]*c\b/i,
      /\beval\s+/i,
      /\$'[^']*\\(?:x[0-9a-fA-F]{2}|[0-7]{3}|u[0-9a-fA-F]{4})/,
      /(?:\$\(|`)\s*(?:curl|wget|base64)\b/i,
      /\bawk\b.*\bsystem\s*\(/i,
      /\bcurl\b.*(?:\s-d\s+@|\s--data(?:-[a-z]+)?(?:=|\s+)@|\s-F\s+[^=\s]+=@|\s-T\b|\s--upload-file\b)/i,
      /\b(?:nc|ncat|netcat|socat)\s+/i,
      /\bscp\s+/i,
      /\/dev\/(?:tcp|udp)\//i,
      /\bgit\s+reset\s+--hard\b/i,
      /\bgit\s+clean\s+-[a-zA-Z]*f/i,
      /\bkill\s+-9\b/i,
      /\b(?:killall|pkill)\s+/i,
      /\b(?:shutdown|reboot|poweroff|halt)\b/i,
      /\b(?:chown|chmod)\s+-[a-zA-Z]*R\b/i,
      /\bnpm\s+publish\b/i,
      /\bdocker\s+(?:rm\s+-f|system\s+prune|volume\s+prune)\b/i,
      /\bkubectl\s+delete\b/i,
      /\bterraform\s+destroy\b/i,
      /\biptables\b/i,
      /\bcrontab\s+-r\b/i,
    ],
  },
  {
    id: 'mutating-shell-command',
    riskLevel: 'medium',
    reason: 'Command modifies files, packages, or repository state.',
    patterns: [
      /\b(?:rm|mv|cp|mkdir|rmdir|touch|chmod|chown|ln)\s+/i,
      /\bgit\s+(?:commit|push|merge|rebase|cherry-pick|checkout|switch|stash|branch\s+-[dD])\b/i,
      /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|remove|uninstall|update)\b/i,
      /\b(?:pip|pip3|uv|poetry)\s+(?:install|uninstall)\b/i,
      /\b(?:apt|apt-get|brew|dnf|yum|pacman)\s+(?:install|remove|purge|upgrade)\b/i,
      /\bsed\s+-[a-zA-Z]*i/i,
      /(?:^|[^0-9&])>>?\s*[^\s&]/,
    ],
  },
];

/**
 * Classifies a shell command into deterministic risk metadata aligned with
 * `@libredive/core`'s `SafetyGate` rules. Evaluates both raw and normalized forms
 * to defeat quote-splitting, backslash-escaping, whitespace, and SQL-comment obfuscation.
 */
export function classifyShellRisk(command: string): ToolRiskMetadata {
  const rawTrimmed = command.trim();
  const normalized = normalizeShellCommand(rawTrimmed);
  const forms = normalized !== rawTrimmed ? [rawTrimmed, normalized] : [rawTrimmed];

  for (const rule of SHELL_RISK_RULES) {
    for (const pattern of rule.patterns) {
      if (forms.some((form) => pattern.test(form))) {
        return {
          riskLevel: rule.riskLevel,
          mutating: true,
          requiresConfirmation: rule.riskLevel === 'critical' || rule.riskLevel === 'high',
          matchedRule: rule.id,
          reason: rule.reason,
        };
      }
    }
  }

  return {
    riskLevel: 'low',
    mutating: false,
    requiresConfirmation: false,
    matchedRule: 'shell-readonly-or-benign',
    reason: 'Command did not match destructive or mutating shell patterns.',
  };
}

// ============================================================================
// 3. Environment Scrubbing (Prevents API Key / Secret Leakage to Child Shells)
// ============================================================================

const SENSITIVE_ENV_KEY_PATTERNS: RegExp[] = [
  /(?:^|_)(?:API_?KEY|APIKEY|SECRET|SECRET_?KEY|TOKEN|PAT|ACCESS_?TOKEN|REFRESH_?TOKEN|ID_?TOKEN|AUTH_?TOKEN|SECURITY_?TOKEN|PASSWORD|PASSWD|PRIVATE_?KEY|CREDENTIAL|CREDENTIALS|AUTH_?KEY|ACCESS_?KEY|CLIENT_?SECRET|SIGNING_?KEY|WEBHOOK_?SECRET|SESSION_?SECRET|ENCRYPTION_?KEY|MASTER_?KEY|BEARER|COOKIE)(?:$|_)/i,
  /(?:PASSWORD|PASSWD|PASSFILE|APIKEY|SECRETKEY|AUTHTOKEN|ACCESSKEY|PRIVATEKEY)$/i,
  /(?:^|_)(?:MYSQL_PWD|DB_PWD|REDIS_AUTH|REDIS_PASSWORD|PGPASSWORD|PGPASSFILE|KUBECONFIG|DOCKER_AUTH_CONFIG|GOOGLE_APPLICATION_CREDENTIALS|SSH_AUTH_SOCK|SSH_AGENT_PID|NPM_TOKEN|GH_TOKEN|GITHUB_TOKEN)(?:$|_)/i,
  /(?:^|_)(?:DATABASE_?URL|DB_?URL|DB_?PASSWORD|REDIS_?URL|MONGO(?:DB)?_?URI|POSTGRES_?URL|CONNECTION_?STRING)(?:$|_)/i,
  /^(?:AZURE|LIBREDIVE)_.*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i,
  /^(?:OPENAI|ANTHROPIC|GEMINI|GOOGLE_API|GOOGLE_AI|GOOGLE_GENERATIVE_AI|GROQ|OPENROUTER|TOGETHER|FIREWORKS|MISTRAL|DEEPSEEK|COHERE|PERPLEXITY|XAI|REPLICATE|HUGGINGFACE|HF|ELEVENLABS|CARTESIA|DEEPGRAM|STRIPE|TWILIO|SENDGRID|SLACK|DISCORD|TELEGRAM|GH|GITHUB|GITLAB|NPM|PYPI|DOCKER|VERCEL|CLOUDFLARE|SUPABASE|FIREBASE|AWS_ACCESS|AWS_SECRET|AWS_SESSION|AWS_SECURITY|AZURE_CLIENT|GCP_SA)_/i,
];

const PROXY_ENV_KEY_RE = /^(?:HTTP|HTTPS|ALL|FTP|NO)_PROXY$/i;

/**
 * Returns a copy of `sourceEnv` with API keys, tokens, DB/cloud passwords,
 * kubeconfig/docker auth, and credentialed proxy URLs stripped, while keeping
 * essential runtime variables and any explicitly allowlisted keys.
 */
export function scrubEnvironment(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  allowEnvVars: readonly string[] = [],
): NodeJS.ProcessEnv {
  const allowSet = new Set(allowEnvVars.map((k) => k.toUpperCase()));
  const clean: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (allowSet.has(key.toUpperCase())) {
      clean[key] = value;
      continue;
    }
    // Strip proxy variables that embed userinfo credentials (`user:pass@host`)
    if (PROXY_ENV_KEY_RE.test(key) && /@/.test(value)) {
      continue;
    }
    const isSensitive = SENSITIVE_ENV_KEY_PATTERNS.some((re) => re.test(key));
    if (!isSensitive) {
      clean[key] = value;
    }
  }

  return clean;
}

// ============================================================================
// 4. Workspace-Jailed Canonical + Symlink-Aware Path Resolution
// ============================================================================

function isContainedInRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return candidate.startsWith(prefix);
}

const MAX_SYMLINK_HOPS = 16;

async function resolveWithinRootReal(
  rootReal: string,
  originalRequest: string,
  targetPath: string,
  depth: number,
): Promise<string> {
  if (depth > MAX_SYMLINK_HOPS) {
    throw new PathTraversalError(
      originalRequest,
      rootReal,
      `symlink resolution exceeded ${MAX_SYMLINK_HOPS} hops (possible cycle)`,
    );
  }

  const candidate = path.resolve(rootReal, targetPath || '.');
  if (!isContainedInRoot(candidate, rootReal)) {
    throw new PathTraversalError(originalRequest, rootReal, 'lexical path escape');
  }

  const rel = path.relative(rootReal, candidate);
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let current = rootReal;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const next = path.join(current, seg);
    if (!isContainedInRoot(next, rootReal)) {
      throw new PathTraversalError(originalRequest, rootReal, 'segment escapes workspace');
    }

    let st: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      st = await fs.lstat(next);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // Every ancestor up to `current` has been verified as a real in-workspace node.
        const uncreatedPath = path.join(current, ...segments.slice(i));
        if (!isContainedInRoot(uncreatedPath, rootReal)) {
          throw new PathTraversalError(originalRequest, rootReal, 'uncreated target escapes workspace');
        }
        return uncreatedPath;
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      const linkTarget = await fs.readlink(next);
      const resolvedLink = path.resolve(current, linkTarget);
      if (!isContainedInRoot(resolvedLink, rootReal)) {
        throw new PathTraversalError(
          originalRequest,
          rootReal,
          'symlink target escapes workspace',
        );
      }
      const remainder = segments.slice(i + 1);
      const combined = remainder.length > 0 ? path.join(resolvedLink, ...remainder) : resolvedLink;
      return resolveWithinRootReal(rootReal, originalRequest, combined, depth + 1);
    }

    current = next;
  }

  // Belt-and-suspenders canonical check on existing target
  const realFinal = await fs.realpath(current);
  if (!isContainedInRoot(realFinal, rootReal)) {
    throw new PathTraversalError(originalRequest, rootReal, 'canonical realpath escapes workspace');
  }
  return realFinal;
}

const DOT_HOMOGLYPH_RE = /[\uFF0E\u2024\uFE52\u3002\uFF61]/g;
const SLASH_HOMOGLYPH_RE = /[\uFF0F\u2215\u2044\uFF3C\u29F5\u2216]/g;
const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g;

function assertNoObfuscatedTraversal(targetPath: string, workspaceRoot: string): void {
  // Reject null bytes and ASCII control characters
  if (/[\x00-\x1f\x7f]/.test(targetPath)) {
    throw new PathTraversalError(targetPath, workspaceRoot, 'control character or null byte in path');
  }

  // Reject Windows-style backslash traversal, leading backslash root, drive-letter paths (C:\...), and UNC paths (\\host\share)
  if (
    targetPath.includes('\\') &&
    (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(targetPath) ||
      /^[a-zA-Z]:[\\/]/.test(targetPath) ||
      targetPath.startsWith('\\'))
  ) {
    throw new PathTraversalError(targetPath, workspaceRoot, 'backslash or drive/UNC path traversal');
  }

  // Reject URL-encoded / multi-encoded traversal (%2e%2e, %2f, %5c, %00)
  if (targetPath.includes('%')) {
    let decoded = targetPath;
    for (let pass = 0; pass < 4; pass++) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      } catch {
        break;
      }
      if (
        /[\x00-\x1f\x7f]/.test(decoded) ||
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decoded) ||
        decoded.startsWith('/') ||
        decoded.startsWith('\\')
      ) {
        throw new PathTraversalError(targetPath, workspaceRoot, 'URL-encoded path traversal');
      }
    }
    if (
      /(?:%2e|%2f|%5c|%00|%c0%ae|%c0%af|%c1%9c)/i.test(targetPath) ||
      /(?:%2e|%2f|%5c|%00)/i.test(decoded)
    ) {
      throw new PathTraversalError(targetPath, workspaceRoot, 'encoded path traversal sequence');
    }
  }

  // Reject Unicode homoglyph dot/slash/drive-letter traversal (e.g. ．．／etc／passwd, Ｃ:\Windows)
  const homoglyphNormalized = targetPath
    .normalize('NFKC')
    .replace(ZERO_WIDTH_RE, '')
    .replace(DOT_HOMOGLYPH_RE, '.')
    .replace(SLASH_HOMOGLYPH_RE, '/');
  if (
    homoglyphNormalized !== targetPath &&
    (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(homoglyphNormalized) ||
      /^[a-zA-Z]:[\\/]/.test(homoglyphNormalized) ||
      homoglyphNormalized.startsWith('/') ||
      homoglyphNormalized.startsWith('\\'))
  ) {
    throw new PathTraversalError(targetPath, workspaceRoot, 'Unicode homoglyph path traversal');
  }
}

/**
 * Resolves `targetPath` strictly inside `workspaceRoot`.
 * Rejects null bytes, control chars, lexical `../` traversal, backslash/URL-encoded/Unicode
 * homoglyph traversal, sibling prefix collisions, absolute escapes, AND single- or multi-hop
 * symlink chains (including dangling symlinks and cycles) that resolve outside `workspaceRoot`.
 */
export async function resolveWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
): Promise<{ absolutePath: string; relativePath: string; workspaceRealRoot: string }> {
  assertNoObfuscatedTraversal(targetPath, workspaceRoot);

  const rootResolved = path.resolve(workspaceRoot);
  let rootReal: string;
  try {
    rootReal = await fs.realpath(rootResolved);
  } catch {
    throw new PathTraversalError(targetPath, workspaceRoot, 'workspace root does not exist');
  }

  // Normalize absolute paths constructed using the non-realpath root (e.g. /var -> /private/var)
  let effectiveTarget = targetPath;
  if (path.isAbsolute(targetPath) && isContainedInRoot(path.resolve(targetPath), rootResolved)) {
    effectiveTarget = path.relative(rootResolved, path.resolve(targetPath));
  }

  const absolutePath = await resolveWithinRootReal(rootReal, targetPath, effectiveTarget, 0);
  return {
    absolutePath,
    relativePath: path.relative(rootReal, absolutePath) || '.',
    workspaceRealRoot: rootReal,
  };
}

// ============================================================================
// 5. SSRF-Safe IP & URL Validation
// ============================================================================

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function uint32ToIpv4(n: number): string {
  return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;
}

export function isBlockedIpv4(ip: string): string | null {
  const num = ipv4ToUint32(ip);
  if (num === null) return null;

  const first = (num >>> 24) & 0xff;
  const second = (num >>> 16) & 0xff;

  if (first === 0) return 'unspecified 0.0.0.0/8';
  if (first === 10) return 'private RFC1918 10.0.0.0/8';
  if (first === 100 && second >= 64 && second <= 127) return 'carrier-grade NAT 100.64.0.0/10';
  if (first === 127) return 'loopback 127.0.0.0/8';
  if (first === 169 && second === 254) return 'link-local / cloud metadata 169.254.0.0/16';
  if (first === 172 && second >= 16 && second <= 31) return 'private RFC1918 172.16.0.0/12';
  if (first === 192 && second === 168) return 'private RFC1918 192.168.0.0/16';
  if (first === 192 && second === 0 && ((num >>> 8) & 0xff) === 0) return 'IETF protocol 192.0.0.0/24';
  if (first === 198 && (second === 18 || second === 19)) return 'benchmarking 198.18.0.0/15';
  if (first >= 224) return 'multicast/reserved >=224.0.0.0';

  return null;
}

function parseIpv6Hextets(rawIp: string): number[] | null {
  // Strip zone index (e.g. fe80::1%eth0)
  const ip = rawIp.split('%')[0]!.toLowerCase();

  // Convert embedded dotted IPv4 tail (e.g. ::ffff:127.0.0.1) into two hex groups
  let normalized = ip;
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const v4Part = ip.slice(lastColon + 1);
    const v4Num = ipv4ToUint32(v4Part);
    if (v4Num === null) return null;
    const hi = ((v4Num >>> 16) & 0xffff).toString(16);
    const lo = (v4Num & 0xffff).toString(16);
    normalized = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const parts = segment.split(':');
    const out: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseGroups(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(doubleColonParts[0]!);
  const right = parseGroups(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isBlockedIpv6(ip: string): string | null {
  const h = parseIpv6Hextets(ip);
  if (!h) return 'invalid IPv6 address';

  const isAllZero = h.every((g) => g === 0);
  if (isAllZero) return 'unspecified IPv6 ::';

  const isLoopback = h.slice(0, 7).every((g) => g === 0) && h[7] === 1;
  if (isLoopback) return 'loopback IPv6 ::1';

  // Unique Local Addresses fc00::/7
  if ((h[0]! & 0xfe00) === 0xfc00) return 'unique local IPv6 fc00::/7';

  // Link-local fe80::/10
  if ((h[0]! & 0xffc0) === 0xfe80) return 'link-local IPv6 fe80::/10';

  // Deprecated site-local fec0::/10
  if ((h[0]! & 0xffc0) === 0xfec0) return 'site-local IPv6 fec0::/10';

  // Multicast ff00::/8
  if ((h[0]! & 0xff00) === 0xff00) return 'multicast IPv6 ff00::/8';

  // IPv4-mapped IPv6 ::ffff:0:0/96
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    const v4Ip = uint32ToIpv4((((h[6]! << 16) | h[7]!) >>> 0));
    return `IPv4-mapped IPv6 ::ffff:0:0/96 (${v4Ip})`;
  }

  // IPv4-translated SIIT IPv6 ::ffff:0:0:0/96
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    const v4Ip = uint32ToIpv4((((h[6]! << 16) | h[7]!) >>> 0));
    return `IPv4-translated IPv6 ::ffff:0:0:0/96 (${v4Ip})`;
  }

  // IPv4-compatible / reserved ::/96
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    const v4Ip = uint32ToIpv4((((h[6]! << 16) | h[7]!) >>> 0));
    return `IPv4-compatible IPv6 ::/96 (${v4Ip})`;
  }

  // NAT64 well-known 64:ff9b::/96
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0
  ) {
    return 'NAT64 well-known IPv6 64:ff9b::/96';
  }

  // NAT64 local-use 64:ff9b:1::/48 (RFC 8215)
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) {
    return 'NAT64 local-use IPv6 64:ff9b:1::/48';
  }

  // Discard-only 100::/64 (RFC 6666)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
    return 'discard-only IPv6 100::/64';
  }

  // Teredo 2001:0000::/32 (RFC 4380)
  if (h[0] === 0x2001 && h[1] === 0x0000) {
    return 'Teredo IPv6 2001:0000::/32';
  }

  // Documentation 2001:db8::/32 (RFC 3849)
  if (h[0] === 0x2001 && h[1] === 0x0db8) {
    return 'documentation IPv6 2001:db8::/32';
  }

  // 6to4 2002::/16 (deprecated RFC 7526)
  if (h[0] === 0x2002) {
    const v4Ip = uint32ToIpv4((((h[1]! << 16) | h[2]!) >>> 0));
    return `6to4 IPv6 2002::/16 (${v4Ip})`;
  }

  return null;
}

export function isBlockedIpAddress(ip: string): string | null {
  const version = net.isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version === 6) return isBlockedIpv6(ip);
  return null;
}

function extractRawAuthorityHost(rawUrl: string): string | null {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)/.exec(rawUrl.trim());
  if (!match) return null;
  let authority = match[1]!;
  const atIdx = authority.lastIndexOf('@');
  if (atIdx !== -1) authority = authority.slice(atIdx + 1);
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    return closeIdx === -1 ? authority : authority.slice(1, closeIdx);
  }
  const colonIdx = authority.indexOf(':');
  return colonIdx === -1 ? authority : authority.slice(0, colonIdx);
}

/**
 * Detects obfuscated IPv4 literals (octal octets like `0177.0.0.1`, hex like `0x7f000001`,
 * single integer like `2130706433`, or shorthand like `127.1` / `10.0.1`).
 */
function isObfuscatedIpv4Host(rawHost: string): boolean {
  const host = rawHost.trim().replace(/\.+$/, '');
  if (!host || host.includes(':')) return false;
  // Pure decimal integer or hex literal (e.g. 2130706433, 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return true;
  // Dotted numeric host (all parts are decimal, octal, or hex numbers)
  const parts = host.split('.');
  if (parts.length >= 2 && parts.length <= 4 && parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/i.test(p))) {
    // Shorthand (<4 parts) OR any hex part OR any leading-zero octal octet (e.g. 0177)
    if (parts.length !== 4) return true;
    if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith('0')))) return true;
  }
  return false;
}

function hostMatchesAllowlist(hostname: string, allowlistedHosts: readonly string[]): boolean {
  const lower = hostname.toLowerCase();
  for (const entry of allowlistedHosts) {
    const pattern = entry.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!pattern) continue;
    if (pattern === lower) return true;
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // '.example.com'
      if (lower.endsWith(suffix) && lower.length > suffix.length) return true;
    }
  }
  return false;
}

export interface SsrfValidationOptions {
  allowlistedHosts?: readonly string[];
  allowPrivateIps?: boolean;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface ResolvedSafeUrl {
  url: URL;
  pinnedAddress?: { address: string; family: 4 | 6 };
}

export async function assertUrlSafeForFetchWithResolution(
  rawUrl: string,
  options: SsrfValidationOptions = {},
): Promise<ResolvedSafeUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(rawUrl, 'invalid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError(rawUrl, `disallowed protocol "${parsed.protocol}"`);
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!rawHost) {
    throw new SsrfBlockedError(rawUrl, 'missing hostname');
  }

  if (options.allowPrivateIps || hostMatchesAllowlist(rawHost, options.allowlistedHosts ?? [])) {
    return { url: parsed };
  }

  // Reject obfuscated octal/hex/integer/shorthand IPv4 encodings before trusting normalization
  const preNormHost = extractRawAuthorityHost(rawUrl);
  if (preNormHost && isObfuscatedIpv4Host(preNormHost)) {
    throw new SsrfBlockedError(rawUrl, `obfuscated/non-standard IPv4 host "${preNormHost}"`);
  }

  // Block loopback/internal hostnames directly (after stripping ALL trailing dots)
  if (
    rawHost === 'localhost' ||
    rawHost.endsWith('.localhost') ||
    rawHost.endsWith('.local') ||
    rawHost.endsWith('.internal') ||
    rawHost.endsWith('.home.arpa') ||
    rawHost === 'metadata.google.internal' ||
    rawHost === 'metadata.goog' ||
    rawHost === 'instance-data' ||
    rawHost === 'metadata'
  ) {
    throw new SsrfBlockedError(rawUrl, `blocked local/internal hostname "${rawHost}"`);
  }

  // Check IP literals directly
  const ipVersion = net.isIP(rawHost);
  if (ipVersion === 4) {
    const reason = isBlockedIpv4(rawHost);
    if (reason) throw new SsrfBlockedError(rawUrl, reason);
    return { url: parsed, pinnedAddress: { address: rawHost, family: 4 } };
  }
  if (ipVersion === 6) {
    const reason = isBlockedIpv6(rawHost);
    if (reason) throw new SsrfBlockedError(rawUrl, reason);
    return { url: parsed, pinnedAddress: { address: rawHost, family: 6 } };
  }

  // Resolve DNS and inspect ALL returned A/AAAA addresses to defeat DNS rebinding / private CNAMEs
  const lookup =
    options.dnsLookup ??
    ((hostname: string) => dns.lookup(hostname, { all: true }));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(rawHost);
  } catch (err) {
    throw new SsrfBlockedError(
      rawUrl,
      `DNS resolution failed for "${rawHost}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (records.length === 0) {
    throw new SsrfBlockedError(rawUrl, `DNS returned no records for "${rawHost}"`);
  }

  for (const record of records) {
    const reason = isBlockedIpAddress(record.address);
    if (reason) {
      throw new SsrfBlockedError(
        rawUrl,
        `hostname "${rawHost}" resolved to blocked IP ${record.address} (${reason})`,
      );
    }
  }

  const first = records[0]!;
  const family: 4 | 6 = first.family === 6 || net.isIPv6(first.address) ? 6 : 4;
  return {
    url: parsed,
    pinnedAddress: { address: first.address, family },
  };
}

export async function assertUrlSafeForFetch(
  rawUrl: string,
  options: SsrfValidationOptions = {},
): Promise<URL> {
  const { url } = await assertUrlSafeForFetchWithResolution(rawUrl, options);
  return url;
}

const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
]);

/**
 * Strips sensitive credential headers when following a cross-origin redirect.
 */
export function stripCrossOriginHeaders(
  headers: Record<string, string>,
  extraStripNames: readonly string[] = [],
): Record<string, string> {
  const extraSet = new Set(extraStripNames.map((h) => h.toLowerCase()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (SENSITIVE_REDIRECT_HEADERS.has(lower) || extraSet.has(lower)) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

/**
 * Performs an HTTP/HTTPS request via Node's built-in `http`/`https` modules with a
 * custom `lookup` hook pinned strictly to the pre-validated IP address, defeating
 * DNS-rebinding TOCTOU while preserving TLS SNI and certificate verification.
 */
export function pinnedNodeHttpFetch(
  targetUrl: URL,
  pinned: { address: string; family: 4 | 6 },
  init: {
    method: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const mod = isHttps ? https : http;

    const customLookup: net.LookupFunction = (_hostname, lookupOpts, callback) => {
      if (typeof lookupOpts === 'object' && lookupOpts !== null && lookupOpts.all) {
        callback(null, [{ address: pinned.address, family: pinned.family }]);
      } else {
        callback(null, pinned.address, pinned.family);
      }
    };

    const req = mod.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: init.method,
        headers: init.headers,
        lookup: customLookup,
        ...(isHttps ? { servername: targetUrl.hostname } : {}),
        signal: init.signal,
      },
      (res) => {
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) {
            for (const item of v) respHeaders.append(k, item);
          } else if (v !== undefined) {
            respHeaders.set(k, v);
          }
        }

        const status = res.statusCode ?? 200;
        const statusText = res.statusMessage ?? '';
        const noBodyStatus = status === 204 || status === 205 || status === 304 || init.method === 'HEAD';

        if (noBodyStatus) {
          res.resume();
          resolve(new Response(null, { status, statusText, headers: respHeaders }));
          return;
        }

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            res.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
            res.on('end', () => controller.close());
            res.on('error', (err) => controller.error(err));
          },
          cancel() {
            res.destroy();
          },
        });

        resolve(new Response(stream, { status, statusText, headers: respHeaders }));
      },
    );

    req.on('error', reject);
    if (init.body !== undefined && init.method !== 'GET' && init.method !== 'HEAD') {
      req.write(init.body, 'utf8');
    }
    req.end();
  });
}

// ============================================================================
// 6. Cross-Platform Clipboard with Headless In-Memory Fallback
// ============================================================================

export interface ClipboardResult {
  text: string;
  backend: 'system' | 'memory';
}

function runQuickCommand(
  cmd: string,
  args: string[],
  input?: string,
  timeoutMs = 2_000,
): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, stdout: string) => {
      if (settled) return;
      settled = true;
      resolve({ ok, stdout });
    };

    try {
      const child = spawn(cmd, args, {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish(false, '');
      }, timeoutMs);
      timer.unref?.();

      child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.on('error', () => {
        clearTimeout(timer);
        finish(false, '');
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        finish(code === 0, Buffer.concat(chunks).toString('utf8'));
      });

      if (input !== undefined) {
        child.stdin.write(input, 'utf8');
      }
      child.stdin.end();
    } catch {
      finish(false, '');
    }
  });
}

export class CrossPlatformClipboard {
  private memoryBuffer = '';
  private readonly forceMemory: boolean;

  constructor(options: { forceMemory?: boolean } = {}) {
    this.forceMemory = options.forceMemory ?? false;
  }

  public async read(): Promise<ClipboardResult> {
    if (!this.forceMemory) {
      const candidates = this.getReadCommands();
      for (const [cmd, args] of candidates) {
        const res = await runQuickCommand(cmd, args);
        if (res.ok) {
          this.memoryBuffer = res.stdout;
          return { text: res.stdout, backend: 'system' };
        }
      }
    }
    return { text: this.memoryBuffer, backend: 'memory' };
  }

  public async write(text: string): Promise<ClipboardResult> {
    this.memoryBuffer = text;
    if (!this.forceMemory) {
      const candidates = this.getWriteCommands();
      for (const [cmd, args] of candidates) {
        const res = await runQuickCommand(cmd, args, text);
        if (res.ok) {
          return { text, backend: 'system' };
        }
      }
    }
    return { text, backend: 'memory' };
  }

  private getReadCommands(): Array<[string, string[]]> {
    if (process.platform === 'darwin') {
      return [['pbpaste', []]];
    }
    if (process.platform === 'win32') {
      return [['powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw']]];
    }
    // Linux: only try GUI clipboard tools if a display server is present
    const cmds: Array<[string, string[]]> = [];
    if (process.env['WAYLAND_DISPLAY']) {
      cmds.push(['wl-paste', ['--no-newline']]);
    }
    if (process.env['DISPLAY']) {
      cmds.push(['xclip', ['-selection', 'clipboard', '-o']]);
      cmds.push(['xsel', ['--clipboard', '--output']]);
    }
    return cmds;
  }

  private getWriteCommands(): Array<[string, string[]]> {
    if (process.platform === 'darwin') {
      return [['pbcopy', []]];
    }
    if (process.platform === 'win32') {
      return [
        [
          'powershell',
          ['-NoProfile', '-Command', '$input | Out-String -Stream | Set-Clipboard'],
        ],
      ];
    }
    const cmds: Array<[string, string[]]> = [];
    if (process.env['WAYLAND_DISPLAY']) {
      cmds.push(['wl-copy', []]);
    }
    if (process.env['DISPLAY']) {
      cmds.push(['xclip', ['-selection', 'clipboard', '-i']]);
      cmds.push(['xsel', ['--clipboard', '--input']]);
    }
    return cmds;
  }
}

// ============================================================================
// 7. Sandboxed Local Fast-Path Tool Implementations
// ============================================================================

export interface LocalToolsOptions {
  /** Workspace root directory. All `shell_exec` and `fs_*` ops are jailed inside this root. */
  workspaceRoot: string;
  /** Default shell timeout in ms. Default: 15_000. */
  defaultShellTimeoutMs?: number;
  /** Maximum allowed shell timeout in ms. Default: 120_000. */
  maxShellTimeoutMs?: number;
  /** Default max combined stdout/stderr bytes for `shell_exec`. Default: 65_536. */
  defaultMaxOutputBytes?: number;
  /** Env var names explicitly allowed through `shell_exec` env scrubbing. */
  allowEnvVars?: string[];
  /** Explicit host allowlist for `http_fetch_safe` (e.g. `['127.0.0.1']` for local tests). */
  httpAllowlistedHosts?: string[];
  /** Default HTTP timeout in ms. Default: 15_000. */
  defaultHttpTimeoutMs?: number;
  /** Default max HTTP response body bytes. Default: 262_144 (256 KiB). */
  defaultHttpMaxBytes?: number;
  /** Custom fetch implementation for `http_fetch_safe`. */
  fetchImpl?: typeof fetch;
  /** Custom DNS lookup for SSRF testing. */
  dnsLookup?: SsrfValidationOptions['dnsLookup'];
  /** Force in-memory clipboard (useful in CI/headless tests). */
  forceMemoryClipboard?: boolean;
}

export interface ShellExecOutput {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  cwd: string;
  durationMs: number;
  risk: ToolRiskMetadata;
}

export interface FsReadOutput {
  path: string;
  content: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  truncated: boolean;
  bytes: number;
}

export interface FsWriteOutput {
  path: string;
  bytesWritten: number;
  mode: 'overwrite' | 'append';
}

export interface FsListEntry {
  path: string;
  name: string;
  type: 'file' | 'directory' | 'symlink' | 'other';
  size?: number;
}

export interface FsListOutput {
  root: string;
  entries: FsListEntry[];
  truncated: boolean;
}

export interface FsSearchMatch {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface FsSearchOutput {
  query: string;
  matches: FsSearchMatch[];
  filesScanned: number;
  truncated: boolean;
}

export interface HttpFetchOutput {
  url: string;
  finalUrl: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  durationMs: number;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid parameter "${field}": expected string`);
  }
  return value;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  return undefined;
}

function matchesSimpleGlob(filename: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(filename);
}

const DEFAULT_IGNORED_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'coverage']);

export class LocalToolset {
  public readonly workspaceRoot: string;
  private readonly options: LocalToolsOptions;
  private readonly clipboard: CrossPlatformClipboard;
  private readonly tools = new Map<string, LocalToolDefinition>();

  constructor(options: LocalToolsOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.options = options;
    this.clipboard = new CrossPlatformClipboard({
      forceMemory: options.forceMemoryClipboard,
    });
    this.registerBuiltins();
  }

  public getTools(): LocalToolDefinition[] {
    return [...this.tools.values()];
  }

  public getTool(name: string): LocalToolDefinition | undefined {
    return this.tools.get(name);
  }

  public registerTool(tool: LocalToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  // ---- Direct typed helpers for programmatic callers ----

  public async shellExec(params: {
    command: string;
    cwd?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    allowEnvVars?: string[];
  }): Promise<ShellExecOutput> {
    const start = Date.now();
    const command = params.command;
    const risk = classifyShellRisk(command);
    const resolvedCwd = await resolveWorkspacePath(this.workspaceRoot, params.cwd ?? '.');

    const defaultTimeout = this.options.defaultShellTimeoutMs ?? 15_000;
    const maxTimeout = this.options.maxShellTimeoutMs ?? 120_000;
    const timeoutMs = Math.max(
      50,
      Math.min(maxTimeout, params.timeoutMs ?? defaultTimeout),
    );
    const maxOutputBytes = Math.max(
      256,
      params.maxOutputBytes ?? this.options.defaultMaxOutputBytes ?? 65_536,
    );

    const allowVars = [
      ...(this.options.allowEnvVars ?? []),
      ...(params.allowEnvVars ?? []),
    ];
    const cleanEnv = scrubEnvironment(process.env, allowVars);

    const isWin = process.platform === 'win32';
    const shellBin = isWin ? (process.env['COMSPEC'] ?? 'cmd.exe') : '/bin/sh';
    const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];

    return new Promise<ShellExecOutput>((resolve, reject) => {
      const child = spawn(shellBin, shellArgs, {
        cwd: resolvedCwd.absolutePath,
        env: cleanEnv,
        detached: !isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const killProcessTree = (sig: NodeJS.Signals) => {
        if (!isWin && child.pid) {
          try {
            process.kill(-child.pid, sig);
            return;
          } catch {
            // fall back to direct kill
          }
        }
        try {
          child.kill(sig);
        } catch {
          // ignore
        }
      };

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalBytes = 0;
      let truncated = false;
      let timedOut = false;

      const appendChunk = (target: Buffer[], chunk: Buffer) => {
        if (totalBytes >= maxOutputBytes) {
          truncated = true;
          return;
        }
        const remaining = maxOutputBytes - totalBytes;
        if (chunk.length > remaining) {
          target.push(chunk.subarray(0, remaining));
          totalBytes = maxOutputBytes;
          truncated = true;
        } else {
          target.push(chunk);
          totalBytes += chunk.length;
        }
      };

      child.stdout.on('data', (chunk: Buffer) => appendChunk(stdoutChunks, chunk));
      child.stderr.on('data', (chunk: Buffer) => appendChunk(stderrChunks, chunk));

      let killEscalationTimer: ReturnType<typeof setTimeout> | null = null;
      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        killProcessTree('SIGTERM');
        killEscalationTimer = setTimeout(() => {
          killProcessTree('SIGKILL');
        }, 500);
        killEscalationTimer.unref?.();
      }, timeoutMs);
      timeoutTimer.unref?.();

      child.on('error', (err) => {
        clearTimeout(timeoutTimer);
        if (killEscalationTimer) clearTimeout(killEscalationTimer);
        reject(err);
      });

      child.on('close', (exitCode, signal) => {
        clearTimeout(timeoutTimer);
        if (killEscalationTimer) clearTimeout(killEscalationTimer);
        resolve({
          exitCode,
          signal,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          timedOut,
          truncated,
          cwd: resolvedCwd.relativePath,
          durationMs: Date.now() - start,
          risk,
        });
      });
    });
  }

  public async fsRead(params: {
    path: string;
    startLine?: number;
    endLine?: number;
    maxBytes?: number;
  }): Promise<FsReadOutput> {
    const resolved = await resolveWorkspacePath(this.workspaceRoot, params.path);
    const stat = await fs.stat(resolved.absolutePath);
    if (stat.isDirectory()) {
      throw new Error(`Cannot read directory as file: "${resolved.relativePath}"`);
    }

    const maxBytes = Math.max(256, Math.min(10_485_760, Math.floor(params.maxBytes ?? 131_072)));
    const readCap = maxBytes + 1;
    const allocSize = Math.min(readCap, Math.max(1, stat.size || readCap));
    const buf = Buffer.allocUnsafe(allocSize);
    let totalRead = 0;

    const fh = await fs.open(resolved.absolutePath, 'r');
    try {
      while (totalRead < readCap) {
        const remaining = buf.length - totalRead;
        if (remaining <= 0) break;
        const { bytesRead } = await fh.read(buf, totalRead, remaining, totalRead);
        if (bytesRead === 0) break;
        totalRead += bytesRead;
      }
    } finally {
      await fh.close();
    }

    const truncated = totalRead > maxBytes || stat.size > maxBytes;
    const sliceBuf = buf.subarray(0, Math.min(totalRead, maxBytes));

    const fullText = sliceBuf.toString('utf8');
    const lines = fullText.split(/\r?\n/);
    const totalLines = lines.length;

    const startLine = Math.max(1, Math.floor(params.startLine ?? 1));
    const endLine = Math.min(totalLines, Math.floor(params.endLine ?? totalLines));

    const selected =
      startLine <= endLine ? lines.slice(startLine - 1, endLine).join('\n') : '';

    return {
      path: resolved.relativePath,
      content: selected,
      totalLines,
      startLine,
      endLine,
      truncated,
      bytes: sliceBuf.length,
    };
  }

  public async fsWrite(params: {
    path: string;
    content: string;
    mode?: 'overwrite' | 'append';
    createDirs?: boolean;
  }): Promise<FsWriteOutput> {
    const resolved = await resolveWorkspacePath(this.workspaceRoot, params.path);
    const mode = params.mode ?? 'overwrite';
    const createDirs = params.createDirs ?? true;

    if (createDirs) {
      await fs.mkdir(path.dirname(resolved.absolutePath), { recursive: true });
    }

    // Re-verify canonical workspace containment after mkdir & before write
    const verified = await resolveWorkspacePath(this.workspaceRoot, params.path);
    const data = Buffer.from(params.content, 'utf8');

    if (mode === 'append') {
      await fs.appendFile(verified.absolutePath, data);
    } else {
      await fs.writeFile(verified.absolutePath, data);
    }

    return {
      path: verified.relativePath,
      bytesWritten: data.length,
      mode,
    };
  }

  public async fsList(params: {
    path?: string;
    recursive?: boolean;
    maxDepth?: number;
    maxEntries?: number;
    includeHidden?: boolean;
  }): Promise<FsListOutput> {
    const resolved = await resolveWorkspacePath(this.workspaceRoot, params.path ?? '.');
    const recursive = params.recursive ?? false;
    const maxDepth = Math.max(1, params.maxDepth ?? 3);
    const maxEntries = Math.max(1, Math.min(2_000, params.maxEntries ?? 200));
    const includeHidden = params.includeHidden ?? false;

    const entries: FsListEntry[] = [];
    let truncated = false;

    const walk = async (dirAbs: string, depth: number): Promise<void> => {
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }

      const dirents = await fs.readdir(dirAbs, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));

      for (const dirent of dirents) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        if (!includeHidden && dirent.name.startsWith('.')) continue;

        const childAbs = path.join(dirAbs, dirent.name);
        const childRel = path.relative(resolved.workspaceRealRoot, childAbs);

        if (dirent.isSymbolicLink()) {
          // Verify symlink does not escape workspace root; skip external links silently
          try {
            const realTarget = await fs.realpath(childAbs);
            if (!isContainedInRoot(realTarget, resolved.workspaceRealRoot)) {
              continue;
            }
          } catch {
            continue;
          }
          entries.push({ path: childRel, name: dirent.name, type: 'symlink' });
          continue;
        }

        if (dirent.isDirectory()) {
          entries.push({ path: childRel, name: dirent.name, type: 'directory' });
          if (recursive && depth < maxDepth && !DEFAULT_IGNORED_DIRS.has(dirent.name)) {
            await walk(childAbs, depth + 1);
          }
        } else if (dirent.isFile()) {
          let size: number | undefined;
          try {
            const st = await fs.stat(childAbs);
            size = st.size;
          } catch {
            // ignore
          }
          entries.push({ path: childRel, name: dirent.name, type: 'file', size });
        } else {
          entries.push({ path: childRel, name: dirent.name, type: 'other' });
        }
      }
    };

    await walk(resolved.absolutePath, 1);

    return {
      root: resolved.relativePath,
      entries,
      truncated,
    };
  }

  public async fsSearch(params: {
    query: string;
    path?: string;
    isRegex?: boolean;
    caseSensitive?: boolean;
    filePattern?: string;
    maxResults?: number;
  }): Promise<FsSearchOutput> {
    const resolved = await resolveWorkspacePath(this.workspaceRoot, params.path ?? '.');
    const maxResults = Math.max(1, Math.min(500, params.maxResults ?? 50));
    const flags = params.caseSensitive ? 'g' : 'gi';
    if (params.isRegex) {
      if (params.query.length > 256) {
        throw new Error('Unsafe regex pattern: exceeds maximum length of 256 characters');
      }
      // Reject nested quantifiers prone to catastrophic ReDoS backtracking (e.g. `(a+)+`, `(a|a)*`, `([^x]*)+`)
      if (/\([^)]*(?:[+*]|\{\d+,\d*\})[^)]*\)\s*(?:[+*?]|\{\d+,)/.test(params.query)) {
        throw new Error('Unsafe regex pattern: nested quantifiers are disallowed (potential ReDoS)');
      }
    }
    const regex = params.isRegex
      ? new RegExp(params.query, flags)
      : new RegExp(params.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);

    const matches: FsSearchMatch[] = [];
    let filesScanned = 0;
    let truncated = false;

    const scanFile = async (fileAbs: string) => {
      if (matches.length >= maxResults) {
        truncated = true;
        return;
      }
      const stat = await fs.stat(fileAbs);
      if (stat.size > 512_000) return; // skip huge files

      const buf = await fs.readFile(fileAbs);
      // Skip binary files containing null bytes in the first 4 KiB
      const probeLen = Math.min(buf.length, 4096);
      for (let i = 0; i < probeLen; i++) {
        if (buf[i] === 0) return;
      }

      filesScanned++;
      const rel = path.relative(resolved.workspaceRealRoot, fileAbs);
      const lines = buf.toString('utf8').split(/\r?\n/);

      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const lineText = lines[lineIdx]!;
        regex.lastIndex = 0;
        const m = regex.exec(lineText);
        if (m) {
          matches.push({
            path: rel,
            line: lineIdx + 1,
            column: m.index + 1,
            text: lineText.length > 300 ? `${lineText.slice(0, 300)}...` : lineText,
          });
          if (matches.length >= maxResults) {
            truncated = true;
            return;
          }
        }
      }
    };

    const walk = async (targetAbs: string): Promise<void> => {
      if (matches.length >= maxResults) {
        truncated = true;
        return;
      }
      const st = await fs.lstat(targetAbs);
      if (st.isSymbolicLink()) return;
      if (st.isFile()) {
        if (!params.filePattern || matchesSimpleGlob(path.basename(targetAbs), params.filePattern)) {
          await scanFile(targetAbs);
        }
        return;
      }
      if (!st.isDirectory()) return;

      const dirents = await fs.readdir(targetAbs, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));

      for (const dirent of dirents) {
        if (matches.length >= maxResults) {
          truncated = true;
          return;
        }
        if (dirent.isSymbolicLink()) continue;
        if (dirent.isDirectory()) {
          if (DEFAULT_IGNORED_DIRS.has(dirent.name) || dirent.name.startsWith('.')) continue;
          await walk(path.join(targetAbs, dirent.name));
        } else if (dirent.isFile()) {
          if (!params.filePattern || matchesSimpleGlob(dirent.name, params.filePattern)) {
            await scanFile(path.join(targetAbs, dirent.name));
          }
        }
      }
    };

    await walk(resolved.absolutePath);

    return {
      query: params.query,
      matches,
      filesScanned,
      truncated,
    };
  }

  public async clipboardRead(): Promise<ClipboardResult> {
    return this.clipboard.read();
  }

  public async clipboardWrite(text: string): Promise<ClipboardResult> {
    return this.clipboard.write(text);
  }

  public async httpFetchSafe(params: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
  }): Promise<HttpFetchOutput> {
    const start = Date.now();
    const initialMethod = (params.method ?? 'GET').toUpperCase();
    const timeoutMs = Math.max(200, Math.min(60_000, params.timeoutMs ?? this.options.defaultHttpTimeoutMs ?? 15_000));
    const maxBytes = Math.max(256, params.maxBytes ?? this.options.defaultHttpMaxBytes ?? 262_144);
    const customFetchImpl = this.options.fetchImpl;

    const ssrfOpts: SsrfValidationOptions = {
      allowlistedHosts: this.options.httpAllowlistedHosts,
      dnsLookup: this.options.dnsLookup,
    };

    let resolvedTarget = await assertUrlSafeForFetchWithResolution(params.url, ssrfOpts);
    let currentUrl = resolvedTarget.url.toString();
    let activeMethod = initialMethod;
    let activeHeaders: Record<string, string> | undefined = params.headers
      ? { ...params.headers }
      : undefined;
    let activeBody = params.body;
    const maxRedirects = 5;
    let response: Response | null = null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    try {
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const effectiveBody =
          activeMethod === 'GET' || activeMethod === 'HEAD' ? undefined : activeBody;

        if (!customFetchImpl && resolvedTarget.pinnedAddress) {
          response = await pinnedNodeHttpFetch(resolvedTarget.url, resolvedTarget.pinnedAddress, {
            method: activeMethod,
            headers: activeHeaders,
            body: effectiveBody,
            signal: controller.signal,
          });
        } else {
          const fetchImpl = customFetchImpl ?? globalThis.fetch;
          response = await fetchImpl(currentUrl, {
            method: activeMethod,
            headers: activeHeaders,
            body: effectiveBody,
            redirect: 'manual',
            signal: controller.signal,
          });
        }

        if (
          response.status >= 300 &&
          response.status < 400 &&
          response.headers.get('location')
        ) {
          if (hop === maxRedirects) {
            throw new Error(`Too many redirects (>${maxRedirects})`);
          }
          const prevOrigin = resolvedTarget.url.origin;
          const nextUrlStr = new URL(response.headers.get('location')!, currentUrl).toString();
          await response.body?.cancel().catch(() => {});

          // Re-validate every redirect target against SSRF rules!
          const nextResolved = await assertUrlSafeForFetchWithResolution(nextUrlStr, ssrfOpts);

          // Strip Authorization / Cookie / Proxy-Authorization on cross-origin redirects
          if (nextResolved.url.origin !== prevOrigin && activeHeaders) {
            activeHeaders = stripCrossOriginHeaders(activeHeaders);
          }

          // Standard HTTP redirect semantics: 303 or 301/302 on POST downgrades to GET without body
          if (
            response.status === 303 ||
            ((response.status === 301 || response.status === 302) && activeMethod === 'POST')
          ) {
            activeMethod = 'GET';
            activeBody = undefined;
            if (activeHeaders) {
              activeHeaders = stripCrossOriginHeaders(activeHeaders, [
                'content-type',
                'content-length',
              ]);
            }
          }

          resolvedTarget = nextResolved;
          currentUrl = nextResolved.url.toString();
          continue;
        }
        break;
      }

      if (!response) {
        throw new Error('No HTTP response received');
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      let truncated = false;

      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          if (total + value.byteLength > maxBytes) {
            const remaining = maxBytes - total;
            if (remaining > 0) {
              chunks.push(value.subarray(0, remaining));
              total += remaining;
            }
            truncated = true;
            await reader.cancel().catch(() => {});
            break;
          }
          chunks.push(value);
          total += value.byteLength;
        }
      }

      const body = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
      const headers: Record<string, string> = {};
      response.headers.forEach((val, key) => {
        headers[key] = val;
      });

      return {
        url: params.url,
        finalUrl: currentUrl,
        status: response.status,
        statusText: response.statusText,
        headers,
        body,
        truncated,
        durationMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- Built-in tool definitions with schemas & risk classifiers ----

  private registerBuiltins(): void {
    this.registerTool({
      name: 'shell_exec',
      description:
        'Execute a shell command inside the sandboxed workspace root with scrubbed environment variables, timeout enforcement, and output truncation.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to run.' },
          cwd: {
            type: 'string',
            description: 'Optional relative working directory inside the workspace root.',
          },
          timeoutMs: {
            type: 'number',
            description: 'Timeout in milliseconds (default 15000).',
          },
          maxOutputBytes: {
            type: 'number',
            description: 'Maximum combined stdout+stderr bytes to capture (default 65536).',
          },
        },
        required: ['command'],
        additionalProperties: false,
      },
      classifyRisk: (args) => classifyShellRisk(typeof args['command'] === 'string' ? args['command'] : ''),
      execute: (args) =>
        this.shellExec({
          command: asString(args['command'], 'command'),
          cwd: typeof args['cwd'] === 'string' ? args['cwd'] : undefined,
          timeoutMs: asOptionalNumber(args['timeoutMs']),
          maxOutputBytes: asOptionalNumber(args['maxOutputBytes']),
        }),
    });

    this.registerTool({
      name: 'fs_read',
      description: 'Read a UTF-8 text file strictly inside the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside the workspace root.' },
          startLine: { type: 'number', description: '1-based start line (optional).' },
          endLine: { type: 'number', description: '1-based inclusive end line (optional).' },
          maxBytes: { type: 'number', description: 'Max bytes to read (default 131072).' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      classifyRisk: () => ({
        riskLevel: 'low',
        mutating: false,
        requiresConfirmation: false,
        matchedRule: 'fs-readonly',
      }),
      execute: (args) =>
        this.fsRead({
          path: asString(args['path'], 'path'),
          startLine: asOptionalNumber(args['startLine']),
          endLine: asOptionalNumber(args['endLine']),
          maxBytes: asOptionalNumber(args['maxBytes']),
        }),
    });

    this.registerTool({
      name: 'fs_write',
      description: 'Write or append UTF-8 text content to a file strictly inside the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside the workspace root.' },
          content: { type: 'string', description: 'UTF-8 content to write.' },
          mode: {
            type: 'string',
            enum: ['overwrite', 'append'],
            description: 'Write mode (default overwrite).',
          },
          createDirs: {
            type: 'boolean',
            description: 'Create parent directories if missing (default true).',
          },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      classifyRisk: () => ({
        riskLevel: 'medium',
        mutating: true,
        requiresConfirmation: false,
        matchedRule: 'fs-write',
        reason: 'Writes or modifies a file inside the workspace.',
      }),
      execute: (args) =>
        this.fsWrite({
          path: asString(args['path'], 'path'),
          content: asString(args['content'], 'content'),
          mode: args['mode'] === 'append' ? 'append' : 'overwrite',
          createDirs: asOptionalBoolean(args['createDirs']),
        }),
    });

    this.registerTool({
      name: 'fs_list',
      description: 'List files and directories inside the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative directory path (default ".").' },
          recursive: { type: 'boolean', description: 'Recurse into subdirectories (default false).' },
          maxDepth: { type: 'number', description: 'Maximum recursion depth (default 3).' },
          maxEntries: { type: 'number', description: 'Maximum entries to return (default 200).' },
          includeHidden: { type: 'boolean', description: 'Include dotfiles (default false).' },
        },
        additionalProperties: false,
      },
      classifyRisk: () => ({
        riskLevel: 'low',
        mutating: false,
        requiresConfirmation: false,
        matchedRule: 'fs-readonly',
      }),
      execute: (args) =>
        this.fsList({
          path: typeof args['path'] === 'string' ? args['path'] : undefined,
          recursive: asOptionalBoolean(args['recursive']),
          maxDepth: asOptionalNumber(args['maxDepth']),
          maxEntries: asOptionalNumber(args['maxEntries']),
          includeHidden: asOptionalBoolean(args['includeHidden']),
        }),
    });

    this.registerTool({
      name: 'fs_search',
      description: 'Search text or regex matches across files inside the workspace root.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Substring or regex pattern to search for.' },
          path: { type: 'string', description: 'Relative directory or file path (default ".").' },
          isRegex: { type: 'boolean', description: 'Interpret query as a RegExp (default false).' },
          caseSensitive: { type: 'boolean', description: 'Case-sensitive search (default false).' },
          filePattern: { type: 'string', description: 'Optional filename glob filter (e.g. "*.ts").' },
          maxResults: { type: 'number', description: 'Maximum matches to return (default 50).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      classifyRisk: () => ({
        riskLevel: 'low',
        mutating: false,
        requiresConfirmation: false,
        matchedRule: 'fs-readonly',
      }),
      execute: (args) =>
        this.fsSearch({
          query: asString(args['query'], 'query'),
          path: typeof args['path'] === 'string' ? args['path'] : undefined,
          isRegex: asOptionalBoolean(args['isRegex']),
          caseSensitive: asOptionalBoolean(args['caseSensitive']),
          filePattern: typeof args['filePattern'] === 'string' ? args['filePattern'] : undefined,
          maxResults: asOptionalNumber(args['maxResults']),
        }),
    });

    this.registerTool({
      name: 'clipboard_read',
      description: 'Read text from the OS clipboard (or headless in-memory clipboard fallback).',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      classifyRisk: () => ({
        riskLevel: 'low',
        mutating: false,
        requiresConfirmation: false,
        matchedRule: 'clipboard-read',
      }),
      execute: () => this.clipboardRead(),
    });

    this.registerTool({
      name: 'clipboard_write',
      description: 'Write text to the OS clipboard (or headless in-memory clipboard fallback).',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to copy into the clipboard.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      classifyRisk: () => ({
        riskLevel: 'medium',
        mutating: true,
        requiresConfirmation: false,
        matchedRule: 'clipboard-write',
        reason: 'Overwrites the system clipboard.',
      }),
      execute: (args) => this.clipboardWrite(asString(args['text'], 'text')),
    });

    this.registerTool({
      name: 'http_fetch_safe',
      description:
        'Perform an SSRF-protected HTTP/HTTPS request that blocks private, loopback, link-local, and cloud metadata IPs unless explicitly allowlisted.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Target HTTP or HTTPS URL.' },
          method: {
            type: 'string',
            enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
            description: 'HTTP method (default GET).',
          },
          headers: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Optional request headers.',
          },
          body: { type: 'string', description: 'Optional request body for POST/PUT/PATCH.' },
          timeoutMs: { type: 'number', description: 'Request timeout in ms (default 15000).' },
          maxBytes: { type: 'number', description: 'Maximum response body bytes (default 262144).' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      classifyRisk: (args) => {
        const method = typeof args['method'] === 'string' ? args['method'].toUpperCase() : 'GET';
        const isMutating = method !== 'GET' && method !== 'HEAD';
        return {
          riskLevel: isMutating ? 'medium' : 'low',
          mutating: isMutating,
          requiresConfirmation: false,
          matchedRule: isMutating ? 'http-mutating-request' : 'http-readonly-fetch',
          reason: isMutating
            ? `Sends an outbound HTTP ${method} request.`
            : 'Performs a read-only SSRF-checked HTTP fetch.',
        };
      },
      execute: (args) => {
        const rawHeaders = args['headers'];
        const headers: Record<string, string> | undefined =
          rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)
            ? Object.fromEntries(
                Object.entries(rawHeaders as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
              )
            : undefined;
        return this.httpFetchSafe({
          url: asString(args['url'], 'url'),
          method: typeof args['method'] === 'string' ? args['method'] : undefined,
          headers,
          body: typeof args['body'] === 'string' ? args['body'] : undefined,
          timeoutMs: asOptionalNumber(args['timeoutMs']),
          maxBytes: asOptionalNumber(args['maxBytes']),
        });
      },
    });
  }
}

export function createLocalTools(options: LocalToolsOptions): LocalToolset {
  return new LocalToolset(options);
}
