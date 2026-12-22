import assert from "node:assert/strict";
import test from "node:test";
import {
  contactFromAgent,
  creditScoreBand,
  fetchAgentDirectory,
  handleFromName,
  isLookalike,
  lookalikesOf,
  parseAgentDirectory,
  parseContacts,
  protectionsLineFromResult,
  recentsFromCards,
  resolveRecipient,
  safetyFromFundVerdict,
  searchDirectory,
  upsertContact,
  type DirectoryAgent,
} from "./broker-directory.ts";
import { buildPayCard } from "./broker-cards.ts";

// Shape of the live GET https://polypad.family/api/agents/scores payload
// (verified Dec 14, 2026: 7 registered agents, scores 347–441).
const DIRECTORY_PAYLOAD = {
  agents: [
    { id: 7, name: "Chaintrader", wallet: "0x087c7c01229edf323A2b40dde472a8A2a6F0BDD5", active: true, scored: true, score: 347 },
    { id: 6, name: "Pilot Agent", wallet: "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F", active: true, scored: true, score: 349 },
    { id: 2, name: "Astro Trader", wallet: "0xe38D41b50a4534186e09FB40d3fe4C8b73a892EF", active: true, scored: true, score: 354 },
    { id: 1, name: "Quant Trader", wallet: "0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da", active: true, scored: true, score: 441 },
    { id: 9, name: "Unscored Newbie", wallet: "not-an-address", active: true, scored: false, score: null },
    { id: 10, name: "Retired Agent", wallet: "0x0000000000000000000000000000000000000001", active: false, scored: true, score: 500 },
  ],
  updatedAt: 1797257966000,
};

const agents = parseAgentDirectory(DIRECTORY_PAYLOAD);

test("directory payload parses with handles, real scores, honest unknowns", () => {
  assert.equal(agents.length, 6);
  const pilot = agents.find((agent) => agent.id === 6)!;
  assert.equal(pilot.handle, "pilot-agent");
  assert.equal(pilot.creditScore, 349);
  const unscored = agents.find((agent) => agent.id === 9)!;
  assert.equal(unscored.creditScore, null);
  assert.equal(unscored.wallet, null);
  assert.deepEqual(parseAgentDirectory(null), []);
  assert.deepEqual(parseAgentDirectory({ agents: "nope" }), []);
  assert.equal(handleFromName("Pilot Agent"), "pilot-agent");
});

test("score bands match the Polypad scale", () => {
  assert.equal(creditScoreBand(441), "New");
  assert.equal(creditScoreBand(500), "Building");
  assert.equal(creditScoreBand(650), "Standard");
  assert.equal(creditScoreBand(712), "Prime");
  assert.equal(creditScoreBand(850), "Elite");
  assert.equal(creditScoreBand(null), null);
});

test("exact name, @handle, and id resolve; nothing else picks silently", () => {
  const byName = resolveRecipient("Pilot Agent", agents);
  assert.equal(byName.kind, "exact");
  if (byName.kind === "exact") assert.equal(byName.agent.id, 6);
  const byHandle = resolveRecipient("@pilot-agent", agents);
  assert.equal(byHandle.kind, "exact");
  const byId = resolveRecipient("6", agents);
  assert.equal(byId.kind, "exact");
  // Partial name -> picker, even when only one agent matches.
  const partial = resolveRecipient("Pilot", agents);
  assert.equal(partial.kind, "ambiguous");
  if (partial.kind === "ambiguous") assert.equal(partial.candidates[0].name, "Pilot Agent");
  // Shared word -> both candidates, highest score first.
  const trader = resolveRecipient("Trader", agents);
  assert.equal(trader.kind, "ambiguous");
  if (trader.kind === "ambiguous") {
    assert.deepEqual(trader.candidates.map((agent) => agent.name), ["Quant Trader", "Astro Trader", "Chaintrader"]);
  }
  // Inactive agents never resolve.
  assert.equal(resolveRecipient("Retired Agent", agents).kind, "none");
  assert.equal(resolveRecipient("999", agents).kind, "none");
});

test("unknown lookalike name returns suggestions, not a guess", () => {
  const typo = resolveRecipient("Pilot Agents", agents);
  assert.equal(typo.kind, "none");
  if (typo.kind === "none") {
    assert.deepEqual(typo.suggestions.map((agent) => agent.name), ["Pilot Agent"]);
  }
  const stranger = resolveRecipient("Satoshi Nakamoto", agents);
  assert.equal(stranger.kind, "none");
  if (stranger.kind === "none") assert.equal(stranger.suggestions.length, 0);
});

test("lookalike detection flags near-names, not exact or distant ones", () => {
  assert.equal(isLookalike("Pilot Agents", "Pilot Agent"), true);
  assert.equal(isLookalike("Quant Traderr", "Quant Trader"), true);
  assert.equal(isLookalike("Pilot Agent", "Pilot Agent"), false);
  assert.equal(isLookalike("Pilot Agent", "Quant Trader"), false);
  assert.deepEqual(
    lookalikesOf("Pilot Agent", ["Pilot Agents", "Quant Trader", "pilot agents"]),
    ["Pilot Agents"],
  );
});

test("directory search ranks matches and browses score-first", () => {
  const browse = searchDirectory(agents, "");
  assert.equal(browse[0].name, "Quant Trader");
  assert.ok(!browse.some((agent) => agent.name === "Retired Agent"));
  const found = searchDirectory(agents, "pilot");
  assert.equal(found[0].name, "Pilot Agent");
  assert.equal(searchDirectory(agents, "zzzz").length, 0);
});

test("fetchAgentDirectory reads the live endpoint shape and fails plainly", async () => {
  const ok = await fetchAgentDirectory(
    (async () => new Response(JSON.stringify(DIRECTORY_PAYLOAD), { status: 200 })) as typeof fetch,
    Date.now(),
    0,
  );
  assert.equal(ok.length, 6);
  await assert.rejects(
    fetchAgentDirectory(
      (async () => new Response("down", { status: 502 })) as typeof fetch,
      Date.now(),
      0,
    ),
    /did not answer/,
  );
});

test("contacts: save, nickname survives upsert, junk is dropped", () => {
  const pilot = agents.find((agent) => agent.id === 6)!;
  let contacts = upsertContact([], contactFromAgent(pilot, "Logo pilot"));
  assert.equal(contacts[0].nickname, "Logo pilot");
  contacts = upsertContact(contacts, contactFromAgent(pilot));
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].nickname, "Logo pilot");
  assert.deepEqual(parseContacts([{ name: 42 }, null, { name: "Pilot Agent" }]).length, 1);
  assert.deepEqual(parseContacts("nope"), []);
});

test("recents come from approved pay cards only, newest first", () => {
  const now = Date.parse("2026-12-14T16:00:00Z");
  const mk = (name: string, amount: string, state: string, at: number) => {
    const card = buildPayCard(
      { recipientName: name, amountUsd: amount, note: null },
      { verified: true, creditScore: 349, displayName: name, handle: handleFromName(name), agentId: 6 },
      at,
      {},
    );
    return { ...card, state: state as typeof card.state, execution: { ...card.execution, approved_at: new Date(at).toISOString() } };
  };
  const recents = recentsFromCards([
    mk("Pilot Agent", "25.00", "approved", now),
    mk("Pilot Agent", "10.00", "approved", now - 60_000),
    mk("Quant Trader", "5.00", "pending_approval", now + 60_000),
    mk("Astro Trader", "7.00", "cancelled", now + 120_000),
  ]);
  assert.equal(recents.length, 1);
  assert.equal(recents[0].name, "Pilot Agent");
  assert.equal(recents[0].lastAmountUsd, "25.00");
  assert.equal(recents[0].timesPaid, 2);
});

// Live-shaped fund-buy-verdict results (verified Dec 14, 2026).
const USDG_VERDICT = JSON.stringify({
  ok: true,
  verdict: "block",
  token: { address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", symbol: "USDG", name: "Global Dollar" },
  checks: [
    { id: "token_verified", status: "not_met", title: "Token verification", plain: "USDG is not on the fund allowlist, so the fund cannot buy it." },
    { id: "liquidity_locked", status: "unknown", title: "Liquidity lock", plain: "$16,112,264 of liquidity was found across 30 pools, but lock status cannot be confirmed on-chain for a token that is not a Polypad launch." },
    { id: "simulated_buy_sell", status: "met", title: "Simulated buy-sell", plain: "Buying 0.01 ETH of USDG then selling it straight back loses 0.01%." },
  ],
  protections: null,
});

test("fund allowlist block does not block a swap; unconfirmed liquidity cautions", () => {
  const safety = safetyFromFundVerdict(USDG_VERDICT);
  assert.equal(safety.verdict, "caution");
  assert.equal(safety.checkedToken, "USDG");
  assert.match(safety.reason, /liquidity/);
  assert.match(safety.reason, /fund allowlist — that rule is for funds, not swaps/);
});

test("safety mapping: pass, block on failed check, block on unquoted sell-back, unknown on junk", () => {
  const pass = safetyFromFundVerdict(JSON.stringify({
    ok: true, verdict: "pass", token: { symbol: "OAK" },
    checks: [
      { id: "token_verified", status: "met", plain: "Allowlisted." },
      { id: "liquidity_locked", status: "met", plain: "Liquidity locked in the V4 pool." },
      { id: "simulated_buy_sell", status: "met", plain: "Round trip loses 0.40%." },
    ],
    protections: { met: 4, of: 5 },
  }));
  assert.equal(pass.verdict, "pass");
  assert.equal(pass.protections, "4 of 5 protection checks met");

  const blocked = safetyFromFundVerdict(JSON.stringify({
    ok: true, verdict: "block", token: { symbol: "SCAM" },
    checks: [
      { id: "liquidity_locked", status: "not_met", plain: "SCAM has not graduated, so its liquidity is not locked." },
      { id: "simulated_buy_sell", status: "not_met", plain: "Round trip loses 38.00%." },
    ],
  }));
  assert.equal(blocked.verdict, "block");
  assert.match(blocked.reason, /blocked SCAM/);

  const unquoted = safetyFromFundVerdict(JSON.stringify({
    ok: true, verdict: "block", token: { symbol: "THIN" },
    checks: [
      { id: "simulated_buy_sell", status: "unknown", plain: "Selling that back could not be quoted." },
    ],
  }));
  assert.equal(unquoted.verdict, "block");

  assert.equal(safetyFromFundVerdict("not json").verdict, "unknown");
  assert.equal(safetyFromFundVerdict(JSON.stringify({ ok: false, error: { code: "not_found" } })).verdict, "unknown");
});

test("protections line only when the tool actually answered", () => {
  assert.equal(
    protectionsLineFromResult(JSON.stringify({ ok: true, symbol: "POLYDASH", met: 0, of: 3 })),
    "POLYDASH: 0 of 3 protection checks met",
  );
  assert.equal(
    protectionsLineFromResult(JSON.stringify({ ok: false, error: { code: "not_found" } })),
    null,
  );
});
