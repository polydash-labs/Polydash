import { describe, expect, it } from "vitest";
import { callHttpTool } from "./mcp";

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
