/**
 * MCP clients. Polypad uses the polypad-agent SDK against the endpoint
 * published in this repo (https://polypad.family/api/mcp, server 2.7.0).
 * Any other server can be HTTP or stdio.
 */
import { MCP_URL, PolypadClient, PolypadError } from "polypad-agent";
import { APP_VERSION } from "./version";

export const POLYPAD_MCP_URL = MCP_URL;
/** From polypad/web/lib/agents-api/v2/mcp.ts SERVER_INFO. The live handshake can report a newer build. */
export const POLYPAD_MCP_VERSION = "2.7.0";

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
}

export type ConnectorAuth = "none" | "bearer" | "oauth" | "mcp" | "broker";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: "http" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  /** Non-secret environment. Tokens are never stored here. */
  env?: Record<string, string>;
  enabled: boolean;
  builtin?: boolean;
  auth?: ConnectorAuth;
  preset?: string;
  /** Tool names the user turned off. */
  disabledTools?: string[];
  /** Env var the stdio server reads. The value lives in the keychain. */
  secretEnv?: string;
  /** Display name from the provider. Not a token. */
  accountLabel?: string;
  /** Broker provider id when auth is broker: github, google, slack, x, notion, vercel. */
  brokerProvider?: string;
}

export function defaultPolypadServer(): McpServerConfig {
  return {
    id: "polypad",
    name: "Polypad",
    transport: "http",
    url: POLYPAD_MCP_URL,
    enabled: true,
    builtin: true,
  };
}

export function createPolypadClient(input?: {
  apiKey?: string | null;
  walletToken?: string | null;
  fetchImpl?: typeof fetch;
}): PolypadClient {
  const baseFetch = input?.fetchImpl ?? fetch;
  return new PolypadClient({
    mcpUrl: POLYPAD_MCP_URL,
    clientName: "polyagent",
    ref: "polyagent",
    walletToken: input?.walletToken ?? undefined,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      if (input?.apiKey) headers.set("x-api-key", input.apiKey);
      headers.set("x-polypad-client", "polyagent");
      return baseFetch(url, { ...init, headers });
    },
  });
}

export function polypadErrorText(error: unknown): string {
  if (error instanceof PolypadError) return error.message;
  if (error instanceof Error) return error.message;
  return "Polypad tool failed.";
}

export function toolsFromList(tools: Array<Record<string, unknown>>): McpTool[] {
  return tools.flatMap((tool) => {
    const name = typeof tool.name === "string" ? tool.name : "";
    if (!name || !/^[\w.-]+$/.test(name)) return [];
    const annotations = (tool.annotations ?? {}) as { readOnlyHint?: boolean };
    const schema = tool.inputSchema;
    return [
      {
        name,
        description: typeof tool.description === "string" ? tool.description : name,
        inputSchema:
          schema && typeof schema === "object" && !Array.isArray(schema)
            ? (schema as Record<string, unknown>)
            : { type: "object", properties: {} },
        readOnlyHint: annotations.readOnlyHint === true,
      },
    ];
  });
}

export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** Streamable HTTP MCP for a server the user added. One POST, one JSON body. */
export async function httpMcp(input: {
  url: string;
  message: Record<string, unknown>;
  sessionId?: string | null;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ body: JsonRpcResponse; sessionId: string | null }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(input.headers ?? {}),
  };
  if (input.sessionId) headers["Mcp-Session-Id"] = input.sessionId;
  const response = await fetchImpl(input.url, {
    method: "POST",
    headers,
    body: JSON.stringify(input.message),
    signal: input.signal,
  });
  const sessionId = response.headers.get("Mcp-Session-Id") ?? input.sessionId ?? null;
  const text = await response.text();
  if (!text.trim()) {
    if (response.ok) return { body: { jsonrpc: "2.0", id: null, result: {} }, sessionId };
    throw new Error(`MCP server returned ${response.status} with an empty body.`);
  }
  const dataLine = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .at(-1);
  const raw = dataLine || text;
  let body: JsonRpcResponse;
  try {
    body = JSON.parse(raw) as JsonRpcResponse;
  } catch {
    throw new Error(`MCP server did not return JSON (${response.status}).`);
  }
  if (!response.ok && !body.error) throw new Error(`MCP server returned ${response.status}.`);
  return { body, sessionId };
}

let rpcId = 1;

export function rpcMessage(method: string, params?: Record<string, unknown>, id?: number): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? rpcId++, method, params: params ?? {} };
}

export async function listHttpTools(input: {
  url: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<McpTool[]> {
  const init = await httpMcp({
    url: input.url,
    headers: input.headers,
    fetchImpl: input.fetchImpl,
    message: rpcMessage("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "polyagent", version: APP_VERSION },
    }),
  });
  if (init.body.error) throw new Error(init.body.error.message || "MCP initialize failed.");
  await httpMcp({
    url: input.url,
    headers: input.headers,
    fetchImpl: input.fetchImpl,
    sessionId: init.sessionId,
    message: { jsonrpc: "2.0", method: "notifications/initialized" },
  }).catch(() => undefined);
  const listed = await httpMcp({
    url: input.url,
    headers: input.headers,
    fetchImpl: input.fetchImpl,
    sessionId: init.sessionId,
    message: rpcMessage("tools/list"),
  });
  if (listed.body.error) throw new Error(listed.body.error.message || "tools/list failed.");
  const result = listed.body.result as { tools?: Array<Record<string, unknown>> } | undefined;
  return toolsFromList(result?.tools ?? []);
}

/**
 * Call one tool on a remote MCP server. The MCP lifecycle requires the
 * client to initialize first: a bare tools/call with no session is
 * out of spec, and stateful servers reject it. So every call opens a
 * fresh session (initialize, initialized, tools/call) and carries the
 * session id the server returned. Stateless servers ignore the extra
 * round trips; Polypad accepts them too.
 */
export async function callHttpTool(input: {
  url: string;
  name: string;
  arguments: Record<string, unknown>;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<unknown> {
  const init = await httpMcp({
    url: input.url,
    headers: input.headers,
    fetchImpl: input.fetchImpl,
    message: rpcMessage("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "polyagent", version: APP_VERSION },
    }),
  });
  if (init.body.error) throw new Error(init.body.error.message || "MCP initialize failed.");
  await httpMcp({
    url: input.url,
    headers: input.headers,
    fetchImpl: input.fetchImpl,
    sessionId: init.sessionId,
    message: { jsonrpc: "2.0", method: "notifications/initialized" },
  }).catch(() => undefined);
  const called = await httpMcp({
    url: input.url,
    headers: input.headers,
    fetchImpl: input.fetchImpl,
    sessionId: init.sessionId,
    message: rpcMessage("tools/call", { name: input.name, arguments: input.arguments }),
  });
  if (called.body.error) throw new Error(called.body.error.message || "Tool call failed.");
  return called.body.result ?? {};
}
