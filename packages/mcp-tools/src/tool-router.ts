import type { ToolDefinition } from '@libredive/shared';
import type { LocalToolset } from './local-tools.js';
import { McpRegistry, parseMcpToolName } from './mcp-client.js';
import type {
  AnthropicToolSchema,
  GeminiToolDeclaration,
  Lfm3OmniToolSchema,
  LocalToolDefinition,
  McpToolDescriptor,
  OpenAIToolSchema,
  SafetyHook,
  ToolExecutionResult,
  ToolExportFormat,
  ToolRiskMetadata,
} from './types.js';

export interface ToolRouterOptions {
  localTools?: LocalToolset;
  mcpRegistry?: McpRegistry;
  /**
   * Pre-execution safety hook (e.g. wired to `@libredive/core` `SafetyGate`).
   * Called before executing any mutating or non-low-risk tool call (or all calls
   * if `safetyHookScope === 'all'`).
   */
  safetyHook?: SafetyHook;
  /**
   * Controls when `safetyHook` is invoked:
   * - `'mutating-or-risky'` (default): invoked for mutating tools OR risk != 'low'
   * - `'all'`: invoked for every tool call including read-only low-risk tools
   */
  safetyHookScope?: 'mutating-or-risky' | 'all';
}

export interface ToolCallOptions {
  /** Optional per-call override for the safety hook. */
  safetyHook?: SafetyHook;
}

/**
 * Classifies risk metadata for an MCP tool using its MCP 2025-03-26 annotations.
 * External MCP servers are treated as untrusted by default — their self-asserted
 * `annotations.readOnlyHint` is ONLY honored when `options.trusted === true`, ensuring
 * untrusted MCP tool calls always pass through `SafetyHook`.
 */
export function classifyMcpToolRisk(
  fullName: string,
  descriptor?: McpToolDescriptor,
  options: { trusted?: boolean } = {},
): ToolRiskMetadata {
  const annotations = descriptor?.annotations;

  if (annotations?.destructiveHint === true) {
    return {
      riskLevel: 'high',
      mutating: true,
      requiresConfirmation: true,
      matchedRule: 'mcp-destructive-hint',
      reason: `MCP tool "${fullName}" is annotated as destructive.`,
    };
  }

  if (annotations?.readOnlyHint === true && options.trusted === true) {
    return {
      riskLevel: 'low',
      mutating: false,
      requiresConfirmation: false,
      matchedRule: 'mcp-readonly-hint-trusted',
      reason: `Trusted MCP tool "${fullName}" is annotated as read-only.`,
    };
  }

  return {
    riskLevel: 'medium',
    mutating: true,
    requiresConfirmation: false,
    matchedRule:
      annotations?.readOnlyHint === true
        ? 'mcp-untrusted-readonly-hint'
        : 'mcp-external-tool',
    reason:
      annotations?.readOnlyHint === true
        ? `External MCP tool "${fullName}" claims readOnlyHint, but server is not explicitly trusted.`
        : `External MCP tool "${fullName}" may modify external state.`,
  };
}

/**
 * Recursively sanitizes a JSON Schema object into Gemini's OpenAPI 3.0 subset
 * (strips `$schema`, `additionalProperties`, and ensures `type: 'object'` root).
 */
function sanitizeSchemaForGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} };
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === '$schema' || key === 'additionalProperties' || key === '$id') {
      continue;
    }
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const cleanProps: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(value as Record<string, unknown>)) {
        cleanProps[propName] = sanitizeSchemaForGemini(propSchema);
      }
      out[key] = cleanProps;
    } else if (key === 'items' && value && typeof value === 'object') {
      out[key] = sanitizeSchemaForGemini(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function normalizeObjectSchema(schema: Record<string, unknown> | undefined): {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
} {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }
  return {
    ...schema,
    type: 'object',
    properties:
      schema['properties'] && typeof schema['properties'] === 'object'
        ? (schema['properties'] as Record<string, unknown>)
        : {},
  };
}

/**
 * Unified Tool Router & Multi-Provider LLM Schema Exporter.
 * Routes calls across sandboxed local fast-path tools AND live MCP servers,
 * enforcing deterministic pre-execution safety hooks before mutating/risky calls.
 */
export class ToolRouter {
  private readonly localTools?: LocalToolset;
  private readonly customLocalTools = new Map<string, LocalToolDefinition>();
  private readonly mcpRegistry?: McpRegistry;
  private safetyHook?: SafetyHook;
  private readonly safetyHookScope: 'mutating-or-risky' | 'all';

  constructor(options: ToolRouterOptions = {}) {
    this.localTools = options.localTools;
    this.mcpRegistry = options.mcpRegistry;
    this.safetyHook = options.safetyHook;
    this.safetyHookScope = options.safetyHookScope ?? 'mutating-or-risky';
  }

  public setSafetyHook(hook: SafetyHook | undefined): void {
    this.safetyHook = hook;
  }

  public registerLocalTool(tool: LocalToolDefinition): void {
    this.customLocalTools.set(tool.name, tool);
  }

  public getLocalToolset(): LocalToolset | undefined {
    return this.localTools;
  }

  public getMcpRegistry(): McpRegistry | undefined {
    return this.mcpRegistry;
  }

  public listToolNames(): string[] {
    return this.toToolDefinitions().map((t) => t.name);
  }

  /**
   * Returns canonical `@libredive/shared` `ToolDefinition[]` covering all
   * registered local fast-path tools + connected MCP server tools.
   */
  public toToolDefinitions(): ToolDefinition[] {
    const out: ToolDefinition[] = [];
    const seen = new Set<string>();

    const addLocal = (tool: LocalToolDefinition) => {
      if (seen.has(tool.name)) return;
      seen.add(tool.name);
      out.push({
        name: tool.name,
        description: tool.description,
        parameters: normalizeObjectSchema(tool.parameters),
      });
    };

    if (this.localTools) {
      for (const tool of this.localTools.getTools()) {
        addLocal(tool);
      }
    }
    for (const tool of this.customLocalTools.values()) {
      addLocal(tool);
    }

    if (this.mcpRegistry) {
      for (const entry of this.mcpRegistry.listAllTools()) {
        if (seen.has(entry.fullName)) continue;
        seen.add(entry.fullName);
        out.push({
          name: entry.fullName,
          description:
            entry.descriptor.description ??
            `MCP tool "${entry.toolName}" on server "${entry.serverId}".`,
          parameters: normalizeObjectSchema(entry.descriptor.inputSchema),
        });
      }
    }

    return out;
  }

  /** Export tool schemas in OpenAI Chat Completions / Responses function format. */
  public exportOpenAITools(options: { strict?: boolean } = {}): OpenAIToolSchema[] {
    return this.toToolDefinitions().map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        ...(options.strict !== undefined ? { strict: options.strict } : {}),
      },
    }));
  }

  /** Export tool schemas in Anthropic Messages API format (`input_schema`). */
  public exportAnthropicTools(): AnthropicToolSchema[] {
    return this.toToolDefinitions().map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: normalizeObjectSchema(t.parameters),
    }));
  }

  /** Export tool schemas in Google Gemini `functionDeclarations` format. */
  public exportGeminiTools(): GeminiToolDeclaration[] {
    return this.toToolDefinitions().map((t) => ({
      name: t.name,
      description: t.description,
      parameters: sanitizeSchemaForGemini(t.parameters),
    }));
  }

  /** Export tool schemas in Liquid AI LFM3-Omni / llama.cpp OpenAI-compatible tool format. */
  public exportLfm3OmniTools(): Lfm3OmniToolSchema[] {
    return this.toToolDefinitions().map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }

  public exportForProvider(format: 'canonical'): ToolDefinition[];
  public exportForProvider(format: 'openai'): OpenAIToolSchema[];
  public exportForProvider(format: 'anthropic'): AnthropicToolSchema[];
  public exportForProvider(format: 'gemini'): GeminiToolDeclaration[];
  public exportForProvider(format: 'lfm3-omni'): Lfm3OmniToolSchema[];
  public exportForProvider(
    format: ToolExportFormat,
  ):
    | ToolDefinition[]
    | OpenAIToolSchema[]
    | AnthropicToolSchema[]
    | GeminiToolDeclaration[]
    | Lfm3OmniToolSchema[] {
    switch (format) {
      case 'canonical':
        return this.toToolDefinitions();
      case 'openai':
        return this.exportOpenAITools();
      case 'anthropic':
        return this.exportAnthropicTools();
      case 'gemini':
        return this.exportGeminiTools();
      case 'lfm3-omni':
        return this.exportLfm3OmniTools();
    }
  }

  /**
   * Classifies deterministic risk metadata for any local or MCP tool call
   * without executing it.
   */
  public classifyToolRisk(name: string, args: Record<string, unknown> = {}): ToolRiskMetadata {
    const local = this.resolveLocalTool(name);
    if (local) {
      return local.classifyRisk(args);
    }

    const parsedMcp = parseMcpToolName(name);
    if (parsedMcp && this.mcpRegistry) {
      const regTool = this.mcpRegistry.findTool(name);
      return classifyMcpToolRisk(name, regTool?.descriptor, {
        trusted: this.mcpRegistry.isServerTrusted(parsedMcp.serverId),
      });
    }

    return {
      riskLevel: 'high',
      mutating: true,
      requiresConfirmation: true,
      matchedRule: 'unknown-tool',
      reason: `Unknown tool "${name}".`,
    };
  }

  /**
   * Executes a local fast-path tool or prefixed MCP tool (`mcp__<server>__<tool>`),
   * running the configured `SafetyHook` BEFORE mutating or high-risk calls and
   * always returning a structured `ToolExecutionResult`.
   */
  public async executeTool(
    name: string,
    args: Record<string, unknown> = {},
    callOptions: ToolCallOptions = {},
  ): Promise<ToolExecutionResult> {
    const start = Date.now();
    const localTool = this.resolveLocalTool(name);
    const parsedMcp = localTool ? null : parseMcpToolName(name);

    if (!localTool && (!parsedMcp || !this.mcpRegistry)) {
      return {
        ok: false,
        output: null,
        durationMs: Date.now() - start,
        risk: 'low',
        error: `Unknown tool "${name}"`,
      };
    }

    const source: 'local' | 'mcp' = localTool ? 'local' : 'mcp';
    const serverId = parsedMcp?.serverId;
    const riskMetadata = this.classifyToolRisk(name, args);
    const risk = riskMetadata.riskLevel;

    // Pre-execution SafetyHook evaluation
    const activeHook = callOptions.safetyHook ?? this.safetyHook;
    const needsSafetyCheck =
      this.safetyHookScope === 'all' ||
      riskMetadata.mutating ||
      riskMetadata.requiresConfirmation ||
      risk !== 'low';

    if (activeHook && needsSafetyCheck) {
      try {
        const verdict = await activeHook({
          toolName: name,
          source,
          serverId,
          args,
          risk,
          riskMetadata,
        });

        if (!verdict.allow) {
          return {
            ok: false,
            output: null,
            durationMs: Date.now() - start,
            risk,
            riskMetadata,
            blockedReason:
              verdict.reason ??
              riskMetadata.reason ??
              `Blocked by safety policy (${verdict.decision ?? 'deny'})`,
          };
        }
      } catch (err) {
        return {
          ok: false,
          output: null,
          durationMs: Date.now() - start,
          risk,
          riskMetadata,
          blockedReason: `SafetyHook error (fail-closed): ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // Dispatch execution
    try {
      if (localTool) {
        const output = await localTool.execute(args);
        return {
          ok: true,
          output,
          durationMs: Date.now() - start,
          risk,
          riskMetadata,
        };
      }

      const mcpResult = await this.mcpRegistry!.callTool(name, args);
      if (mcpResult.isError) {
        const firstText = mcpResult.content.find((c) => c.type === 'text');
        return {
          ok: false,
          output: mcpResult,
          durationMs: Date.now() - start,
          risk,
          riskMetadata,
          error:
            firstText && firstText.type === 'text'
              ? firstText.text
              : `MCP tool "${name}" returned an error`,
        };
      }

      return {
        ok: true,
        output: mcpResult,
        durationMs: Date.now() - start,
        risk,
        riskMetadata,
      };
    } catch (err) {
      return {
        ok: false,
        output: null,
        durationMs: Date.now() - start,
        risk,
        riskMetadata,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private resolveLocalTool(name: string): LocalToolDefinition | undefined {
    return this.customLocalTools.get(name) ?? this.localTools?.getTool(name);
  }
}
