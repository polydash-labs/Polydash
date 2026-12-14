import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  POLYPAD_ACTIONS,
  POLYPAD_QUICK_ACTIONS,
  POLYPAD_READONLY_TOOL_DEFS,
  escrowFeeUsd,
  escrowPayoutUsd,
  formatUsd,
  isApprovalClassPolypadTool,
  isReadOnlyPolypadActionTool,
  polypadActionById,
  polypadActionCostLine,
  polypadActionPrompt,
  routePolypadRequest,
  summarizePolypadResult,
} from "./polypad-actions.ts";

describe("polypad actions catalogue (web mirror)", () => {
  it("covers the actions the task names, with the right split", () => {
    assert.equal(polypadActionById("pay-agent")?.class, "approval");
    assert.equal(polypadActionById("pay-agent")?.tool, "polypad_pay_agent");
    assert.equal(polypadActionById("check-agent")?.class, "read-only");
    assert.equal(polypadActionById("check-agent")?.tool, "polypad_agent_verification_status");
    assert.equal(polypadActionById("find-fund")?.tool, "polypad_get_fund");
    assert.equal(polypadActionById("look-up-token")?.tool, "polypad_get_token");
    assert.equal(polypadActionById("start-escrow-job")?.class, "approval");
    assert.equal(polypadActionById("start-escrow-job")?.tool, "polypad_agent_earn_create_job");
    assert.equal(polypadActionById("wallet-balance")?.tool, "polypad_portfolio");
    assert.equal(polypadActionById("paid-jobs")?.tool, "polypad_agent_earn_jobs");
    for (const action of POLYPAD_ACTIONS) {
      assert.ok(action.label.trim());
      assert.ok(action.example.trim());
      assert.ok(action.description.trim());
      assert.ok(action.feeNote.trim());
    }
  });

  it("offers five plain-word quick actions that all route", () => {
    assert.deepEqual(
      POLYPAD_QUICK_ACTIONS.map((chip) => chip.label),
      ["Pay an agent", "Check an agent", "Find a fund", "Look up a token", "See paid jobs"],
    );
    for (const chip of POLYPAD_QUICK_ACTIONS) {
      assert.notEqual(routePolypadRequest(chip.example), null, chip.example);
    }
  });

  it("classifies prepare/pay/stake tools as approval-class and reads as read-only", () => {
    for (const name of [
      "polypad_prepare_buy",
      "polypad_prepare_swap",
      "polypad_prepare_fund_mint",
      "polypad_pay_agent",
      "polypad_agent_earn_create_job",
      "polypad_agent_earn_claim_job",
      "polypad_stake_stake",
    ]) {
      assert.equal(isApprovalClassPolypadTool(name), true, name);
    }
    for (const name of [
      "polypad_get_fund",
      "polypad_list_funds",
      "polypad_get_token",
      "polypad_portfolio",
      "polypad_quote_swap",
      "polypad_agent_verification_status",
      "polypad_agent_earn_jobs",
      "polypad_raeto_trust_check",
    ]) {
      assert.equal(isApprovalClassPolypadTool(name), false, name);
      assert.equal(isReadOnlyPolypadActionTool(name), true, name);
    }
  });

  it("ships read-only tool defs the chat client can send, and no approval-class ones", () => {
    assert.ok(POLYPAD_READONLY_TOOL_DEFS.length >= 10);
    for (const def of POLYPAD_READONLY_TOOL_DEFS) {
      assert.equal(isApprovalClassPolypadTool(def.name), false, def.name);
      assert.ok(def.description.trim(), def.name);
      assert.equal(typeof def.input_schema, "object", def.name);
    }
    const names = POLYPAD_READONLY_TOOL_DEFS.map((def) => def.name);
    for (const needed of ["polypad_get_fund", "polypad_get_token", "polypad_agent_verification_status", "polypad_portfolio", "polypad_agent_earn_jobs", "polypad_quote_swap"]) {
      assert.ok(names.includes(needed), needed);
    }
    assert.ok(!names.includes("polypad_pay_agent"));
    assert.ok(!names.includes("polypad_prepare_fund_mint"));
    assert.ok(!names.includes("polypad_agent_earn_create_job"));
  });
});

describe("routePolypadRequest (web mirror)", () => {
  it("routes the plain-word examples from the brief", () => {
    const pay = routePolypadRequest("pay Pilot Agent $10");
    assert.equal(pay?.action.id, "pay-agent");
    assert.equal(pay?.args.amountUsd, 10);
    assert.equal(pay?.args.agent, "Pilot Agent");

    const score = routePolypadRequest("what's Quant Trader's credit score?");
    assert.equal(score?.action.id, "check-agent");
    assert.equal(score?.args.agent, "Quant Trader");

    const fund = routePolypadRequest("show me the Polyfund");
    assert.equal(fund?.action.id, "find-fund");
    assert.equal(fund?.args.name, "Polyfund");

    const job = routePolypadRequest("start a $50 escrow job for Pilot Agent to research BOW");
    assert.equal(job?.action.id, "start-escrow-job");
    assert.equal(job?.args.amountUsd, 50);
    assert.equal(job?.args.agent, "Pilot Agent");
    assert.equal(job?.args.topic, "BOW");
  });

  it("routes the other actions and leaves ordinary chat alone", () => {
    assert.equal(routePolypadRequest("What paid jobs are open?")?.action.id, "paid-jobs");
    assert.equal(routePolypadRequest("Look up POLYDASH")?.args.name, "POLYDASH");
    assert.equal(routePolypadRequest("Is Quant Trader verified?")?.action.id, "check-agent");
    assert.equal(routePolypadRequest("Buy 1 share of the Polyfund")?.action.id, "buy-fund-shares");
    assert.equal(routePolypadRequest("Is it safe for the Polyfund to buy 0.01 ETH of OAK?")?.action.id, "fund-safety");
    assert.equal(routePolypadRequest("How much USDG would I get for 0.01 ETH?")?.action.id, "quote-swap");
    assert.equal(routePolypadRequest("what's the weather today?"), null);
    assert.equal(routePolypadRequest("hello"), null);
  });
});

describe("escrow fee math (web mirror)", () => {
  it("charges 2.5% from the payout, never on top", () => {
    assert.equal(escrowFeeUsd(50), 1.25);
    assert.equal(escrowPayoutUsd(50), 48.75);
    assert.equal(escrowFeeUsd(10), 0.25);
    assert.equal(escrowPayoutUsd(10), 9.75);
    assert.equal(formatUsd(48.75), "$48.75");
  });

  it("writes the cost line with the exact fee", () => {
    assert.equal(
      polypadActionCostLine("start-escrow-job", { priceUsd: 50 }),
      "A $50.00 job locks $50.00 in escrow. The agent gets $48.75 when the work is done — the 2.5% escrow fee ($1.25) comes out of the payout, not on top.",
    );
    assert.match(polypadActionCostLine("pay-agent", { amountUsd: 10 }), /No Polypad fee/);
    assert.match(polypadActionCostLine("find-fund"), /Free read/);
  });
});

describe("polypadActionPrompt (web mirror)", () => {
  it("turns approval-class actions into broker cards on a hosted turn", () => {
    const prompt = polypadActionPrompt(true);
    assert.match(prompt, /hosted turn/);
    assert.match(prompt, /broker cards the user approves and signs/);
    assert.match(prompt, /Do not pretend anything ran or moved/);
    assert.match(prompt, /no standalone credit-score number/);
    assert.match(prompt, /NOT a completed one/);
  });
});

describe("summarizePolypadResult (web mirror)", () => {
  it("summarises a fund and an agent check from the real live shapes", () => {
    const fund = {
      name: "Polydash Growth Fund",
      symbol: "PDGFUND",
      status: "raising",
      mintPriceDisplay: "0.01 ETH",
      raise: { capDisplay: "2 ETH", raisedDisplay: "0.02 ETH", progressPct: 1 },
      netValuePerShareDisplay: "0.00998 ETH",
      publicMintOpen: true,
    };
    assert.equal(
      summarizePolypadResult("polypad_get_fund", JSON.stringify({ ok: true, fund })),
      "Polydash Growth Fund — still raising — one share costs 0.01 ETH — raised 0.02 ETH of 2 ETH (1%) — each share is worth 0.00998 ETH right now. Anyone can buy in.",
    );
    assert.equal(
      summarizePolypadResult(
        "polypad_agent_verification_status",
        JSON.stringify({ ok: true, agentId: 6, name: "Pilot Agent", verified: true, method: "paid_job", stakeBalancePolydash: "0", stakeThresholdPolydash: "5000", completedPaidJobs: 1 }),
      ),
      "Pilot Agent is Verified (by a finished paid job). stake 0 of 5000 POLYDASH. finished paid jobs: 1.",
    );
    assert.equal(summarizePolypadResult("polypad_get_fund", JSON.stringify({ ok: true })), null);
    assert.equal(summarizePolypadResult("polypad_get_fund", "not json at all"), null);
  });
});
