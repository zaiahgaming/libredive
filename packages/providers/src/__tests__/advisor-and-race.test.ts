import { describe, expect, it } from 'vitest';
import type { GrounderAdapter, GroundingRequest, GroundingResult } from '@libredive/shared';
import {
  ProviderSpeedCostAdvisor,
  SpeculativeRaceGrounder,
  createDefaultProviderConfig,
  speculativeGroundRace,
} from '../index.js';

const sampleRequest: GroundingRequest = {
  targetDescription: 'Export PNG button',
  screenshot: { base64: 'ZmFrZQ==', width: 1280, height: 720 },
  logicalScreen: { width: 1280, height: 720, dpiScale: 1 },
  a11yElements: [],
};

function makeDelayedGrounder(
  delayMs: number,
  outcome: GroundingResult | Error,
  onAbort?: () => void,
): GrounderAdapter {
  return {
    ground(_req, signal): Promise<GroundingResult> {
      return new Promise<GroundingResult>((resolve, reject) => {
        if (signal?.aborted) {
          onAbort?.();
          reject(new Error('Aborted before start'));
          return;
        }
        const timer = setTimeout(() => {
          if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        }, delayMs);

        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            onAbort?.();
            reject(new Error('Aborted by speculative race'));
          },
          { once: true },
        );
      });
    },
  };
}

describe('ProviderSpeedCostAdvisor (Wave 12)', () => {
  it('tracks rolling EMA TTFT, tok/s, 429 error rates, and cumulative USD cost across providers', () => {
    const advisor = new ProviderSpeedCostAdvisor({ emaAlpha: 0.5 });

    // Local LFM3-Omni turn: $0.00
    const s1 = advisor.recordTurnSample({
      providerId: 'llama-cpp-local',
      providerKind: 'llama-cpp',
      model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
      ttftMs: 200,
      totalLatencyMs: 700, // 500ms decode -> 50 tok / 0.5s = 100 tok/s
      inputTokens: 1000,
      outputTokens: 50,
    });
    expect(s1.emaTtftMs).toBe(200);
    expect(s1.emaTokensPerSec).toBeCloseTo(100, 1);
    expect(s1.totalCostUsd).toBe(0);

    // Second turn shifts EMA cleanly
    const s2 = advisor.recordTurnSample({
      providerId: 'llama-cpp-local',
      providerKind: 'llama-cpp',
      model: 'LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M',
      ttftMs: 100,
      totalLatencyMs: 600, // 500ms decode -> 100 tok / 0.5s = 200 tok/s
      inputTokens: 1000,
      outputTokens: 100,
    });
    expect(s2.emaTtftMs).toBe(150);
    expect(s2.emaTokensPerSec).toBeCloseTo(150, 1);

    // Paid BYOK OpenAI turn with cached input token discount
    const paid = advisor.recordTurnSample({
      providerId: 'openai',
      providerKind: 'openai',
      model: 'gpt-6.2-sol', // $2/M in, $10/M out
      ttftMs: 350,
      totalLatencyMs: 1350,
      inputTokens: 100_000, // 50k uncached ($0.10) + 50k cached @ 0.1x ($0.01)
      cachedInputTokens: 50_000,
      outputTokens: 10_000, // $0.10
    });
    expect(paid.totalCostUsd).toBeCloseTo(0.21, 4);

    // Record HTTP 429 rate limits on Gemini
    advisor.recordError({
      providerId: 'gemini',
      providerKind: 'gemini',
      statusCode: 429,
      code: 'RATE_LIMITED',
    });
    const gemStats = advisor.getProviderStats('gemini');
    expect(gemStats?.rateLimit429Count).toBe(1);
    expect(gemStats?.rateLimitRate).toBe(1);
    expect(gemStats?.successRate).toBe(0);

    const summary = advisor.getSessionSummary();
    expect(summary.totalCalls).toBe(4);
    expect(summary.rateLimit429Count).toBe(1);
    expect(summary.totalCostUsd).toBeCloseTo(0.21, 4);
    expect(summary.providersTracked).toBe(3);
  });

  it('dynamically ranks best provider for voice, planner, and grounder and demotes rate-limited providers', () => {
    const advisor = new ProviderSpeedCostAdvisor();
    const candidates = [
      createDefaultProviderConfig('llama-cpp'),
      createDefaultProviderConfig('gemini'),
      createDefaultProviderConfig('groq'),
      createDefaultProviderConfig('anthropic'),
      createDefaultProviderConfig('cerebras'),
    ];

    // Prefer free & local for voice -> llama-cpp (LFM3-Omni native realtime WS) wins
    const voiceRec = advisor.recommendBestForRole('voice', candidates, {
      preferFree: true,
      preferLocal: true,
    });
    expect(voiceRec.best?.providerKind).toBe('llama-cpp');
    expect(voiceRec.best?.isFree).toBe(true);
    expect(voiceRec.best?.isLocal).toBe(true);

    // Require native Computer Use for planner -> Anthropic or Gemini only (excludes Groq/Cerebras/llama.cpp)
    const cuaRec = advisor.recommendBestForRole('planner', candidates, {
      requireNativeComputerUse: true,
    });
    expect(cuaRec.ranked.every((r) => r.providerKind === 'anthropic' || r.providerKind === 'gemini')).toBe(
      true,
    );

    // Hammer Gemini with 429s -> Anthropic overtakes Gemini immediately!
    advisor.recordError({ providerId: 'gemini', providerKind: 'gemini', statusCode: 429 });
    advisor.recordError({ providerId: 'gemini', providerKind: 'gemini', statusCode: 429 });
    advisor.recordTurnSample({
      providerId: 'anthropic',
      providerKind: 'anthropic',
      model: 'claude-sonnet-5-6',
      ttftMs: 280,
      totalLatencyMs: 900,
      outputTokens: 80,
    });

    const after429 = advisor.recommendBestForRole('planner', candidates, {
      requireNativeComputerUse: true,
    });
    expect(after429.best?.providerKind).toBe('anthropic');

    // Grounder role excludes text-only Cerebras and ranks visual grounders cleanly
    const grounderRec = advisor.recommendBestForRole('grounder', candidates, {
      preferLocal: true,
    });
    expect(grounderRec.ranked.some((r) => r.providerKind === 'cerebras')).toBe(false);
    expect(grounderRec.best?.providerKind).toBe('llama-cpp');
  });

  it('computes exact real-time savings against OpenAI Skydive Pro 100, Pro 200, and Pro 500', () => {
    const advisor = new ProviderSpeedCostAdvisor();

    // 100% Free Local session: 30 min active + 90 min idle (Zero-Silent-Burn!)
    const localSavings = advisor.computeSkydiveSavings({
      activeMinutes: 30,
      idleMinutes: 90,
      libreDiveCostUsd: 0,
    });

    expect(localSavings.libreDiveProjectedMonthlyCostUsd).toBe(0);
    expect(localSavings.zeroSilentBurnMinutesSaved).toBe(90);
    expect(localSavings.tiers.pro100.monthlySavingsUsd).toBe(100);
    expect(localSavings.tiers.pro100.creditsAvoided).toBe(120 * 50); // 6,000 credits
    expect(localSavings.tiers.pro200.monthlySavingsUsd).toBe(200);
    expect(localSavings.tiers.pro200.annualSavingsUsd).toBe(2400);
    expect(localSavings.tiers.pro200.creditsAvoided).toBe(120 * 200); // 24,000 credits
    expect(localSavings.tiers.pro500.monthlySavingsUsd).toBe(500);
    expect(localSavings.tiers.pro500.annualSavingsUsd).toBe(6000);
    expect(localSavings.tiers.pro500.creditsAvoided).toBe(120 * 500); // 60,000 credits
    expect(localSavings.tiers.pro500.savingsPercent).toBe(100);

    // Hybrid BYOK spend ($0.50/session * 30 sessions = $15/mo)
    const byokSavings = advisor.computeSkydiveSavings({
      activeMinutes: 20,
      libreDiveCostUsd: 0.5,
      sessionsPerMonth: 30,
    });
    expect(byokSavings.libreDiveProjectedMonthlyCostUsd).toBe(15);
    expect(byokSavings.tiers.pro100.monthlySavingsUsd).toBe(85);
    expect(byokSavings.tiers.pro200.monthlySavingsUsd).toBe(185);
    expect(byokSavings.tiers.pro500.monthlySavingsUsd).toBe(485);
  });
});

describe('speculativeGroundRace & SpeculativeRaceGrounder (Wave 12)', () => {
  it('returns fast primary high-confidence hit immediately and aborts slower VLM branch', async () => {
    let secondaryAborted = false;
    const primary = makeDelayedGrounder(10, {
      x: 420,
      y: 180,
      confidence: 0.96,
      method: 'a11y-fuzzy',
      latencyMs: 10,
    });
    const secondary = makeDelayedGrounder(
      2_000,
      {
        x: 422,
        y: 181,
        confidence: 0.92,
        method: 'visual-grounder',
        latencyMs: 2_000,
      },
      () => {
        secondaryAborted = true;
      },
    );

    const outcome = await speculativeGroundRace(primary, secondary, sampleRequest, {
      confidenceThreshold: 0.85,
    });

    expect(outcome.winner).toBe('primary');
    expect(outcome.abortedBranch).toBe('secondary');
    expect(outcome.result.x).toBe(420);
    expect(outcome.raceLatencyMs).toBeLessThan(300);
    expect(secondaryAborted).toBe(true);
  });

  it('waits for secondary VLM grounder when primary returns low confidence (< 0.85) or throws', async () => {
    // Case 1: primary low confidence -> secondary high confidence wins
    const lowConfPrimary = makeDelayedGrounder(5, {
      x: 100,
      y: 100,
      confidence: 0.45,
      method: 'a11y-fuzzy',
      latencyMs: 5,
    });
    const strongVlm = makeDelayedGrounder(25, {
      x: 902,
      y: 132,
      confidence: 0.93,
      method: 'visual-grounder',
      latencyMs: 25,
    });

    const outcome1 = await speculativeGroundRace(lowConfPrimary, strongVlm, sampleRequest);
    expect(outcome1.winner).toBe('secondary');
    expect(outcome1.result.x).toBe(902);
    expect(outcome1.result.y).toBe(132);

    // Case 2: primary throws -> secondary recovers seamlessly
    const failingPrimary = makeDelayedGrounder(5, new Error('Empty A11y tree on canvas'));
    const outcome2 = await speculativeGroundRace(failingPrimary, strongVlm, sampleRequest);
    expect(outcome2.winner).toBe('secondary');
    expect(outcome2.primaryError).toContain('Empty A11y tree');
    expect(outcome2.result.x).toBe(902);
  });

  it('aborts slow primary when secondary hits >= 0.85 first, and picks higher confidence when both < 0.85', async () => {
    let primaryAborted = false;
    const slowPrimary = makeDelayedGrounder(
      2_000,
      { x: 10, y: 10, confidence: 0.99, method: 'a11y-fuzzy', latencyMs: 2_000 },
      () => {
        primaryAborted = true;
      },
    );
    const fastSecondary = makeDelayedGrounder(15, {
      x: 640,
      y: 360,
      confidence: 0.91,
      method: 'visual-grounder',
      latencyMs: 15,
    });

    const raceAdapter = new SpeculativeRaceGrounder(slowPrimary, fastSecondary, {
      confidenceThreshold: 0.85,
    });
    const res = await raceAdapter.ground(sampleRequest);
    expect(res.x).toBe(640);
    expect(primaryAborted).toBe(true);
    expect(raceAdapter.getLastOutcome()?.winner).toBe('secondary');
    expect(raceAdapter.getLastOutcome()?.abortedBranch).toBe('primary');

    // Both below threshold -> chooses higher confidence
    const medPrimary = makeDelayedGrounder(10, {
      x: 300,
      y: 200,
      confidence: 0.78,
      method: 'a11y-fuzzy',
      latencyMs: 10,
    });
    const weakSecondary = makeDelayedGrounder(20, {
      x: 305,
      y: 205,
      confidence: 0.62,
      method: 'visual-grounder',
      latencyMs: 20,
    });
    const bestSubThreshold = await speculativeGroundRace(medPrimary, weakSecondary, sampleRequest, {
      confidenceThreshold: 0.85,
    });
    expect(bestSubThreshold.winner).toBe('primary');
    expect(bestSubThreshold.abortedBranch).toBeNull();
    expect(bestSubThreshold.result.confidence).toBe(0.78);
  });

  it('aborts both branches cleanly when external AbortSignal fires', async () => {
    let pAborted = false;
    let sAborted = false;
    const p = makeDelayedGrounder(
      2_000,
      { x: 1, y: 1, confidence: 0.9, method: 'a11y-fuzzy', latencyMs: 2_000 },
      () => {
        pAborted = true;
      },
    );
    const s = makeDelayedGrounder(
      2_000,
      { x: 2, y: 2, confidence: 0.9, method: 'visual-grounder', latencyMs: 2_000 },
      () => {
        sAborted = true;
      },
    );

    const external = new AbortController();
    setTimeout(() => external.abort(new Error('User pressed Esc x2')), 15);

    await expect(
      speculativeGroundRace(p, s, sampleRequest, { signal: external.signal }),
    ).rejects.toThrow('User pressed Esc x2');

    expect(pAborted).toBe(true);
    expect(sAborted).toBe(true);
  });
});
