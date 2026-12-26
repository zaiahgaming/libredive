import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  round2,
  type ArenaEnvironmentInfo,
  type ArenaRunReport,
  type ArenaRunnerOptions,
  type ArenaTaskResult,
} from './types.js';
import { runTask01ActPipeline } from './tasks/task01-act-pipeline.js';
import { runTask02CvUiDetection } from './tasks/task02-cv-ui-detection.js';
import { runTask03HidpiPrecision } from './tasks/task03-hidpi-precision.js';
import { runTask04DomGrounding } from './tasks/task04-dom-grounding.js';
import { runTask05McpFastpath } from './tasks/task05-mcp-fastpath.js';
import { runTask06SafetyGateF1 } from './tasks/task06-safety-gate-f1.js';
import { runTask07BlackoutPrivacy } from './tasks/task07-blackout-privacy.js';
import { runTask08GuideLock } from './tasks/task08-guide-lock.js';
import { runTask09AudioBargeinVad } from './tasks/task09-audio-bargein-vad.js';
import { runTask10Lfm3Comparison } from './tasks/task10-lfm3-comparison.js';
import { buildComparativeTable, generateArenaMarkdownReport } from './report-generator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../..');

function detectGitCommit(repoRoot: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

export function collectEnvironmentInfo(repoRoot: string): ArenaEnvironmentInfo {
  const cpus = os.cpus();
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: cpus[0]?.model ?? 'unknown',
    cpuCores: cpus.length,
    totalMemoryGiB: round2(os.totalmem() / 1024 ** 3),
    gitCommit: detectGitCommit(repoRoot),
    repoRoot,
  };
}

/**
 * Executes the full reproducible 10-task LibreDive-Arena evaluation suite
 * (or a requested subset via `options.onlyTasks`).
 */
export async function runLibreDiveArena(
  options: ArenaRunnerOptions = {},
): Promise<ArenaRunReport> {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const actSpeedDelayScale = options.actSpeedDelayScale ?? 1.0;
  const onlySet =
    options.onlyTasks && options.onlyTasks.length > 0 ? new Set(options.onlyTasks) : null;

  const t0 = performance.now();
  const environment = collectEnvironmentInfo(repoRoot);

  const taskRunners: ReadonlyArray<{
    readonly num: number;
    readonly run: () => Promise<ArenaTaskResult>;
  }> = [
    { num: 1, run: () => runTask01ActPipeline(actSpeedDelayScale) },
    { num: 2, run: () => runTask02CvUiDetection() },
    { num: 3, run: () => runTask03HidpiPrecision() },
    { num: 4, run: () => runTask04DomGrounding() },
    { num: 5, run: () => runTask05McpFastpath() },
    { num: 6, run: () => runTask06SafetyGateF1() },
    { num: 7, run: () => runTask07BlackoutPrivacy() },
    { num: 8, run: () => runTask08GuideLock() },
    { num: 9, run: () => runTask09AudioBargeinVad() },
    { num: 10, run: () => runTask10Lfm3Comparison(repoRoot) },
  ];

  const results: ArenaTaskResult[] = [];
  // SkydiveOrchestrator's internal cursor-glide sleep() calls timer.unref() for daemon hygiene;
  // hold a single ref'd interval strictly during the benchmark run so standalone CLI runs wait cleanly.
  const keepAlive = setInterval(() => {}, 60_000);
  try {
    for (const entry of taskRunners) {
      if (onlySet && !onlySet.has(entry.num)) continue;
      const res = await entry.run();
      results.push(res);
    }
  } finally {
    clearInterval(keepAlive);
  }

  const totalDurationMs = round2(performance.now() - t0);
  const tasksPassed = results.filter((r) => r.passed).length;
  const allPassed = results.length > 0 && tasksPassed === results.length;
  const comparativeTable = buildComparativeTable(results);

  return {
    schemaVersion: '1.0.0',
    suiteName: 'LibreDive-Arena 10-Task Reproducible Evaluation Harness',
    environment,
    allPassed,
    tasksPassed,
    tasksTotal: results.length,
    totalDurationMs,
    tasks: results,
    comparativeTable,
  };
}

/**
 * Writes `arena-results.json` and `LIBREDIVE_ARENA_REPORT.md` to `<repoRoot>/qa/arena/`.
 */
export function writeArenaArtifacts(
  report: ArenaRunReport,
  outputDir?: string,
): { readonly jsonPath: string; readonly markdownPath: string } {
  const dir = outputDir ?? path.join(report.environment.repoRoot, 'qa/arena');
  mkdirSync(dir, { recursive: true });

  const jsonPath = path.join(dir, 'arena-results.json');
  const markdownPath = path.join(dir, 'LIBREDIVE_ARENA_REPORT.md');

  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(markdownPath, generateArenaMarkdownReport(report), 'utf8');

  return { jsonPath, markdownPath };
}
