import { DEFAULT_HOTKEYS, type TakeoverEvent } from '@libredive/shared';

export const STANDARD_HELD_MODIFIERS = ['Control', 'Shift', 'Alt', 'Meta'] as const;
export type HeldModifierKey = (typeof STANDARD_HELD_MODIFIERS)[number];

export interface KillSwitchTriggerResult {
  readonly triggered: boolean;
  readonly event?: TakeoverEvent;
  readonly latencyMs: number;
  readonly releasedModifiers: readonly HeldModifierKey[];
}

export interface EmergencyKillSwitchOptions {
  /** Double-Esc detection window in ms. Default: 1000ms. */
  doubleEscWindowMs?: number;
  /** Synchronous/async callback to release all held modifier keys & mouse buttons. */
  onReleaseModifiers?: (modifiers: readonly HeldModifierKey[]) => void | Promise<void>;
  /** Callback invoked immediately to abort active action batches. */
  onAbortBatch?: (event: TakeoverEvent) => void;
  /** Clock provider for deterministic tests. */
  now?: () => number;
}

function isEscapeKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  return normalized === 'escape' || normalized === 'esc';
}

function isEmergencyHotkey(key: string): boolean {
  const normalized = key.trim().toLowerCase().replace(/\s+/g, '');
  return (
    normalized === 'commandorcontrol+shift+.' ||
    normalized === 'ctrl+shift+.' ||
    normalized === 'meta+shift+.' ||
    normalized === 'cmd+shift+.' ||
    normalized === 'ctrl+shift+escape' ||
    normalized === 'meta+shift+escape'
  );
}

/**
 * <15ms Emergency Kill Switch:
 * - Detects double-Esc within a 1000ms window (or emergency fallback hotkey Cmd/Ctrl+Shift+.).
 * - Synchronously aborts active AbortControllers and batch callbacks.
 * - Immediately dispatches key-up release for all held modifiers (Control, Shift, Alt, Meta).
 */
export class EmergencyKillSwitch {
  private readonly doubleEscWindowMs: number;
  private readonly now: () => number;
  private readonly onReleaseModifiers?: (
    modifiers: readonly HeldModifierKey[],
  ) => void | Promise<void>;
  private readonly onAbortBatch?: (event: TakeoverEvent) => void;

  private lastEscTimestampMs: number | null = null;
  private lastTriggerLatencyMs = 0;
  private readonly activeAbortControllers = new Set<AbortController>();
  private readonly listeners = new Set<(event: TakeoverEvent) => void>();

  constructor(opts: EmergencyKillSwitchOptions = {}) {
    this.doubleEscWindowMs =
      opts.doubleEscWindowMs ?? DEFAULT_HOTKEYS.emergencyDoubleEscWindowMs;
    this.now = opts.now ?? (() => Date.now());
    this.onReleaseModifiers = opts.onReleaseModifiers;
    this.onAbortBatch = opts.onAbortBatch;
  }

  /** Registers an AbortController for an in-flight action batch; automatically aborted on kill switch. */
  registerBatchAbortController(controller: AbortController): () => void {
    this.activeAbortControllers.add(controller);
    return () => {
      this.activeAbortControllers.delete(controller);
    };
  }

  onEmergencyStop(handler: (event: TakeoverEvent) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  getLastTriggerLatencyMs(): number {
    return this.lastTriggerLatencyMs;
  }

  /**
   * Processes a raw OS key-down event.
   * Fires synchronously (<15ms, typically <1ms) on the 2nd Escape within 1000ms or emergency hotkey.
   */
  handleKeyDown(key: string, timestampMs?: number): KillSwitchTriggerResult {
    const startPerf = performance.now();
    const ts = timestampMs ?? this.now();

    if (isEmergencyHotkey(key)) {
      this.lastEscTimestampMs = null;
      return this.fireTrigger('emergency-hotkey', key, ts, startPerf);
    }

    if (!isEscapeKey(key)) {
      return {
        triggered: false,
        latencyMs: performance.now() - startPerf,
        releasedModifiers: [],
      };
    }

    if (
      this.lastEscTimestampMs !== null &&
      ts >= this.lastEscTimestampMs &&
      ts - this.lastEscTimestampMs <= this.doubleEscWindowMs
    ) {
      this.lastEscTimestampMs = null;
      return this.fireTrigger('double-esc', 'Escape', ts, startPerf);
    }

    this.lastEscTimestampMs = ts;
    return {
      triggered: false,
      latencyMs: performance.now() - startPerf,
      releasedModifiers: [],
    };
  }

  /** Explicitly triggers emergency stop (e.g. from UI Stop button or globalShortcut callback). */
  triggerNow(
    reason: 'double-esc' | 'emergency-hotkey' = 'emergency-hotkey',
    key = 'Escape',
    timestampMs?: number,
  ): KillSwitchTriggerResult {
    const startPerf = performance.now();
    const ts = timestampMs ?? this.now();
    this.lastEscTimestampMs = null;
    return this.fireTrigger(reason, key, ts, startPerf);
  }

  reset(): void {
    this.lastEscTimestampMs = null;
  }

  private fireTrigger(
    reason: 'double-esc' | 'emergency-hotkey',
    key: string,
    timestampMs: number,
    startPerf: number,
  ): KillSwitchTriggerResult {
    const event: TakeoverEvent = {
      reason,
      key,
      timestampMs,
    };

    // 1. Synchronously abort all active action batches
    for (const controller of this.activeAbortControllers) {
      if (!controller.signal.aborted) {
        controller.abort(new Error(`Emergency kill switch triggered (${reason})`));
      }
    }
    this.activeAbortControllers.clear();
    this.onAbortBatch?.(event);

    // 2. Dispatch immediate key-up release for all held modifiers
    if (this.onReleaseModifiers) {
      void Promise.resolve(this.onReleaseModifiers(STANDARD_HELD_MODIFIERS)).catch(() => {
        // Release is best-effort during emergency stop; never throw unhandled rejection.
      });
    }

    // 3. Notify all takeover/emergency subscribers
    for (const listener of this.listeners) {
      listener(event);
    }

    const latencyMs = Math.round((performance.now() - startPerf) * 1000) / 1000;
    this.lastTriggerLatencyMs = latencyMs;

    return {
      triggered: true,
      event,
      latencyMs,
      releasedModifiers: STANDARD_HELD_MODIFIERS,
    };
  }
}
