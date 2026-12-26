import type {
  ProviderConfig,
  ProviderKind,
} from '@libredive/shared';
import {
  PROVIDER_CATALOG,
  inferModelCapabilities,
} from './catalog.js';

export type AdvisorRole = 'voice' | 'planner' | 'grounder';

export interface ProviderTurnSample {
  providerId: string;
  providerKind: ProviderKind;
  model: string;
  ttftMs: number;
  totalLatencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  audioMinutes?: number;
  /** Optional explicit USD override when custom pricing is known. */
  costUsd?: number;
  timestampMs?: number;
}

export interface ProviderErrorSample {
  providerId: string;
  providerKind: ProviderKind;
  model?: string;
  statusCode?: number;
  code?: string;
  timestampMs?: number;
}

export interface ProviderRuntimeStats {
  providerId: string;
  providerKind: ProviderKind;
  lastModel?: string;
  emaTtftMs: number | null;
  emaTokensPerSec: number | null;
  emaTotalLatencyMs: number | null;
  totalCalls: number;
  successCount: number;
  errorCount: number;
  rateLimit429Count: number;
  successRate: number;
  rateLimitRate: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  audioMinutes: number;
  totalCostUsd: number;
  lastUpdatedMs: number;
}

export interface AdvisorCandidateInput {
  providerId: string;
  kind: ProviderKind;
  model?: string;
  enabled?: boolean;
}

export interface RecommendRoleOptions {
  preferFree?: boolean;
  preferLocal?: boolean;
  requireVision?: boolean;
  requireNativeComputerUse?: boolean;
  maxCostPerMillionUsd?: number;
  minSuccessRate?: number;
}

export interface RankedProviderRecommendation {
  providerId: string;
  providerKind: ProviderKind;
  model: string;
  score: number;
  estimatedTtftMs: number;
  estimatedTokensPerSec: number;
  isFree: boolean;
  isLocal: boolean;
  estimatedCostPer1kTurnsUsd: number;
  successRate: number;
  rateLimitRate: number;
  reasons: string[];
}

export interface SkydiveSavingsInput {
  /** Active voice/agent minutes in the session or period. */
  activeMinutes: number;
  /** Idle open-session minutes (Skydive burns continuously; LibreDive uses Zero-Silent-Burn VAD). */
  idleMinutes?: number;
  /** Explicit LibreDive API spend for the period; defaults to advisor's tracked cumulative totalCostUsd. */
  libreDiveCostUsd?: number;
  /** Scaling factor to project monthly spend from session spend (default 30 sessions/month). */
  sessionsPerMonth?: number;
}

export interface SkydiveTierComparison {
  tier: 'pro-100' | 'pro-200' | 'pro-500';
  label: string;
  skydiveMonthlyUsd: number;
  skydiveCreditsPerMin: number;
  creditsAvoided: number;
  monthlySavingsUsd: number;
  annualSavingsUsd: number;
  savingsPercent: number;
}

export interface SkydiveSavingsReport {
  libreDiveSessionCostUsd: number;
  libreDiveProjectedMonthlyCostUsd: number;
  totalMinutesAnalyzed: number;
  zeroSilentBurnMinutesSaved: number;
  tiers: {
    pro100: SkydiveTierComparison;
    pro200: SkydiveTierComparison;
    pro500: SkydiveTierComparison;
  };
  headline: string;
}

export interface ProviderSpeedCostAdvisorOptions {
  /** EMA smoothing factor in (0, 1]. Higher reacts faster to recent latency changes (default 0.3). */
  emaAlpha?: number;
  /** Cached input token discount factor (default 0.1 = 90% discount, matching Anthropic/OpenAI/Gemini). */
  cachedInputDiscount?: number;
  /** Clock provider for deterministic tests. */
  now?: () => number;
}

interface BaselinePerfPrior {
  ttftMs: number;
  tokensPerSec: number;
}

const PROVIDER_BASELINE_PRIORS: Record<ProviderKind, BaselinePerfPrior> = {
  'llama-cpp': { ttftMs: 220, tokensPerSec: 65 },
  ollama: { ttftMs: 360, tokensPerSec: 45 },
  'lm-studio': { ttftMs: 340, tokensPerSec: 50 },
  mlx: { ttftMs: 180, tokensPerSec: 110 },
  vllm: { ttftMs: 160, tokensPerSec: 120 },
  sglang: { ttftMs: 150, tokensPerSec: 130 },
  localai: { ttftMs: 380, tokensPerSec: 40 },
  jan: { ttftMs: 380, tokensPerSec: 40 },
  'webgpu-browser': { ttftMs: 420, tokensPerSec: 32 },
  'chrome-ai': { ttftMs: 180, tokensPerSec: 65 },
  'liquid-cloud': { ttftMs: 240, tokensPerSec: 140 },
  gemini: { ttftMs: 320, tokensPerSec: 160 },
  openai: { ttftMs: 380, tokensPerSec: 120 },
  'codex-cli': { ttftMs: 850, tokensPerSec: 90 },
  'agy-acp': { ttftMs: 450, tokensPerSec: 150 },
  anthropic: { ttftMs: 420, tokensPerSec: 95 },
  'xai-grok': { ttftMs: 340, tokensPerSec: 110 },
  openrouter: { ttftMs: 520, tokensPerSec: 75 },
  groq: { ttftMs: 140, tokensPerSec: 480 },
  huggingface: { ttftMs: 480, tokensPerSec: 85 },
  mistral: { ttftMs: 340, tokensPerSec: 110 },
  'nvidia-nim': { ttftMs: 380, tokensPerSec: 100 },
  together: { ttftMs: 360, tokensPerSec: 115 },
  fireworks: { ttftMs: 260, tokensPerSec: 160 },
  deepseek: { ttftMs: 420, tokensPerSec: 85 },
  cerebras: { ttftMs: 95, tokensPerSec: 1800 },
  sambanova: { ttftMs: 170, tokensPerSec: 380 },
  cohere: { ttftMs: 410, tokensPerSec: 90 },
  'azure-openai': { ttftMs: 400, tokensPerSec: 110 },
  'aws-bedrock': { ttftMs: 440, tokensPerSec: 90 },
  'google-vertex': { ttftMs: 360, tokensPerSec: 140 },
  'custom-openai': { ttftMs: 350, tokensPerSec: 70 },
};

/**
 * Fallback per-million USD pricing for paid cloud providers whose catalog models
 * omit explicit pricing (used for transparent session cost estimation).
 */
const DEFAULT_PROVIDER_PRICING: Partial<
  Record<ProviderKind, { inputPerMillionUsd: number; outputPerMillionUsd: number; audioPerMinuteUsd?: number }>
> = {
  anthropic: { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 },
  openai: { inputPerMillionUsd: 2.0, outputPerMillionUsd: 10.0, audioPerMinuteUsd: 0.12 },
  gemini: { inputPerMillionUsd: 0.0, outputPerMillionUsd: 0.0 }, // Free tier default
  'xai-grok': { inputPerMillionUsd: 2.0, outputPerMillionUsd: 6.0, audioPerMinuteUsd: 0.08 },
  together: { inputPerMillionUsd: 0.6, outputPerMillionUsd: 1.8 },
  fireworks: { inputPerMillionUsd: 0.5, outputPerMillionUsd: 1.5 },
  deepseek: { inputPerMillionUsd: 0.28, outputPerMillionUsd: 0.84 },
  'azure-openai': { inputPerMillionUsd: 2.0, outputPerMillionUsd: 10.0 },
  'aws-bedrock': { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 },
  'google-vertex': { inputPerMillionUsd: 0.35, outputPerMillionUsd: 1.4 },
};

/**
 * Real-Time Provider Speed & Cost Advisor:
 * - Tracks rolling per-provider EMA TTFT (ms), throughput (tok/s), success & HTTP 429 rates,
 *   and cumulative session token usage + USD cost across all 29 providers.
 * - Dynamically ranks the fastest healthy free/local/BYOK provider for `voice`, `planner`, or `grounder`.
 * - Computes exact dollar & credit savings vs. OpenAI Skydive Pro 100 / 200 / 500 ($100–$500/mo + 50–500 credits/min).
 */
export class ProviderSpeedCostAdvisor {
  private readonly stats = new Map<string, ProviderRuntimeStats>();
  private readonly emaAlpha: number;
  private readonly cachedInputDiscount: number;
  private readonly now: () => number;

  constructor(opts: ProviderSpeedCostAdvisorOptions = {}) {
    this.emaAlpha = Math.max(0.05, Math.min(1, opts.emaAlpha ?? 0.3));
    this.cachedInputDiscount = Math.max(0, Math.min(1, opts.cachedInputDiscount ?? 0.1));
    this.now = opts.now ?? (() => Date.now());
  }

  recordTurnSample(sample: ProviderTurnSample): ProviderRuntimeStats {
    const ts = sample.timestampMs ?? this.now();
    const entry = this.getOrCreateStats(sample.providerId, sample.providerKind, ts);

    const inputTokens = Math.max(0, sample.inputTokens ?? 0);
    const outputTokens = Math.max(0, sample.outputTokens ?? 0);
    const cachedInputTokens = Math.max(0, Math.min(inputTokens, sample.cachedInputTokens ?? 0));
    const audioMinutes = Math.max(0, sample.audioMinutes ?? 0);

    const decodeMs = Math.max(1, sample.totalLatencyMs - Math.max(0, sample.ttftMs));
    const measuredTokPerSec =
      outputTokens > 0 ? (outputTokens / decodeMs) * 1000 : null;

    entry.lastModel = sample.model;
    entry.totalCalls += 1;
    entry.successCount += 1;
    entry.emaTtftMs = updateEma(entry.emaTtftMs, Math.max(0, sample.ttftMs), this.emaAlpha);
    entry.emaTotalLatencyMs = updateEma(
      entry.emaTotalLatencyMs,
      Math.max(0, sample.totalLatencyMs),
      this.emaAlpha,
    );
    if (measuredTokPerSec !== null && Number.isFinite(measuredTokPerSec)) {
      entry.emaTokensPerSec = updateEma(entry.emaTokensPerSec, measuredTokPerSec, this.emaAlpha);
    }

    entry.inputTokens += inputTokens;
    entry.outputTokens += outputTokens;
    entry.cachedInputTokens += cachedInputTokens;
    entry.audioMinutes += audioMinutes;

    const turnCostUsd =
      sample.costUsd !== undefined
        ? Math.max(0, sample.costUsd)
        : this.estimateTurnCostUsd(
            sample.providerKind,
            sample.model,
            inputTokens,
            outputTokens,
            cachedInputTokens,
            audioMinutes,
          );
    entry.totalCostUsd = roundUsd(entry.totalCostUsd + turnCostUsd);
    entry.successRate = entry.successCount / entry.totalCalls;
    entry.rateLimitRate = entry.rateLimit429Count / entry.totalCalls;
    entry.lastUpdatedMs = ts;

    return { ...entry };
  }

  recordError(sample: ProviderErrorSample): ProviderRuntimeStats {
    const ts = sample.timestampMs ?? this.now();
    const entry = this.getOrCreateStats(sample.providerId, sample.providerKind, ts);

    if (sample.model) entry.lastModel = sample.model;
    entry.totalCalls += 1;
    entry.errorCount += 1;
    if (sample.statusCode === 429 || sample.code === 'RATE_LIMITED') {
      entry.rateLimit429Count += 1;
    }
    entry.successRate = entry.successCount / entry.totalCalls;
    entry.rateLimitRate = entry.rateLimit429Count / entry.totalCalls;
    entry.lastUpdatedMs = ts;

    return { ...entry };
  }

  getProviderStats(providerId: string): ProviderRuntimeStats | undefined {
    const s = this.stats.get(providerId);
    return s ? { ...s } : undefined;
  }

  getAllProviderStats(): ProviderRuntimeStats[] {
    return [...this.stats.values()].map((s) => ({ ...s }));
  }

  getSessionSummary(): {
    totalCalls: number;
    successRate: number;
    rateLimit429Count: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCachedInputTokens: number;
    totalAudioMinutes: number;
    totalCostUsd: number;
    providersTracked: number;
  } {
    let totalCalls = 0;
    let successCount = 0;
    let rateLimit429Count = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCachedInputTokens = 0;
    let totalAudioMinutes = 0;
    let totalCostUsd = 0;

    for (const s of this.stats.values()) {
      totalCalls += s.totalCalls;
      successCount += s.successCount;
      rateLimit429Count += s.rateLimit429Count;
      totalInputTokens += s.inputTokens;
      totalOutputTokens += s.outputTokens;
      totalCachedInputTokens += s.cachedInputTokens;
      totalAudioMinutes += s.audioMinutes;
      totalCostUsd += s.totalCostUsd;
    }

    return {
      totalCalls,
      successRate: totalCalls > 0 ? successCount / totalCalls : 1,
      rateLimit429Count,
      totalInputTokens,
      totalOutputTokens,
      totalCachedInputTokens,
      totalAudioMinutes: Number(totalAudioMinutes.toFixed(3)),
      totalCostUsd: roundUsd(totalCostUsd),
      providersTracked: this.stats.size,
    };
  }

  reset(): void {
    this.stats.clear();
  }

  /**
   * Dynamically ranks the fastest healthy free/local/BYOK provider for `voice`, `planner`, or `grounder`.
   */
  recommendBestForRole(
    role: AdvisorRole,
    availableProviders: readonly (ProviderConfig | ProviderKind | AdvisorCandidateInput)[],
    opts: RecommendRoleOptions = {},
  ): {
    best: RankedProviderRecommendation | null;
    ranked: RankedProviderRecommendation[];
  } {
    const normalized = availableProviders
      .map((item) => normalizeCandidate(item))
      .filter((c) => c.enabled !== false);

    const ranked: RankedProviderRecommendation[] = [];

    for (const candidate of normalized) {
      const entry = PROVIDER_CATALOG[candidate.kind];
      const modelId = candidate.model ?? pickDefaultModelForRole(candidate.kind, role);
      const caps = inferModelCapabilities(candidate.kind, modelId);

      // Hard capability filters
      if (opts.requireVision && !caps.supportsVision) continue;
      if (opts.requireNativeComputerUse && !caps.supportsNativeComputerUse) continue;

      const pricing = resolvePricing(candidate.kind, modelId);
      const avgPerMillion = (pricing.inputPerMillionUsd + pricing.outputPerMillionUsd) / 2;
      if (opts.maxCostPerMillionUsd !== undefined && avgPerMillion > opts.maxCostPerMillionUsd) {
        continue;
      }

      const live = this.stats.get(candidate.providerId);
      const successRate = live ? live.successRate : 1.0;
      const rateLimitRate = live ? live.rateLimitRate : 0.0;
      if (opts.minSuccessRate !== undefined && successRate < opts.minSuccessRate) {
        continue;
      }

      const prior = PROVIDER_BASELINE_PRIORS[candidate.kind];
      const ttftMs = live?.emaTtftMs ?? prior.ttftMs;
      const tokPerSec = live?.emaTokensPerSec ?? prior.tokensPerSec;

      let score = 50;
      const reasons: string[] = [];

      // 1. Role capability fit (up to +45 pts)
      if (role === 'voice') {
        if (caps.supportsRealtimeWS && caps.supportsAudioIn && caps.supportsAudioOut) {
          score += 40;
          reasons.push('Native realtime bidirectional speech');
        } else if (caps.supportsAudioIn && caps.supportsAudioOut) {
          score += 28;
          reasons.push('Native audio in/out');
        } else if (caps.supportsAudioIn) {
          score += 12;
          reasons.push('Supports audio input (pairs with modular TTS)');
        } else {
          score -= 18;
          reasons.push('Requires modular STT+TTS cascade');
        }
      } else if (role === 'planner') {
        if (caps.supportsNativeComputerUse) {
          score += 26;
          reasons.push(`Native CUA (${caps.nativeComputerUseSpec})`);
        }
        if (caps.supportsVision) {
          score += 16;
          reasons.push('Multimodal vision');
        } else {
          score -= 8;
          reasons.push('Text/A11y-tree only');
        }
        if (caps.supportsToolCalling) {
          score += 10;
        }
      } else if (role === 'grounder') {
        if (!caps.supportsVision) {
          continue; // Visual grounder strictly requires vision
        }
        if (
          caps.coordinateSpace === 'normalized-1000' ||
          caps.supportsNativeComputerUse ||
          /vl|holo|ui-tars/i.test(modelId)
        ) {
          score += 36;
          reasons.push(`Precision spatial grounder (${caps.coordinateSpace})`);
        } else {
          score += 14;
          reasons.push('General VLM grounding');
        }
      }

      // 2. Speed score (TTFT & throughput)
      const ttftBonus = Math.max(-15, Math.min(25, (600 - ttftMs) / 22));
      const tpsBonus = Math.min(22, Math.log10(Math.max(10, tokPerSec)) * 7);
      score += ttftBonus + tpsBonus;
      if (live?.emaTtftMs !== null && live?.emaTtftMs !== undefined) {
        reasons.push(`Live ${Math.round(ttftMs)}ms TTFT / ${Math.round(tokPerSec)} tok/s`);
      } else {
        reasons.push(`Est. ${Math.round(ttftMs)}ms TTFT / ${Math.round(tokPerSec)} tok/s`);
      }

      // 3. Health & 429 penalty
      if (live && live.totalCalls > 0) {
        score -= (1 - successRate) * 65;
        score -= rateLimitRate * 55;
        if (rateLimitRate > 0) {
          reasons.push(`429 rate-limit pressure (${Math.round(rateLimitRate * 100)}%)`);
        }
      }

      // 4. Cost / Free / Local preference
      const isFree = caps.isFree || (pricing.inputPerMillionUsd === 0 && pricing.outputPerMillionUsd === 0);
      const isLocal = caps.isLocal || entry.isLocal;
      const estimatedCostPer1kTurnsUsd = roundUsd(
        this.estimateTurnCostUsd(candidate.kind, modelId, 1_500, 200, 500, 0) * 1_000,
      );

      if (opts.preferFree && isFree) {
        score += 24;
        reasons.push('$0.00 free tier');
      } else if (!isFree) {
        score -= Math.min(18, avgPerMillion * 1.2);
      }

      if (opts.preferLocal && isLocal) {
        score += 22;
        reasons.push('100% private local runtime');
      }

      ranked.push({
        providerId: candidate.providerId,
        providerKind: candidate.kind,
        model: modelId,
        score: Number(score.toFixed(2)),
        estimatedTtftMs: Math.round(ttftMs),
        estimatedTokensPerSec: Math.round(tokPerSec),
        isFree,
        isLocal,
        estimatedCostPer1kTurnsUsd,
        successRate: Number(successRate.toFixed(3)),
        rateLimitRate: Number(rateLimitRate.toFixed(3)),
        reasons,
      });
    }

    ranked.sort((a, b) => b.score - a.score);
    return {
      best: ranked[0] ?? null,
      ranked,
    };
  }

  /**
   * Computes exact dollar & credit savings vs. OpenAI Skydive Pro 100/200/500
   * ($100–$500/mo + 50–500 credits/min continuous session burn).
   */
  computeSkydiveSavings(usage: SkydiveSavingsInput): SkydiveSavingsReport {
    const activeMinutes = Math.max(0, usage.activeMinutes);
    const idleMinutes = Math.max(0, usage.idleMinutes ?? 0);
    const totalMinutes = activeMinutes + idleMinutes;
    const sessionsPerMonth = Math.max(1, usage.sessionsPerMonth ?? 30);

    const sessionCost =
      usage.libreDiveCostUsd !== undefined
        ? Math.max(0, usage.libreDiveCostUsd)
        : this.getSessionSummary().totalCostUsd;

    const projectedMonthlyCost = roundUsd(sessionCost * sessionsPerMonth);

    const buildTier = (
      tier: 'pro-100' | 'pro-200' | 'pro-500',
      label: string,
      monthlyUsd: number,
      creditsPerMin: number,
    ): SkydiveTierComparison => {
      const creditsAvoided = Math.round(totalMinutes * creditsPerMin);
      const monthlySavingsUsd = roundUsd(Math.max(0, monthlyUsd - projectedMonthlyCost));
      const annualSavingsUsd = roundUsd(monthlySavingsUsd * 12);
      const savingsPercent =
        monthlyUsd > 0 ? Number(((monthlySavingsUsd / monthlyUsd) * 100).toFixed(1)) : 0;

      return {
        tier,
        label,
        skydiveMonthlyUsd: monthlyUsd,
        skydiveCreditsPerMin: creditsPerMin,
        creditsAvoided,
        monthlySavingsUsd,
        annualSavingsUsd,
        savingsPercent,
      };
    };

    const pro100 = buildTier('pro-100', 'OpenAI Skydive Pro 100', 100, 50);
    const pro200 = buildTier('pro-200', 'OpenAI Skydive Pro 200', 200, 200);
    const pro500 = buildTier('pro-500', 'OpenAI Skydive Pro 500', 500, 500);

    const headline =
      projectedMonthlyCost === 0
        ? `Saving $100–$500/mo ($1,200–$6,000/yr) & ${pro200.creditsAvoided.toLocaleString()} Pro-200 credits — 100% free with Zero-Silent-Burn`
        : `Saving $${pro200.monthlySavingsUsd.toFixed(2)}/mo (${pro200.savingsPercent}%) vs Skydive Pro 200 ($${projectedMonthlyCost.toFixed(2)}/mo projected BYOK)`;

    return {
      libreDiveSessionCostUsd: roundUsd(sessionCost),
      libreDiveProjectedMonthlyCostUsd: projectedMonthlyCost,
      totalMinutesAnalyzed: totalMinutes,
      zeroSilentBurnMinutesSaved: idleMinutes,
      tiers: { pro100, pro200, pro500 },
      headline,
    };
  }

  estimateTurnCostUsd(
    providerKind: ProviderKind,
    model: string,
    inputTokens: number,
    outputTokens: number,
    cachedInputTokens = 0,
    audioMinutes = 0,
  ): number {
    const pricing = resolvePricing(providerKind, model);
    const uncachedInput = Math.max(0, inputTokens - cachedInputTokens);
    const inputCost =
      (uncachedInput / 1_000_000) * pricing.inputPerMillionUsd +
      (cachedInputTokens / 1_000_000) * pricing.inputPerMillionUsd * this.cachedInputDiscount;
    const outputCost = (outputTokens / 1_000_000) * pricing.outputPerMillionUsd;
    const audioCost = audioMinutes * (pricing.audioPerMinuteUsd ?? 0);
    return roundUsd(inputCost + outputCost + audioCost);
  }

  private getOrCreateStats(
    providerId: string,
    providerKind: ProviderKind,
    ts: number,
  ): ProviderRuntimeStats {
    const existing = this.stats.get(providerId);
    if (existing) return existing;
    const fresh: ProviderRuntimeStats = {
      providerId,
      providerKind,
      emaTtftMs: null,
      emaTokensPerSec: null,
      emaTotalLatencyMs: null,
      totalCalls: 0,
      successCount: 0,
      errorCount: 0,
      rateLimit429Count: 0,
      successRate: 1,
      rateLimitRate: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      audioMinutes: 0,
      totalCostUsd: 0,
      lastUpdatedMs: ts,
    };
    this.stats.set(providerId, fresh);
    return fresh;
  }
}

function updateEma(prev: number | null, next: number, alpha: number): number {
  return prev === null ? next : prev * (1 - alpha) + next * alpha;
}

function roundUsd(val: number): number {
  return Number(val.toFixed(6));
}

function normalizeCandidate(
  input: ProviderConfig | ProviderKind | AdvisorCandidateInput,
): AdvisorCandidateInput {
  if (typeof input === 'string') {
    const entry = PROVIDER_CATALOG[input];
    return { providerId: entry.id, kind: input, enabled: true };
  }
  if ('providerId' in input) {
    return input;
  }
  return {
    providerId: input.id,
    kind: input.kind,
    enabled: input.enabled,
  };
}

function pickDefaultModelForRole(kind: ProviderKind, role: AdvisorRole): string {
  const models = PROVIDER_CATALOG[kind].defaultModels;
  if (models.length === 0) return 'default';

  if (role === 'voice') {
    const voiceModel = models.find(
      (m) => m.capabilities.supportsRealtimeWS && m.capabilities.supportsAudioOut,
    );
    if (voiceModel) return voiceModel.id;
  } else if (role === 'grounder') {
    const grounderModel = models.find(
      (m) =>
        m.tags?.includes('grounder') ||
        m.capabilities.supportsNativeComputerUse ||
        m.capabilities.coordinateSpace === 'normalized-1000',
    );
    if (grounderModel) return grounderModel.id;
  } else if (role === 'planner') {
    const plannerModel = models.find(
      (m) =>
        m.capabilities.supportsNativeComputerUse ||
        (m.capabilities.supportsVision && m.capabilities.supportsToolCalling),
    );
    if (plannerModel) return plannerModel.id;
  }

  return models[0]?.id ?? 'default';
}

function resolvePricing(
  providerKind: ProviderKind,
  modelId: string,
): { inputPerMillionUsd: number; outputPerMillionUsd: number; audioPerMinuteUsd?: number } {
  const entry = PROVIDER_CATALOG[providerKind];
  if (entry.isLocal || modelId.endsWith(':free') || modelId === 'openrouter/free') {
    return { inputPerMillionUsd: 0, outputPerMillionUsd: 0, audioPerMinuteUsd: 0 };
  }

  const exact = entry.defaultModels.find(
    (m) => m.id.toLowerCase() === modelId.toLowerCase(),
  );
  if (exact?.pricing) {
    return exact.pricing;
  }
  if (exact?.capabilities.isFree) {
    return { inputPerMillionUsd: 0, outputPerMillionUsd: 0, audioPerMinuteUsd: 0 };
  }

  return (
    DEFAULT_PROVIDER_PRICING[providerKind] ??
    (entry.isFreeTier
      ? { inputPerMillionUsd: 0, outputPerMillionUsd: 0 }
      : { inputPerMillionUsd: 1.0, outputPerMillionUsd: 4.0 })
  );
}
