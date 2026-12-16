import { invoke } from "./invoke";

/**
 * Mirrors `mcp_registry::McpServer` — one MCP server declared in CodeFlow, for every model. A secret
 * env or header value arrives as `"•••"`: it lives in the OS keychain and never comes back to the
 * frontend. A value the user marked visible arrives as it is.
 */
export interface McpServer {
  id: string;
  workspaceId: string;
  scope: "global" | "workspace";
  name: string;
  transport: "stdio" | "http" | "sse";
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  enabled: boolean;
  /** On in every conversation unless switched off there. */
  defaultOn: boolean;
  /** Providers it is never handed to. */
  excluded: string[];
  /** A stdio server that arrived without the user's approval (a restored backup) is not run. */
  trusted: boolean;
  createdAt: string;
  updatedAt: string;
}

/** What the form sends. A value of `"•••"` keeps the stored secret; an empty one removes it. */
export interface McpServerInput {
  id?: string | null;
  workspaceId: string;
  scope: "global" | "workspace";
  name: string;
  transport: "stdio" | "http" | "sse";
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  enabled: boolean;
  defaultOn: boolean;
  excluded: string[];
  /** Names of `env` entries kept as written instead of in the keychain. */
  plainEnv?: string[];
  /** The same for `headers`. */
  plainHeaders?: string[];
}

/** One argument of a tool, from its schema. */
export interface McpToolParam {
  name: string;
  /** `string`, `number`, `boolean`, `array`, `object`, or `""`. */
  kind: string;
  required: boolean;
  description: string;
  /** The values it accepts, when its schema lists them. */
  options?: string[];
}

/** One tool a probed server listed. */
export interface McpProbeTool {
  name: string;
  description: string;
  params: McpToolParam[];
  /** From the tool's annotations: `read`, `write` (no hint) or `destructive`. */
  risk: "read" | "write" | "destructive";
}

/** What a direct call (`/mcp server tool …`) returned. */
export interface McpCallResult {
  /** The call reached the tool and it answered — maybe with an error of its own (`isError`). */
  ok: boolean;
  isError: boolean;
  stage: string;
  error: string;
  text: string;
  elapsedMs: number;
}

/** Mirrors `mcp_probe::McpProbe` — what «Probar» found. */
export interface McpProbe {
  ok: boolean;
  /** `start` | `auth` | `initialize` | `tools` | `timeout`, or empty when it worked. */
  stage: string;
  error: string;
  serverName: string;
  serverVersion: string;
  protocol: string;
  /** The transport that answered — `sse` when a server declared HTTP turned out to be SSE. */
  transport: string;
  tools: McpProbeTool[];
  elapsedMs: number;
  /** The last lines a stdio server wrote to stderr, secrets masked. */
  log: string[];
  stdoutNoise: number;
}

/** A server a CLI already has, offered for import — secrets named, never sent. */
export interface McpImportCandidate {
  source: "claude" | "codex";
  name: string;
  transport: string;
  summary: string;
  secretNames: string[];
}

export const mcpList = (workspaceId: string) => invoke<McpServer[]>("mcp_list", { workspaceId });
export const mcpSave = (server: McpServerInput) => invoke<McpServer>("mcp_save", { server });
export const mcpDelete = (id: string) => invoke<void>("mcp_delete", { id });
export const mcpApprove = (id: string) => invoke<McpServer>("mcp_approve", { id });
export const mcpImportCandidates = () => invoke<McpImportCandidate[]>("mcp_import_candidates");
export const mcpImport = (workspaceId: string, source: "claude" | "codex", names: string[]) =>
  invoke<McpServer[]>("mcp_import", { workspaceId, source, names });
/** Starts or reaches the server as `server` describes it — unsaved edits included — and lists its tools. */
export const mcpProbe = (server: McpServerInput) => invoke<McpProbe>("mcp_probe", { server });
/** The tools of a server declared in CodeFlow, by its name — started for the listing and stopped. */
export const mcpTools = (workspaceId: string, name: string) => invoke<McpProbe>("mcp_tools", { workspaceId, name });
/** Runs one tool of a server declared in CodeFlow, with no model in between. */
export const mcpCall = (workspaceId: string, name: string, tool: string, args: Record<string, unknown>) =>
  invoke<McpCallResult>("mcp_call", { workspaceId, name, tool, arguments: args });
