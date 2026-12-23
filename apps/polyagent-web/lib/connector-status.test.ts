import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { connectorStatusPrompt, parseConnectMarkers, CONNECTOR_CAPABILITIES } from "./connector-status.ts";
import { executeConnectorTool } from "./connector-tools.ts";

const base = { provider: "x", label: "X", capability: CONNECTOR_CAPABILITIES.x };
describe("connector status truthfulness", () => {
  it("connected X: says connected + tools, no marker offer", () => {
    const p = connectorStatusPrompt([{ ...base, configured: true, connected: true, account: "@jon" }]);
    assert.match(p, /X: CONNECTED as @jon/); assert.match(p, /x_timeline/); assert.doesNotMatch(p, /\[\[connect:x\]\] on its own/);
  });
  it("configured but not connected: offers connect marker", () => {
    const p = connectorStatusPrompt([{ ...base, configured: true, connected: false }]);
    assert.match(p, /NOT connected/); assert.match(p, /\[\[connect:x\]\]/);
  });
  it("not configured / google gate off: honest not-set-up, no button", () => {
    const p = connectorStatusPrompt([
      { provider: "instagram", label: "Instagram", configured: false, connected: false, capability: CONNECTOR_CAPABILITIES.instagram },
      { provider: "google", label: "Google", configured: true, hostedEnabled: false, connected: false, capability: CONNECTOR_CAPABILITIES.google },
    ]);
    assert.match(p, /Instagram: NOT SET UP/); assert.match(p, /Google: NOT SET UP/);
  });
  it("markers parse out of reply text", () => {
    const { clean, providers } = parseConnectMarkers("Not yet — tap to connect.\n[[connect:x]]");
    assert.equal(clean, "Not yet — tap to connect."); assert.deepEqual(providers, ["x"]);
  });
});
describe("x tools", () => {
  const fake = (seen: string[]) => async (url: string, init?: RequestInit) => {
    seen.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/users/me")) return new Response(JSON.stringify({ data: { id: "42", username: "jon" } }), { status: 200 });
    return new Response(JSON.stringify({ data: [{ id: "1", text: "hi" }] }), { status: 200 });
  };
  it("timeline + mentions chain me -> id", async () => {
    const seen: string[] = [];
    await executeConnectorTool("x", "x_timeline", {}, "tok", fake(seen) as typeof fetch);
    await executeConnectorTool("x", "x_mentions", {}, "tok", fake(seen) as typeof fetch);
    assert.ok(seen.some((s) => s.includes("/users/42/timelines/reverse_chronological")));
    assert.ok(seen.some((s) => s.includes("/users/42/mentions")));
  });
  it("x_post posts exact text, rejects >280/empty", async () => {
    const seen: string[] = []; let body = "";
    const out = await executeConnectorTool("x", "x_post", { text: "hello poly" }, "tok", (async (url: string, init?: RequestInit) => { seen.push(url); body = String(init?.body); return new Response(JSON.stringify({ data: { id: "9" } }), { status: 201 }); }) as typeof fetch);
    assert.match(seen[0], /\/2\/tweets$/); assert.equal(JSON.parse(body).text, "hello poly"); assert.match(out, /"9"/);
    await assert.rejects(() => executeConnectorTool("x", "x_post", { text: "x".repeat(281) }, "tok", fake([]) as typeof fetch));
    await assert.rejects(() => executeConnectorTool("x", "x_post", { text: "  " }, "tok", fake([]) as typeof fetch));
  });
});
