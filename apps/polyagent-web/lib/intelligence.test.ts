import assert from "node:assert/strict";
import test from "node:test";
import { SENIOR_DEV_PROMPT, classifyIntent, routeTurn, trimContext } from "./intelligence.ts";

// Eval set (Dec 14, 2026): prompts that used to dead-end or under-think.
test("eval: create-agent intent is a transaction, prompt forbids dead ends", () => {
  assert.equal(classifyIntent("Set up a real agent for me that can take paid jobs"), "transaction");
  assert.match(SENIOR_DEV_PROMPT, /Never dead-end/);
  assert.match(SENIOR_DEV_PROMPT, /broker card/);
  assert.match(SENIOR_DEV_PROMPT, /Act, don't ask/);
});

test("eval: quote swap is a transaction and stays fast on Sol", () => {
  const r = routeTurn({ text: "Quote me a swap of 0.1 ETH to USDG", selectedModel: "gpt-6.2-sol", mode: "chat" });
  assert.equal(r.intent, "transaction");
  assert.equal(r.model, "gpt-6.2-sol");
  assert.equal(r.reasoning, "none");
  assert.equal(r.notice, undefined);
});

test("eval: debug code upgrades Sol to Astra with disclosed cost", () => {
  const r = routeTurn({
    text: "Debug this TypeScript error: function pay() throws a stack trace on deploy",
    selectedModel: "gpt-6.2-sol",
    mode: "chat",
  });
  assert.equal(r.intent, "coding");
  assert.equal(r.model, "gpt-6.3-astra");
  assert.equal(r.reasoning, "medium");
  assert.match(r.notice ?? "", /Max power/);
  assert.match(r.notice ?? "", /4¢/);
});

test("eval: explain fund deeply is complex and upgrades", () => {
  const r = routeTurn({
    text: "Explain how the Polyfund works and analyze the trade-offs of joining now",
    selectedModel: "gpt-6.2-sol",
    mode: "chat",
  });
  assert.equal(r.intent, "complex");
  assert.equal(r.model, "gpt-6.3-astra");
});

test("routing never overrides a deliberate economy or Max power pick", () => {
  const mini = routeTurn({ text: "Debug this python bug", selectedModel: "gpt-4o-mini", mode: "chat" });
  assert.equal(mini.model, "gpt-4o-mini");
  assert.equal(mini.reasoning, "medium");
  const astra = routeTurn({ text: "hello", selectedModel: "gpt-6.3-astra", mode: "chat" });
  assert.equal(astra.model, "gpt-6.3-astra");
  assert.equal(astra.reasoning, "none");
});

test("simple chat stays cheap and fast", () => {
  const r = routeTurn({ text: "Thanks! What time is it in Tokyo?", selectedModel: "gpt-6.2-sol", mode: "chat" });
  assert.equal(r.model, "gpt-6.2-sol");
  assert.equal(r.reasoning, "none");
});

test("trimContext folds older asks into one reminder", () => {
  const msgs = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: `message ${i}`,
  }));
  const out = trimContext(msgs, 30);
  assert.equal(out.length, 31);
  assert.match(out[0].content, /Earlier in this conversation/);
  assert.equal(out.at(-1)?.content, "message 39");
  assert.equal(trimContext(msgs.slice(0, 5)).length, 5);
});
