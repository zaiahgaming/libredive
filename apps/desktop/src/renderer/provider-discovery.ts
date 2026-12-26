import type { ProviderDiscoverySummary } from '@libredive/overlay-ui';
import { getProviderCatalogEntry } from '@libredive/providers';
import {
  RouterPresetIdSchema,
  type ClientToDaemonMessage,
  type DiscoveredModel,
  type ProviderHealthStatus,
  type RouterPresetId,
} from '@libredive/shared';
import type { DaemonApiFetchRequest, DaemonApiFetchResponse } from '../shared-types.js';

export type DaemonApiCaller = (
  request: DaemonApiFetchRequest,
) => Promise<DaemonApiFetchResponse>;

interface RawCloudEnvStatus {
  configured?: boolean;
  hasApiKey?: boolean;
}

interface RawRecommendedPreset {
  presetId?: string;
  label?: string;
  name?: string;
  estimatedMonthlyCostLabel?: string;
  reason?: string;
}

interface RawDiscoverResponse {
  localHealth?: ProviderHealthStatus[];
  localRuntimes?: ProviderHealthStatus[];
  models?: DiscoveredModel[];
  cloudProviders?: RawCloudEnvStatus[];
  cloudEnv?: RawCloudEnvStatus[];
  recommendedPreset?: RawRecommendedPreset;
}

interface RawAutoApplyResponse {
  ok?: boolean;
  presetId?: string;
  report?: RawDiscoverResponse;
}

export interface MappedDesktopDiscovery {
  summary: ProviderDiscoverySummary;
  health: ProviderHealthStatus[];
  models: DiscoveredModel[];
}

export interface ApplyRecommendedPresetResult {
  ok: boolean;
  presetId: RouterPresetId;
  summary?: ProviderDiscoverySummary;
  health?: ProviderHealthStatus[];
  models?: DiscoveredModel[];
}

/**
 * Validates and normalizes any preset ID string into a known `RouterPresetId`,
 * defaulting safely to `'free-local-lfm3-omni'`.
 */
export function normalizeRecommendedPresetId(presetId: string): RouterPresetId {
  const parsed = RouterPresetIdSchema.safeParse(presetId);
  return parsed.success ? parsed.data : 'free-local-lfm3-omni';
}

function resolveRuntimeLabel(status: ProviderHealthStatus): string {
  try {
    return getProviderCatalogEntry(status.kind).label;
  } catch {
    return status.providerId;
  }
}

/**
 * Maps a raw `GET /api/providers/discover` daemon JSON payload into a strict,
 * allowlisted `ProviderDiscoverySummary` (strictly ZERO raw API keys, bearer
 * tokens, or env values are ever read, forwarded, or retained).
 */
export function mapDaemonDiscoveryResponse(
  raw: unknown,
  fallbackStatuses: readonly ProviderHealthStatus[] = [],
): MappedDesktopDiscovery {
  const data = (raw && typeof raw === 'object' ? raw : {}) as RawDiscoverResponse;

  const health: ProviderHealthStatus[] = Array.isArray(data.localHealth)
    ? data.localHealth
    : Array.isArray(data.localRuntimes)
      ? data.localRuntimes
      : [...fallbackStatuses];

  const models: DiscoveredModel[] = Array.isArray(data.models) ? data.models : [];

  const cloudList = Array.isArray(data.cloudProviders)
    ? data.cloudProviders
    : Array.isArray(data.cloudEnv)
      ? data.cloudEnv
      : [];

  // Count strictly boolean configured flags — NEVER touch or copy raw key/token strings.
  const configuredCloudEnvCount = cloudList.filter((item) =>
    Boolean(item?.configured ?? item?.hasApiKey),
  ).length;

  const rec = data.recommendedPreset;
  const presetId = normalizeRecommendedPresetId(
    typeof rec?.presetId === 'string' && rec.presetId.trim()
      ? rec.presetId
      : health.some((h) => h.ok)
        ? 'free-local-lfm3-omni'
        : 'free-cloud-turbo',
  );

  const recommendedPresetLabel =
    (typeof rec?.label === 'string' && rec.label.trim()) ||
    (typeof rec?.name === 'string' && rec.name.trim()) ||
    (presetId === 'free-local-lfm3-omni'
      ? '100% Free Local LFM3-Omni-2B'
      : 'Free Cloud Turbo ($0 Tier)');

  const estimatedMonthlyCostLabel =
    (typeof rec?.estimatedMonthlyCostLabel === 'string' && rec.estimatedMonthlyCostLabel.trim()) ||
    (presetId.startsWith('byok') ? 'BYOK Pay-As-You-Go' : '$0/mo · Free');

  const reason =
    typeof rec?.reason === 'string' && rec.reason.trim() ? rec.reason.trim() : undefined;

  const summary: ProviderDiscoverySummary = {
    localRuntimes: health.map((h) => ({
      id: String(h.providerId),
      label: resolveRuntimeLabel(h),
      online: Boolean(h.ok),
      ...(typeof h.latencyMs === 'number' ? { latencyMs: h.latencyMs } : {}),
      ...(typeof h.modelsCount === 'number' ? { modelsCount: h.modelsCount } : {}),
    })),
    configuredCloudEnvCount,
    recommendedPresetId: presetId,
    recommendedPresetLabel,
    estimatedMonthlyCostLabel,
    ...(reason ? { reason } : {}),
  };

  return { summary, health, models };
}

/**
 * Builds a safe offline/demo fallback `ProviderDiscoverySummary` when the local
 * daemon HTTP endpoint is unreachable.
 */
export function buildOfflineDiscoverySummary(
  fallbackStatuses: readonly ProviderHealthStatus[] = [],
): ProviderDiscoverySummary {
  const localRuntimes = fallbackStatuses.map((h) => ({
    id: String(h.providerId),
    label: resolveRuntimeLabel(h),
    online: Boolean(h.ok),
    ...(typeof h.latencyMs === 'number' ? { latencyMs: h.latencyMs } : {}),
    ...(typeof h.modelsCount === 'number' ? { modelsCount: h.modelsCount } : {}),
  }));
  const onlineLocal = localRuntimes.find((r) => r.online);
  return {
    localRuntimes,
    configuredCloudEnvCount: 0,
    recommendedPresetId: onlineLocal ? 'free-local-lfm3-omni' : 'free-cloud-turbo',
    recommendedPresetLabel: onlineLocal
      ? '100% Free Local LFM3-Omni-2B'
      : 'Free Cloud Turbo ($0 Tier)',
    estimatedMonthlyCostLabel: '$0/mo · Free',
    reason: onlineLocal
      ? `Detected live local runtime (${onlineLocal.label})`
      : 'Local daemon offline — start LibreDive daemon or launch LFM3-Omni for $0 local mode.',
  };
}

/**
 * Invokes authenticated `GET /api/providers/discover` via Electron's `daemonFetch`
 * IPC proxy (Bearer token stays strictly in Electron main process; zero secrets returned),
 * falling back cleanly to WS `discover_providers` when daemon HTTP is offline.
 */
export async function discoverDesktopProviders(
  daemonApi: DaemonApiCaller,
  fallbackStatuses: readonly ProviderHealthStatus[] = [],
  sendCommand?: (msg: ClientToDaemonMessage) => void,
): Promise<MappedDesktopDiscovery> {
  try {
    const res = await daemonApi({
      path: '/api/providers/discover',
      method: 'GET',
    });
    if (res.ok && res.data && typeof res.data === 'object') {
      return mapDaemonDiscoveryResponse(res.data, fallbackStatuses);
    }
  } catch {
    // Fall through to offline/WS fallback below.
  }

  sendCommand?.({ type: 'discover_providers', includeCloudCatalogs: true });
  return {
    summary: buildOfflineDiscoverySummary(fallbackStatuses),
    health: [...fallbackStatuses],
    models: [],
  };
}

/**
 * Invokes authenticated `POST /api/providers/auto-apply` via Electron's `daemonFetch`
 * IPC proxy so the hardened daemon applies the recommended preset atomically, falling
 * back cleanly to WS `select_preset` when daemon HTTP is offline.
 */
export async function applyDesktopRecommendedPreset(
  presetId: string,
  daemonApi: DaemonApiCaller,
  sendCommand?: (msg: ClientToDaemonMessage) => void,
): Promise<ApplyRecommendedPresetResult> {
  const resolved = normalizeRecommendedPresetId(presetId);

  try {
    const res = await daemonApi({
      path: '/api/providers/auto-apply',
      method: 'POST',
      body: { presetId: resolved },
    });
    if (res.ok) {
      const payload = (res.data && typeof res.data === 'object'
        ? res.data
        : {}) as RawAutoApplyResponse;
      const appliedPreset = normalizeRecommendedPresetId(
        typeof payload.presetId === 'string' ? payload.presetId : resolved,
      );
      if (payload.report && typeof payload.report === 'object') {
        const mapped = mapDaemonDiscoveryResponse(payload.report);
        return {
          ok: true,
          presetId: appliedPreset,
          summary: mapped.summary,
          health: mapped.health,
          models: mapped.models,
        };
      }
      return { ok: true, presetId: appliedPreset };
    }
  } catch {
    // Fall through to WS fallback below.
  }

  sendCommand?.({ type: 'select_preset', presetId: resolved });
  return { ok: false, presetId: resolved };
}
