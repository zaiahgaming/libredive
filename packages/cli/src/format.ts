import type { ProviderKind, SafetyConfirmRequest, SafetyRiskLevel } from '@libredive/shared';

export interface AnsiStyler {
  readonly enabled: boolean;
  bold(s: string): string;
  dim(s: string): string;
  cyan(s: string): string;
  blue(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  red(s: string): string;
  magenta(s: string): string;
  gray(s: string): string;
  bgRed(s: string): string;
}

export function createStyler(enabled: boolean): AnsiStyler {
  const wrap = (open: string, close: string) => (s: string) =>
    enabled ? `\x1b[${open}m${s}\x1b[${close}m` : s;

  return {
    enabled,
    bold: wrap('1', '22'),
    dim: wrap('2', '22'),
    cyan: wrap('36', '39'),
    blue: wrap('34', '39'),
    green: wrap('32', '39'),
    yellow: wrap('33', '39'),
    red: wrap('31', '39'),
    magenta: wrap('35', '39'),
    gray: wrap('90', '39'),
    bgRed: wrap('41;37;1', '0'),
  };
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '');
}

/**
 * Redacts raw bearer tokens, `?token=` query params, and any explicitly supplied
 * token string so auth credentials NEVER appear in CLI stdout/stderr or errors.
 */
export function redactSecrets(text: string, knownTokens: readonly (string | undefined)[] = []): string {
  let out = text;

  for (const token of knownTokens) {
    if (token && token.length >= 4) {
      out = out.split(token).join('[REDACTED]');
      const encoded = encodeURIComponent(token);
      if (encoded !== token) {
        out = out.split(encoded).join('[REDACTED]');
      }
    }
  }

  out = out
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/([?&]token=)[^&\s"'`]+/gi, '$1[REDACTED]')
    .replace(/(X-LibreDive-Token\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');

  return out;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.0000';
  return `$${amount.toFixed(4)}`;
}

export function padEndVisible(value: string, width: number): string {
  const visibleLen = stripAnsi(value).length;
  if (visibleLen >= width) return value;
  return value + ' '.repeat(width - visibleLen);
}

export function renderTable(headers: string[], rows: string[][], styler: AnsiStyler): string {
  const widths = headers.map((h, i) => {
    let max = stripAnsi(h).length;
    for (const row of rows) {
      const cell = row[i] ?? '';
      const len = stripAnsi(cell).length;
      if (len > max) max = len;
    }
    return max;
  });

  const lines: string[] = [];
  const headerLine = headers
    .map((h, i) => padEndVisible(styler.bold(h), widths[i]!))
    .join('  ');
  const dividerLine = widths.map((w) => styler.dim('─'.repeat(w))).join('  ');
  lines.push(headerLine);
  lines.push(dividerLine);

  for (const row of rows) {
    lines.push(
      headers.map((_, i) => padEndVisible(row[i] ?? '', widths[i]!)).join('  '),
    );
  }

  return lines.join('\n');
}

const LOCAL_PROVIDER_KINDS = new Set<ProviderKind>([
  'llama-cpp',
  'ollama',
  'lm-studio',
  'mlx',
  'vllm',
  'sglang',
  'localai',
  'jan',
  'webgpu-browser',
]);

const FREE_CLOUD_PROVIDER_KINDS = new Set<ProviderKind>([
  'liquid-cloud',
  'gemini',
  'openrouter',
  'groq',
  'huggingface',
  'mistral',
  'nvidia-nim',
  'cerebras',
  'sambanova',
  'cohere',
  'custom-openai',
]);

export type ProviderTierBadge = 'LOCAL' | 'FREE' | 'BYOK';

export function classifyProviderTier(kind: ProviderKind): {
  tier: ProviderTierBadge;
  isLocal: boolean;
  isFree: boolean;
} {
  if (LOCAL_PROVIDER_KINDS.has(kind)) {
    return { tier: 'LOCAL', isLocal: true, isFree: true };
  }
  if (FREE_CLOUD_PROVIDER_KINDS.has(kind)) {
    return { tier: 'FREE', isLocal: false, isFree: true };
  }
  return { tier: 'BYOK', isLocal: false, isFree: false };
}

export function formatProviderBadge(kind: ProviderKind, styler: AnsiStyler): string {
  const { tier } = classifyProviderTier(kind);
  switch (tier) {
    case 'LOCAL':
      return styler.green('[Local]');
    case 'FREE':
      return styler.cyan('[Free]');
    case 'BYOK':
      return styler.yellow('[BYOK]');
  }
}

export function formatRiskBadge(risk: SafetyRiskLevel, styler: AnsiStyler): string {
  const tag = `[${risk.toUpperCase()}]`;
  switch (risk) {
    case 'critical':
      return styler.bgRed(` ${risk.toUpperCase()} `);
    case 'high':
      return styler.red(styler.bold(tag));
    case 'medium':
      return styler.yellow(tag);
    case 'low':
      return styler.dim(tag);
  }
}

export function formatSafetyConfirmBox(
  req: SafetyConfirmRequest,
  styler: AnsiStyler,
): string {
  const borderColor = req.riskLevel === 'critical' || req.riskLevel === 'high' ? styler.red : styler.yellow;
  const width = 66;
  const top = borderColor(`┌─ SAFETY GATE CONFIRMATION ${'─'.repeat(Math.max(1, width - 29))}┐`);
  const bottom = borderColor(`└${'─'.repeat(width - 2)}┘`);

  const wrapLine = (label: string, value: string): string[] => {
    const content = `${styler.bold(label)} ${value}`;
    const visible = stripAnsi(content).length;
    if (visible <= width - 4) {
      return [`${borderColor('│')} ${padEndVisible(content, width - 4)} ${borderColor('│')}`];
    }
    const maxVal = width - 4;
    const chunks: string[] = [];
    const raw = `${label} ${value}`;
    for (let i = 0; i < raw.length; i += maxVal) {
      const slice = raw.slice(i, i + maxVal);
      chunks.push(`${borderColor('│')} ${padEndVisible(slice, width - 4)} ${borderColor('│')}`);
    }
    return chunks;
  };

  const actionTarget =
    req.targetElementLabel ??
    ('targetDescription' in req.action ? req.action.targetDescription : undefined) ??
    ('text' in req.action ? req.action.text : undefined) ??
    ('url' in req.action ? req.action.url : undefined) ??
    req.action.intent ??
    req.action.kind;

  const lines = [
    '',
    top,
    ...wrapLine('Risk:  ', `${formatRiskBadge(req.riskLevel, styler)}  Rule: ${req.matchedRule}`),
    ...wrapLine('Title: ', req.title),
    ...wrapLine('Action:', `${req.action.kind} → ${actionTarget}`),
  ];

  if (req.targetApp) {
    lines.push(...wrapLine('App:   ', req.targetApp));
  }
  if (req.description) {
    lines.push(...wrapLine('Detail:', req.description));
  }
  lines.push(bottom);

  return lines.join('\n');
}
