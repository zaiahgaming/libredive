import type {
  GrounderAdapter,
  GroundingRequest,
  GroundingResult,
} from '@libredive/shared';

export type SpeculativeRaceBranch = 'primary' | 'secondary';

export interface SpeculativeGroundRaceOptions {
  /** Minimum confidence [0..1] to immediately short-circuit and abort the slower branch (default 0.85). */
  confidenceThreshold?: number;
  /** Optional overall race timeout in ms. */
  timeoutMs?: number;
  /** External cancellation signal (aborts BOTH branches immediately). */
  signal?: AbortSignal;
}

export interface SpeculativeGroundRaceOutcome {
  result: GroundingResult;
  winner: SpeculativeRaceBranch;
  abortedBranch: SpeculativeRaceBranch | null;
  raceLatencyMs: number;
  primaryError?: string;
  secondaryError?: string;
}

/**
 * Speculative Dual-Race Grounding:
 * Runs a fast primary grounder (e.g. Tier 0 AX/DOM or Tier 1B CV SoM) concurrently
 * with a secondary VLM grounder (e.g. `LFM3-VL-2B` / `Holo2-4B`).
 *
 * - Immediately returns the first high-confidence hit (`confidence >= confidenceThreshold`, default `0.85`)
 *   and calls `AbortController.abort()` on the slower branch to cut tail latency & GPU/CPU compute!
 * - If one branch fails or returns low confidence (`< threshold`), transparently waits for the other branch.
 * - If both settle below threshold, returns whichever succeeded with the highest confidence.
 */
export async function speculativeGroundRace(
  primary: GrounderAdapter,
  secondary: GrounderAdapter,
  req: GroundingRequest,
  opts: SpeculativeGroundRaceOptions = {},
): Promise<SpeculativeGroundRaceOutcome> {
  const start = Date.now();
  const threshold = opts.confidenceThreshold ?? 0.85;

  const primaryController = new AbortController();
  const secondaryController = new AbortController();

  const abortBoth = (reason: unknown) => {
    if (!primaryController.signal.aborted) primaryController.abort(reason);
    if (!secondaryController.signal.aborted) secondaryController.abort(reason);
  };

  if (opts.signal?.aborted) {
    abortBoth(opts.signal.reason ?? new Error('Speculative ground race aborted'));
    throw opts.signal.reason instanceof Error
      ? opts.signal.reason
      : new Error('Speculative ground race aborted');
  }

  const onExternalAbort = () => {
    abortBoth(opts.signal?.reason ?? new Error('Speculative ground race aborted'));
  };
  opts.signal?.addEventListener('abort', onExternalAbort, { once: true });

  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await new Promise<SpeculativeGroundRaceOutcome>((resolve, reject) => {
      let settled = false;
      let completedCount = 0;

      let primaryResult: GroundingResult | undefined;
      let secondaryResult: GroundingResult | undefined;
      let primaryError: string | undefined;
      let secondaryError: string | undefined;

      const finish = (outcome: SpeculativeGroundRaceOutcome) => {
        if (settled) return;
        settled = true;
        resolve(outcome);
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        abortBoth(err);
        reject(err);
      };

      if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          // If one branch already returned a sub-threshold result before timeout, prefer it over failing
          if (primaryResult && (!secondaryResult || primaryResult.confidence >= secondaryResult.confidence)) {
            secondaryController.abort(new Error('Speculative race timed out; using primary fallback'));
            finish({
              result: primaryResult,
              winner: 'primary',
              abortedBranch: 'secondary',
              raceLatencyMs: Date.now() - start,
              primaryError,
              secondaryError: secondaryError ?? `Timed out after ${opts.timeoutMs}ms`,
            });
            return;
          }
          if (secondaryResult) {
            primaryController.abort(new Error('Speculative race timed out; using secondary fallback'));
            finish({
              result: secondaryResult,
              winner: 'secondary',
              abortedBranch: 'primary',
              raceLatencyMs: Date.now() - start,
              primaryError: primaryError ?? `Timed out after ${opts.timeoutMs}ms`,
              secondaryError,
            });
            return;
          }
          fail(new Error(`Speculative ground race timed out after ${opts.timeoutMs}ms`));
        }, opts.timeoutMs);
      }

      if (opts.signal) {
        opts.signal.addEventListener(
          'abort',
          () => {
            fail(
              opts.signal?.reason instanceof Error
                ? opts.signal.reason
                : new Error('Speculative ground race aborted'),
            );
          },
          { once: true },
        );
      }

      const handleBothSettled = () => {
        if (settled) return;
        if (primaryResult && secondaryResult) {
          const primaryWins = primaryResult.confidence >= secondaryResult.confidence;
          finish({
            result: primaryWins ? primaryResult : secondaryResult,
            winner: primaryWins ? 'primary' : 'secondary',
            abortedBranch: null,
            raceLatencyMs: Date.now() - start,
            primaryError,
            secondaryError,
          });
        } else if (primaryResult) {
          finish({
            result: primaryResult,
            winner: 'primary',
            abortedBranch: null,
            raceLatencyMs: Date.now() - start,
            primaryError,
            secondaryError,
          });
        } else if (secondaryResult) {
          finish({
            result: secondaryResult,
            winner: 'secondary',
            abortedBranch: null,
            raceLatencyMs: Date.now() - start,
            primaryError,
            secondaryError,
          });
        } else {
          fail(
            new Error(
              `Both speculative grounding branches failed (primary: ${primaryError ?? 'unknown'}; secondary: ${secondaryError ?? 'unknown'})`,
            ),
          );
        }
      };

      const launchBranch = (
        branch: SpeculativeRaceBranch,
        adapter: GrounderAdapter,
        ownController: AbortController,
        otherController: AbortController,
      ) => {
        const otherBranch: SpeculativeRaceBranch = branch === 'primary' ? 'secondary' : 'primary';

        Promise.resolve()
          .then(() => adapter.ground(req, ownController.signal))
          .then((res) => {
            if (settled) return;
            if (branch === 'primary') primaryResult = res;
            else secondaryResult = res;

            if (res.confidence >= threshold) {
              const otherAlreadyDone = completedCount >= 1;
              if (!otherAlreadyDone && !otherController.signal.aborted) {
                otherController.abort(
                  new Error(`Speculative ground race won by ${branch} (confidence=${res.confidence})`),
                );
              }
              finish({
                result: res,
                winner: branch,
                abortedBranch: otherAlreadyDone ? null : otherBranch,
                raceLatencyMs: Date.now() - start,
                primaryError,
                secondaryError,
              });
              return;
            }

            completedCount += 1;
            if (completedCount === 2) {
              handleBothSettled();
            }
          })
          .catch((err: unknown) => {
            if (settled) return;
            const msg = err instanceof Error ? err.message : String(err);
            if (branch === 'primary') primaryError = msg;
            else secondaryError = msg;

            completedCount += 1;
            if (completedCount === 2) {
              handleBothSettled();
            }
          });
      };

      launchBranch('primary', primary, primaryController, secondaryController);
      launchBranch('secondary', secondary, secondaryController, primaryController);
    });
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * `GrounderAdapter` wrapper around `speculativeGroundRace` for drop-in Role C integration.
 */
export class SpeculativeRaceGrounder implements GrounderAdapter {
  private lastOutcome?: SpeculativeGroundRaceOutcome;

  constructor(
    private readonly primary: GrounderAdapter,
    private readonly secondary: GrounderAdapter,
    private readonly defaultOpts: Omit<SpeculativeGroundRaceOptions, 'signal'> = {},
  ) {}

  getLastOutcome(): SpeculativeGroundRaceOutcome | undefined {
    return this.lastOutcome;
  }

  async ground(req: GroundingRequest, signal?: AbortSignal): Promise<GroundingResult> {
    const outcome = await speculativeGroundRace(this.primary, this.secondary, req, {
      ...this.defaultOpts,
      signal,
    });
    this.lastOutcome = outcome;
    return outcome.result;
  }
}
