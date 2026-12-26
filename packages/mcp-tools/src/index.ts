/**
 * @libredive/mcp-tools — Real MCP Protocol Client (stdio + Streamable HTTP/SSE),
 * Sandboxed Local Fast-Path Tools (shell, workspace-jailed fs, clipboard, SSRF-safe HTTP),
 * Unified Multi-Provider Tool Router, and Built-in Demo MCP Server.
 */

export const MCP_TOOLS_PACKAGE_VERSION = '0.1.0';

// 1. Types & Protocol Constants
export {
  MCP_PROTOCOL_VERSION,
  type AnthropicToolSchema,
  type CanonicalToolDefinition,
  type GeminiToolDeclaration,
  type JsonRpcErrorObject,
  type JsonRpcErrorResponse,
  type JsonRpcId,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcSuccessResponse,
  type Lfm3OmniToolSchema,
  type LocalToolDefinition,
  type McpBaseServerConfig,
  type McpConnectionStatus,
  type McpContentBlock,
  type McpHttpServerConfig,
  type McpImplementationInfo,
  type McpInitializeResult,
  type McpResourceContent,
  type McpResourceDescriptor,
  type McpResourceReadResult,
  type McpServerCapabilities,
  type McpServerConfig,
  type McpServerStatus,
  type McpStdioServerConfig,
  type McpToolAnnotations,
  type McpToolCallResult,
  type McpToolDescriptor,
  type OpenAIToolSchema,
  type RegisteredMcpTool,
  type SafetyHook,
  type SafetyHookContext,
  type SafetyHookVerdict,
  type ToolExecutionResult,
  type ToolExportFormat,
  type ToolRiskMetadata,
} from './types.js';

// 2. Real MCP Protocol Client & Registry
export {
  MCP_TOOL_PREFIX,
  McpClient,
  McpError,
  McpRegistry,
  formatMcpToolName,
  parseMcpToolName,
  parseSseEvents,
  sanitizeServerId,
  type McpClientOptions,
  type McpRegistryOptions,
  type ParsedSseEvent,
} from './mcp-client.js';

// 3. Sandboxed Local Fast-Path Tools
export {
  CrossPlatformClipboard,
  LocalToolset,
  PathTraversalError,
  SsrfBlockedError,
  assertUrlSafeForFetch,
  assertUrlSafeForFetchWithResolution,
  classifyShellRisk,
  createLocalTools,
  isBlockedIpAddress,
  isBlockedIpv4,
  isBlockedIpv6,
  normalizeShellCommand,
  pinnedNodeHttpFetch,
  resolveWorkspacePath,
  scrubEnvironment,
  stripCrossOriginHeaders,
  type ClipboardResult,
  type FsListEntry,
  type FsListOutput,
  type FsReadOutput,
  type FsSearchMatch,
  type FsSearchOutput,
  type FsWriteOutput,
  type HttpFetchOutput,
  type LocalToolsOptions,
  type ResolvedSafeUrl,
  type ShellExecOutput,
  type SsrfValidationOptions,
} from './local-tools.js';

// 4. Unified Tool Router & Multi-Provider LLM Schema Exporter
export {
  ToolRouter,
  classifyMcpToolRisk,
  type ToolCallOptions,
  type ToolRouterOptions,
} from './tool-router.js';

// 5. Built-in Demo MCP Server Helpers
export {
  DEFAULT_DEMO_NOTES,
  DEMO_MCP_RESOURCES,
  DEMO_MCP_TOOLS,
  createDemoMcpRequestHandler,
  evaluateMathExpression,
  isDirectDemoMcpServerRun,
  startDemoMcpServer,
  type DemoMcpServerOptions,
  type DemoNote,
} from './demo-mcp-server.js';
