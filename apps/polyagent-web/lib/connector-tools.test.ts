import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { connectorToolProvider, executeConnectorTool } from "./connector-tools.ts";
import { buildWebStartUrl } from "./web-connect.ts";
describe("mobile connectors", () => {
  it("start url is full-page redirect to /chat", () => {
    const u = buildWebStartUrl("https://polyagent.cloud", "x", "state1234", "c".repeat(43));
    assert.match(u, /\/api\/oauth\/x\/start/);
    assert.match(u, /web_redirect=https%3A%2F%2Fpolyagent\.cloud%2Fchat/);
  });
  it("x search uses bearer token", async () => {
    let auth = "";
    const out = await executeConnectorTool("x", "x_search_posts", { query: "poly" }, "tok", async (_u, init) => {
      auth = (init?.headers as Record<string,string>).Authorization;
      return new Response(JSON.stringify({ data: [{ text: "hi" }] }), { status: 200 });
    });
    assert.equal(auth, "Bearer tok"); assert.match(out, /hi/);
    assert.equal(connectorToolProvider("x_me"), "x");
  });
});
