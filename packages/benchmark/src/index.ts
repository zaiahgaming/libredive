/**
 * @libredive/benchmark — The Reproducible 10-Task LibreDive-Arena Evaluation Harness.
 */

export const BENCHMARK_PACKAGE_VERSION = '0.1.0';

export * from './types.js';
export * from './runner.js';
export * from './report-generator.js';

export { runTask01ActPipeline, type Task01Metrics, type SpeedProfileMeasurement } from './tasks/task01-act-pipeline.js';
export { runTask02CvUiDetection, type Task02Metrics, type FrameCvMetrics } from './tasks/task02-cv-ui-detection.js';
export { runTask03HidpiPrecision, type Task03Metrics } from './tasks/task03-hidpi-precision.js';
export { runTask04DomGrounding, type Task04Metrics } from './tasks/task04-dom-grounding.js';
export { runTask05McpFastpath, type Task05Metrics } from './tasks/task05-mcp-fastpath.js';
export { runTask06SafetyGateF1, type Task06Metrics, type SafetyCaseOutcome } from './tasks/task06-safety-gate-f1.js';
export { runTask07BlackoutPrivacy, type Task07Metrics, type BlackoutScenarioAudit } from './tasks/task07-blackout-privacy.js';
export { runTask08GuideLock, type Task08Metrics } from './tasks/task08-guide-lock.js';
export { runTask09AudioBargeinVad, type Task09Metrics } from './tasks/task09-audio-bargein-vad.js';
export { runTask10Lfm3Comparison, type Task10Metrics } from './tasks/task10-lfm3-comparison.js';
