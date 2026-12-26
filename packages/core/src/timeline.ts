import { randomUUID } from 'node:crypto';
import type { ComputerAction, ControlMode } from '@libredive/shared';
import type {
  LatencyBreakdown,
  TimelineEntry,
  TimelineStepStatus,
  TimelineSummary,
  TimelineUndoMetadata,
} from './types.js';

export interface RecordTimelineStepInput {
  turnId?: string;
  taskTitle?: string;
  routineId?: string;
  toolName?: string;
  action: ComputerAction;
  mode: ControlMode;
  status: TimelineStepStatus;
  providerLabel: string;
  modelId: string;
  latency?: Partial<LatencyBreakdown>;
  estimatedCostUsd?: number;
  safety: TimelineEntry['safety'];
  undo?: TimelineUndoMetadata;
  appName?: string;
  summary: string;
  error?: string;
  timestampMs?: number;
}

export interface ActionTimelineExport {
  version: 1;
  exportedAtMs: number;
  summary: TimelineSummary;
  entries: TimelineEntry[];
}

export interface ActionTimelineOptions {
  /** Maximum number of timeline entries retained in memory. Default: 500. */
  maxEntries?: number;
}

/**
 * Derives default undo metadata for a ComputerAction so executed GUI/Guide steps
 * can be undone cleanly step-by-step.
 */
export function deriveUndoMetadata(
  action: ComputerAction,
  opts?: { targetAnnotationId?: string },
): TimelineUndoMetadata {
  switch (action.kind) {
    case 'guide_highlight':
    case 'guide_callout':
    case 'guide_chart_bands':
    case 'guide_checklist':
      return {
        supported: Boolean(opts?.targetAnnotationId),
        kind: 'dismiss-annotation',
        description: `Dismiss ${action.kind.replace('guide_', '')} overlay`,
        targetAnnotationId: opts?.targetAnnotationId,
        inverseAction: opts?.targetAnnotationId
          ? { kind: 'guide_clear', annotationId: opts.targetAnnotationId }
          : undefined,
      };
    case 'type':
    case 'click':
    case 'drag':
    case 'key':
      return {
        supported: true,
        kind: 'hotkey',
        description: `Undo ${action.kind} via OS Undo shortcut`,
      };
    default:
      return {
        supported: false,
        kind: 'custom',
        description: `Action "${action.kind}" is read-only or non-reversible`,
      };
  }
}

/**
 * Normalizes a partial latency breakdown into complete non-negative ms metrics.
 */
export function normalizeLatencyBreakdown(partial?: Partial<LatencyBreakdown>): LatencyBreakdown {
  const vadMs = Math.max(0, Math.round(partial?.vadMs ?? 0));
  const prefillMs = Math.max(0, Math.round(partial?.prefillMs ?? 0));
  const modelMs = Math.max(0, Math.round(partial?.modelMs ?? 0));
  const groundMs = Math.max(0, Math.round(partial?.groundMs ?? 0));
  const execMs = Math.max(0, Math.round(partial?.execMs ?? 0));
  const computedTotal = vadMs + prefillMs + modelMs + groundMs + execMs;
  const totalMs = Math.max(computedTotal, Math.round(partial?.totalMs ?? computedTotal));
  return { vadMs, prefillMs, modelMs, groundMs, execMs, totalMs };
}

/**
 * Action Timeline & Step-by-Step Undo / Replay Ledger.
 * Records every executed, blocked, denied, dry-run, or guided action with exact timestamps,
 * provider/model metadata, latency waterfall (VAD -> Prefill -> Model -> Ground -> Exec),
 * estimated cost ($0.00 on local/free), deterministic SafetyGate verdict, and undo metadata.
 */
export class ActionTimeline {
  private readonly maxEntries: number;
  private entries: TimelineEntry[] = [];
  private seqCounter = 0;
  private readonly listeners = new Set<(entry: TimelineEntry) => void>();

  constructor(options: ActionTimelineOptions = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? 500);
  }

  public subscribe(listener: (entry: TimelineEntry) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public record(input: RecordTimelineStepInput): TimelineEntry {
    const entry: TimelineEntry = {
      id: `tl-${randomUUID().slice(0, 8)}`,
      seq: ++this.seqCounter,
      timestampMs: input.timestampMs ?? Date.now(),
      turnId: input.turnId,
      taskTitle: input.taskTitle,
      routineId: input.routineId,
      toolName: input.toolName,
      action: input.action,
      mode: input.mode,
      status: input.status,
      providerLabel: input.providerLabel,
      modelId: input.modelId,
      latency: normalizeLatencyBreakdown(input.latency),
      estimatedCostUsd: Number(Math.max(0, input.estimatedCostUsd ?? 0).toFixed(6)),
      safety: { ...input.safety },
      undo: input.undo ? { ...input.undo } : deriveUndoMetadata(input.action),
      appName: input.appName,
      summary: input.summary,
      error: input.error,
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }

    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {
        // Never allow a listener to break timeline recording
      }
    }

    return entry;
  }

  public list(opts?: {
    limit?: number;
    status?: TimelineStepStatus;
    turnId?: string;
    routineId?: string;
  }): TimelineEntry[] {
    let filtered = this.entries;
    if (opts?.status) {
      filtered = filtered.filter((e) => e.status === opts.status);
    }
    if (opts?.turnId) {
      filtered = filtered.filter((e) => e.turnId === opts.turnId);
    }
    if (opts?.routineId) {
      filtered = filtered.filter((e) => e.routineId === opts.routineId);
    }
    if (opts?.limit !== undefined && opts.limit > 0 && filtered.length > opts.limit) {
      return filtered.slice(filtered.length - opts.limit).map((e) => ({ ...e }));
    }
    return filtered.map((e) => ({ ...e }));
  }

  public get(id: string): TimelineEntry | null {
    const found = this.entries.find((e) => e.id === id);
    return found ? { ...found } : null;
  }

  /**
   * Returns the most recent executed step that supports Undo and has not yet been undone.
   */
  public getLastUndoable(): TimelineEntry | null {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry && entry.status === 'executed' && entry.undo?.supported && !entry.undo.undoneAtMs) {
        return { ...entry };
      }
    }
    return null;
  }

  /**
   * Marks a timeline step as undone (used by `undoLastStep()` after dispatching the inverse action).
   */
  public markUndone(id: string): TimelineEntry | null {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return null;
    entry.status = 'undone';
    if (entry.undo) {
      entry.undo = { ...entry.undo, undoneAtMs: Date.now() };
    }
    return { ...entry };
  }

  /**
   * Convenience helper to pop/mark the most recent undoable step via an async undo executor.
   */
  public async undoLastStep(
    executor: (entry: TimelineEntry) => Promise<boolean> | boolean,
  ): Promise<{ ok: boolean; undoneEntry: TimelineEntry | null; error?: string }> {
    const target = this.getLastUndoable();
    if (!target) {
      return { ok: false, undoneEntry: null, error: 'No undoable steps in timeline' };
    }

    try {
      const ok = await executor(target);
      if (!ok) {
        return { ok: false, undoneEntry: null, error: `Undo execution failed for ${target.id}` };
      }
      const updated = this.markUndone(target.id);
      return { ok: true, undoneEntry: updated };
    } catch (err) {
      return {
        ok: false,
        undoneEntry: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public getSummary(): TimelineSummary {
    let executedCount = 0;
    let blockedCount = 0;
    let deniedCount = 0;
    let undoneCount = 0;
    let totalCostUsd = 0;
    let totalLatencyMs = 0;
    let zeroCostSteps = 0;

    for (const e of this.entries) {
      if (e.status === 'executed') executedCount++;
      else if (e.status === 'blocked') blockedCount++;
      else if (e.status === 'denied') deniedCount++;
      else if (e.status === 'undone') undoneCount++;

      totalCostUsd += e.estimatedCostUsd;
      totalLatencyMs += e.latency.totalMs;
      if (e.estimatedCostUsd === 0) zeroCostSteps++;
    }

    const totalSteps = this.entries.length;
    return {
      totalSteps,
      executedCount,
      blockedCount,
      deniedCount,
      undoneCount,
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
      avgLatencyMs: totalSteps > 0 ? Math.round(totalLatencyMs / totalSteps) : 0,
      zeroCostSteps,
    };
  }

  public exportJson(): string {
    const payload: ActionTimelineExport = {
      version: 1,
      exportedAtMs: Date.now(),
      summary: this.getSummary(),
      entries: this.list(),
    };
    return JSON.stringify(payload, null, 2);
  }

  public clear(): void {
    this.entries = [];
  }
}
