import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  ControlModeSchema,
  RouterPresetIdSchema,
  type ComputerAction,
  type ControlMode,
  type DaemonToClientMessage,
  type GuideAnnotation,
  type RouterPresetId,
  type SafetyConfirmRequest,
} from '@libredive/shared';
import {
  DaemonApiError,
  DaemonClient,
  type DaemonConnectionOptions,
} from './client.js';
import {
  classifyProviderTier,
  createStyler,
  formatDuration,
  formatProviderBadge,
  formatRiskBadge,
  formatSafetyConfirmBox,
  formatUsd,
  redactSecrets,
  renderTable,
  type AnsiStyler,
} from './format.js';
import {
  runAdvisorCommand,
  runDoctorCommand,
  runInitCommand,
  type PowerCommandContext,
} from './power-commands.js';
import {
  runArenaCommand,
  runProvidersTestCommand,
} from './wave15-commands.js';
import { runProvidersDiscoverCommand } from './discover-command.js';
import {
  runConfigExportCommand,
  runConfigImportCommand,
  runRoutinesInstallCommand,
  runRoutinesTemplatesCommand,
} from './wave20-commands.js';

export const CLI_VERSION = '0.1.0';

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  isTTY: boolean;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Optional interactive prompt reader (defaults to readline on process.stdin when isTTY). */
  promptLine?: (question: string) => Promise<string>;
}

export interface GlobalCliOptions {
  url?: string;
  host?: string;
  port?: number;
  token?: string;
  tokenFile?: string;
  json: boolean;
  noColor: boolean;
  help: boolean;
  version: boolean;
}

export interface ParsedArgv {
  global: GlobalCliOptions;
  positionals: string[];
  flags: Map<string, string[]>;
  booleans: Set<string>;
}

const VALUE_FLAGS = new Set([
  '--url',
  '--host',
  '--port',
  '--token',
  '--token-file',
  '--mode',
  '--args',
  '--name',
  '--id',
  '--trigger',
  '--app',
  '--param',
  '--timeout',
  '--preset',
  '--config-file',
  '--task',
  '--tasks',
  '-m',
  '-o',
  '--out',
]);

const BOOLEAN_FLAGS = new Set([
  '--json',
  '--no-color',
  '--help',
  '-h',
  '--version',
  '-v',
  '--auto-deny',
  '--auto-approve',
  '--save',
  '--include-cloud',
  '--local-only',
  '--non-interactive',
  '--auto',
  '--all-local',
  '--write',
  '--no-write',
]);

const PRESET_ALIASES: Record<string, RouterPresetId> = {
  'free-local-lfm3': 'free-local-lfm3-omni',
  'free-local-lfm3-omni': 'free-local-lfm3-omni',
  lfm3: 'free-local-lfm3-omni',
  local: 'free-local-lfm3-omni',
  'free-local-modular': 'free-local-modular',
  modular: 'free-local-modular',
  'free-cloud-turbo': 'free-cloud-turbo',
  turbo: 'free-cloud-turbo',
  'openrouter-free': 'openrouter-free',
  openrouter: 'openrouter-free',
  'byok-frontier-hybrid': 'byok-frontier-hybrid',
  byok: 'byok-frontier-hybrid',
  hybrid: 'byok-frontier-hybrid',
  custom: 'custom',
};

export function createDefaultCliIo(): CliIo {
  return {
    stdout: (chunk) => {
      process.stdout.write(chunk);
    },
    stderr: (chunk) => {
      process.stderr.write(chunk);
    },
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    env: process.env,
    cwd: process.cwd(),
  };
}

export function parseArgv(argv: readonly string[]): ParsedArgv {
  const global: GlobalCliOptions = {
    json: false,
    noColor: false,
    help: false,
    version: false,
  };
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const booleans = new Set<string>();

  const pushFlag = (name: string, value: string) => {
    const arr = flags.get(name) ?? [];
    arr.push(value);
    flags.set(name, arr);
  };

  let afterDoubleDash = false;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i] ?? '';
    if (afterDoubleDash) {
      positionals.push(raw);
      continue;
    }
    if (raw === '--') {
      afterDoubleDash = true;
      continue;
    }

    const eqIdx = raw.startsWith('-') ? raw.indexOf('=') : -1;
    const flagName = eqIdx !== -1 ? raw.slice(0, eqIdx) : raw;
    const inlineVal = eqIdx !== -1 ? raw.slice(eqIdx + 1) : undefined;

    if (flagName === '--help' || flagName === '-h') {
      global.help = true;
      booleans.add('--help');
      continue;
    }
    if (flagName === '--version' || flagName === '-v') {
      global.version = true;
      booleans.add('--version');
      continue;
    }
    if (flagName === '--json') {
      global.json = true;
      booleans.add('--json');
      continue;
    }
    if (flagName === '--no-color') {
      global.noColor = true;
      booleans.add('--no-color');
      continue;
    }

    if (BOOLEAN_FLAGS.has(flagName)) {
      booleans.add(flagName);
      continue;
    }

    if (VALUE_FLAGS.has(flagName)) {
      let val = inlineVal;
      if (val === undefined) {
        const next = argv[i + 1];
        if (next !== undefined) {
          val = next;
          i++;
        }
      }
      if (val !== undefined) {
        switch (flagName) {
          case '--url':
            global.url = val;
            break;
          case '--host':
            global.host = val;
            break;
          case '--port': {
            const parsedPort = Number(val);
            if (Number.isFinite(parsedPort) && parsedPort > 0) {
              global.port = parsedPort;
            }
            break;
          }
          case '--token':
            global.token = val;
            break;
          case '--token-file':
            global.tokenFile = val;
            break;
          case '-m':
            pushFlag('--mode', val);
            break;
          case '-o':
            pushFlag('--out', val);
            break;
          default:
            pushFlag(flagName, val);
            break;
        }
      }
      continue;
    }

    positionals.push(raw);
  }

  return { global, positionals, flags, booleans };
}

function getLastFlag(parsed: ParsedArgv, name: string): string | undefined {
  const vals = parsed.flags.get(name);
  return vals && vals.length > 0 ? vals[vals.length - 1] : undefined;
}

function writeOut(io: CliIo, text: string, tokens: readonly (string | undefined)[]): void {
  io.stdout(redactSecrets(text, tokens));
}

function writeErr(io: CliIo, text: string, tokens: readonly (string | undefined)[]): void {
  io.stderr(redactSecrets(text, tokens));
}

function resolveColorEnabled(global: GlobalCliOptions, io: CliIo): boolean {
  if (global.noColor || global.json) return false;
  if (io.env.NO_COLOR !== undefined && io.env.NO_COLOR !== '') return false;
  return io.isTTY;
}

export function formatHelpText(styler: AnsiStyler): string {
  return [
    `${styler.bold(styler.cyan('libredive'))} ${styler.dim(`v${CLI_VERSION}`)} — Power-user CLI for the LibreDive daemon`,
    '',
    styler.bold('Usage:'),
    '  libredive <command> [subcommand] [options]',
    '',
    styler.bold('Commands:'),
    '  status                                         Daemon health, mode, providers, displays, browser, profiles & tools',
    '  ask "<prompt>" [--mode auto|act|guide|dry-run] Stream live response, actions, callouts & interactive SafetyGate',
    '                 [--auto-deny] [--json]',
    '  guide "<prompt>" [--json]                      Shorthand for `ask --mode guide` (true read-only lock)',
    '  providers list [--json]                        List all 29 providers with [Local]/[Free]/[BYOK] badges',
    '  providers discover [--include-cloud] [--json]  Zero-leak scan: 9 local runtimes, 20 cloud env keys, preset & routingChain',
    '  providers preset <id> [--json]                 Switch router preset live (e.g. free-local-lfm3-omni, free-cloud-turbo)',
    '  providers test <id> | --all-local [--json]     Probe provider (or all 10 local runtimes incl. :9931 & :9932) via daemon or HTTP',
    '  routines list [--json]                         List built-in & custom workflow routines',
    '  routines run <id> [--mode ...] [--param k=v]   Execute a workflow routine through SafetyGate',
    '  routines compile "<english>" [--save] [--json] Compile plain English into a routine with SafetyGate preview',
    '  routines templates [--json]                    List the 6 curated Starter Routine Templates (daemon or offline)',
    '  routines install <templateId> [--json]         Install a curated starter routine idempotently',
    '  config export [--out <file>] [--json]          Export strictly secret-free config bundle (0600, zero API keys/tokens)',
    '  config import <file> [--json]                  Validate & import secret-free config (refuses any embedded secrets!)',
    '  mcp list [--json]                              List connected MCP & sandboxed local tool servers + tools',
    '  mcp call <tool> [--args \'{...}\'] [--mode ...]  Invoke a tool through SafetyGate',
    '  session export [out.json]                      Download redacted .libredive-session.json bundle',
    '  memory reset [--json]                          Reset Skydive session memory & clear session allowlist',
    '  doctor [--json]                                Check Node, daemon, 0600 token, local models, Chrome MV3 & display driver',
    '  advisor [--json]                               Show fastest healthy providers per role & Skydive Pro 100/200/500 savings',
    '  init [--auto] [--preset <id>] [--non-interactive] Write starter ~/.libredive/config.json (--auto runs zero-leak discovery)',
    '  arena [--task <id>] [--write] [--json]         Run the 10-task LibreDive-Arena evaluation benchmark harness',
    '',
    styler.bold('Global Options:'),
    '  --url <http://host:port>   Daemon base URL (env: LIBREDIVE_URL)',
    '  --host <host>              Daemon host (default: 127.0.0.1, env: LIBREDIVE_HOST)',
    '  --port <port>              Daemon port (default: 43120, env: LIBREDIVE_PORT)',
    '  --token <token>            Bearer auth token (env: LIBREDIVE_AUTH_TOKEN)',
    '  --token-file <path>        Auth token file (default: ~/.libredive/daemon-token)',
    '  --json                     Output structured JSON',
    '  --no-color                 Disable ANSI colors',
    '  -h, --help                 Show this help',
    '  -v, --version              Show CLI version',
    '',
  ].join('\n');
}

function buildClient(parsed: ParsedArgv, io: CliIo): DaemonClient {
  const connOpts: DaemonConnectionOptions = {
    url: parsed.global.url,
    host: parsed.global.host,
    port: parsed.global.port,
    token: parsed.global.token,
    tokenFile: parsed.global.tokenFile,
    env: io.env,
  };
  return new DaemonClient(connOpts);
}

function parseModeOption(raw: string | undefined): ControlMode | undefined {
  if (!raw) return undefined;
  const parsed = ControlModeSchema.safeParse(raw.toLowerCase());
  if (!parsed.success) {
    throw new Error(`Invalid --mode "${raw}". Expected one of: auto, act, guide, dry-run`);
  }
  return parsed.data;
}

function summarizeAction(action: ComputerAction): string {
  switch (action.kind) {
    case 'click':
      return `click(${action.targetDescription ?? (action.elementId !== undefined ? `#${action.elementId}` : `${action.x ?? '?'},${action.y ?? '?'}`)})`;
    case 'type':
      return `type(${JSON.stringify(action.text.length > 40 ? `${action.text.slice(0, 37)}...` : action.text)})`;
    case 'key':
      return `key(${action.combo})`;
    case 'open_url':
      return `open_url(${action.url})`;
    case 'focus_app':
      return `focus_app(${action.appName})`;
    case 'drag':
      return `drag(${action.startX},${action.startY} -> ${action.endX},${action.endY})`;
    case 'scroll':
      return `scroll(${action.direction} ${action.amount})`;
    case 'guide_callout':
      return `guide_callout(${action.text.slice(0, 48)})`;
    case 'guide_highlight':
      return `guide_highlight(${action.label ?? `${action.x},${action.y}`})`;
    case 'guide_chart_bands':
      return `guide_chart_bands(${action.bands.length} bands)`;
    case 'guide_checklist':
      return `guide_checklist(${action.title})`;
    default:
      return action.intent ? `${action.kind}(${action.intent})` : action.kind;
  }
}

function buildNeverListPattern(req: SafetyConfirmRequest): {
  kind: 'ui' | 'shell';
  pattern: string;
  label: string;
} {
  if (req.action.kind === 'type') {
    const raw = req.action.text.trim();
    const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return {
      kind: 'shell',
      pattern: escaped || req.matchedRule,
      label: raw || req.matchedRule,
    };
  }
  const label =
    req.targetElementLabel ??
    ('targetDescription' in req.action ? req.action.targetDescription : undefined) ??
    req.title;
  const escaped = label.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    kind: 'ui',
    pattern: `\\b${escaped}\\b`,
    label: label.trim(),
  };
}

async function promptInteractiveLine(io: CliIo, question: string): Promise<string> {
  if (io.promptLine) {
    return io.promptLine(question);
  }
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

// ============================================================================
// Command 1: status
// ============================================================================

async function cmdStatus(
  client: DaemonClient,
  parsed: ParsedArgv,
  io: CliIo,
  styler: AnsiStyler,
): Promise<number> {
  const tokens = [client.connection.token];
  const [health, state, providers, browser, displays, profiles, tools] = await Promise.all([
    client.getHealth(),
    client.getState(),
    client.getProviders(),
    client.getBrowser(),
    client.getDisplays(),
    client.getProfiles(),
    client.getTools(),
  ]);

  if (parsed.global.json) {
    writeOut(
      io,
      `${JSON.stringify({ health, state, providers, browser, displays, profiles, tools }, null, 2)}\n`,
      tokens,
    );
    return 0;
  }

  const onlineProviders = providers.health.filter((h) => h.ok).length;
  const connectedServers = tools.servers.filter((s) => s.connected).length;
  const statusBadge = health.ok ? styler.green('ONLINE') : styler.red('OFFLINE');

  const lines: string[] = [
    `${styler.bold(styler.cyan('LibreDive Daemon Status'))}  ${statusBadge}  ${styler.dim(`v${health.version ?? CLI_VERSION}`)}`,
    styler.dim('─'.repeat(66)),
    `${styler.bold('Endpoint:')}    ${client.connection.httpUrl}  ${styler.dim(`(auth: ${client.connection.tokenSource}, ws clients: ${health.clients ?? 0})`)}`,
    `${styler.bold('Platform:')}    ${health.platform ?? displays.platform}  ${styler.dim(`uptime: ${formatDuration(health.uptimeMs ?? 0)}`)}`,
    `${styler.bold('Mode / HUD:')}  ${styler.cyan(state.controlMode)}  ${styler.dim(`hud=${state.hudState} phase=${health.phase ?? 'idle'}`)}`,
    `${styler.bold('Preset:')}      ${styler.bold(providers.activePresetId)}`,
    `${styler.bold('Models:')}      Planner=${providers.roleAssignments.plannerProviderId}/${providers.roleAssignments.plannerModel}`,
    `             Voice=${providers.roleAssignments.voiceProviderId}/${providers.roleAssignments.voiceModel}`,
    `             Grounder=${providers.roleAssignments.grounderProviderId}/${providers.roleAssignments.grounderModel}`,
    `${styler.bold('Session:')}     Cost=${formatUsd(state.metrics.estimatedCostUsd)}  Tokens=${state.metrics.inputTokens}in/${state.metrics.outputTokens}out  FPS=${state.metrics.currentFps}`,
    '',
    `${styler.bold('Providers:')}   ${providers.providers.length} registered (${onlineProviders} healthy discovered, ${providers.presets.length} presets)`,
    `${styler.bold('Displays:')}    ${displays.displays.length} connected`,
  ];

  for (const d of displays.displays) {
    const primaryTag = d.primary ? styler.green(' [primary]') : '';
    lines.push(
      `  • ${d.name}${primaryTag}  ${d.bounds.width}×${d.bounds.height} @ ${d.dpiScale}x (${d.bounds.x},${d.bounds.y})`,
    );
  }

  const browserLine =
    browser.connectedClients > 0
      ? `${styler.green(`${browser.connectedClients} connected`)}${
          browser.latestSnapshot
            ? ` — ${browser.latestSnapshot.title} (${browser.latestSnapshot.url})${
                browser.latestSnapshot.pageBlackedOut ? styler.red(' [BLACKOUT]') : ''
              }`
            : ''
        }`
      : styler.dim('0 connected');
  lines.push(`${styler.bold('Browser:')}     ${browserLine}`);

  const activeProf = profiles.activeProfile
    ? `${styler.cyan(profiles.activeProfile.name)} (${profiles.activeProfile.defaultMode ?? 'default'})`
    : styler.dim('none matched');
  lines.push(
    `${styler.bold('Profiles:')}    ${profiles.profiles.length} total  (active: ${activeProf})`,
  );

  lines.push(
    `${styler.bold('MCP/Tools:')}   ${connectedServers}/${tools.servers.length} servers connected, ${tools.tools.length} tools available`,
  );
  lines.push('');

  writeOut(io, `${lines.join('\n')}\n`, tokens);
  return 0;
}

// ============================================================================
// Command 2 & 3: ask & guide
// ============================================================================

async function cmdAsk(
  client: DaemonClient,
  parsed: ParsedArgv,
  io: CliIo,
  styler: AnsiStyler,
  forcedMode?: ControlMode,
): Promise<number> {
  const tokens = [client.connection.token];
  const promptParts = parsed.positionals.slice(1);
  const prompt = promptParts.join(' ').trim();
  if (!prompt) {
    writeErr(
      io,
      `Usage: libredive ${forcedMode === 'guide' ? 'guide' : 'ask'} "<prompt>"${
        forcedMode ? '' : ' [--mode auto|act|guide|dry-run] [--auto-deny]'
      }\n`,
      tokens,
    );
    return 1;
  }

  const mode = forcedMode ?? parseModeOption(getLastFlag(parsed, '--mode'));
  const autoDeny = parsed.booleans.has('--auto-deny');
  const autoApprove = parsed.booleans.has('--auto-approve');
  const rawTimeout = getLastFlag(parsed, '--timeout');
  const timeoutMs = rawTimeout && Number.isFinite(Number(rawTimeout)) ? Number(rawTimeout) : 30_000;

  const ws = await client.connectWs();
  const isJson = parsed.global.json;

  let taskTitle = '';
  let streamedReply = '';
  let replyLineOpen = false;
  const actions: Array<{ action: ComputerAction; ok: boolean; latencyMs: number; error?: string }> = [];
  const callouts: Array<{ id: string; stepNumber?: number; text: string }> = [];
  const annotations: GuideAnnotation[] = [];
  const safetyRequests: SafetyConfirmRequest[] = [];
  const safetyDecisions: Array<{
    requestId: string;
    decision: 'approve' | 'deny' | 'never-list';
    auto: boolean;
  }> = [];
  const errors: Array<{ code: string; message: string }> = [];

  const activeCalloutText = new Map<string, { stepNumber?: number; text: string }>();
  const streamedCalloutIds = new Set<string>();
  let calloutLineOpen = false;
  let sawActivePhase = false;
  let pendingSafetyPrompt = Promise.resolve();

  const closeOpenLines = () => {
    if (replyLineOpen) {
      writeOut(io, '\n', tokens);
      replyLineOpen = false;
    }
    if (calloutLineOpen) {
      writeOut(io, '\n', tokens);
      calloutLineOpen = false;
    }
  };

  try {
    await new Promise<void>((resolveRun, rejectRun) => {
      let finished = false;
      const finish = (err?: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(overallTimer);
        offMsg();
        offClose();
        offErr();
        if (err) rejectRun(err);
        else resolveRun();
      };

      const overallTimer = setTimeout(() => {
        finish(new Error(`Timed out waiting for daemon turn completion after ${timeoutMs}ms`));
      }, timeoutMs);
      if (typeof overallTimer.unref === 'function') {
        overallTimer.unref();
      }

      const handleSafetyRequest = async (req: SafetyConfirmRequest) => {
        safetyRequests.push(req);
        closeOpenLines();

        if (!isJson) {
          writeOut(io, `${formatSafetyConfirmBox(req, styler)}\n`, tokens);
        }

        const canPromptInteractively = !autoDeny && !autoApprove && (io.isTTY || Boolean(io.promptLine));
        let chosen: 'approve' | 'deny' | 'never-list' = 'deny';
        let wasAuto = true;

        if (autoDeny) {
          chosen = 'deny';
          if (!isJson) {
            writeOut(io, `${styler.yellow('→ Auto-denied (--auto-deny)')}\n`, tokens);
          }
        } else if (autoApprove) {
          chosen = 'approve';
          if (!isJson) {
            writeOut(io, `${styler.green('→ Auto-approved (--auto-approve)')}\n`, tokens);
          }
        } else if (!canPromptInteractively) {
          chosen = 'deny';
          if (!isJson) {
            writeOut(io, `${styler.yellow('→ Auto-denied (non-interactive stdin)')}\n`, tokens);
          }
        } else {
          wasAuto = false;
          const answer = (
            await promptInteractiveLine(
              io,
              styler.bold('Decision [A]pprove / [D]eny / [N]ever-list (default: Deny): '),
            )
          )
            .trim()
            .toLowerCase();

          if (answer === 'a' || answer === 'approve' || answer === 'y' || answer === 'yes') {
            chosen = 'approve';
          } else if (answer === 'n' || answer === 'never' || answer === 'never-list') {
            chosen = 'never-list';
          } else {
            chosen = 'deny';
          }
        }

        safetyDecisions.push({ requestId: req.id, decision: chosen, auto: wasAuto });

        if (chosen === 'never-list') {
          ws.send({
            type: 'safety_decision',
            decision: {
              requestId: req.id,
              decision: 'deny',
              source: 'keyboard',
            },
          });
          try {
            const state = await client.getState();
            const entry = buildNeverListPattern(req);
            if (entry.kind === 'shell') {
              const current = state.settings.neverListShellPatterns;
              if (!current.includes(entry.pattern)) {
                await client.updateSettings({
                  neverListShellPatterns: [...current, entry.pattern],
                });
              }
            } else {
              const current = state.settings.neverListUiPatterns;
              if (!current.includes(entry.pattern)) {
                await client.updateSettings({
                  neverListUiPatterns: [...current, entry.pattern],
                });
              }
            }
            if (!isJson) {
              writeOut(
                io,
                `${styler.red(`→ Denied & added "${entry.label}" to Never-List.`)}\n`,
                tokens,
              );
            }
          } catch (err) {
            if (!isJson) {
              writeErr(
                io,
                `Warning: denied action, but failed to persist Never-List rule: ${
                  err instanceof Error ? err.message : String(err)
                }\n`,
                tokens,
              );
            }
          }
        } else {
          ws.send({
            type: 'safety_decision',
            decision: {
              requestId: req.id,
              decision: chosen,
              source: 'keyboard',
            },
          });
          if (!isJson && !wasAuto) {
            writeOut(
              io,
              chosen === 'approve'
                ? `${styler.green('→ Approved.')}\n`
                : `${styler.yellow('→ Denied.')}\n`,
              tokens,
            );
          }
        }
      };

      const offMsg = ws.onMessage((msg: DaemonToClientMessage) => {
        switch (msg.type) {
          case 'task_title_updated': {
            taskTitle = msg.title;
            break;
          }

          case 'transcript_delta': {
            if (msg.role !== 'assistant') break;
            if (!msg.isFinal) {
              if (calloutLineOpen) {
                if (!isJson) writeOut(io, '\n', tokens);
                calloutLineOpen = false;
              }
              streamedReply += msg.delta;
              if (!isJson) {
                writeOut(io, msg.delta, tokens);
                replyLineOpen = true;
              }
            } else {
              if (streamedReply.length === 0 && msg.delta) {
                streamedReply = msg.delta;
                if (!isJson) {
                  writeOut(io, `${msg.delta}\n`, tokens);
                  replyLineOpen = false;
                }
              } else if (replyLineOpen) {
                if (!isJson) writeOut(io, '\n', tokens);
                replyLineOpen = false;
              }
            }
            break;
          }

          case 'callout_stream_start': {
            closeOpenLines();
            streamedCalloutIds.add(msg.id);
            activeCalloutText.set(msg.id, { stepNumber: msg.stepNumber, text: '' });
            if (!isJson) {
              const label = msg.stepNumber ? `[Guide #${msg.stepNumber}]` : '[Guide]';
              writeOut(io, `${styler.cyan(styler.bold(label))} `, tokens);
              calloutLineOpen = true;
            }
            break;
          }

          case 'callout_stream_delta': {
            const entry = activeCalloutText.get(msg.id);
            if (entry) {
              entry.text += msg.delta;
            }
            if (!isJson) {
              writeOut(io, msg.delta, tokens);
              calloutLineOpen = true;
            }
            break;
          }

          case 'callout_stream_end': {
            const entry = activeCalloutText.get(msg.id);
            if (entry) {
              callouts.push({ id: msg.id, stepNumber: entry.stepNumber, text: entry.text });
              activeCalloutText.delete(msg.id);
            }
            if (!isJson && calloutLineOpen) {
              writeOut(io, '\n', tokens);
              calloutLineOpen = false;
            }
            break;
          }

          case 'annotation_upsert': {
            annotations.push(msg.annotation);
            if (isJson) break;
            if (msg.annotation.kind === 'callout' && streamedCalloutIds.has(msg.annotation.id)) {
              break;
            }
            closeOpenLines();
            switch (msg.annotation.kind) {
              case 'callout':
                writeOut(
                  io,
                  `${styler.cyan('[Guide]')} ${msg.annotation.text}\n`,
                  tokens,
                );
                break;
              case 'highlight':
                writeOut(
                  io,
                  `${styler.cyan(`[Guide Highlight${msg.annotation.stepNumber ? ` #${msg.annotation.stepNumber}` : ''}]`)} ${msg.annotation.label ?? 'Highlighted region'} ${styler.dim(`(${msg.annotation.bounds.x},${msg.annotation.bounds.y})`)}\n`,
                  tokens,
                );
                break;
              case 'chart_band':
                writeOut(
                  io,
                  `${styler.cyan('[Guide Band]')} ${msg.annotation.label}${msg.annotation.sublabel ? ` — ${msg.annotation.sublabel}` : ''}\n`,
                  tokens,
                );
                break;
              case 'checklist':
                writeOut(
                  io,
                  `${styler.cyan('[Guide Checklist]')} ${msg.annotation.title} (${msg.annotation.items.length} steps)\n`,
                  tokens,
                );
                break;
              default:
                break;
            }
            break;
          }

          case 'action_executed': {
            closeOpenLines();
            actions.push({
              action: msg.action,
              ok: msg.ok,
              latencyMs: msg.latencyMs,
              error: msg.error,
            });
            if (!isJson) {
              const icon = msg.ok ? styler.green('✓') : styler.red('✗');
              const detail = summarizeAction(msg.action);
              const errSuffix = msg.error ? ` ${styler.red(`— ${msg.error}`)}` : '';
              writeOut(
                io,
                `  ${icon} ${detail} ${styler.dim(`(${Math.round(msg.latencyMs)}ms)`)}${errSuffix}\n`,
                tokens,
              );
            }
            break;
          }

          case 'safety_confirm_request': {
            sawActivePhase = true;
            pendingSafetyPrompt = pendingSafetyPrompt.then(() => handleSafetyRequest(msg.request));
            break;
          }

          case 'hud_state_changed': {
            if (
              msg.hudState === 'expanded-submitting' ||
              msg.hudState === 'expanded-acting' ||
              msg.hudState === 'compact-acting' ||
              msg.hudState === 'confirming'
            ) {
              sawActivePhase = true;
            } else if (
              sawActivePhase &&
              (msg.hudState === 'expanded-idle' ||
                msg.hudState === 'compact-listening' ||
                msg.hudState === 'paused-takeover')
            ) {
              void pendingSafetyPrompt.then(() => finish());
            }
            break;
          }

          case 'error': {
            closeOpenLines();
            errors.push({ code: msg.code, message: msg.message });
            if (!isJson) {
              writeErr(io, `${styler.red(`Error [${msg.code}]:`)} ${msg.message}\n`, tokens);
            }
            if (!sawActivePhase) {
              finish();
            }
            break;
          }

          default:
            break;
        }
      });

      const offClose = ws.onClose((code, reason) => {
        if (!finished) {
          finish(new Error(`Daemon WebSocket closed unexpectedly (code ${code}${reason ? `: ${reason}` : ''})`));
        }
      });

      const offErr = ws.onError((err) => {
        if (!finished) {
          finish(err);
        }
      });

      ws.send({
        type: 'submit_prompt',
        prompt,
        ...(mode ? { mode } : {}),
        source: 'text',
      });
    });
  } finally {
    await ws.close();
  }

  closeOpenLines();

  const ok = errors.length === 0;
  if (isJson) {
    writeOut(
      io,
      `${JSON.stringify(
        {
          ok,
          prompt,
          mode: mode ?? 'auto',
          taskTitle,
          reply: streamedReply,
          actions,
          callouts,
          annotations,
          safetyRequests,
          safetyDecisions,
          errors,
        },
        null,
        2,
      )}\n`,
      tokens,
    );
  }

  return ok ? 0 : 1;
}

// ============================================================================
// Command 4: providers (list | discover | preset)
// ============================================================================

async function cmdProviders(
  client: DaemonClient,
  parsed: ParsedArgv,
  io: CliIo,
  styler: AnsiStyler,
): Promise<number> {
  const tokens = [client.connection.token];
  const sub = parsed.positionals[1];

  if (!sub || sub === 'list') {
    const data = await client.getProviders();
    if (parsed.global.json) {
      const enriched = data.providers.map((p) => {
        const tier = classifyProviderTier(p.kind);
        const health = data.health.find((h) => h.providerId === p.id);
        return {
          ...p,
          tier: tier.tier,
          isLocal: tier.isLocal,
          isFree: tier.isFree,
          health: health ?? null,
        };
      });
      writeOut(
        io,
        `${JSON.stringify(
          {
            activePresetId: data.activePresetId,
            roleAssignments: data.roleAssignments,
            totalProviders: enriched.length,
            providers: enriched,
            presets: data.presets,
          },
          null,
          2,
        )}\n`,
        tokens,
      );
      return 0;
    }

    const healthMap = new Map(data.health.map((h) => [h.providerId, h]));
    const rows = data.providers.map((p) => {
      const h = healthMap.get(p.id);
      const status = h
        ? h.ok
          ? styler.green(`online (${h.modelsCount} models, ${Math.round(h.latencyMs)}ms)`)
          : styler.dim('offline')
        : p.enabled
          ? styler.dim('ready')
          : styler.dim('disabled');
      const endpointOrEnv = p.baseUrl ?? (p.apiKeyEnvVar ? `$${p.apiKeyEnvVar}` : 'in-browser');
      return [
        styler.bold(p.id),
        p.label,
        formatProviderBadge(p.kind, styler),
        status,
        styler.dim(endpointOrEnv),
      ];
    });

    const localCount = data.providers.filter((p) => classifyProviderTier(p.kind).tier === 'LOCAL').length;
    const freeCount = data.providers.filter((p) => classifyProviderTier(p.kind).tier === 'FREE').length;
    const byokCount = data.providers.filter((p) => classifyProviderTier(p.kind).tier === 'BYOK').length;

    const header = [
      `${styler.bold(styler.cyan('LibreDive Providers'))} ${styler.dim(`(${data.providers.length} total: ${localCount} Local, ${freeCount} Free, ${byokCount} BYOK)`)}`,
      `${styler.bold('Active Preset:')} ${styler.green(data.activePresetId)}  ${styler.dim(`Planner=${data.roleAssignments.plannerProviderId}/${data.roleAssignments.plannerModel}`)}`,
      '',
      renderTable(['ID', 'Provider', 'Tier', 'Status', 'Endpoint / Key'], rows, styler),
      '',
    ].join('\n');

    writeOut(io, `${header}\n`, tokens);
    return 0;
  }

  if (sub === 'discover') {
    const includeCloud = parsed.booleans.has('--include-cloud') && !parsed.booleans.has('--local-only');
    const rawTimeout = getLastFlag(parsed, '--timeout');
    const timeoutMs =
      rawTimeout && Number.isFinite(Number(rawTimeout)) && Number(rawTimeout) > 0
        ? Number(rawTimeout)
        : undefined;
    return await runProvidersDiscoverCommand(
      {
        client,
        json: parsed.global.json,
        isTTY: io.isTTY,
        env: io.env,
        cwd: io.cwd,
        styler,
        writeOut: (text) => writeOut(io, text, tokens),
        writeErr: (text) => writeErr(io, text, tokens),
        promptLine: (q) => promptInteractiveLine(io, q),
      },
      { includeCloud, timeoutMs },
    );
  }

  if (sub === 'preset') {
    const rawId = parsed.positionals[2]?.trim();
    if (!rawId) {
      const data = await client.getProviders();
      if (parsed.global.json) {
        writeOut(
          io,
          `${JSON.stringify({ activePresetId: data.activePresetId, presets: data.presets }, null, 2)}\n`,
          tokens,
        );
        return 0;
      }
      const rows = data.presets.map((p) => [
        p.id === data.activePresetId ? styler.green(`* ${p.id}`) : `  ${p.id}`,
        p.name,
        p.requiresApiKey ? (p.freeCloudTier ? styler.cyan('[Free]') : styler.yellow('[BYOK]')) : styler.green('[Local]'),
      ]);
      writeOut(
        io,
        `${styler.bold(styler.cyan('Available Router Presets'))}\n\n${renderTable(['Preset ID', 'Name', 'Tier'], rows, styler)}\n\nUsage: libredive providers preset <id>\n`,
        tokens,
      );
      return 0;
    }

    const normalized = PRESET_ALIASES[rawId.toLowerCase()] ?? rawId;
    const valid = RouterPresetIdSchema.safeParse(normalized);
    if (!valid.success) {
      writeErr(
        io,
        `Invalid preset "${rawId}". Valid presets: free-local-lfm3-omni, free-local-modular, free-cloud-turbo, openrouter-free, byok-frontier-hybrid, custom\n`,
        tokens,
      );
      return 1;
    }

    const presetId = valid.data;
    const ws = await client.connectWs();
    let updatedSettings: Record<string, unknown> | null = null;

    try {
      await new Promise<void>((resolveSwitch, rejectSwitch) => {
        let done = false;
        const finish = (err?: Error) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          offMsg();
          offErr();
          if (err) rejectSwitch(err);
          else resolveSwitch();
        };

        const timer = setTimeout(() => {
          finish(new Error('Timed out waiting for preset switch confirmation'));
        }, 5_000);
        if (typeof timer.unref === 'function') timer.unref();

        const offMsg = ws.onMessage((msg) => {
          if (msg.type === 'settings_updated' && msg.settings.activePresetId === presetId) {
            updatedSettings = msg.settings as unknown as Record<string, unknown>;
            finish();
          } else if (msg.type === 'error') {
            finish(new Error(`${msg.code}: ${msg.message}`));
          }
        });

        const offErr = ws.onError((err) => finish(err));

        ws.send({ type: 'select_preset', presetId });
      });
    } finally {
      await ws.close();
    }

    const latest = await client.getProviders();
    if (parsed.global.json) {
      writeOut(
        io,
        `${JSON.stringify(
          {
            ok: true,
            activePresetId: latest.activePresetId,
            roleAssignments: latest.roleAssignments,
            settings: updatedSettings,
          },
          null,
          2,
        )}\n`,
        tokens,
      );
      return 0;
    }

    writeOut(
      io,
      [
        `${styler.green('✓')} Switched active preset to ${styler.bold(latest.activePresetId)}`,
        `  Voice/Omni: ${latest.roleAssignments.voiceProviderId}/${latest.roleAssignments.voiceModel}`,
        `  Planner:    ${latest.roleAssignments.plannerProviderId}/${latest.roleAssignments.plannerModel}`,
        `  Grounder:   ${latest.roleAssignments.grounderProviderId}/${latest.roleAssignments.grounderModel}`,
        '',
      ].join('\n'),
      tokens,
    );
    return 0;
  }

  if (sub === 'test') {
    const rawTimeout = getLastFlag(parsed, '--timeout');
    const timeoutMs =
      rawTimeout && Number.isFinite(Number(rawTimeout)) && Number(rawTimeout) > 0
        ? Number(rawTimeout)
        : undefined;
    return await runProvidersTestCommand(
      {
        client,
        json: parsed.global.json,
        isTTY: io.isTTY,
        env: io.env,
        cwd: io.cwd,
        styler,
        writeOut: (text) => writeOut(io, text, tokens),
        writeErr: (text) => writeErr(io, text, tokens),
        promptLine: (q) => promptInteractiveLine(io, q),
      },
      {
        providerId: parsed.positionals[2]?.trim(),
        allLocal: parsed.booleans.has('--all-local'),
        timeoutMs,
      },
    );
  }

  writeErr(
    io,
    `Unknown providers subcommand "${sub}". Expected: list | discover | preset <id> | test <id|--all-local>\n`,
    tokens,
  );
  return 1;
}

// ============================================================================
// Command 5: routines (list | run | compile)
// ============================================================================

async function cmdRoutines(
  client: DaemonClient,
  parsed: ParsedArgv,
  io: CliIo,
  styler: AnsiStyler,
): Promise<number> {
  const tokens = [client.connection.token];
  const sub = parsed.positionals[1];

  if (!sub || sub === 'list') {
    const data = await client.getRoutines();
    if (parsed.global.json) {
      writeOut(io, `${JSON.stringify(data, null, 2)}\n`, tokens);
      return 0;
    }

    const rows = data.routines.map((r) => [
      styler.bold(r.id),
      r.name,
      styler.cyan(r.mode),
      `${r.actions.length}`,
      styler.dim(`"${r.voiceTrigger}"`),
      r.builtIn ? styler.dim('[built-in]') : styler.green('[custom]'),
    ]);

    writeOut(
      io,
      `${styler.bold(styler.cyan('Workflow Routines'))} ${styler.dim(`(${data.routines.length} total)`)}\n\n${renderTable(['ID', 'Name', 'Mode', 'Steps', 'Voice Trigger', 'Origin'], rows, styler)}\n\n`,
      tokens,
    );
    return 0;
  }

  if (sub === 'run') {
    const routineId = parsed.positionals[2]?.trim();
    if (!routineId) {
      writeErr(io, 'Usage: libredive routines run <id> [--mode auto|act|guide|dry-run] [--param key=val]\n', tokens);
      return 1;
    }

    const mode = parseModeOption(getLastFlag(parsed, '--mode'));
    const rawParams = parsed.flags.get('--param') ?? [];
    const params: Record<string, string> = {};
    for (const pair of rawParams) {
      const idx = pair.indexOf('=');
      if (idx <= 0) {
        writeErr(io, `Invalid --param "${pair}". Expected key=value\n`, tokens);
        return 1;
      }
      params[pair.slice(0, idx)] = pair.slice(idx + 1);
    }

    const result = await client.runRoutine(routineId, {
      ...(Object.keys(params).length > 0 ? { params } : {}),
      ...(mode ? { mode } : {}),
    });

    if (parsed.global.json) {
      writeOut(io, `${JSON.stringify(result, null, 2)}\n`, tokens);
      return result.ok ? 0 : 1;
    }

    const icon = result.ok ? styler.green('✓') : styler.red('✗');
    const lines = [
      `${icon} Routine ${styler.bold(result.routineName)} (${result.routineId}) [${result.mode}]`,
      `  Executed: ${result.actionsExecuted}  Blocked: ${result.actionsBlocked}  Aborted: ${result.aborted}`,
      `  Summary:  ${result.summary}`,
    ];
    if (result.error) {
      lines.push(`  Error:    ${styler.red(result.error)}`);
    }
    writeOut(io, `${lines.join('\n')}\n`, tokens);
    return result.ok ? 0 : 1;
  }

  if (sub === 'compile') {
    const english = parsed.positionals.slice(2).join(' ').trim();
    if (!english) {
      writeErr(io, 'Usage: libredive routines compile "<english>" [--save] [--name "..."] [--mode ...]\n', tokens);
      return 1;
    }

    const mode = parseModeOption(getLastFlag(parsed, '--mode'));
    const save = parsed.booleans.has('--save');
    const result = await client.compileRoutine({
      description: english,
      save,
      id: getLastFlag(parsed, '--id'),
      name: getLastFlag(parsed, '--name'),
      voiceTrigger: getLastFlag(parsed, '--trigger'),
      appName: getLastFlag(parsed, '--app'),
      mode,
    });

    if (parsed.global.json) {
      writeOut(io, `${JSON.stringify(result, null, 2)}\n`, tokens);
      return 0;
    }

    const sp = result.safetyPreview;
    const overallBadge =
      sp.overallVerdict === 'safe'
        ? styler.green('[SAFE]')
        : sp.overallVerdict === 'requires-confirmation'
          ? styler.yellow('[REQUIRES CONFIRMATION]')
          : styler.red('[BLOCKED]');

    const lines = [
      `${styler.bold(styler.cyan('Compiled Routine'))}  ${save ? styler.green('(saved)') : styler.dim('(preview — pass --save to persist)')}`,
      `  ID:        ${styler.bold(result.routine.id)}`,
      `  Name:      ${result.routine.name}`,
      `  Trigger:   "${result.routine.voiceTrigger}"  Mode: ${result.routine.mode}`,
      `  Variables: ${result.extractedVariables.length > 0 ? result.extractedVariables.map((v) => `{{${v}}}`).join(', ') : styler.dim('none')}`,
      `  Safety:    ${overallBadge}  (safe=${sp.safeCount}, confirm=${sp.confirmCount}, blocked=${sp.blockedCount})`,
      '',
      styler.bold('Steps & SafetyGate Preview:'),
    ];

    for (const check of sp.stepChecks) {
      const verdictTag =
        check.verdict === 'allow'
          ? styler.green('[ALLOW]')
          : check.verdict === 'confirm'
            ? styler.yellow('[CONFIRM]')
            : check.verdict === 'dry-run-preview'
              ? styler.cyan('[DRY-RUN]')
              : styler.red('[BLOCK]');
      lines.push(
        `  ${check.stepIndex + 1}. ${verdictTag} ${formatRiskBadge(check.riskLevel, styler)} ${summarizeAction(check.action)} ${styler.dim(`(${check.matchedRule})`)}`,
      );
    }

    if (result.warnings.length > 0) {
      lines.push('');
      for (const w of result.warnings) {
        lines.push(`  ${styler.yellow('!')} ${w}`);
      }
    }

    writeOut(io, `${lines.join('\n')}\n`, tokens);
    return 0;
  }

  if (sub === 'templates') {
    return await runRoutinesTemplatesCommand(
      {
        client,
        json: parsed.global.json,
        isTTY: io.isTTY,
        env: io.env,
        cwd: io.cwd,
        styler,
        writeOut: (text) => writeOut(io, text, tokens),
        writeErr: (text) => writeErr(io, text, tokens),
        promptLine: (q) => promptInteractiveLine(io, q),
      },
      { configFile: getLastFlag(parsed, '--config-file') },
    );
  }

  if (sub === 'install') {
    return await runRoutinesInstallCommand(
      {
        client,
        json: parsed.global.json,
        isTTY: io.isTTY,
        env: io.env,
        cwd: io.cwd,
        styler,
        writeOut: (text) => writeOut(io, text, tokens),
        writeErr: (text) => writeErr(io, text, tokens),
        promptLine: (q) => promptInteractiveLine(io, q),
      },
      {
        templateId: parsed.positionals[2]?.trim(),
        configFile: getLastFlag(parsed, '--config-file'),
      },
    );
  }

  writeErr(
    io,
    `Unknown routines subcommand "${sub}". Expected: list | run <id> | compile "<english>" | templates | install <templateId>\n`,
    tokens,
  );
  return 1;
}

// ============================================================================
// Command 6: mcp (list | call)
// ============================================================================

async function cmdMcp(
  client: DaemonClient,
  parsed: ParsedArgv,
  io: CliIo,
  styler: AnsiStyler,
): Promise<number> {
  const tokens = [client.connection.token];
  const sub = parsed.positionals[1];

  if (!sub || sub === 'list') {
    const data = await client.getTools();
    if (parsed.global.json) {
      writeOut(io, `${JSON.stringify(data, null, 2)}\n`, tokens);
      return 0;
    }

    const serverRows = data.servers.map((s) => [
      styler.bold(s.id),
      s.name,
      styler.cyan(s.transport),
      s.connected ? styler.green('connected') : styler.red('disconnected'),
      `${s.toolCount}`,
      styler.dim(s.error ?? s.commandOrUrl ?? ''),
    ]);

    const toolRows = data.tools.map((t) => [
      styler.bold(t.name),
      t.serverId,
      t.readOnly ? styler.green('read-only') : styler.yellow('mutating'),
      t.riskLevel ? formatRiskBadge(t.riskLevel, styler) : styler.dim('[low]'),
      t.description.length > 56 ? `${t.description.slice(0, 53)}...` : t.description,
    ]);

    const out = [
      `${styler.bold(styler.cyan('MCP & Sandboxed Local Tool Servers'))} ${styler.dim(`(${data.servers.length})`)}`,
      '',
      renderTable(['ID', 'Name', 'Transport', 'State', 'Tools', 'Target'], serverRows, styler),
      '',
      `${styler.bold(styler.cyan('Registered Tools'))} ${styler.dim(`(${data.tools.length})`)}`,
      '',
      renderTable(['Tool', 'Server', 'Access', 'Risk', 'Description'], toolRows, styler),
      '',
    ].join('\n');

    writeOut(io, `${out}\n`, tokens);
    return 0;
  }

  if (sub === 'call') {
    const toolName = parsed.positionals[2]?.trim();
    if (!toolName) {
      writeErr(io, 'Usage: libredive mcp call <tool> [--args \'{"key":"val"}\'] [--mode auto|act|guide|dry-run]\n', tokens);
      return 1;
    }

    const rawArgs = getLastFlag(parsed, '--args');
    let toolArgs: Record<string, unknown> = {};
    if (rawArgs !== undefined) {
      try {
        const parsedArgs: unknown = JSON.parse(rawArgs);
        if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
          writeErr(io, 'Invalid --args: must be a JSON object (e.g. \'{"path":"."}\')\n', tokens);
          return 1;
        }
        toolArgs = parsedArgs as Record<string, unknown>;
      } catch (err) {
        writeErr(
          io,
          `Invalid JSON in --args: ${err instanceof Error ? err.message : String(err)}\n`,
          tokens,
        );
        return 1;
      }
    }

    const mode = parseModeOption(getLastFlag(parsed, '--mode'));
    const { result } = await client.callTool({ name: toolName, args: toolArgs, mode });

    if (parsed.global.json) {
      writeOut(io, `${JSON.stringify(result, null, 2)}\n`, tokens);
      return result.ok ? 0 : 1;
    }

    if (result.blockedBySafety) {
      writeErr(
        io,
        `${styler.red(styler.bold('✗ SafetyGate Blocked:'))} ${result.toolName} (${result.matchedRule ?? 'safety-gate'})\n  ${result.error ?? 'Blocked by safety policy'}\n`,
        tokens,
      );
      return 1;
    }

    if (!result.ok) {
      writeErr(
        io,
        `${styler.red('✗ Tool Failed:')} ${result.toolName} — ${result.error ?? 'Unknown error'}\n`,
        tokens,
      );
      return 1;
    }

    const formattedOutput =
      typeof result.output === 'string'
        ? result.output
        : JSON.stringify(result.output, null, 2);

    writeOut(
      io,
      `${styler.green('✓')} ${styler.bold(result.toolName)} ${styler.dim(`(${Math.round(result.latencyMs)}ms)`)}\n${formattedOutput}\n`,
      tokens,
    );
    return 0;
  }

  writeErr(io, `Unknown mcp subcommand "${sub}". Expected: list | call <tool>\n`, tokens);
  return 1;
}

// ============================================================================
// Command 7: session export
// ============================================================================

async function cmdSession(
  client: DaemonClient,
  parsed: ParsedArgv,
  io: CliIo,
  styler: AnsiStyler,
): Promise<number> {
  const tokens = [client.connection.token];
  const sub = parsed.positionals[1];

  if (sub !== 'export') {
    writeErr(io, 'Usage: libredive session export [out.json]\n', tokens);
    return 1;
  }

  const bundle = await client.exportSession();
  const payload = `${JSON.stringify(bundle, null, 2)}\n`;
  const outArg = parsed.positionals[2]?.trim() || getLastFlag(parsed, '--out');

  if (outArg) {
    const outPath = resolve(io.cwd, outArg);
    writeFileSync(outPath, payload, 'utf8');
    const stepCount = Array.isArray(bundle.timeline) ? bundle.timeline.length : 0;

    if (parsed.global.json) {
      writeOut(
        io,
        `${JSON.stringify(
          {
            ok: true,
            outPath,
            sessionId: bundle.sessionId,
            steps: stepCount,
            redacted: true,
          },
          null,
          2,
        )}\n`,
        tokens,
      );
      return 0;
    }

    writeOut(
      io,
      `${styler.green('✓')} Exported redacted session ${styler.bold(bundle.sessionId)} (${stepCount} steps) → ${outPath}\n`,
      tokens,
    );
    return 0;
  }

  writeOut(io, payload, tokens);
  return 0;
}

// ============================================================================
// Command 8: memory reset
// ============================================================================

async function cmdMemory(
  client: DaemonClient,
  parsed: ParsedArgv,
  io: CliIo,
  styler: AnsiStyler,
): Promise<number> {
  const tokens = [client.connection.token];
  const sub = parsed.positionals[1];

  if (sub !== 'reset') {
    writeErr(io, 'Usage: libredive memory reset\n', tokens);
    return 1;
  }

  const result = await client.resetMemory();
  if (parsed.global.json) {
    writeOut(io, `${JSON.stringify(result, null, 2)}\n`, tokens);
    return 0;
  }

  writeOut(
    io,
    `${styler.green('✓')} Skydive memory reset (cleared ${result.clearedMemories} memories, ${result.clearedTurns} turns; total resets: ${result.resetCount})\n`,
    tokens,
  );
  return 0;
}

// ============================================================================
// Main CLI Dispatcher
// ============================================================================

export async function runCli(
  argv: readonly string[],
  io: CliIo = createDefaultCliIo(),
): Promise<number> {
  const parsed = parseArgv(argv);
  const styler = createStyler(resolveColorEnabled(parsed.global, io));
  const rawTokens = [parsed.global.token, io.env.LIBREDIVE_AUTH_TOKEN, io.env.LIBREDIVE_DAEMON_TOKEN];

  if (parsed.global.version && parsed.positionals.length === 0) {
    writeOut(io, `libredive ${CLI_VERSION}\n`, rawTokens);
    return 0;
  }

  const cmd = parsed.positionals[0];
  if (!cmd || (parsed.global.help && parsed.positionals.length === 0)) {
    writeOut(io, formatHelpText(styler), rawTokens);
    return 0;
  }

  if (parsed.global.help) {
    writeOut(io, formatHelpText(styler), rawTokens);
    return 0;
  }

  const client = buildClient(parsed, io);
  const allTokens = [...rawTokens, client.connection.token];

  const makePowerCtx = (): PowerCommandContext => ({
    client,
    json: parsed.global.json,
    isTTY: io.isTTY,
    env: io.env,
    cwd: io.cwd,
    styler,
    writeOut: (text) => writeOut(io, text, allTokens),
    writeErr: (text) => writeErr(io, text, allTokens),
    promptLine: (q) => promptInteractiveLine(io, q),
  });

  try {
    switch (cmd) {
      case 'status':
        return await cmdStatus(client, parsed, io, styler);
      case 'ask':
        return await cmdAsk(client, parsed, io, styler);
      case 'guide':
        return await cmdAsk(client, parsed, io, styler, 'guide');
      case 'providers':
        return await cmdProviders(client, parsed, io, styler);
      case 'routines':
        return await cmdRoutines(client, parsed, io, styler);
      case 'mcp':
        return await cmdMcp(client, parsed, io, styler);
      case 'session':
        return await cmdSession(client, parsed, io, styler);
      case 'memory':
        return await cmdMemory(client, parsed, io, styler);
      case 'doctor':
        return await runDoctorCommand(makePowerCtx());
      case 'advisor':
        return await runAdvisorCommand(makePowerCtx());
      case 'init': {
        const rawTimeout = getLastFlag(parsed, '--timeout');
        const timeoutMs =
          rawTimeout && Number.isFinite(Number(rawTimeout)) && Number(rawTimeout) > 0
            ? Number(rawTimeout)
            : undefined;
        return await runInitCommand(makePowerCtx(), {
          preset: getLastFlag(parsed, '--preset'),
          mode: parseModeOption(getLastFlag(parsed, '--mode')),
          configFile: getLastFlag(parsed, '--config-file'),
          nonInteractive: parsed.booleans.has('--non-interactive'),
          auto: parsed.booleans.has('--auto'),
          timeoutMs,
        });
      }
      case 'arena': {
        const taskFlags = [
          ...(parsed.flags.get('--task') ?? []),
          ...(parsed.flags.get('--tasks') ?? []),
          ...parsed.positionals.slice(1),
        ];
        const writeArtifacts =
          parsed.booleans.has('--write') && !parsed.booleans.has('--no-write');
        return await runArenaCommand(makePowerCtx(), {
          tasks: taskFlags,
          writeArtifacts,
        });
      }
      case 'config': {
        const sub = parsed.positionals[1];
        if (sub === 'export') {
          return await runConfigExportCommand(makePowerCtx(), {
            outFile: getLastFlag(parsed, '--out') ?? parsed.positionals[2]?.trim(),
            configFile: getLastFlag(parsed, '--config-file'),
          });
        }
        if (sub === 'import') {
          return await runConfigImportCommand(makePowerCtx(), {
            filePath: parsed.positionals[2]?.trim(),
            configFile: getLastFlag(parsed, '--config-file'),
          });
        }
        writeErr(
          io,
          `Unknown config subcommand "${sub ?? ''}". Expected: export [--out <file>] | import <file>\n`,
          allTokens,
        );
        return 1;
      }
      default:
        writeErr(
          io,
          `${styler.red('Unknown command:')} "${cmd}"\nRun \`libredive --help\` to see available commands.\n`,
          allTokens,
        );
        return 1;
    }
  } catch (err) {
    const message =
      err instanceof DaemonApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);

    if (parsed.global.json) {
      writeOut(
        io,
        `${JSON.stringify(
          {
            ok: false,
            error: redactSecrets(message, allTokens),
            ...(err instanceof DaemonApiError ? { statusCode: err.statusCode } : {}),
          },
          null,
          2,
        )}\n`,
        allTokens,
      );
    } else {
      writeErr(io, `${styler.red('Error:')} ${message}\n`, allTokens);
    }
    return 1;
  }
}
