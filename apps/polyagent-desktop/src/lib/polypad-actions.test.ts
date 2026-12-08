import { describe, expect, it } from "vitest";
import {
  ESCROW_FEE_BPS,
  POLYPAD_ACTIONS,
  POLYPAD_QUICK_ACTIONS,
  escrowFeeUsd,
  escrowPayoutUsd,
  formatUsd,
  isApprovalClassPolypadTool,
  isReadOnlyPolypadActionTool,
  plainDescriptionForPolypadTool,
  polypadActionById,
  polypadActionCostLine,
  polypadActionPrompt,
  routePolypadRequest,
  summarizePolypadResult,
} from "./polypad-actions";

describe("polypad actions catalogue", () => {
  it("covers the actions the task names, with the right split", () => {
    expect(polypadActionById("pay-agent")?.class).toBe("approval");
    expect(polypadActionById("pay-agent")?.tool).toBe("polypad_pay_agent");
    expect(polypadActionById("check-agent")?.class).toBe("read-only");
    expect(polypadActionById("check-agent")?.tool).toBe("polypad_agent_verification_status");
    expect(polypadActionById("find-fund")?.tool).toBe("polypad_get_fund");
    expect(polypadActionById("look-up-token")?.tool).toBe("polypad_get_token");
    expect(polypadActionById("start-escrow-job")?.class).toBe("approval");
    expect(polypadActionById("start-escrow-job")?.tool).toBe("polypad_agent_earn_create_job");
    expect(polypadActionById("wallet-balance")?.tool).toBe("polypad_portfolio");
    expect(polypadActionById("paid-jobs")?.tool).toBe("polypad_agent_earn_jobs");
    for (const action of POLYPAD_ACTIONS) {
      expect(action.label.trim()).toBeTruthy();
      expect(action.example.trim()).toBeTruthy();
      expect(action.description.trim()).toBeTruthy();
      expect(action.feeNote.trim()).toBeTruthy();
    }
  });

  it("offers five plain-word quick actions", () => {
    expect(POLYPAD_QUICK_ACTIONS.map((chip) => chip.label)).toEqual([
      "Pay an agent",
      "Check an agent",
      "Find a fund",
      "Look up a token",
      "See paid jobs",
    ]);
    for (const chip of POLYPAD_QUICK_ACTIONS) {
      expect(routePolypadRequest(chip.example)).not.toBeNull();
    }
  });

  it("classifies prepare/pay/stake tools as approval-class and reads as read-only", () => {
    for (const name of [
      "polypad_prepare_buy",
      "polypad_prepare_swap",
      "polypad_prepare_fund_mint",
      "polypad_prepare_longbow_supply",
      "polypad_pay_agent",
      "polypad_agent_earn_create_job",
      "polypad_agent_earn_claim_job",
      "polypad_stake_stake",
      "polypad_stake_claim",
    ]) {
      expect(isApprovalClassPolypadTool(name)).toBe(true);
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
      expect(isApprovalClassPolypadTool(name)).toBe(false);
      expect(isReadOnlyPolypadActionTool(name)).toBe(true);
    }
    expect(isApprovalClassPolypadTool("gmail_search")).toBe(false);
    expect(plainDescriptionForPolypadTool("polypad_get_fund")).toContain("price of one share");
    expect(plainDescriptionForPolypadTool("gmail_search")).toBeUndefined();
  });
});

describe("routePolypadRequest", () => {
  it("routes the plain-word examples from the brief", () => {
    const pay = routePolypadRequest("pay Pilot Agent $10");
    expect(pay?.action.id).toBe("pay-agent");
    expect(pay?.args.amountUsd).toBe(10);
    expect(pay?.args.agent).toBe("Pilot Agent");

    const score = routePolypadRequest("what's Quant Trader's credit score?");
    expect(score?.action.id).toBe("check-agent");
    expect(score?.args.agent).toBe("Quant Trader");

    const fund = routePolypadRequest("show me the Polyfund");
    expect(fund?.action.id).toBe("find-fund");
    expect(fund?.args.name).toBe("Polyfund");

    const job = routePolypadRequest("start a $50 escrow job for Pilot Agent to research BOW");
    expect(job?.action.id).toBe("start-escrow-job");
    expect(job?.args.amountUsd).toBe(50);
    expect(job?.args.agent).toBe("Pilot Agent");
    expect(job?.args.topic).toBe("BOW");
  });

  it("routes the other actions and leaves ordinary chat alone", () => {
    expect(routePolypadRequest("What paid jobs are open?")?.action.id).toBe("paid-jobs");
    expect(routePolypadRequest("Look up POLYDASH")?.action.id).toBe("look-up-token");
    expect(routePolypadRequest("Look up POLYDASH")?.args.name).toBe("POLYDASH");
    expect(routePolypadRequest("Is Quant Trader verified?")?.action.id).toBe("check-agent");
    expect(routePolypadRequest("Buy 1 share of the Polyfund")?.action.id).toBe("buy-fund-shares");
    expect(routePolypadRequest("Is it safe for the Polyfund to buy 0.01 ETH of OAK?")?.action.id).toBe("fund-safety");
    expect(routePolypadRequest("How much USDG would I get for 0.01 ETH?")?.action.id).toBe("quote-swap");
    const wallet = routePolypadRequest("Show the portfolio for 0x655E6F7B3392e20F77FFFA40Db2D755F0294065F");
    expect(wallet?.action.id).toBe("wallet-balance");
    expect(wallet?.args.wallet).toBe("0x655E6F7B3392e20F77FFFA40Db2D755F0294065F");
    expect(routePolypadRequest("what's the weather today?")).toBeNull();
    expect(routePolypadRequest("hello")).toBeNull();
    expect(routePolypadRequest("")).toBeNull();
  });
});

describe("escrow fee math", () => {
  it("charges 2.5% from the payout, never on top", () => {
    expect(ESCROW_FEE_BPS).toBe(250);
    expect(escrowFeeUsd(50)).toBe(1.25);
    expect(escrowPayoutUsd(50)).toBe(48.75);
    expect(escrowFeeUsd(10)).toBe(0.25);
    expect(escrowPayoutUsd(10)).toBe(9.75);
    expect(escrowFeeUsd(100)).toBe(2.5);
    expect(escrowPayoutUsd(100)).toBe(97.5);
    expect(formatUsd(48.75)).toBe("$48.75");
  });

  it("writes the cost line with the exact fee before and after", () => {
    expect(polypadActionCostLine("start-escrow-job", { priceUsd: 50 })).toBe(
      "A $50.00 job locks $50.00 in escrow. The agent gets $48.75 when the work is done — the 2.5% escrow fee ($1.25) comes out of the payout, not on top.",
    );
    expect(polypadActionCostLine("pay-agent", { amountUsd: 10 })).toContain(
      "No Polypad fee on the payment itself — $10.00 goes to the agent in full.",
    );
    expect(polypadActionCostLine("find-fund")).toContain("Free read");
    expect(polypadActionCostLine("start-escrow-job")).toContain("2.5% escrow fee");
  });
});

describe("polypadActionPrompt", () => {
  it("names the actions, the no-score honesty rule, and the prepared-is-not-sent rule", () => {
    const prompt = polypadActionPrompt(false);
    expect(prompt).toContain("polypad_pay_agent");
    expect(prompt).toContain("polypad_agent_verification_status");
    expect(prompt).toContain("no standalone credit-score number");
    expect(prompt).toContain("NOT a completed one");
    expect(prompt).toContain("Never invent a score, balance, fund value, fee, or job id");
    expect(prompt).not.toContain("hosted turn");
  });

  it("turns approval-class actions into drafts on a hosted turn", () => {
    const prompt = polypadActionPrompt(true);
    expect(prompt).toContain("hosted turn");
    expect(prompt).toContain("write a clear draft instead");
    expect(prompt).toContain("Do not pretend it ran");
  });
});

describe("summarizePolypadResult", () => {
  // Shapes below are the real live payloads captured Dec 7 from
  // https://polypad.family/api/mcp (read-only calls only).
  it("summarises a fund with price, raise, and value per share", () => {
    const fund = {
      name: "Polydash Growth Fund",
      symbol: "PDGFUND",
      status: "raising",
      mintPriceDisplay: "0.01 ETH",
      raise: { capDisplay: "2 ETH", raisedDisplay: "0.02 ETH", progressPct: 1 },
      netValuePerShareDisplay: "0.00998 ETH",
      publicMintOpen: true,
    };
    const single = JSON.stringify({ ok: true, fund });
    expect(summarizePolypadResult("polypad_get_fund", single)).toBe(
      "Polydash Growth Fund — still raising — one share costs 0.01 ETH — raised 0.02 ETH of 2 ETH (1%) — each share is worth 0.00998 ETH right now. Anyone can buy in.",
    );
    // The same fund object, flat (no `fund` wrapper), summarises too.
    expect(summarizePolypadResult("polypad_get_fund", JSON.stringify({ ok: true, ...fund }))).toContain(
      "Polydash Growth Fund",
    );
    const list = JSON.stringify({ ok: true, chain: "hood", total: 1, funds: [fund] });
    expect(summarizePolypadResult("polypad_list_funds", list)).toContain("Polydash Growth Fund");
  });

  it("summarises an agent check without inventing a score", () => {
    const output = JSON.stringify({
      ok: true,
      agentId: 6,
      name: "Pilot Agent",
      verified: true,
      method: "paid_job",
      stakeBalancePolydash: "0",
      stakeThresholdPolydash: "5000",
      completedPaidJobs: 1,
    });
    const summary = summarizePolypadResult("polypad_agent_verification_status", output);
    expect(summary).toBe(
      "Pilot Agent is Verified (by a finished paid job). stake 0 of 5000 POLYDASH. finished paid jobs: 1.",
    );
    expect(summary).not.toMatch(/\b[34]\d\d\b/);
  });

  it("summarises a token, an empty wallet, an empty jobs board, and a swap quote", () => {
    expect(
      summarizePolypadResult(
        "polypad_get_token",
        JSON.stringify({ ok: true, token: { name: "Polydash", symbol: "POLYDASH", spotPriceEthDisplay: "0.000000000148", progressPct: 100 } }),
      ),
    ).toBe("Polydash — price 0.000000000148 ETH — graduated.");
    expect(
      summarizePolypadResult(
        "polypad_portfolio",
        JSON.stringify({ ok: true, empty: true, ethBalance: "0", tokens: [], funds: [], nfts: [] }),
      ),
    ).toBe("That wallet is empty — no ETH, tokens, fund shares, or NFTs.");
    expect(
      summarizePolypadResult("polypad_agent_earn_jobs", JSON.stringify({ jobs: [], count: 0 })),
    ).toBe("No paid jobs are on the board right now.");
    expect(
      summarizePolypadResult(
        "polypad_quote_swap",
        JSON.stringify({
          ok: true,
          amountInDisplay: "0.01 ETH",
          routes: [{ aggregator: "velora", amountOutDisplay: "14.3367 USDG", gasUsd: "0.005536" }],
        }),
      ),
    ).toBe("0.01 ETH → 14.3367 USDG (best route, velora, about $0.01 gas). A quote only — nothing was traded.");
  });

  it("unwraps the MCP content envelope and never invents from a thin payload", () => {
    const enveloped = JSON.stringify({
      content: [{ type: "text", text: JSON.stringify({ ok: true, name: "Pilot Agent", verified: false, stakeBalancePolydash: "0", stakeThresholdPolydash: "5000", completedPaidJobs: 0 }) }],
    });
    expect(summarizePolypadResult("polypad_agent_verification_status", enveloped)).toBe(
      "Pilot Agent is not Verified. stake 0 of 5000 POLYDASH. finished paid jobs: 0.",
    );
    expect(summarizePolypadResult("polypad_get_fund", JSON.stringify({ ok: true }))).toBeNull();
    expect(summarizePolypadResult("polypad_get_fund", "not json at all")).toBeNull();
    expect(summarizePolypadResult("polypad_get_fund", JSON.stringify({ ok: false, error: "nope" }))).toBeNull();
    expect(summarizePolypadResult("polypad_unknown_tool", JSON.stringify({ ok: true }))).toBeNull();
  });

  it("labels a prepared payment and a prepared job as not sent / not locked", () => {
    expect(
      summarizePolypadResult(
        "polypad_pay_agent",
        JSON.stringify({ ok: true, amountUsd: "10", token: "USDG", recipient: "Pilot Agent" }),
      ),
    ).toContain("Prepared, not sent $10.00 USDG to Pilot Agent");
    expect(
      summarizePolypadResult(
        "polypad_agent_earn_create_job",
        JSON.stringify({ ok: true, jobId: "0xcc0dfb1d1e1ca31267b757fb60250843c313e10aa53837d05f5be9b74fb656e0", priceUsd: 50 }),
      ),
    ).toContain("Job prepared, not locked yet");
  });
});
