#!/usr/bin/env node
/**
 * LibreDive-Arena — Reproducible 10-Task Evaluation & Comparative Benchmark CLI.
 *
 * Usage:
 *   npx tsx scripts/run-arena.mjs
 *   npx tsx scripts/run-arena.mjs --tasks=1,2,6
 *   npx tsx scripts/run-arena.mjs --no-write
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLibreDiveArena, writeArenaArtifacts } from '../packages/benchmark/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  let onlyTasks;
  let writeFiles = true;
  for (const arg of argv) {
    if (arg === '--no-write') {
      writeFiles = false;
    } else if (arg.startsWith('--tasks=')) {
      const nums = arg
        .slice('--tasks='.length)
        .split(',')
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 10);
      if (nums.length > 0) onlyTasks = nums;
    }
  }
  return { onlyTasks, writeFiles };
}

async function main() {
  const { onlyTasks, writeFiles } = parseArgs(process.argv.slice(2));

  console.log('========================================================================');
  console.log(' LibreDive-Arena — 10-Task Reproducible Evaluation Harness');
  console.log('========================================================================');

  const report = await runLibreDiveArena({
    repoRoot: REPO_ROOT,
    onlyTasks,
  });

  for (const task of report.tasks) {
    const status = task.passed ? 'PASS' : 'FAIL';
    console.log(
      `[${status}] Task ${String(task.number).padStart(2, '0')} (${String(task.durationMs).padStart(7, ' ')} ms) | ${task.name}`,
    );
    console.log(`       -> ${task.headlineMetric}`);
    if (!task.passed) {
      for (const a of task.assertions.filter((x) => !x.passed)) {
        console.log(`       !! FAILED ASSERTION: ${a.label} (actual=${a.actual}, expected=${a.expected})`);
      }
    }
  }

  console.log('------------------------------------------------------------------------');
  console.log(
    `Scorecard: ${report.tasksPassed} / ${report.tasksTotal} PASSED in ${report.totalDurationMs} ms (commit ${report.environment.gitCommit})`,
  );

  if (writeFiles) {
    const { jsonPath, markdownPath } = writeArenaArtifacts(report);
    console.log(`JSON written:   ${jsonPath}`);
    console.log(`Report written: ${markdownPath}`);
  }

  console.log('========================================================================');

  if (!report.allPassed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('LibreDive-Arena failed with fatal error:', err);
  process.exit(1);
});
