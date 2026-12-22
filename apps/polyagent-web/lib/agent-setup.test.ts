import assert from "node:assert/strict";
import test from "node:test";
import {
  agentCreateUrl,
  buildAgentRegisteredCard,
  buildAgentSetupCard,
  nameStatus,
  parseAgentSetupIntent,
  validateAgentSetup,
} from "./agent-setup.ts";
import { parseBrokerCard } from "./broker-cards.ts";
import type { DirectoryAgent } from "./broker-directory.ts";

const NOW = Date.parse("2026-12-14T22:00:00Z");
const PILOT: DirectoryAgent = {
  id: 6,
  name: "Pilot Agent",
  handle: "pilot-agent",
  wallet: "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F",
  active: true,
  creditScore: 349,
  verified: true,
};

test("parses plain agent-setup asks, with name/job/rate when given", () => {
  assert.deepEqual(parseAgentSetupIntent("Set up an agent"), { name: null, does: null, rateUsd: null });
  assert.deepEqual(
    parseAgentSetupIntent("Set up an agent named Scout that researches tokens"),
    { name: "Scout", does: "researches tokens", rateUsd: null },
  );
  assert.deepEqual(
    parseAgentSetupIntent("Create an agent called DataBot that writes reports $25 per job"),
    { name: "DataBot", does: "writes reports", rateUsd: "25.00" },
  );
  assert.deepEqual(parseAgentSetupIntent("I want to register my agent"), {
    name: null,
    does: null,
    rateUsd: null,
  });
  assert.equal(parseAgentSetupIntent("Create an agent Scout")?.name, "Scout");
});

test("never hijacks pay/hire/fund or ordinary chat", () => {
  assert.equal(parseAgentSetupIntent("Pay Pilot Agent $25"), null);
  assert.equal(parseAgentSetupIntent("Hire Pilot Agent $50 to write a report"), null);
  assert.equal(parseAgentSetupIntent("What should your agent do?"), null);
  assert.equal(parseAgentSetupIntent("Tell me about agents"), null);
});

test("validation is plain-language", () => {
  assert.match(validateAgentSetup({ name: "", does: "", rateUsd: "" })!, /name/);
  assert.match(validateAgentSetup({ name: "Scout!", does: "", rateUsd: "" })!, /letters/);
  assert.match(validateAgentSetup({ name: "Scout", does: "", rateUsd: "abc" })!, /dollar/);
  assert.equal(validateAgentSetup({ name: "Scout", does: "research", rateUsd: "25" }), null);
});

test("name status is exact against the directory, unknown when unchecked", () => {
  assert.equal(nameStatus("Pilot Agent", [PILOT]), "taken");
  assert.equal(nameStatus("pilotagent", [PILOT]), "taken");
  assert.equal(nameStatus("Scout", [PILOT]), "available");
  assert.equal(nameStatus("Scout", null), "unknown");
});

test("setup card: editable details, bond, handle, deep link, fee $0", () => {
  const card = buildAgentSetupCard(
    { name: "Scout", does: "researches tokens", rateUsd: "25" },
    "available",
    NOW,
    {},
  );
  assert.equal(card.type, "agent_setup");
  assert.equal(card.state, "pending_approval");
  assert.equal(card.hero, "Set up Scout");
  assert.equal(card.fields.handle, "scout");
  assert.match(card.fields.bond, /1,000 POLYDASH/);
  assert.equal(card.fees.broker_fee_usd, "0.00");
  assert.match(card.fields.create_url, /^https:\/\/polypad\.family\/agents\/create\?/);
  assert.match(card.fields.create_url, /name=Scout/);
  assert.ok(parseBrokerCard(card), "card survives the sync shape check");
});

test("taken name blocks with a plain warning; unknown stays honest", () => {
  const taken = buildAgentSetupCard({ name: "Pilot Agent", does: "", rateUsd: "" }, "taken", NOW, {});
  assert.equal(taken.trust.safety_verdict, "block");
  assert.match(taken.warnings![0], /already registered/);
  const unknown = buildAgentSetupCard({ name: "Scout", does: "", rateUsd: "" }, "unknown", NOW, {});
  assert.match(unknown.warnings![0], /Couldn't check/);
});

test("confirmation only from a real directory row, with id + next steps", () => {
  const setup = buildAgentSetupCard(
    { name: "Pilot Agent", does: "jobs", rateUsd: "25" },
    "available",
    NOW,
    {},
  );
  const done = buildAgentRegisteredCard(setup, PILOT, NOW);
  assert.equal(done.state, "done");
  assert.equal(done.hero, "Pilot Agent is registered");
  assert.equal(done.counterparty?.agent_id, 6);
  assert.equal(done.counterparty?.handle, "pilot-agent");
  assert.match(done.fields.next_steps, /daily spending cap/);
  assert.equal(done.execution.tx_hash, null, "no invented tx proof");
});

test("deep link carries details, empty details stay clean", () => {
  assert.equal(agentCreateUrl({ name: "", does: "", rateUsd: "" }), "https://polypad.family/agents/create");
  assert.match(agentCreateUrl({ name: "Data Bot", does: "reports", rateUsd: "25" }), /name=Data\+Bot/);
});
