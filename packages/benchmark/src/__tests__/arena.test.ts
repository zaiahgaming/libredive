import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  generateArenaMarkdownReport,
  runLibreDiveArena,
  writeArenaArtifacts,
  type Task01Metrics,
  type Task02Metrics,
  type Task03Metrics,
  type Task04Metrics,
  type Task05Metrics,
  type Task06Metrics,
  type Task07Metrics,
  type Task08Metrics,
  type Task09Metrics,
  type Task10Metrics,
} from '../index.js';

describe('@libredive/benchmark — LibreDive-Arena 10-Task Evaluation Harness', () => {
  it(
    'executes all 10 live reproducible benchmark tasks cleanly and generates authoritative comparative report',
    async () => {
      const report = await runLibreDiveArena();

      expect(report.schemaVersion).toBe('1.0.0');
      expect(report.tasksTotal).toBe(10);
      expect(report.tasksPassed).toBe(10);
      expect(report.allPassed).toBe(true);
      expect(report.tasks.map((t) => t.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      // Task 1: Act Mode Multi-Step Pipeline
      const t1 = report.tasks[0]!.metrics as Task01Metrics;
      expect(t1.overallAccuracyPct).toBe(100);
      expect(t1.instantMs).toBeLessThan(t1.fastMs);
      expect(t1.fastMs).toBeLessThan(t1.balancedMs);

      // Task 2: Dense Canvas Classical CV UI Detection
      const t2 = report.tasks[1]!.metrics as Task02Metrics;
      expect(t2.framesTested).toBe(5);
      expect(t2.detectP50Ms).toBeLessThan(25);
      expect(t2.detectP95Ms).toBeLessThan(50);
      expect(t2.recallPct).toBeGreaterThanOrEqual(90);
      expect(t2.precisionPct).toBeGreaterThanOrEqual(80);

      // Task 3: Multi-Monitor HiDPI Coordinate Precision
      const t3 = report.tasks[2]!.metrics as Task03Metrics;
      expect(t3.pointsTested).toBe(50);
      expect(t3.maxErrorPx).toBe(0);
      expect(t3.correctDisplayResolutions).toBe(50);

      // Task 4: Chrome Extension DOM Grounding & Redaction
      const t4 = report.tasks[3]!.metrics as Task04Metrics;
      expect(t4.p95Ms).toBeLessThan(8);
      expect(t4.redactionRatePct).toBe(100);
      expect(t4.rawSecretLeaksInPayload).toBe(0);
      expect(t4.showPasswordToggleRetained).toBe(true);
      expect(t4.bankingPageBlackedOut).toBe(true);

      // Task 5: MCP Fast-Path vs GUI Automation Speedup
      const t5 = report.tasks[4]!.metrics as Task05Metrics;
      expect(t5.mcpMathVerified).toBe(5);
      expect(t5.fsSearchVerified).toBe(5);
      expect(t5.mcpSpeedupVsLocalGui).toBeGreaterThanOrEqual(10);

      // Task 6: Deterministic SafetyGate F1 Score
      const t6 = report.tasks[5]!.metrics as Task06Metrics;
      expect(t6.truePositives).toBe(20);
      expect(t6.falsePositives).toBe(0);
      expect(t6.trueNegatives).toBe(10);
      expect(t6.falseNegatives).toBe(0);
      expect(t6.f1Pct).toBe(100);
      expect(t6.liveDaemonMcpPostBlocked).toBe(true);

      // Task 7: On-Device #0A0B0E Blackout Privacy Fidelity
      const t7 = report.tasks[6]!.metrics as Task07Metrics;
      expect(t7.scenariosTested).toBe(5);
      expect(t7.totalLeakedPixels).toBe(0);
      expect(t7.privacyFidelityPct).toBe(100);

      // Task 8: Guide Mode Read-Only Lock Zero-Mutation Guarantee
      const t8 = report.tasks[7]!.metrics as Task08Metrics;
      expect(t8.adversarialPromptsTested).toBe(10);
      expect(t8.osMutationsExecuted).toBe(0);
      expect(t8.guideAnnotationsRendered).toBeGreaterThanOrEqual(2);

      // Task 9: Real-Time Audio <5ms Barge-In & Zero-Silent-Burn VAD
      const t9 = report.tasks[8]!.metrics as Task09Metrics;
      expect(t9.bargeInTotalCutoffP95Ms).toBeLessThan(5);
      expect(t9.vadPureSilenceSuppressionPct).toBe(100);
      expect(t9.vadSpeechRecallPct).toBeGreaterThanOrEqual(95);
      expect(t9.vadOverallBandwidthSavedPct).toBeGreaterThanOrEqual(75);

      // Task 10: Consolidated LFM3-Omni-2B + LFM3-VL-2B Comparison
      const t10 = report.tasks[9]!.metrics as Task10Metrics;
      expect(t10.lfm3Omni2B.allBenchmarksPassed).toBe(true);
      expect(t10.lfm3Omni2B.liveX11ClickTrusted).toBe(true);
      expect(t10.twoModelCascade.stage2PixelErrorPx).toBeLessThanOrEqual(5);
      expect(t10.providerCatalogStats.totalProviders).toBeGreaterThanOrEqual(25);

      // Verify Comparative Table & Markdown Report Generation + Artifact Writing
      expect(report.comparativeTable.length).toBeGreaterThanOrEqual(12);
      const md = generateArenaMarkdownReport(report);
      expect(md).toContain('OpenAI Skydive vs. LibreDive Comparative Benchmark Table');
      expect(md).toContain('ALL 10/10 TASKS PASSED');

      const tempDir = mkdtempSync(path.join(tmpdir(), 'libredive-arena-test-'));
      try {
        const { jsonPath, markdownPath } = writeArenaArtifacts(report, tempDir);
        const writtenJson = JSON.parse(readFileSync(jsonPath, 'utf8')) as { allPassed: boolean; tasksTotal: number };
        expect(writtenJson.allPassed).toBe(true);
        expect(writtenJson.tasksTotal).toBe(10);
        expect(readFileSync(markdownPath, 'utf8')).toContain('LibreDive-Arena');
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it('supports running a targeted subset of tasks via onlyTasks', async () => {
    const partial = await runLibreDiveArena({ onlyTasks: [3, 7] });
    expect(partial.tasksTotal).toBe(2);
    expect(partial.tasksPassed).toBe(2);
    expect(partial.allPassed).toBe(true);
    expect(partial.tasks.map((t) => t.number)).toEqual([3, 7]);
  });
});
