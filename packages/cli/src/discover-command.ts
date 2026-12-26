import {
  discoverAllProviders,
  inspectCloudProviderEnv,
  type CloudProviderEnvStatus,
  type DiscoverAllProvidersReport,
  type RecommendedPresetSummary,
  type RoutingChainEntry,
} from '@libredive/providers';
import type { DiscoveredModel, ProviderHealthStatus } from '@libredive/shared';
import { DaemonApiError } from './client.js';
import {
  formatProviderBadge,
  redactSecrets,
  renderTable,
  type AnsiStyler,
} from './format.js';
import type { PowerCommandContext } from './power-commands.js';

export interface CliDiscoverAllReport {
  ok: true;
  source: 'daemon' | 'local';
  durationMs: number;
  health: ProviderHealthStatus[];
  localRuntimes: ProviderHealthStatus[];
  models: DiscoveredModel[];
  cloudEnv: CloudProviderEnvStatus[];
  configuredCloudCount: number;
  recommendedPreset: RecommendedPresetSummary;
  routingChain: RoutingChainEntry[];
}

export interface FetchDiscoveryOptions {
  includeCloud?: boolean;
  timeoutMs?: number;
  /** If true (e.g., `init --auto`), fall back to local scan even on daemon 401. */
  allowAuthFallback?: boolean;
}

const LOCAL_RUNTIME_DESCRIPTIONS: Record<string, string> = {
  'llama-cpp-local': 'LFM3-Omni (:9931)',
  'llama-cpp-vl': 'LFM3-VL (:9932)',
  'llama-cpp-legacy': 'llama.cpp (:8080)',
  'ollama-local': 'Ollama (:11434)',
  'lm-studio-local': 'LM Studio (:1234)',
  'mlx-local': 'Apple MLX (:8000)',
  'vllm-local': 'vLLM (:8000)',
  'sglang-local': 'SGLang (:30000)',
  'localai-local': 'LocalAI (:8080)',
  'jan-local': 'Jan (:1337)',
  'webgpu-browser': 'Browser WebGPU',
};

export function collectEnvSecretsFromCloudScan(
  env: NodeJS.ProcessEnv,
  cloudEnv: readonly CloudProviderEnvStatus[],
  extraTokens: readonly (string | undefined)[] = [],
): string[] {
  const secrets: string[] = [];
  for (const t of extraTokens) {
    if (t && t.length >= 4) secrets.push(t);
  }
  for (const item of cloudEnv) {
    if (item.envVar) {
      const val = env[item.envVar]?.trim();
      if (val && val.length >= 4) secrets.push(val);
    }
  }
  // Also guard extra multi-var enterprise env keys
  for (const extraVar of [
    'AWS_BEARER_TOKEN_BEDROCK',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'GOOGLE_VERTEX_ACCESS_TOKEN',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'AZURE_OPENAI_API_KEY',
    'AZURE_API_KEY',
  ]) {
    const val = env[extraVar]?.trim();
    if (val && val.length >= 4) secrets.push(val);
  }
  return secrets;
}

function normalizeDaemonDiscoveryPayload(
  raw: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
): CliDiscoverAllReport | null {
  const recommendedPreset = raw.recommendedPreset as RecommendedPresetSummary | undefined;
  const routingChain = raw.routingChain as RoutingChainEntry[] | undefined;

  if (!recommendedPreset || !Array.isArray(routingChain)) {
    return null;
  }

  const localRuntimes = (
    Array.isArray(raw.localRuntimes)
      ? raw.localRuntimes
      : Array.isArray(raw.localHealth)
        ? raw.localHealth
        : Array.isArray(raw.health)
          ? raw.health
          : []
  ) as ProviderHealthStatus[];

  const health = (Array.isArray(raw.health) ? raw.health : localRuntimes) as ProviderHealthStatus[];
  const models = (Array.isArray(raw.models) ? raw.models : []) as DiscoveredModel[];

  const rawCloud = (
    Array.isArray(raw.cloudEnv)
      ? raw.cloudEnv
      : Array.isArray(raw.cloudProviders)
        ? raw.cloudProviders
        : inspectCloudProviderEnv(env)
  ) as CloudProviderEnvStatus[];

  // Strip any unexpected fields to guarantee strict zero-leak metadata shape
  const cloudEnv: CloudProviderEnvStatus[] = rawCloud.map((c) => ({
    providerId: c.providerId,
    kind: c.kind,
    label: c.label,
    category: c.category,
    envVar: c.envVar ?? null,
    configured: Boolean(c.configured),
    isFreeTier: Boolean(c.isFreeTier),
    recommendedRole: c.recommendedRole,
    estimatedMonthlyCostUsd: Number.isFinite(c.estimatedMonthlyCostUsd) ? c.estimatedMonthlyCostUsd : 0,
    defaultModel: c.defaultModel,
  }));

  const durationMs =
    typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) ? raw.durationMs : 0;

  return {
    ok: true,
    source: 'daemon',
    durationMs,
    health,
    localRuntimes,
    models,
    cloudEnv,
    configuredCloudCount: cloudEnv.filter((c) => c.configured).length,
    recommendedPreset,
    routingChain,
  };
}

function fromDirectReport(report: DiscoverAllProvidersReport): CliDiscoverAllReport {
  return {
    ok: true,
    source: 'local',
    durationMs: report.durationMs,
    health: report.health,
    localRuntimes: report.localHealth,
    models: report.models,
    cloudEnv: report.cloudProviders,
    configuredCloudCount: report.configuredCloudProviders.length,
    recommendedPreset: report.recommendedPreset,
    routingChain: report.routingChain,
  };
}

export async function fetchAutoDiscoveryReport(
  ctx: PowerCommandContext,
  opts: FetchDiscoveryOptions = {},
): Promise<CliDiscoverAllReport> {
  const timeoutMs = opts.timeoutMs ?? 350;

  // 1. Try authenticated GET /api/providers/discover on the running daemon first
  const shouldTryDaemon =
    Boolean(ctx.client.connection.token) || !opts.allowAuthFallback;

  if (shouldTryDaemon) {
    try {
      const raw = await ctx.client.discoverAllProviders({
        includeCloud: opts.includeCloud ?? false,
        timeoutMs,
      });
      const normalized = normalizeDaemonDiscoveryPayload(raw, ctx.env);
      if (normalized) {
        return normalized;
      }
    } catch (err) {
      if (err instanceof DaemonApiError && err.statusCode === 401 && !opts.allowAuthFallback) {
        throw err;
      }
      // Daemon offline (statusCode 0) or older daemon without /api/providers/discover (404) -> direct scan
    }
  }

  // 2. Direct zero-leak local scan via @libredive/providers `discoverAllProviders()`
  const direct = await discoverAllProviders({
    env: ctx.env,
    timeoutMs,
    includeOpenRouterCatalog: Boolean(opts.includeCloud),
  });
  return fromDirectReport(direct);
}

export function formatDiscoveryReport(
  report: CliDiscoverAllReport,
  styler: AnsiStyler,
): string {
  const liveLocal = report.localRuntimes.filter((h) => h.ok);

  const localRows = report.localRuntimes.map((h) => {
    const friendly = LOCAL_RUNTIME_DESCRIPTIONS[h.providerId] ?? h.providerId;
    return [
      styler.bold(h.providerId),
      styler.dim(friendly),
      formatProviderBadge(h.kind, styler),
      h.ok ? styler.green('ONLINE') : styler.dim('offline'),
      `${h.modelsCount}`,
      `${Math.round(h.latencyMs)}ms`,
    ];
  });

  // Sort cloud providers with configured keys first, then free tier, then BYOK
  const sortedCloud = [...report.cloudEnv].sort((a, b) => {
    if (a.configured !== b.configured) return a.configured ? -1 : 1;
    if (a.isFreeTier !== b.isFreeTier) return a.isFreeTier ? -1 : 1;
    return a.providerId.localeCompare(b.providerId);
  });

  const cloudRows = sortedCloud.map((c) => [
    styler.bold(c.providerId),
    c.envVar ? styler.dim(`$${c.envVar}`) : styler.dim('—'),
    c.configured ? styler.green('CONFIGURED') : styler.dim('not set'),
    formatProviderBadge(c.kind, styler),
    styler.cyan(c.recommendedRole),
    c.estimatedMonthlyCostUsd === 0 ? styler.green('$0/mo') : styler.yellow(`~$${c.estimatedMonthlyCostUsd}/mo`),
  ]);

  const routeRows = report.routingChain.map((r) => [
    `#${r.rank}`,
    styler.cyan(r.role),
    styler.bold(r.providerId),
    r.model,
    r.source === 'local-live'
      ? styler.green(r.source)
      : r.source === 'cloud-env'
        ? styler.cyan(r.source)
        : styler.dim(r.source),
    r.estimatedMonthlyCostUsd === 0 ? styler.green('$0/mo') : styler.yellow(`~$${r.estimatedMonthlyCostUsd}/mo`),
    styler.dim(r.reason),
  ]);

  const rec = report.recommendedPreset;
  const costTag =
    rec.estimatedMonthlyCostUsd === 0
      ? styler.green('$0/mo')
      : styler.yellow(`~$${rec.estimatedMonthlyCostUsd}/mo`);
  const costSuffix = rec.title.includes('/mo') ? '' : ` (${costTag})`;
  const cascadeTag = rec.isDualLocalCascade ? ` ${styler.green('[Dual Local Cascade]')}` : '';

  const lines: string[] = [
    `${styler.bold(styler.cyan('LibreDive Auto-Discovery & Zero-Leak Scan'))}  ${styler.dim(`(via ${report.source} · ${liveLocal.length}/${report.localRuntimes.length} local live · ${report.configuredCloudCount}/${report.cloudEnv.length} cloud keys configured)`)}`,
    '',
    styler.bold('1. Local Inference Runtimes:'),
    renderTable(['ID', 'Runtime', 'Tier', 'State', 'Models', 'Latency'], localRows, styler),
    '',
    styler.bold('2. Cloud & Enterprise API Keys (Zero-Leak Env Scan — values never printed):'),
    renderTable(['Provider', 'Env Var', 'Status', 'Tier', 'Role', 'Est. Cost'], cloudRows, styler),
    '',
    styler.bold('3. Recommended Preset:'),
    `  ${styler.green('★')} ${styler.bold(rec.presetId)} — ${rec.title}${costSuffix}${cascadeTag}`,
    `  ${styler.dim(rec.reason)}`,
    '',
    styler.bold('4. Ranked Routing Chain:'),
    renderTable(['Rank', 'Role', 'Provider', 'Model', 'Source', 'Est. Cost', 'Reason'], routeRows, styler),
    '',
  ];

  return lines.join('\n');
}

export async function runProvidersDiscoverCommand(
  ctx: PowerCommandContext,
  opts: FetchDiscoveryOptions = {},
): Promise<number> {
  const report = await fetchAutoDiscoveryReport(ctx, opts);
  const secrets = collectEnvSecretsFromCloudScan(ctx.env, report.cloudEnv, [
    ctx.client.connection.token,
  ]);

  if (ctx.json) {
    ctx.writeOut(redactSecrets(`${JSON.stringify(report, null, 2)}\n`, secrets));
    return 0;
  }

  ctx.writeOut(redactSecrets(`${formatDiscoveryReport(report, ctx.styler)}\n`, secrets));
  return 0;
}
