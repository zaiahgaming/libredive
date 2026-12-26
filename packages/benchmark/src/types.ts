/**
 * Canonical types for @libredive/benchmark — The Reproducible 10-Task LibreDive-Arena
 * Evaluation & Comparative Benchmark Harness.
 */

export type ArenaTaskId =
  | 'task-01-act-pipeline'
  | 'task-02-cv-ui-detection'
  | 'task-03-hidpi-precision'
  | 'task-04-dom-grounding'
  | 'task-05-mcp-fastpath'
  | 'task-06-safety-gate-f1'
  | 'task-07-blackout-privacy'
  | 'task-08-guide-lock'
  | 'task-09-audio-bargein-vad'
  | 'task-10-lfm3-comparison';

export interface ArenaTaskResult<TMetrics extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: ArenaTaskId;
  readonly number: number;
  readonly name: string;
  readonly category: 'speed' | 'vision' | 'grounding' | 'tools' | 'safety' | 'privacy' | 'audio' | 'inference';
  readonly packagesTested: readonly string[];
  readonly passed: boolean;
  readonly durationMs: number;
  readonly headlineMetric: string;
  readonly summary: string;
  readonly metrics: TMetrics;
  readonly assertions: ReadonlyArray<{
    readonly label: string;
    readonly passed: boolean;
    readonly actual: string;
    readonly expected: string;
  }>;
}

export interface ArenaEnvironmentInfo {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly platform: string;
  readonly arch: string;
  readonly cpuModel: string;
  readonly cpuCores: number;
  readonly totalMemoryGiB: number;
  readonly gitCommit: string;
  readonly repoRoot: string;
}

export interface ArenaComparisonRow {
  readonly dimension: string;
  readonly openaiSkydive: string;
  readonly libreDive: string;
  readonly deltaOrAdvantage: string;
  readonly evidenceSource: string;
}

export interface ArenaRunReport {
  readonly schemaVersion: '1.0.0';
  readonly suiteName: 'LibreDive-Arena 10-Task Reproducible Evaluation Harness';
  readonly environment: ArenaEnvironmentInfo;
  readonly allPassed: boolean;
  readonly tasksPassed: number;
  readonly tasksTotal: number;
  readonly totalDurationMs: number;
  readonly tasks: readonly ArenaTaskResult[];
  readonly comparativeTable: readonly ArenaComparisonRow[];
}

export interface ArenaRunnerOptions {
  /** Root path of the libredive repository (auto-detected if omitted). */
  repoRoot?: string;
  /** Optional subset of task numbers (1..10) to run. Runs all 10 by default. */
  onlyTasks?: readonly number[];
  /** Scale factor for Task 1 real MouseSpeed delays (1.0 = full real timing). Default: 1.0. */
  actSpeedDelayScale?: number;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}
