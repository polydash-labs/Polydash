import { describe, expect, it } from "vitest";
import { authHeaders, callHttpTool, callStdioTool, HttpMcpClient } from "./mcp";

function mockMcpServer() {
  const requests: Array<{ method: string; sessionId: string | null; headers: Record<string, string> }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
    const headers = new Headers(init?.headers);
    const sessionId = headers.get("Mcp-Session-Id");
    requests.push({ method: body.method ?? "", sessionId, headers: Object.fromEntries(headers.entries()) });
    if (body.method === "initialize") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-11-25", serverInfo: { name: "mock", version: "1" } } }),
        { headers: { "Mcp-Session-Id": "sess-1" } },
      );
    }
    if (body.method === "notifications/initialized") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", result: {} }));
    }
    if (body.method === "tools/list") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "read", description: "Read", inputSchema: { type: "object" } }] } }));
    }
    if (body.method === "tools/call") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "called" }] } }));
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "unknown" } }));
  }) as typeof fetch;
  return { fetchImpl, requests };
}

describe("callHttpTool", () => {
  it("initializes first and carries the session id into tools/call", async () => {
    const { fetchImpl, requests } = mockMcpServer();
    const result = await callHttpTool({
      url: "https://mcp.example/mcp",
      name: "read",
      arguments: { path: "x" },
      headers: { Authorization: "Bearer token" },
      fetchImpl,
    });
    expect(result).toEqual({ content: [{ type: "text", text: "called" }] });
    expect(requests.map((request) => request.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
    const call = requests[2];
    expect(call.sessionId).toBe("sess-1");
    expect(call.headers["authorization"]).toBe("Bearer token");
  });

  it("surfaces the server's tool error instead of a bare failure", async () => {
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      if (body.method === "initialize") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), { headers: { "Mcp-Session-Id": "s" } });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "Tool exploded" } }));
    }) as typeof fetch;
    await expect(callHttpTool({ url: "https://mcp.example/mcp", name: "boom", arguments: {}, fetchImpl })).rejects.toThrow("Tool exploded");
  });
});

describe("HttpMcpClient", () => {
  it("initializes once and reuses the session across list and call", async () => {
    const { fetchImpl, requests } = mockMcpServer();
    const client = new HttpMcpClient({ url: "https://mcp.example/mcp", fetchImpl });
    await client.listTools({ Authorization: "Bearer token" });
    const result = await client.callTool("read", { path: "x" }, { Authorization: "Bearer token" });
    expect(result).toEqual({ content: [{ type: "text", text: "called" }] });
    // One initialize for both operations; every later call carries sess-1.
    expect(requests.filter((request) => request.method === "initialize")).toHaveLength(1);
    expect(requests.map((request) => request.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call",
    ]);
    expect(requests.slice(2).every((request) => request.sessionId === "sess-1")).toBe(true);
  });

  it("re-initializes once when the server drops the session with a 404", async () => {
    let calls = 0;
    let session = "sess-1";
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      const headers = new Headers(init?.headers);
      if (body.method === "initialize") {
        calls += 1;
        session = calls === 1 ? "sess-1" : "sess-2";
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), { headers: { "Mcp-Session-Id": session } });
      }
      if (body.method === "notifications/initialized") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", result: {} }));
      }
      if (body.method === "tools/call") {
        if (headers.get("Mcp-Session-Id") === "sess-1") {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "Session not found" } }), { status: 404 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "called" }] } }));
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "unknown" } }));
    }) as typeof fetch;
    const client = new HttpMcpClient({ url: "https://mcp.example/mcp", fetchImpl });
    const result = await client.callTool("read", { path: "x" });
    expect(result).toEqual({ content: [{ type: "text", text: "called" }] });
    expect(calls).toBe(2);
  });

  it("does not retry a genuine tool error as a session expiry", async () => {
    let initializes = 0;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string; id?: number };
      if (body.method === "initialize") {
        initializes += 1;
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }), { headers: { "Mcp-Session-Id": "s" } });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "Tool exploded" } }));
    }) as typeof fetch;
    const client = new HttpMcpClient({ url: "https://mcp.example/mcp", fetchImpl });
    await expect(client.callTool("boom", {})).rejects.toThrow("Tool exploded");
    expect(initializes).toBe(1);
  });
});

describe("authHeaders", () => {
  it("sends Bearer by default and the named header for API-key auth", () => {
    expect(authHeaders(null)).toEqual({});
    expect(authHeaders("tok")).toEqual({ Authorization: "Bearer tok" });
    expect(authHeaders("tok", "x-api-key")).toEqual({ "x-api-key": "tok" });
    expect(authHeaders("tok", "  ")).toEqual({ Authorization: "Bearer tok" });
  });
});

describe("callStdioTool", () => {
  const base = {
    id: "notes",
    command: "notes-mcp",
    args: [],
    env: {},
    name: "read",
    arguments: { path: "x" },
  };

  it("restarts the process and retries once when it is not running", async () => {
    const seen: string[] = [];
    let started = 0;
    const start = async () => {
      started += 1;
    };
    const request = (async (_id: string, message: Record<string, unknown>) => {
      seen.push(String(message.method));
      if (seen.length === 1) throw new Error("That stdio server is not running.");
      if (message.method === "tools/call") return { result: { content: [{ type: "text", text: "ok" }] } };
      return { result: {} };
    }) as (id: string, message: Record<string, unknown>) => Promise<unknown>;
    const response = await callStdioTool({ ...base, start, request });
    expect(response).toEqual({ result: { content: [{ type: "text", text: "ok" }] } });
    expect(started).toBe(1);
    expect(seen).toEqual(["tools/call", "initialize", "tools/call"]);
  });

  it("does not restart for a genuine tool error", async () => {
    let started = 0;
    const start = async () => {
      started += 1;
    };
    const request = (async () => {
      throw new Error("Tool exploded");
    }) as (id: string, message: Record<string, unknown>) => Promise<unknown>;
    await expect(callStdioTool({ ...base, start, request })).rejects.toThrow("Tool exploded");
    expect(started).toBe(0);
  });
});
