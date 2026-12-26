import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  MCP_PROTOCOL_VERSION,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpResourceContent,
  type McpResourceDescriptor,
  type McpToolCallResult,
  type McpToolDescriptor,
} from './types.js';

// ============================================================================
// 1. Safe Recursive-Descent Math Expression Evaluator (Zero eval/Function)
// ============================================================================

type Token =
  | { type: 'number'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '%' | '^' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' };

function tokenizeMath(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let start = i;
      let dotSeen = false;
      while (i < expr.length && /[0-9.]/.test(expr[i]!)) {
        if (expr[i] === '.') {
          if (dotSeen) throw new Error(`Invalid number literal at position ${i}`);
          dotSeen = true;
        }
        i++;
      }
      // Scientific notation (e.g. 1.5e-3)
      if (i < expr.length && (expr[i] === 'e' || expr[i] === 'E')) {
        i++;
        if (i < expr.length && (expr[i] === '+' || expr[i] === '-')) i++;
        const expStart = i;
        while (i < expr.length && /[0-9]/.test(expr[i]!)) i++;
        if (i === expStart) throw new Error(`Invalid exponent at position ${i}`);
      }
      const num = Number(expr.slice(start, i));
      if (!Number.isFinite(num)) throw new Error(`Invalid number "${expr.slice(start, i)}"`);
      tokens.push({ type: 'number', value: num });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let start = i;
      while (i < expr.length && /[a-zA-Z0-9_]/.test(expr[i]!)) i++;
      tokens.push({ type: 'ident', value: expr.slice(start, i).toLowerCase() });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at position ${i}`);
  }

  return tokens;
}

const MATH_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
  tau: Math.PI * 2,
};

const MATH_FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sqrt: (x) => {
    if (x < 0) throw new Error('sqrt of negative number');
    return Math.sqrt(x);
  },
  abs: (x) => Math.abs(x),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  log: (x) => {
    if (x <= 0) throw new Error('log of non-positive number');
    return Math.log10(x);
  },
  ln: (x) => {
    if (x <= 0) throw new Error('ln of non-positive number');
    return Math.log(x);
  },
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  round: (x) => Math.round(x),
  min: (...xs) => {
    if (xs.length === 0) throw new Error('min requires at least 1 argument');
    return Math.min(...xs);
  },
  max: (...xs) => {
    if (xs.length === 0) throw new Error('max requires at least 1 argument');
    return Math.max(...xs);
  },
  pow: (a, b) => Math.pow(a, b),
};

export function evaluateMathExpression(expression: string): number {
  const trimmed = expression.trim();
  if (!trimmed) throw new Error('Expression is empty');
  if (trimmed.length > 512) throw new Error('Expression exceeds maximum length of 512 characters');

  const tokens = tokenizeMath(trimmed);
  let pos = 0;
  let depth = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token => tokens[pos++]!;

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (true) {
      const tok = peek();
      if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        consume();
        const right = parseMulDiv();
        left = tok.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parsePower();
    while (true) {
      const tok = peek();
      if (tok?.type === 'op' && (tok.value === '*' || tok.value === '/' || tok.value === '%')) {
        consume();
        const right = parsePower();
        if ((tok.value === '/' || tok.value === '%') && right === 0) {
          throw new Error('Division by zero');
        }
        left =
          tok.value === '*' ? left * right : tok.value === '/' ? left / right : left % right;
      } else {
        break;
      }
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    const tok = peek();
    if (tok?.type === 'op' && tok.value === '^') {
      consume();
      const exponent = parsePower(); // right-associative
      return Math.pow(base, exponent);
    }
    return base;
  };

  const parseUnary = (): number => {
    const tok = peek();
    if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const val = parseUnary();
      return tok.value === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    if (++depth > 64) throw new Error('Expression nesting depth exceeded');
    try {
      const tok = peek();
      if (!tok) throw new Error('Unexpected end of expression');

      if (tok.type === 'number') {
        consume();
        return tok.value;
      }

      if (tok.type === 'lparen') {
        consume();
        const val = parseAddSub();
        if (peek()?.type !== 'rparen') {
          throw new Error('Missing closing parenthesis ")"');
        }
        consume();
        return val;
      }

      if (tok.type === 'ident') {
        consume();
        const next = peek();
        if (next?.type === 'lparen') {
          const fn = MATH_FUNCTIONS[tok.value];
          if (!fn) throw new Error(`Unknown function "${tok.value}"`);
          consume(); // '('
          const args: number[] = [];
          if (peek()?.type !== 'rparen') {
            args.push(parseAddSub());
            while (peek()?.type === 'comma') {
              consume();
              args.push(parseAddSub());
            }
          }
          if (peek()?.type !== 'rparen') {
            throw new Error(`Missing closing parenthesis for function "${tok.value}"`);
          }
          consume(); // ')'
          return fn(...args);
        }
        const constant = MATH_CONSTANTS[tok.value];
        if (constant !== undefined) return constant;
        throw new Error(`Unknown identifier "${tok.value}"`);
      }

      throw new Error(`Unexpected token "${tok.type}"`);
    } finally {
      depth--;
    }
  };

  const result = parseAddSub();
  if (pos < tokens.length) {
    throw new Error('Unexpected trailing tokens in expression');
  }
  if (!Number.isFinite(result)) {
    throw new Error('Expression evaluated to a non-finite number');
  }
  return result;
}

// ============================================================================
// 2. Built-in Notes Corpus & Demo MCP Server Request Handler
// ============================================================================

export interface DemoNote {
  id: string;
  title: string;
  tags: string[];
  body: string;
}

export const DEFAULT_DEMO_NOTES: DemoNote[] = [
  {
    id: 'note-1',
    title: 'LibreDive Architecture Overview',
    tags: ['architecture', 'mcp', 'fast-path'],
    body: 'LibreDive combines native GUI computer-use with a sandboxed MCP + shell/filesystem fast-path to cut dev workflow latency by up to 60x.',
  },
  {
    id: 'note-2',
    title: 'SafetyGate Policy Rules',
    tags: ['safety', 'security', 'shell'],
    body: 'Destructive shell commands such as rm -rf, sudo, curl|sh, DROP TABLE, and git push --force are deterministically flagged critical for mandatory user confirmation.',
  },
  {
    id: 'note-3',
    title: 'Liquid AI LFM3-Omni Local Voice Setup',
    tags: ['voice', 'lfm3', 'local'],
    body: 'llama.cpp /v1/realtime ingests 16 kHz mono PCM16 audio and outputs 24 kHz PCM16 voice responses with zero cloud API fees.',
  },
  {
    id: 'note-4',
    title: 'Keyboard Shortcuts & Emergency Stop',
    tags: ['shortcuts', 'takeover', 'ux'],
    body: 'Double-tap Escape within 1 second or move the physical mouse more than 24 pixels to immediately pause autonomous control and hand back to the user.',
  },
];

export const DEMO_MCP_TOOLS: McpToolDescriptor[] = [
  {
    name: 'get_system_info',
    description: 'Return host OS platform, CPU count, memory usage, uptime, and Node.js runtime info.',
    inputSchema: {
      type: 'object',
      properties: {
        includeEnvSummary: {
          type: 'boolean',
          description: 'Include safe non-secret runtime summary fields (NODE_ENV, SHELL).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'Get System Info',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: 'search_notes',
    description: 'Search built-in LibreDive knowledge notes by keyword and optional tag filter.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search keyword or phrase.' },
        tag: { type: 'string', description: 'Optional tag filter.' },
        limit: { type: 'number', description: 'Maximum results to return (default 10).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Search Notes',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: 'calculate_expression',
    description:
      'Safely evaluate a mathematical expression supporting +, -, *, /, %, ^, parentheses, pi/e, and sqrt/abs/sin/cos/tan/log/ln/floor/ceil/round/min/max/pow.',
    inputSchema: {
      type: 'object',
      properties: {
        expression: {
          type: 'string',
          description: 'Mathematical expression to evaluate, e.g. "(12 + 8) * 3 - sqrt(16)".',
        },
      },
      required: ['expression'],
      additionalProperties: false,
    },
    annotations: {
      title: 'Calculate Expression',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
];

export const DEMO_MCP_RESOURCES: McpResourceDescriptor[] = [
  {
    uri: 'note://libredive/welcome',
    name: 'LibreDive MCP Welcome',
    description: 'Quickstart guide for the built-in LibreDive Demo MCP server.',
    mimeType: 'text/plain',
  },
  {
    uri: 'note://libredive/shortcuts',
    name: 'LibreDive Keyboard Shortcuts',
    description: 'Reference list of LibreDive HUD and emergency-stop shortcuts.',
    mimeType: 'text/plain',
  },
];

const RESOURCE_BODIES: Record<string, McpResourceContent> = {
  'note://libredive/welcome': {
    uri: 'note://libredive/welcome',
    mimeType: 'text/plain',
    text: 'Welcome to the built-in LibreDive Demo MCP Server (protocol 2025-03-26). Available tools: get_system_info, search_notes, calculate_expression.',
  },
  'note://libredive/shortcuts': {
    uri: 'note://libredive/shortcuts',
    mimeType: 'text/plain',
    text: 'Toggle HUD: Ctrl+Space (macOS) / Ctrl+Shift+Space (Linux/Win). Emergency Stop: Double-Esc.',
  },
};

export interface DemoMcpServerOptions {
  notes?: DemoNote[];
  serverName?: string;
  serverVersion?: string;
}

export function createDemoMcpRequestHandler(options: DemoMcpServerOptions = {}) {
  const notes = options.notes ?? DEFAULT_DEMO_NOTES;
  const serverName = options.serverName ?? 'libredive-demo-mcp';
  const serverVersion = options.serverVersion ?? '0.1.0';

  return (request: JsonRpcRequest): JsonRpcResponse => {
    const { id, method, params = {} } = request;

    const ok = (result: unknown): JsonRpcResponse => ({
      jsonrpc: '2.0',
      id,
      result,
    });

    const err = (code: number, message: string, data?: unknown): JsonRpcResponse => ({
      jsonrpc: '2.0',
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });

    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: serverName,
            version: serverVersion,
          },
        });

      case 'ping':
        return ok({});

      case 'tools/list':
        return ok({ tools: DEMO_MCP_TOOLS });

      case 'tools/call': {
        const toolName = typeof params['name'] === 'string' ? params['name'] : '';
        const args =
          params['arguments'] &&
          typeof params['arguments'] === 'object' &&
          !Array.isArray(params['arguments'])
            ? (params['arguments'] as Record<string, unknown>)
            : {};

        if (toolName === 'get_system_info') {
          const info: Record<string, unknown> = {
            platform: os.platform(),
            release: os.release(),
            arch: os.arch(),
            hostname: os.hostname(),
            nodeVersion: process.version,
            cpuCount: os.cpus().length,
            totalMemoryBytes: os.totalmem(),
            freeMemoryBytes: os.freemem(),
            uptimeSeconds: Math.round(os.uptime()),
          };
          if (args['includeEnvSummary'] === true) {
            info['envSummary'] = {
              nodeEnv: process.env['NODE_ENV'] ?? 'unknown',
              shell: process.env['SHELL'] ?? 'unknown',
            };
          }
          const callResult: McpToolCallResult = {
            content: [{ type: 'text', text: JSON.stringify(info, null, 2) }],
            structuredContent: info,
          };
          return ok(callResult);
        }

        if (toolName === 'search_notes') {
          const query = typeof args['query'] === 'string' ? args['query'].trim().toLowerCase() : '';
          if (!query) {
            return err(-32602, 'Invalid params: "query" must be a non-empty string');
          }
          const tagFilter =
            typeof args['tag'] === 'string' ? args['tag'].trim().toLowerCase() : '';
          const limit =
            typeof args['limit'] === 'number' && Number.isFinite(args['limit'])
              ? Math.max(1, Math.min(50, Math.floor(args['limit'])))
              : 10;

          const terms = query.split(/\s+/).filter(Boolean);
          const ranked = notes
            .filter((n) => !tagFilter || n.tags.some((t) => t.toLowerCase() === tagFilter))
            .map((note) => {
              const hayTitle = note.title.toLowerCase();
              const hayBody = note.body.toLowerCase();
              const hayTags = note.tags.join(' ').toLowerCase();
              let score = 0;
              for (const term of terms) {
                if (hayTitle.includes(term)) score += 3;
                if (hayTags.includes(term)) score += 2;
                if (hayBody.includes(term)) score += 1;
              }
              return { note, score };
            })
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
            .map((entry) => ({
              id: entry.note.id,
              title: entry.note.title,
              tags: entry.note.tags,
              snippet: entry.note.body,
              score: entry.score,
            }));

          const payload = { query, count: ranked.length, results: ranked };
          const callResult: McpToolCallResult = {
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
            structuredContent: payload,
          };
          return ok(callResult);
        }

        if (toolName === 'calculate_expression') {
          const expression =
            typeof args['expression'] === 'string' ? args['expression'] : '';
          if (!expression.trim()) {
            return err(-32602, 'Invalid params: "expression" must be a non-empty string');
          }
          try {
            const value = evaluateMathExpression(expression);
            const payload = { expression, value };
            const callResult: McpToolCallResult = {
              content: [{ type: 'text', text: JSON.stringify(payload) }],
              structuredContent: payload,
            };
            return ok(callResult);
          } catch (e) {
            const callResult: McpToolCallResult = {
              content: [
                {
                  type: 'text',
                  text: `Calculation error: ${e instanceof Error ? e.message : String(e)}`,
                },
              ],
              isError: true,
            };
            return ok(callResult);
          }
        }

        return err(-32602, `Unknown tool: "${toolName}"`);
      }

      case 'resources/list':
        return ok({ resources: DEMO_MCP_RESOURCES });

      case 'resources/read': {
        const uri = typeof params['uri'] === 'string' ? params['uri'] : '';
        const content = RESOURCE_BODIES[uri];
        if (!content) {
          return err(-32002, `Resource not found: "${uri}"`);
        }
        return ok({ contents: [content] });
      }

      default:
        return err(-32601, `Method not found: "${method}"`);
    }
  };
}

/**
 * Starts the built-in Demo MCP server reading newline-delimited JSON-RPC 2.0
 * messages from `input` (default `process.stdin`) and writing responses to
 * `output` (default `process.stdout`).
 */
export function startDemoMcpServer(
  options: DemoMcpServerOptions & {
    input?: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
  } = {},
): { close: () => void } {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const handleRequest = createDemoMcpRequestHandler(options);

  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: unknown;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      const parseErr: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
      output.write(`${JSON.stringify(parseErr)}\n`);
      return;
    }

    if (!msg || typeof msg !== 'object') return;
    const obj = msg as Record<string, unknown>;

    // JSON-RPC notifications (no "id") produce NO response
    if (!('id' in obj) || obj['id'] === undefined) {
      return;
    }

    if (obj['jsonrpc'] !== '2.0' || typeof obj['method'] !== 'string') {
      const invalidErr: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: (obj['id'] as string | number | null) ?? null,
        error: { code: -32600, message: 'Invalid Request' },
      };
      output.write(`${JSON.stringify(invalidErr)}\n`);
      return;
    }

    const response = handleRequest(obj as unknown as JsonRpcRequest);
    output.write(`${JSON.stringify(response)}\n`);
  });

  return {
    close: () => {
      rl.close();
    },
  };
}

const DEMO_MCP_SERVER_ENTRY_RE = /^demo-mcp-server\.(?:ts|js|mjs|cjs)$/;

/**
 * Returns true ONLY when directly invoked as `demo-mcp-server.{ts,js,mjs,cjs}`
 * matching `moduleUrl`. Prevents accidental auto-start when bundled by esbuild
 * into another entrypoint such as `packages/core/dist/cli.js`.
 */
export function isDirectDemoMcpServerRun(moduleUrl: string, entryArg?: string): boolean {
  if (!entryArg) return false;
  try {
    const currentFile = path.resolve(fileURLToPath(moduleUrl));
    const resolvedEntry = path.resolve(entryArg);
    if (currentFile !== resolvedEntry) return false;
    return DEMO_MCP_SERVER_ENTRY_RE.test(path.basename(resolvedEntry));
  } catch {
    return false;
  }
}

// Auto-start when invoked directly as a CLI script (e.g. `tsx src/demo-mcp-server.ts` or `node dist/demo-mcp-server.js`)
const isDirectRun = isDirectDemoMcpServerRun(import.meta.url, process.argv[1]);

if (isDirectRun) {
  const server = startDemoMcpServer();
  const shutdown = () => {
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('end', shutdown);
}
