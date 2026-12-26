import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ComputerAction, SkydiveSettings } from '@libredive/shared';
import type { ActionCheckpoint, MemoryItem, TurnHistoryEntry } from './types.js';

interface PersistedMemoryPayload {
  version: 1;
  memories: MemoryItem[];
  updatedAtMs: number;
}

/**
 * Local-first Session Memory, Custom Instructions, Per-App Profile Resolver
 * & Action Checkpoint Stack (for Undo + "Reset Skydive's memory").
 */
export class SessionMemoryStore {
  private readonly filePath?: string;
  private memories: MemoryItem[] = [];
  private history: TurnHistoryEntry[] = [];
  private checkpoints: ActionCheckpoint[] = [];
  private resetCount = 0;

  constructor(opts?: { filePath?: string }) {
    this.filePath = opts?.filePath;
    if (this.filePath) {
      this.loadFromDisk();
    }
  }

  public addMemory(content: string, appName?: string): MemoryItem {
    const trimmed = content.trim();
    const item: MemoryItem = {
      id: `mem-${randomUUID().slice(0, 8)}`,
      content: trimmed,
      appName,
      createdAtMs: Date.now(),
    };
    this.memories.push(item);
    if (this.memories.length > 200) {
      this.memories.shift();
    }
    this.saveToDisk();
    return item;
  }

  public listMemories(appName?: string): MemoryItem[] {
    if (!appName) return [...this.memories];
    const target = appName.toLowerCase();
    return this.memories.filter(
      (m) => !m.appName || m.appName.toLowerCase() === target,
    );
  }

  public recordTurn(entry: Omit<TurnHistoryEntry, 'turnIndex'>): TurnHistoryEntry {
    const turn: TurnHistoryEntry = {
      ...entry,
      turnIndex: this.history.length + 1,
    };
    this.history.push(turn);
    if (this.history.length > 64) {
      this.history.shift();
    }
    return turn;
  }

  public getTurnHistory(): TurnHistoryEntry[] {
    return [...this.history];
  }

  public pushCheckpoint(action: ComputerAction, appName?: string): ActionCheckpoint {
    const undoSupported =
      action.kind === 'type' ||
      action.kind === 'click' ||
      action.kind === 'drag' ||
      action.kind === 'key';
    const checkpoint: ActionCheckpoint = {
      id: `chk-${randomUUID().slice(0, 8)}`,
      timestampMs: Date.now(),
      action,
      appName,
      undoSupported,
    };
    this.checkpoints.push(checkpoint);
    if (this.checkpoints.length > 50) {
      this.checkpoints.shift();
    }
    return checkpoint;
  }

  public popLastCheckpoint(): ActionCheckpoint | null {
    return this.checkpoints.pop() ?? null;
  }

  public getCheckpoints(): ActionCheckpoint[] {
    return [...this.checkpoints];
  }

  /**
   * Composes the effective system instructions for the active app by combining
   * global custom instructions, per-app profile instructions, and relevant memories.
   */
  public buildEffectiveInstructions(settings: SkydiveSettings, appName?: string): string {
    const sections: string[] = [];

    if (settings.customInstructions.trim()) {
      sections.push(`Custom Instructions:\n${settings.customInstructions.trim()}`);
    }

    if (appName) {
      const exactKey = Object.keys(settings.perAppInstructions).find(
        (k) => k.toLowerCase() === appName.toLowerCase(),
      );
      const appRule = exactKey ? settings.perAppInstructions[exactKey] : undefined;
      if (appRule && appRule.trim()) {
        sections.push(`App-Specific Instructions (${appName}):\n${appRule.trim()}`);
      }
    }

    if (settings.memoryEnabled) {
      const relevant = this.listMemories(appName).slice(-12);
      if (relevant.length > 0) {
        const bullets = relevant.map((m) => `- ${m.content}`).join('\n');
        sections.push(`Remembered Preferences & Context:\n${bullets}`);
      }
    }

    return sections.join('\n\n');
  }

  /**
   * Implements Skydive's "Reset Skydive's memory" button:
   * completely clears stored memories, conversation history, and action checkpoints.
   */
  public resetMemory(): { clearedMemories: number; clearedTurns: number; resetCount: number } {
    const clearedMemories = this.memories.length;
    const clearedTurns = this.history.length;
    this.memories = [];
    this.history = [];
    this.checkpoints = [];
    this.resetCount++;
    this.saveToDisk();
    return { clearedMemories, clearedTurns, resetCount: this.resetCount };
  }

  public getStats() {
    return {
      memoryCount: this.memories.length,
      turnHistoryCount: this.history.length,
      checkpointCount: this.checkpoints.length,
      resetCount: this.resetCount,
    };
  }

  private loadFromDisk(): void {
    if (!this.filePath) return;
    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedMemoryPayload>;
      if (Array.isArray(parsed.memories)) {
        this.memories = parsed.memories.filter(
          (m): m is MemoryItem =>
            Boolean(m && typeof m.id === 'string' && typeof m.content === 'string'),
        );
      }
    } catch {
      // Fresh memory file; ignore ENOENT or parse errors
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const payload: PersistedMemoryPayload = {
        version: 1,
        memories: this.memories,
        updatedAtMs: Date.now(),
      };
      writeFileSync(this.filePath, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // Ignore disk write failure in restricted sandboxes
    }
  }
}
