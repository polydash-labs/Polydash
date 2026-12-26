import { test } from "node:test";
import assert from "node:assert/strict";
import { robinhoodKnowledgeFor } from "./robinhood-chain-kb.ts";

test("fund question retrieves fund mechanics + closed Polyfund honesty", () => {
  const kb = robinhoodKnowledgeFor("how do tokenized funds work on robinhood chain?");
  assert.match(kb, /2-day public wait/);
  assert.match(kb, /raise CLOSED Dec 16/);
  assert.match(kb, /never present these as live/);
});
test("off-topic chat gets no KB bloat", () => {
  assert.equal(robinhoodKnowledgeFor("what's 3 of 5 as a percent?"), "");
});
test("escrow question retrieves money rails and fees", () => {
  const kb = robinhoodKnowledgeFor("how does agent escrow pay work?");
  assert.match(kb, /escrow 2\.5%/);
  assert.match(kb, /never auto-executes/);
});
