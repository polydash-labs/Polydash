import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import { extractFunctionCalls } from "./hosted.ts";
import {
  parseResearchMode,
  researchFollowUpInput,
  researchSystemPrompt,
  runHostedResearchTurn,
} from "./research.ts";

const NOW = Date.UTC(2026, 11, 7, 18, 0, 0);
const ENV: Record<string, string | undefined> = {
  POLYAGENT_OPENAI_API_KEY: "test-key",
  POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "1",
  POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "5",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
  POLYAGENT_CREDITS_SEARCH_USD_PER_CALL: "0.01",
  POLYAGENT_CREDITS_SEARCH_MAX_CALLS: "10",
};

function responsesPayload(output: unknown[], usage = { input_tokens: 10, output_tokens: 20 }) {
  return {
    model: "gpt-5.2",
    output,
    usage,
    completed: { usage },
  };
}

function messageItem(text: string) {
  return { type: "message", content: [{ type: "output_text", text }] };
}

function functionCallItem(callId: string, name: string, args: Record<string, unknown>) {
  return { type: "function_call", call_id: callId, id: `id_${callId}`, name, arguments: JSON.stringify(args) };
}

/** A fetch mock that answers OpenAI with a scripted payload per call. */
function openaiScripted(payloads: Array<Record<string, unknown>>) {
  const calls: Array<{ url: string; body: string }> = [];
  let index = 0;
  const fetchImpl = (async (url: string, init: { body?: string }) => {
    calls.push({ url, body: String(init.body ?? "") });
    const payload = payloads[Math.min(index, payloads.length - 1)];
    index += 1;
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

async function fundedStore(balanceCents: number) {
  const store = new MemoryAccountStore();
  await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
  const account = await store.ensureCreditAccount("user-1");
  account.balanceCents = balanceCents;
  return store;
}

describe("research mode", () => {
  it("parses the mode: only 'research' is research", () => {
    assert.equal(parseResearchMode("research"), "research");
    assert.equal(parseResearchMode("chat"), "chat");
    assert.equal(parseResearchMode(undefined), "chat");
    assert.equal(parseResearchMode("RESEARCH"), "chat");
  });

  it("the research prompt asks for sources and forbids spending/signing/sending", () => {
    const prompt = researchSystemPrompt();
    assert.match(prompt, /Cite the sources/i);
    assert.match(prompt, /Never spend, sign, post, or send/i);
    assert.match(prompt, /draft it instead/i);
  });

  it("extracts function calls and ignores message items; bad JSON becomes {}", () => {
    const calls = extractFunctionCalls({
      output: [
        messageItem("hello"),
        functionCallItem("call_1", "polypad_what_can_i_do", {}),
        { type: "function_call", call_id: "call_2", name: "x", arguments: "{not json" },
        { type: "function_call", name: "no-id" },
      ],
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].name, "polypad_what_can_i_do");
    assert.deepEqual(calls[1].arguments, {});
  });

  it("a follow-up input echoes the calls after the prompt", () => {
    const input = researchFollowUpInput("What can Polypad do?", [
      { id: "call_1", name: "polypad_what_can_i_do", arguments: {} },
    ]);
    assert.deepEqual(input, [
      { role: "user", content: "What can Polypad do?" },
      { type: "function_call", call_id: "call_1", name: "polypad_what_can_i_do", arguments: "{}" },
    ]);
  });

  it("a research turn runs tool rounds, sums the metered cost, and returns citations", async () => {
    const store = await fundedStore(500);
    const executed: Array<{ name: string }> = [];
    const { fetchImpl, calls } = openaiScripted([
      responsesPayload([functionCallItem("call_1", "polypad_what_can_i_do", {})], { input_tokens: 10, output_tokens: 5 }),
      {
        ...responsesPayload(
          [{ type: "web_search_call" }, messageItem("Polypad lets agents trade, launch, and earn.")],
          { input_tokens: 10, output_tokens: 20 },
        ),
        citations: [{ url: "https://example.com/polypad", title: "Polypad" }],
      },
    ]);
    const result = await runHostedResearchTurn(
      store,
      ENV,
      "user-1",
      {
        prompt: "What can Polypad do?",
        requestIdBase: "research_test_1",
        toolExecutor: async (call) => {
          executed.push({ name: call.name });
          return { output: "Polypad is the agentic marketplace." };
        },
      },
      fetchImpl,
      NOW,
    );
    assert.equal(result.ok, true);
    assert.equal(result.text, "Polypad lets agents trade, launch, and earn.");
    assert.equal(result.toolCallsMade, 1);
    assert.deepEqual(executed, [{ name: "polypad_what_can_i_do" }]);
    assert.equal(result.webCalls, 1);
    assert.deepEqual(result.citations, [{ url: "https://example.com/polypad", title: "Polypad" }]);
    // Round 1: (10×$1 + 5×$5)/1M = $0.000035 → 1¢. Round 2: tokens 1¢ +
    // 1 web search at $0.01 → 2¢. Total 3¢, balance 497.
    assert.equal(result.costCents, 3);
    assert.equal(result.balanceAfterCents, 497);
    assert.equal(calls.length, 2);
    // Both rounds carry the web search tool and the read-only tools.
    for (const call of calls) {
      assert.match(call.body, /"type":"web_search"/);
      assert.match(call.body, /polypad_what_can_i_do/);
    }
    // The follow-up round carries the tool result back.
    assert.match(calls[1].body, /function_call_output/);
    assert.match(calls[1].body, /Polypad is the agentic marketplace/);
  });

  it("a turn with no tool calls is one round", async () => {
    const store = await fundedStore(500);
    const { fetchImpl, calls } = openaiScripted([
      responsesPayload([messageItem("Just the news.")]),
    ]);
    const result = await runHostedResearchTurn(
      store,
      ENV,
      "user-1",
      { prompt: "News?", requestIdBase: "research_test_2", toolExecutor: async () => ({ output: "unused" }) },
      fetchImpl,
      NOW,
    );
    assert.equal(result.ok, true);
    assert.equal(result.text, "Just the news.");
    assert.equal(result.toolCallsMade, 0);
    assert.equal(calls.length, 1);
  });

  it("a failed tool executor feeds its error back instead of crashing the turn", async () => {
    const store = await fundedStore(500);
    const { fetchImpl } = openaiScripted([
      responsesPayload([functionCallItem("call_1", "polypad_what_can_i_do", {})]),
      responsesPayload([messageItem("The lookup failed, so here is the search answer.")]),
    ]);
    const result = await runHostedResearchTurn(
      store,
      ENV,
      "user-1",
      {
        prompt: "What can Polypad do?",
        requestIdBase: "research_test_3",
        toolExecutor: async () => {
          throw new Error("Polypad did not answer (502). Try again in a moment.");
        },
      },
      fetchImpl,
      NOW,
    );
    assert.equal(result.ok, true);
    assert.equal(result.text, "The lookup failed, so here is the search answer.");
    assert.equal(result.toolCallsMade, 1);
  });

  it("with no balance the first round 402s and nothing runs", async () => {
    const store = await fundedStore(0);
    const { fetchImpl, calls } = openaiScripted([responsesPayload([messageItem("unused")])]);
    const result = await runHostedResearchTurn(
      store,
      ENV,
      "user-1",
      { prompt: "News?", requestIdBase: "research_test_4", toolExecutor: async () => ({ output: "unused" }) },
      fetchImpl,
      NOW,
    );
    assert.equal(result.ok, false);
    assert.equal(result.status, 402);
    assert.equal(result.costCents, 0);
    assert.equal(calls.length, 0);
  });
});
