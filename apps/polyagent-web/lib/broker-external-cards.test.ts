import assert from "node:assert/strict";
import test from "node:test";
import {
  BROKER_LINK_ACTIONS,
  INFO_CARD_TOOLS,
  buildInfoCard,
  buildLinkCard,
  parseLinkIntent,
} from "./broker-external-cards.ts";
import { approveCard, parseBrokerCard } from "./broker-cards.ts";
import { polypadActionPrompt } from "./polypad-actions.ts";
import { handlePolypadToolBody } from "./polypad-tools.ts";

const NOW = Date.parse("2026-12-14T23:00:00Z");
const JOB_ID = `0x${"b".repeat(64)}`;

test("link catalog covers the external features with exact verified URLs", () => {
  const byId = Object.fromEntries(BROKER_LINK_ACTIONS.map((a) => [a.id, a.url]));
  assert.deepEqual(byId, {
    "agent-wallet-create": "https://polypad.family/agents/create",
    "agent-wallet-controls": "https://polypad.family/agents/wallets",
    "agent-card-account": "https://polypad.family/spending-card",
    "polyagent-credits": "https://polyagent.cloud/credits/pay",
    "polypad-credits": "https://polypad.family/agents/credits",
    "job-deliver-dispute": "https://polypad.family/agents/earn",
  });
  for (const action of BROKER_LINK_ACTIONS) {
    const built = buildLinkCard(action.id, {}, NOW);
    assert.ok(built.ok, action.id);
    if (!built.ok) continue;
    assert.equal(built.card.type, "link");
    assert.equal(built.card.state, "info");
    assert.equal(built.card.fields.link_url, action.url);
    assert.equal(built.card.fees.broker_fee_usd, "0.00");
    assert.ok(parseBrokerCard(JSON.parse(JSON.stringify(built.card))), action.id);
    // Nothing to approve on a link card.
    assert.equal(approveCard(built.card, NOW).ok, false);
  }
});

test("link card rejects unknown ids and bad job ids; job id deep-links", () => {
  assert.equal(buildLinkCard("nope", {}, NOW).ok, false);
  assert.equal(buildLinkCard("https://evil.example", {}, NOW).ok, false);
  assert.equal(buildLinkCard("job-deliver-dispute", { jobId: "0x1234" }, NOW).ok, false);
  const built = buildLinkCard("job-deliver-dispute", { jobId: JOB_ID }, NOW);
  assert.ok(built.ok);
  if (built.ok) {
    assert.equal(built.card.fields.link_url, `https://polypad.family/agents/earn/${JOB_ID}`);
  }
  // A tampered stored link card pointing off-domain fails parse.
  const good = buildLinkCard("agent-card-account", {}, NOW);
  assert.ok(good.ok);
  if (good.ok) {
    const tampered = {
      ...good.card,
      fields: { ...good.card.fields, link_url: "https://evil.example/spending-card" },
    };
    assert.equal(parseBrokerCard(tampered), null);
  }
});

test("link intent routing", () => {
  assert.equal(parseLinkIntent("Create an agent wallet")?.id, "agent-wallet-create");
  assert.equal(parseLinkIntent("Freeze my agent wallet")?.id, "agent-wallet-controls");
  assert.equal(parseLinkIntent("Rotate my agent key")?.id, "agent-wallet-controls");
  assert.equal(parseLinkIntent("Open my Agent Card Account")?.id, "agent-card-account");
  assert.equal(parseLinkIntent("Top up credits")?.id, "polyagent-credits");
  assert.equal(parseLinkIntent("Top up my Polypad credits")?.id, "polypad-credits");
  assert.deepEqual(parseLinkIntent(`Deliver this job ${JOB_ID}`), {
    id: "job-deliver-dispute",
    jobId: JOB_ID,
  });
  assert.equal(parseLinkIntent("How do I freeze a wallet?"), null);
  assert.equal(parseLinkIntent("Write a poem about credits"), null);
});

test("info cards carry only fields the tool returned", () => {
  const card = buildInfoCard(
    "polypad_get_fund",
    JSON.stringify({
      ok: true,
      fund: {
        name: "Polydash Growth Fund",
        symbol: "PDGFUND",
        mintPriceDisplay: "0.01 ETH",
        mintPriceWei: "10000000000000000",
        status: "raising",
        assets: ["polydash"],
      },
    }),
    NOW,
  );
  assert.ok(card);
  assert.equal(card?.type, "info");
  assert.equal(card?.state, "info");
  assert.match(card?.hero ?? "", /Polydash Growth Fund/);
  const rows = Object.fromEntries((card?.detail_rows ?? []).map((r) => [r.label, r.value]));
  assert.equal(rows["Mint Price Display"], "0.01 ETH");
  assert.equal(rows["Mint Price Wei"], undefined);
  assert.ok(parseBrokerCard(JSON.parse(JSON.stringify(card))));
  // Unknown tool, error payload, and empty payload make no card.
  assert.equal(buildInfoCard("polypad_quote_swap", '{"ok":true,"x":1}', NOW), null);
  assert.equal(buildInfoCard("polypad_get_token", '{"ok":false,"error":"nope"}', NOW), null);
  assert.equal(buildInfoCard("polypad_get_token", "no json here", NOW), null);
  assert.ok(Object.keys(INFO_CARD_TOOLS).length >= 16);
});

test("read-only tool results return info cards through the hosted path", async () => {
  const fetchImpl = (async () =>
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                symbol: "POLYDASH",
                priceDisplay: "$0.0012",
                graduated: true,
              }),
            },
          ],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;
  const result = await handlePolypadToolBody(
    { tool: "polypad_get_token", arguments: { token: "POLYDASH" } },
    fetchImpl,
  );
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.card?.type, "info");
    assert.match(result.card?.hero ?? "", /POLYDASH/);
  }
});

test("hosted prompt always offers a card, including external features", () => {
  const prompt = polypadActionPrompt(true);
  assert.match(prompt, /never say you can't do it in chat/);
  assert.match(prompt, /agent-wallet creation, wallet caps\/freeze\/key rotation/i);
  assert.match(prompt, /info cards with the live numbers/);
});
