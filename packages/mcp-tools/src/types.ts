import type { SafetyRiskLevel, ToolDefinition } from '@libredive/shared';

// ============================================================================
// 1. JSON-RPC 2.0 & MCP Protocol (2025-03-26) Types
// ============================================================================

export const MCP_PROTOCOL_VERSION = '2025-03-26' as const;

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export interface McpImplementationInfo {
  name: string;
  version: string;
}

export interface McpServerCapabilities {
  tools?: { listChanged?: boolean };
  resources?: { subscribe?: boolean; listChanged?: boolean };
  prompts?: { listChanged?: boolean };
  logging?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpInitializeResult {
  protocolVersion: string;
  capabilities: McpServerCapabilities;
  serverInfo: McpImplementationInfo;
  instructions?: string;
}

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | {
      type: 'resource';
      resource: {
        uri: string;
        mimeType?: string;
        text?: string;
        blob?: string;
      };
    };

export interface McpToolCallResult {
  content: McpContentBlock[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

export interface McpResourceDescriptor {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  blob?: string;
}

export interface McpResourceReadResult {
  contents: McpResourceContent[];
}

// ============================================================================
// 2. MCP Server Configuration & Live Connection Status
// ============================================================================

export type McpConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface McpBaseServerConfig {
  /** Unique server identifier (used as prefix: `mcp__<id>__<tool>`). */
  id: string;
  /** Optional human-readable server label. */
  name?: string;
  /** Whether the server is enabled. Defaults to true. */
  enabled?: boolean;
  /** Per-request JSON-RPC timeout in ms. Default: 30_000. */
  requestTimeoutMs?: number;
  /** Automatically attempt reconnect on transient disconnect. Default: true. */
  autoReconnect?: boolean;
  /**
   * Explicitly mark this MCP server as trusted so its `annotations.readOnlyHint`
   * may be honored without mutating-tool gating. Defaults to false (untrusted).
   */
  trusted?: boolean;
}

export interface McpStdioServerConfig extends McpBaseServerConfig {
  transport: 'stdio';
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Scrub inherited secret env vars before spawning server. Default: true (opt-out). */
  scrubEnv?: boolean;
  /** Graceful SIGTERM shutdown grace period before SIGKILL in ms. Default: 2_000. */
  shutdownTimeoutMs?: number;
}

export interface McpHttpServerConfig extends McpBaseServerConfig {
  transport: 'http';
  url: string;
  headers?: Record<string, string>;
  /** Explicit host allowlist for SSRF validation (e.g. `['127.0.0.1']` for local loopback MCP servers). */
  allowlistedHosts?: string[];
  /** Explicitly opt into private/loopback IP targets for this MCP server. Default: false. */
  allowPrivateIps?: boolean;
  /** Optional custom DNS lookup for SSRF validation (useful for tests). */
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  /** Optional custom fetch implementation (useful for tests or proxying). */
  fetchImpl?: typeof fetch;
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;

export interface McpServerStatus {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  status: McpConnectionStatus;
  protocolVersion?: string;
  serverInfo?: McpImplementationInfo;
  capabilities?: McpServerCapabilities;
  sessionId?: string;
  toolCount: number;
  resourceCount: number;
  lastError?: string;
  stderrLines: string[];
  connectedAtMs?: number;
}

export interface RegisteredMcpTool {
  /** Prefixed tool name: `mcp__<serverId>__<toolName>`. */
  fullName: string;
  serverId: string;
  toolName: string;
  descriptor: McpToolDescriptor;
}

// ============================================================================
// 3. Risk Tagging, SafetyHook & Unified Tool Execution
// ============================================================================

export interface ToolRiskMetadata {
  riskLevel: SafetyRiskLevel;
  mutating: boolean;
  requiresConfirmation: boolean;
  matchedRule?: string;
  reason?: string;
}

export interface SafetyHookContext {
  toolName: string;
  source: 'local' | 'mcp';
  serverId?: string;
  args: Record<string, unknown>;
  risk: SafetyRiskLevel;
  riskMetadata: ToolRiskMetadata;
}

export interface SafetyHookVerdict {
  allow: boolean;
  reason?: string;
  decision?: 'allow' | 'deny' | 'block' | 'confirm-denied';
}

export type SafetyHook = (
  ctx: SafetyHookContext,
) => SafetyHookVerdict | Promise<SafetyHookVerdict>;

export interface ToolExecutionResult {
  ok: boolean;
  output: unknown;
  durationMs: number;
  risk: SafetyRiskLevel;
  riskMetadata?: ToolRiskMetadata;
  blockedReason?: string;
  error?: string;
}

export interface LocalToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** Computes deterministic risk metadata for a concrete tool invocation. */
  classifyRisk: (args: Record<string, unknown>) => ToolRiskMetadata;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

// ============================================================================
// 4. Multi-Provider LLM Tool Export Formats
// ============================================================================

export interface OpenAIToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    strict?: boolean;
  };
}

export interface AnthropicToolSchema {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
    [key: string]: unknown;
  };
}

export interface GeminiToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface Lfm3OmniToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export type ToolExportFormat = 'canonical' | 'openai' | 'anthropic' | 'gemini' | 'lfm3-omni';

export type CanonicalToolDefinition = ToolDefinition;
