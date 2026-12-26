import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CodexCliRunner, CodexCliStatus } from '@libredive/providers';
import type { ChatMessage, ProviderConfig, StreamChunk, StreamTurnParams } from '@libredive/shared';
import { parseJsonActionFallback, translateToolCallToComputerActions } from '@libredive/providers';
import { scrubSensitiveText } from './session-recorder.js';

export interface NodeCodexCliRunnerOptions {
  /** Override `codex` binary path (useful for tests). Default: `'codex'`. */
  binaryPath?: string;
  /** Default timeout in ms for `codex login status` probe. Default: `4000`. */
  statusTimeoutMs?: number;
  /** Default timeout in ms for `codex exec` turn. Default: `90000`. */
  execTimeoutMs?: number;
}

/**
 * Extracts text prompt + up to 2 recent screenshot base64 images from `ChatMessage[]`
 * for official non-interactive `codex exec --json --skip-git-repo-check --sandbox read-only`.
 */
export function buildCodexExecPrompt(messages: readonly ChatMessage[]): {
  prompt: string;
  images: Array<{ mimeType: string; base64: string }>;
} {
  const sections: string[] = [];
  const images: Array<{ mimeType: string; base64: string }> = [];

  for (const msg of messages) {
    const label =
      msg.role === 'system' ? 'SYSTEM' : msg.role === 'assistant' ? 'ASSISTANT' : 'USER';
    const textParts: string[] = [];
    for (const part of msg.content) {
      if (part.type === 'text' && part.text.trim()) {
        textParts.push(part.text.trim());
      } else if (part.type === 'image' && part.base64) {
        images.push({ mimeType: part.mimeType, base64: part.base64 });
      }
    }
    if (textParts.length > 0) {
      sections.push(`[${label}]\n${textParts.join('\n')}`);
    }
  }

  const actionInstruction = [
    '[RESPONSE FORMAT]',
    'Reply naturally and concisely to the user.',
    'If the user is just greeting or chatting (e.g. "hello", "hi", "thanks"), reply with plain friendly text ONLY (do NOT emit actions).',
    'If a desktop action or guide highlight is requested, you may append a JSON block with {"actions":[...]} using canonical LibreDive actions.',
  ].join('\n');

  sections.push(actionInstruction);

  return {
    prompt: sections.join('\n\n'),
    // Keep only the most recent 2 screenshots to match LibreDive's folded context cap
    images: images.slice(-2),
  };
}

/**
 * Parses one JSONL line emitted by `codex exec --json` into assistant text chunks.
 */
export function extractTextFromCodexJsonLine(line: string): {
  text?: string;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
} {
  const trimmed = line.trim();
  if (!trimmed) return {};
  try {
    const ev = JSON.parse(trimmed) as {
      type?: string;
      message?: string;
      error?: { message?: string } | string;
      item?: {
        type?: string;
        text?: string;
        role?: string;
        content?: Array<{ type?: string; text?: string }>;
      };
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    if (ev.type === 'error' || ev.type === 'turn.failed') {
      const errMsg =
        typeof ev.error === 'string'
          ? ev.error
          : ev.error?.message ?? ev.message ?? 'Codex CLI execution failed';
      return { error: scrubSensitiveText(errMsg).text };
    }

    if (ev.type === 'turn.completed' && ev.usage) {
      return {
        inputTokens: ev.usage.input_tokens ?? 0,
        outputTokens: ev.usage.output_tokens ?? 0,
      };
    }

    const item = ev.item;
    if (
      item &&
      (ev.type === 'item.completed' || ev.type === 'item.updated' || !ev.type) &&
      (item.type === 'agent_message' || item.type === 'message' || item.role === 'assistant')
    ) {
      if (typeof item.text === 'string' && item.text.length > 0) {
        return { text: item.text };
      }
      if (Array.isArray(item.content)) {
        const joined = item.content
          .filter((c) => typeof c.text === 'string')
          .map((c) => c.text)
          .join('');
        if (joined) return { text: joined };
      }
    }

    if (typeof ev.message === 'string' && ev.type === 'agent_message') {
      return { text: ev.message };
    }

    return {};
  } catch {
    return {};
  }
}

/**
 * Node-only runner backed by the official OpenAI Codex CLI (`codex login status` & `codex exec`).
 * Never reads or leaks `~/.codex/auth.json` secrets into logs, state, or API responses.
 */
export class NodeCodexCliRunner implements CodexCliRunner {
  private readonly binaryPath: string;
  private readonly statusTimeoutMs: number;
  private readonly execTimeoutMs: number;

  constructor(opts: NodeCodexCliRunnerOptions = {}) {
    this.binaryPath = opts.binaryPath ?? 'codex';
    this.statusTimeoutMs = opts.statusTimeoutMs ?? 4_000;
    this.execTimeoutMs = opts.execTimeoutMs ?? 90_000;
  }

  async checkStatus(signal?: AbortSignal): Promise<CodexCliStatus> {
    return new Promise<CodexCliStatus>((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;

      const finish = (status: CodexCliStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(status);
      };

      const child = spawn(this.binaryPath, ['login', 'status'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const onAbort = () => {
        child.kill('SIGTERM');
        finish({ installed: true, authenticated: false, error: 'Aborted' });
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        finish({
          installed: true,
          authenticated: false,
          error: 'Timed out checking `codex login status`.',
        });
      }, this.statusTimeoutMs);

      child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          finish({
            installed: false,
            authenticated: false,
            error: 'Codex CLI (`codex`) not found on PATH. Install via `npm i -g @openai/codex`.',
          });
        } else {
          finish({
            installed: false,
            authenticated: false,
            error: scrubSensitiveText(err.message).text,
          });
        }
      });

      child.on('close', (code) => {
        const combined = scrubSensitiveText(`${stdout}\n${stderr}`.trim()).text;
        if (code === 0) {
          const authMode = /chatgpt/i.test(combined)
            ? 'chatgpt'
            : /api[-_\s]?key/i.test(combined)
              ? 'api-key'
              : 'unknown';
          finish({
            installed: true,
            authenticated: true,
            authMode,
            binaryPath: this.binaryPath,
            summary: combined.split('\n')[0] || 'Logged in via Codex CLI',
          });
        } else {
          finish({
            installed: true,
            authenticated: false,
            binaryPath: this.binaryPath,
            error: combined || 'Codex CLI is not signed in. Run `codex login` first.',
          });
        }
      });
    });
  }

  async *streamTurn(
    params: StreamTurnParams,
    _config: ProviderConfig,
  ): AsyncIterable<StreamChunk> {
    const { prompt, images } = buildCodexExecPrompt(params.messages);
    const args: string[] = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
    ];

    if (params.model && params.model !== 'default' && params.model !== 'codex-default') {
      args.push('-m', params.model);
    }

    let tempDir: string | null = null;
    try {
      if (images.length > 0) {
        tempDir = mkdtempSync(join(tmpdir(), 'libredive-codex-'));
        try {
          chmodSync(tempDir, 0o700);
        } catch {
          // Best-effort on non-POSIX filesystems
        }
        images.forEach((img, idx) => {
          const ext = img.mimeType.includes('jpeg') ? 'jpg' : 'png';
          const imgPath = join(tempDir!, `screen-${idx}.${ext}`);
          writeFileSync(imgPath, Buffer.from(img.base64, 'base64'), { mode: 0o600 });
          args.push('--image', imgPath);
        });
      }

      // Read prompt via stdin (`-`) so prompts never leak into process argv (`ps aux`)
      args.push('-');

      const child = spawn(this.binaryPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const onAbort = () => {
        child.kill('SIGTERM');
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
      }, this.execTimeoutMs);

      const stderrChunks: string[] = [];
      child.stderr?.on('data', (d) => stderrChunks.push(String(d)));

      // Write prompt to stdin and close
      const toolBridgeNote =
        params.tools && params.tools.length > 0
          ? '\n\n[LIBREDIVE GUI BRIDGE — OVERRIDES FUNCTION-CALLING]\nYou DO have full desktop GUI control in this session via JSON output! Do NOT try to call a `computer_act` function tool and NEVER say the GUI bridge is unavailable. Instead, output a fenced JSON block directly in your reply and LibreDive will immediately execute every action on the desktop:\n```json\n{"actions":[{"kind":"key","combo":"2"},{"kind":"drag","from":{"x":500,"y":350},"to":{"x":720,"y":500}}],"speak":"Done.","continuePreviousTask":false}\n```\nSupported kinds: click ({x,y}), drag ({from:{x,y},to:{x,y}}), type ({text,pressEnter}), key ({combo}), scroll ({direction:"up"|"down",amount}), wait ({seconds}), guide_highlight ({label,shape:"box"|"circle"|"underline"|"spotlight",bounds:{x,y,width,height}}), guide_callout ({text,x,y,bgColor,textColor}).\nFor multi-step goals where you need to see the updated screen after acting (e.g. after opening a menu/app), set `"continuePreviousTask": true` and LibreDive will automatically capture a fresh screenshot and call you for the next step! For stacked summary cards (like prioritizing items), emit multiple `guide_callout` actions. For pure questions/chat, just reply normally in 1-2 short sentences.\n'
          : '';
      child.stdin?.write(prompt + toolBridgeNote, 'utf8');
      child.stdin?.end();

      let lineBuf = '';
      let emittedText = '';
      let sawStructured = false;
      let sawError: string | undefined;

      const linesQueue: string[] = [];
      let streamClosed = false;
      let wakeResolve: (() => void) | null = null;

      const wake = () => {
        if (wakeResolve) {
          const fn = wakeResolve;
          wakeResolve = null;
          fn();
        }
      };

      child.stdout?.on('data', (chunk) => {
        lineBuf += String(chunk);
        let nlIdx = lineBuf.indexOf('\n');
        while (nlIdx !== -1) {
          linesQueue.push(lineBuf.slice(0, nlIdx));
          lineBuf = lineBuf.slice(nlIdx + 1);
          nlIdx = lineBuf.indexOf('\n');
        }
        wake();
      });

      let spawnError: Error | null = null;
      let exitCode: number | null = null;
      child.on('error', (err) => {
        spawnError = err;
        streamClosed = true;
        wake();
      });
      child.on('close', (code) => {
        exitCode = code;
        if (lineBuf.trim()) {
          linesQueue.push(lineBuf);
          lineBuf = '';
        }
        streamClosed = true;
        wake();
      });

      try {
        while (!streamClosed || linesQueue.length > 0) {
          if (params.signal?.aborted) break;
          if (linesQueue.length === 0) {
            await new Promise<void>((resolve) => {
              wakeResolve = resolve;
            });
            continue;
          }
          const line = linesQueue.shift()!;
          const parsed = extractTextFromCodexJsonLine(line);
          if (parsed.error) {
            sawError = parsed.error;
          }
          if (parsed.text) {
            sawStructured = true;
            emittedText += parsed.text;
            yield { type: 'text_delta', text: parsed.text };
          }
          if (parsed.inputTokens !== undefined || parsed.outputTokens !== undefined) {
            yield {
              type: 'usage',
              usage: {
                inputTokens: parsed.inputTokens ?? 0,
                outputTokens: parsed.outputTokens ?? 0,
              },
            };
          }
        }
      } finally {
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onAbort);
      }

      if (spawnError) {
        const errObj = spawnError as NodeJS.ErrnoException;
        yield {
          type: 'error',
          error: {
            code: errObj.code === 'ENOENT' ? 'CODEX_NOT_FOUND' : 'CODEX_SPAWN_ERROR',
            message:
              errObj.code === 'ENOENT'
                ? 'Codex CLI (`codex`) not found on PATH. Install via `npm i -g @openai/codex` and run `codex login`.'
                : scrubSensitiveText(errObj.message).text,
            retryable: false,
          },
        };
        return;
      }

      if (sawError || (exitCode !== null && exitCode !== 0 && !emittedText)) {
        const stderrText = scrubSensitiveText(stderrChunks.join('').trim()).text;
        yield {
          type: 'error',
          error: {
            code: 'CODEX_EXEC_FAILED',
            message: sawError || stderrText || `codex exec exited with code ${exitCode}`,
            retryable: false,
          },
        };
        return;
      }

      if (!sawStructured && !emittedText) {
        const fallbackStderr = scrubSensitiveText(stderrChunks.join('').trim()).text;
        if (fallbackStderr) {
          yield {
            type: 'error',
            error: {
              code: 'CODEX_EMPTY_RESPONSE',
              message: fallbackStderr,
              retryable: false,
            },
          };
          return;
        }
      }

      // Extract optional JSON computer actions embedded in Codex's reply
      if (emittedText) {
        const parsedActions = parseJsonActionFallback(emittedText, params.screenContext);
        for (const action of parsedActions) {
          yield { type: 'computer_action', action };
        }
        // Also support tool_call style JSON if present
        if (parsedActions.length === 0) {
          const jsonMatch = /\{[\s\S]*"name"\s*:\s*"([^"]+)"[\s\S]*"arguments"\s*:\s*(\{[\s\S]*?\})[\s\S]*\}/.exec(
            emittedText,
          );
          if (jsonMatch?.[1] && jsonMatch[2]) {
            try {
              const toolArgs = JSON.parse(jsonMatch[2]) as Record<string, unknown>;
              for (const action of translateToolCallToComputerActions(
                jsonMatch[1],
                toolArgs,
                params.screenContext,
              )) {
                yield { type: 'computer_action', action };
              }
            } catch {
              // Plain conversational text reply — ignore
            }
          }
        }
      }

      yield { type: 'done' };
    } finally {
      if (tempDir) {
        try {
          rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup
        }
      }
    }
  }
}
