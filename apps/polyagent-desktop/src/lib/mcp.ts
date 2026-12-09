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

export type ConnectorAuth = "none" | "bearer" | "apikey" | "oauth" | "mcp" | "broker";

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
  /** Header that carries the keychain token for auth "apikey" (e.g. x-api-key). */
  apiKeyHeader?: string;
  preset?: string;
  /** Tool names the user turned off. */
  disabledTools?: string[];
  /** Env var the stdio server reads. The value lives in the keychain. */
  secretEnv?: string;
  /** Display name from the provider. Not a token. */
  accountLabel?: string;
  /** Broker provider id when auth is broker: github, google, slack, x, notion, vercel, linear, spotify. */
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
}): Promise<{ body: JsonRpcResponse; sessionId: string | null; status: number }> {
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
    if (response.ok) return { body: { jsonrpc: "2.0", id: null, result: {} }, sessionId, status: response.status };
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
  return { body, sessionId, status: response.status };
}

/** Authorization headers for one HTTP call. An apiKeyHeader sends the keychain
 * token as that header instead of `Authorization: Bearer`. */
export function authHeaders(token: string | null, apiKeyHeader?: string): Record<string, string> {
  if (!token) return {};
  const header = (apiKeyHeader ?? "").trim();
  if (header) return { [header]: token };
  return { Authorization: `Bearer ${token}` };
}

let rpcId = 1;

export function rpcMessage(method: string, params?: Record<string, unknown>, id?: number): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? rpcId++, method, params: params ?? {} };
}

/**
 * One HTTP MCP client keeps its session across calls: initialize once, then
 * tools/list and tools/call carry the session id the server returned. A
 * 404 (the server dropped the session) re-initializes once and retries.
 * Headers are passed per call so a refreshed token is picked up.
 */
export class HttpMcpClient {
  private sessionId: string | null = null;
  private ready = false;
  private initializing: Promise<void> | null = null;

  constructor(private input: { url: string; fetchImpl?: typeof fetch }) {}

  private async initialize(headers?: Record<string, string>): Promise<void> {
    if (this.ready) return;
    if (this.initializing) return this.initializing;
    this.initializing = (async () => {
      const init = await httpMcp({
        url: this.input.url,
        headers,
        fetchImpl: this.input.fetchImpl,
        message: rpcMessage("initialize", {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "polyagent", version: APP_VERSION },
        }),
      });
      if (init.body.error) throw new Error(init.body.error.message || "MCP initialize failed.");
      this.sessionId = init.sessionId;
      await httpMcp({
        url: this.input.url,
        headers,
        fetchImpl: this.input.fetchImpl,
        sessionId: this.sessionId,
        message: { jsonrpc: "2.0", method: "notifications/initialized" },
      }).catch(() => undefined);
      this.ready = true;
    })();
    try {
      await this.initializing;
    } finally {
      this.initializing = null;
    }
  }

  private async request(message: Record<string, unknown>, headers?: Record<string, string>): Promise<JsonRpcResponse> {
    await this.initialize(headers);
    try {
      const response = await httpMcp({
        url: this.input.url,
        headers,
        fetchImpl: this.input.fetchImpl,
        sessionId: this.sessionId,
        message,
      });
      if (response.status === 404) throw sessionGoneError();
      if (response.body.error) throw new Error(response.body.error.message || "MCP request failed.");
      return response.body;
    } catch (error) {
      if (!isSessionGone(error)) throw error;
      this.sessionId = null;
      this.ready = false;
      await this.initialize(headers);
      const retry = await httpMcp({
        url: this.input.url,
        headers,
        fetchImpl: this.input.fetchImpl,
        sessionId: this.sessionId,
        message,
      });
      if (retry.body.error) throw new Error(retry.body.error.message || "MCP request failed.");
      return retry.body;
    }
  }

  async listTools(headers?: Record<string, string>): Promise<McpTool[]> {
    const body = await this.request(rpcMessage("tools/list"), headers);
    const result = body.result as { tools?: Array<Record<string, unknown>> } | undefined;
    return toolsFromList(result?.tools ?? []);
  }

  async callTool(name: string, args: Record<string, unknown>, headers?: Record<string, string>): Promise<unknown> {
    const body = await this.request(rpcMessage("tools/call", { name, arguments: args }), headers);
    return body.result ?? {};
  }
}

function sessionGoneError(): Error {
  const error = new Error("MCP session expired (404).");
  (error as Error & { sessionGone?: boolean }).sessionGone = true;
  return error;
}

function isSessionGone(error: unknown): boolean {
  if (error instanceof Error && (error as Error & { sessionGone?: boolean }).sessionGone) return true;
  return error instanceof Error && /MCP server returned 404/.test(error.message);
}

export async function listHttpTools(input: {
  url: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<McpTool[]> {
  return new HttpMcpClient({ url: input.url, fetchImpl: input.fetchImpl }).listTools(input.headers);
}

/** One-off tool call. Opens a fresh session; callers that call often should
 * keep an HttpMcpClient instead so the session is reused. */
export async function callHttpTool(input: {
  url: string;
  name: string;
  arguments: Record<string, unknown>;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}): Promise<unknown> {
  return new HttpMcpClient({ url: input.url, fetchImpl: input.fetchImpl }).callTool(input.name, input.arguments, input.headers);
}

/**
 * Call one tool on a stdio server. The process only lives while the app
 * runs: after a restart the Rust side has no session for this id, so the
 * first call fails with "not running". Restart the process, initialize it,
 * and retry once instead of failing the tool call.
 */
export async function callStdioTool(input: {
  id: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  name: string;
  arguments: Record<string, unknown>;
  start: (id: string, command: string, args: string[], env: Record<string, string>) => Promise<void>;
  request: (id: string, message: Record<string, unknown>) => Promise<unknown>;
}): Promise<{ result?: unknown; error?: { message?: string } }> {
  const call = () =>
    input.request(input.id, rpcMessage("tools/call", { name: input.name, arguments: input.arguments })) as Promise<{
      result?: unknown;
      error?: { message?: string };
    }>;
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof Error) || !/not running/i.test(error.message)) throw error;
    await input.start(input.id, input.command, input.args, input.env);
    await input.request(
      input.id,
      rpcMessage("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "polyagent", version: APP_VERSION },
      }),
    );
    return call();
  }
}
