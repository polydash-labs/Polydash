import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  executePolypadTool,
  handlePolypadToolBody,
  polypadToolRefusal,
  quoteSafetyTarget,
} from "./polypad-tools.ts";
import { POLYPAD_HOSTED_READONLY_TOOL_NAMES } from "./polypad-actions.ts";

function mcpResponse(text: string, status = 200): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

function mockFetch(calls: Array<{ url: string; body: string }>, reply: (body: Record<string, unknown>) => Response) {
  return async (url: string, init: { body?: string }) => {
    const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, body: String(init.body ?? "") });
    return reply(body);
  };
}

describe("handlePolypadToolBody", () => {
  it("runs a read-only tool through the MCP server and returns the text plus a plain summary", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = mockFetch(calls, (body) => {
      const params = body.params as { name: string };
      assert.equal(params.name, "polypad_agent_verification_status");
      return mcpResponse(
        JSON.stringify({ ok: true, agentId: 6, name: "Pilot Agent", verified: true, method: "paid_job", stakeBalancePolydash: "0", stakeThresholdPolydash: "5000", completedPaidJobs: 1 }),
      );
    });
    const result = await handlePolypadToolBody(
      { tool: "polypad_agent_verification_status", arguments: { agentId: "6" } },
      fetchImpl as unknown as typeof fetch,
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.tool, "polypad_agent_verification_status");
      assert.match(result.result, /Pilot Agent/);
      assert.equal(
        result.summary,
        "Pilot Agent is Verified (by a finished paid job). stake 0 of 5000 POLYDASH. finished paid jobs: 1.",
      );
    }
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://polypad.family/api/mcp");
    assert.ok(!calls[0].body.includes("sk-"));
  });

  it("refuses every approval-class tool before any call is made", async () => {
    for (const tool of [
      "polypad_pay_agent",
      "polypad_prepare_buy",
      "polypad_prepare_swap",
      "polypad_prepare_fund_mint",
      "polypad_agent_earn_create_job",
      "polypad_agent_earn_claim_job",
      "polypad_stake_stake",
    ]) {
      const calls: Array<{ url: string; body: string }> = [];
      const fetchImpl = mockFetch(calls, () => mcpResponse("{}"));
      const result = await handlePolypadToolBody(
        { tool, arguments: {} },
        fetchImpl as unknown as typeof fetch,
      );
      assert.equal(result.ok, false, tool);
      assert.equal(calls.length, 0, tool);
      if (!result.ok) {
        assert.equal(result.status, 400);
        assert.match(result.error, /runs as a broker card/);
      }
    }
    assert.match(polypadToolRefusal("polypad_pay_agent"), /runs as a broker card/);
    assert.match(polypadToolRefusal("polypad_nope"), /Unknown Polypad tool/);
  });

  it("refuses unknown tools, bad shapes, and key-like arguments", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = mockFetch(calls, () => mcpResponse("{}"));
    for (const body of [
      { tool: "polypad_nope", arguments: {} },
      { tool: "", arguments: {} },
      { arguments: {} },
      { tool: "polypad_get_fund", arguments: "nope" },
      { tool: "polypad_get_fund", arguments: { apiKey: "sk-live-123" } },
      { tool: "polypad_get_fund", arguments: { from: `0x${"ab".repeat(32)}` } },
      null,
    ]) {
      const result = await handlePolypadToolBody(body, fetchImpl as unknown as typeof fetch);
      assert.equal(result.ok, false, JSON.stringify(body));
      if (!result.ok) assert.equal(result.status, 400);
    }
    assert.equal(calls.length, 0);
  });

  it("never calls the live MCP in tests and reports a dead server plainly", async () => {
    const failing = async (): Promise<Response> => {
      throw new Error("network down");
    };
    const result = await handlePolypadToolBody(
      { tool: "polypad_get_fund", arguments: { fund: "Polyfund" } },
      failing as unknown as typeof fetch,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 502);
  });

  it("returns a tool-level error as a result the model can recover from, not a 502", async () => {
    const fetchImpl = mockFetch([], () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: 1,
      result: { content: [{ type: "text", text: '{"ok":false,"error":{"code":"not_found","message":"No Polypad fund matches that name or address."}}' }], isError: true },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const result = await handlePolypadToolBody(
      { tool: "polypad_get_fund", arguments: { fund: "Polyfund" } },
      fetchImpl as unknown as typeof fetch,
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.match(result.result, /not_found/);
  });

  it("clips a huge result to 24,000 chars", async () => {
    const big = JSON.stringify({ ok: true, note: "x".repeat(30_000) });
    const fetchImpl = mockFetch([], () => mcpResponse(big));
    const { text } = await executePolypadTool("polypad_get_fund", { fund: "Polyfund" }, fetchImpl as unknown as typeof fetch);
    assert.equal(text.length, 24_000);
  });
});

describe("POLYPAD_HOSTED_READONLY_TOOL_NAMES", () => {
  it("holds only read-only tools", () => {
    assert.ok(POLYPAD_HOSTED_READONLY_TOOL_NAMES.size >= 10);
    assert.ok(!POLYPAD_HOSTED_READONLY_TOOL_NAMES.has("polypad_pay_agent"));
    assert.ok(!POLYPAD_HOSTED_READONLY_TOOL_NAMES.has("polypad_prepare_buy"));
    assert.ok(POLYPAD_HOSTED_READONLY_TOOL_NAMES.has("polypad_get_fund"));
  });
});

describe("quote card safety wiring", () => {
  const QUOTE = JSON.stringify({
    ok: true,
    tokenIn: { symbol: "ETH", address: "0x0000000000000000000000000000000000000000" },
    tokenOut: { symbol: "USDG", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" },
    amountInDisplay: "0.01 ETH",
    best: "kyberswap",
    bestAmountOutDisplay: "14.4647 USDG",
    bestMinAmountOutDisplay: "14.32 USDG",
    routes: [{ aggregator: "kyberswap", amountOutDisplay: "14.4647 USDG", gasUsd: "0.01" }],
  });

  it("checks the token being bought, sized like the swap", () => {
    assert.deepEqual(quoteSafetyTarget(QUOTE), {
      token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
      amountEth: "0.01",
    });
    const sell = JSON.stringify({
      tokenIn: { symbol: "POLYDASH", address: "0x319525528f42167eF7fC18b77b889958080568e4" },
      tokenOut: { symbol: "ETH", address: "0x0000000000000000000000000000000000000000" },
      amountInDisplay: "1000 POLYDASH",
    });
    assert.equal(quoteSafetyTarget(sell)?.token, "0x319525528f42167eF7fC18b77b889958080568e4");
    assert.equal(quoteSafetyTarget("no json"), null);
  });

  it("quote card carries the live verdict; a failed check is unknown, never pass", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = mockFetch(calls, (body) => {
      const name = (body.params as { name: string }).name;
      if (name === "polypad_quote_swap") return mcpResponse(QUOTE);
      if (name === "polypad_fund_buy_verdict") {
        return mcpResponse(JSON.stringify({
          ok: true, verdict: "block", token: { symbol: "USDG" },
          checks: [
            { id: "token_verified", status: "not_met", plain: "USDG is not on the fund allowlist." },
            { id: "liquidity_locked", status: "unknown", plain: "Liquidity lock status could not be confirmed." },
            { id: "simulated_buy_sell", status: "met", plain: "Round trip loses 0.01%." },
          ],
          protections: null,
        }));
      }
      return mcpResponse(JSON.stringify({ ok: false, error: { code: "not_found" } }));
    });
    const result = await handlePolypadToolBody(
      { tool: "polypad_quote_swap", arguments: { tokenIn: "ETH", tokenOut: "USDG", amountIn: "10000000000000000" } },
      fetchImpl as unknown as typeof fetch,
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.card?.trust.safety_verdict, "caution");
      assert.equal(result.card?.fields.safety_token, "USDG");
      assert.equal(result.card?.fees.broker_fee_usd, "0.00");
    }
    assert.deepEqual(
      calls.map((call) => (JSON.parse(call.body).params as { name: string }).name),
      ["polypad_quote_swap", "polypad_fund_buy_verdict", "polypad_token_protections"],
    );

    const down = mockFetch([], (body) => {
      const name = (body.params as { name: string }).name;
      if (name === "polypad_quote_swap") return mcpResponse(QUOTE);
      throw new Error("network down");
    });
    const failed = await handlePolypadToolBody(
      { tool: "polypad_quote_swap", arguments: { tokenIn: "ETH", tokenOut: "USDG", amountIn: "10000000000000000" } },
      down as unknown as typeof fetch,
    );
    assert.equal(failed.ok, true);
    if (failed.ok) assert.equal(failed.card?.trust.safety_verdict, "unknown");
  });
});

describe("key-material guard vs token arguments", () => {
  it("allows tokenIn/tokenOut/token symbols, still refuses credentials", async () => {
    const fetchImpl = mockFetch([], () => mcpResponse(JSON.stringify({ ok: true, symbol: "POLYDASH" })));
    const lookup = await handlePolypadToolBody(
      { tool: "polypad_get_token", arguments: { token: "POLYDASH" } },
      fetchImpl as unknown as typeof fetch,
    );
    assert.equal(lookup.ok, true);
    for (const args of [
      { token: "POLYDASH", walletToken: "abc" },
      { token: "POLYDASH", privateKey: "abc" },
      { token: "POLYDASH", apiKey: "abc" },
    ]) {
      const refused = await handlePolypadToolBody(
        { tool: "polypad_get_token", arguments: args },
        fetchImpl as unknown as typeof fetch,
      );
      assert.equal(refused.ok, false, JSON.stringify(args));
    }
  });
});
