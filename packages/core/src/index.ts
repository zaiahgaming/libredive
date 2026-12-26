/**
 * @libredive/core — Real-Time Full-Duplex Skydive Orchestration Engine & Daemon.
 *
 * Modules:
 * - Continuous Vision Ring Buffer + Distant Screenshot Folding (`vision-buffer.ts`)
 * - Voice Activity, 4-Band Equalizer, Speculative Prefill & Barge-In (`voice-pipeline.ts`)
 * - Deterministic Pre-Execution Safety Gate & Audit Log (`safety-gate.ts`)
 * - Local Session Memory, Custom Instructions & Checkpoints (`memory-store.ts`)
 * - Real-Time Session Orchestrator (`orchestrator.ts`)
 * - Local HTTP + WebSocket Daemon Server (`daemon.ts`)
 * - Standalone CLI Runner (`cli.ts`)
 */

export type {
  ClientToDaemonMessage,
  DaemonToClientMessage,
  OverlayState,
  SkydiveSettings,
} from '@libredive/shared';
export { DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT } from '@libredive/shared';

export const CORE_PACKAGE_VERSION = '0.1.0';

export * from './types.js';
export * from './vision-buffer.js';
export * from './voice-pipeline.js';
export * from './safety-gate.js';
export * from './memory-store.js';
export * from './timeline.js';
export * from './routines.js';
export * from './app-profiles.js';
export * from './routine-compiler.js';
export * from './session-recorder.js';
export * from './fallback-driver.js';
export * from './codex-cli-runner.js';
export * from './agy-acp-runner.js';
export * from './orchestrator.js';
export * from './daemon.js';

import { SkydiveOrchestrator, type OrchestratorOptions } from './orchestrator.js';

/**
 * Clean DI factory hook for Wave 3 integration (wires DesktopDriver, ModelAdapter,
 * RealtimeVoiceAdapter, GrounderAdapter, and ProviderCatalog into a ready orchestrator).
 */
export function createCoreEngine(options?: OrchestratorOptions): SkydiveOrchestrator {
  return new SkydiveOrchestrator(options);
}
