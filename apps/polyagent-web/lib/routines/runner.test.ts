import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import { runDueRoutines, runOneRoutineNow } from "./runner.ts";

const NOW = Date.UTC(2026, 11, 7, 18, 0, 0); // Mon 10:00 LA
const ENV: Record<string, string | undefined> = {
  POLYAGENT_OPENAI_API_KEY: "test-key",
  POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "1",
  POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "5",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
};

function openaiOk(text: string) {
  const calls: Array<{ url: string; body: string }> = [];
  const fetchImpl = (async (url: string, init: { body?: string }) => {
    calls.push({ url, body: String(init.body ?? "") });
    return new Response(
      JSON.stringify({
        model: "gpt-5.2",
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
        usage: { input_tokens: 10, output_tokens: 20 },
        completed: { usage: { input_tokens: 10, output_tokens: 20 } },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function openaiFailing() {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ error: { message: "OpenAI is down." } }), {
      status: 500,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  return fetchImpl;
}

async function storeWithRoutine(
  prompt: string,
  balanceCents: number,
  nextRunAt = NOW - 1000,
  opts: { research?: boolean; emailResults?: boolean; userId?: string; email?: string | null } = {},
) {
  const store = new MemoryAccountStore();
  const userId = opts.userId ?? "user-1";
  // null email is a real case (wallet-only account): only default when
  // the option was not passed at all.
  const email = opts.email === undefined ? "ada@example.com" : opts.email;
  await store.putUser({ id: userId, email, syncSalt: "salt", createdAt: NOW });
  const account = await store.ensureCreditAccount(userId);
  account.balanceCents = balanceCents;
  const routine = await store.createRoutine({
    userId,
    name: "Briefing",
    prompt,
    schedule: { kind: "daily", time: "08:00", timezone: "America/Los_Angeles" },
    research: opts.research,
    emailResults: opts.emailResults,
    now: NOW,
  });
  // createRoutine sets nextRunAt from the schedule; force it due for the test.
  await store.updateRoutine(userId, routine.id, { nextRunAt, updatedAt: NOW });
  return { store, routine };
}

const RESEARCH_ENV: Record<string, string | undefined> = {
  ...ENV,
  POLYAGENT_CREDITS_SEARCH_USD_PER_CALL: "0.01",
  POLYAGENT_CREDITS_SEARCH_MAX_CALLS: "10",
  RESEND_API_KEY: "test-resend-key",
  POLYAGENT_EMAIL_FROM: "Polyagent <noreply@polyagent.cloud>",
};

/**
 * A fetch mock that routes by host: scripted OpenAI Responses payloads
 * (one per call), a canned Polypad MCP result, and a recording Resend
 * endpoint. Lets a research run be driven end to end in one mock.
 */
function routedFetch(openaiPayloads: Array<Record<string, unknown>>) {
  const openaiCalls: Array<{ url: string; body: string }> = [];
  const polypadCalls: Array<{ url: string; body: string }> = [];
  const resendCalls: Array<{ to: unknown; subject: unknown; text: unknown }> = [];
  let index = 0;
  const fetchImpl = (async (url: string, init: { body?: string }) => {
    const body = String(init.body ?? "");
    if (url.includes("api.openai.com")) {
      openaiCalls.push({ url, body });
      const payload = openaiPayloads[Math.min(index, openaiPayloads.length - 1)];
      index += 1;
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("polypad.family")) {
      polypadCalls.push({ url, body });
      return new Response(
        JSON.stringify({ result: { content: [{ text: "Polypad is the agentic marketplace on Robinhood Chain." }] } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("api.resend.com")) {
      const parsed = JSON.parse(body) as { to: unknown; subject: unknown; text: unknown };
      resendCalls.push(parsed);
      return new Response(JSON.stringify({ id: "msg_test" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected fetch to ${url}`);
  }) as unknown as typeof fetch;
  return { fetchImpl, openaiCalls, polypadCalls, resendCalls };
}

function responsesPayload(output: unknown[], usage = { input_tokens: 10, output_tokens: 20 }) {
  return { model: "gpt-5.2", output, usage, completed: { usage } };
}

function messageItem(text: string) {
  return { type: "message", content: [{ type: "output_text", text }] };
}

describe("hosted routine runner", () => {
  it("a due routine runs, settles its cost, and advances its next run", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500);
    const { fetchImpl, calls } = openaiOk("Morning news: quiet.");
    const summary = await runDueRoutines(store, ENV, fetchImpl, NOW);
    assert.equal(summary.claimed, 1);
    assert.equal(summary.done, 1);
    assert.equal(calls.length, 1);
    // The routine turn runs through the OpenAI hosted proxy.
    assert.equal(calls[0].url, "https://api.openai.com/v1/responses");
    assert.match(calls[0].body, /"model":"gpt-6.2-sol"/);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, "done");
    assert.equal(runs[0].resultText, "Morning news: quiet.");
    assert.equal(runs[0].costCents, 1);
    assert.equal(runs[0].balanceAfterCents, 499);
    const after = await store.getRoutine("user-1", routine.id);
    assert.ok(after && after.nextRunAt > NOW, "next run moves past this tick");
    assert.equal(after?.consecutiveFailures, 0);
    const account = await store.getCreditAccount("user-1");
    assert.equal(account?.balanceCents, 499);
  });

  it("a routine with no balance does not run, is not a failure, and OpenAI is never called", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 0);
    const { fetchImpl, calls } = openaiOk("Morning news: quiet.");
    const summary = await runDueRoutines(store, ENV, fetchImpl, NOW);
    assert.equal(summary.skippedNoBalance, 1);
    assert.equal(calls.length, 0);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs[0].status, "skipped_no_balance");
    assert.match(runs[0].note ?? "", /No Poly credits/);
    const after = await store.getRoutine("user-1", routine.id);
    assert.equal(after?.consecutiveFailures, 0);
    assert.equal(after?.paused, false);
  });

  it("an approval-class prompt runs as a draft, never as an execution", async () => {
    const { store, routine } = await storeWithRoutine("Buy 0.01 ETH and tell me the price.", 500);
    const { fetchImpl, calls } = openaiOk("I would buy 0.01 ETH at $3,000 — approve in chat to proceed.");
    const summary = await runDueRoutines(store, ENV, fetchImpl, NOW);
    assert.equal(summary.drafts, 1);
    assert.equal(summary.done, 0);
    assert.equal(calls.length, 1);
    assert.match(calls[0].body, /Draft only/);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs[0].status, "draft");
    assert.equal(runs[0].needsApproval, true);
    assert.match(runs[0].note ?? "", /Draft ready/);
  });

  it("three failed runs in a row pause the routine", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500);
    const failing = openaiFailing();
    for (let tick = 0; tick < 3; tick += 1) {
      await store.updateRoutine("user-1", routine.id, { nextRunAt: NOW - 1000, updatedAt: NOW });
      const summary = await runDueRoutines(store, ENV, failing, NOW);
      assert.equal(summary.failed, 1);
    }
    const after = await store.getRoutine("user-1", routine.id);
    assert.equal(after?.consecutiveFailures, 3);
    assert.equal(after?.paused, true);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs.length, 3);
    assert.ok(runs.some((r) => /Paused after 3 failed runs/.test(r.note ?? "")), "the run that paused the routine says so");
    // A paused routine is never claimed again.
    const summary = await runDueRoutines(store, ENV, failing, NOW);
    assert.equal(summary.claimed, 0);
  });

  it("a config outage (503) is recorded but does not count toward the pause", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500);
    const noKey = { ...ENV, POLYAGENT_OPENAI_API_KEY: undefined };
    const { fetchImpl } = openaiOk("unused");
    const summary = await runDueRoutines(store, noKey, fetchImpl, NOW);
    assert.equal(summary.failed, 1);
    const after = await store.getRoutine("user-1", routine.id);
    assert.equal(after?.consecutiveFailures, 0);
    assert.equal(after?.paused, false);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.match(runs[0].note ?? "", /not set up yet|not configured/i);
  });

  it("claiming twice in one tick never double-runs a routine", async () => {
    const { store } = await storeWithRoutine("Summarize the news.", 500);
    const first = await store.claimDueRoutines(NOW, 20);
    assert.equal(first.length, 1);
    const second = await store.claimDueRoutines(NOW, 20);
    assert.equal(second.length, 0);
  });

  it("the daily run cap skips with a plain note and charges nothing", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500);
    const capped = { ...ENV, POLYAGENT_ROUTINES_MAX_RUNS_PER_DAY: "1" };
    await store.createRoutineRun({
      routineId: routine.id,
      userId: "user-1",
      status: "done",
      needsApproval: false,
      resultText: "earlier",
      note: null,
      costCents: 1,
      balanceAfterCents: 499,
      startedAt: NOW - 60_000,
      finishedAt: NOW - 60_000,
    });
    const { fetchImpl, calls } = openaiOk("unused");
    const summary = await runDueRoutines(store, capped, fetchImpl, NOW);
    assert.equal(summary.skipped, 1);
    assert.equal(calls.length, 0);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs[0].status, "skipped");
    assert.match(runs[0].note ?? "", /Daily routine limit/);
  });

  it("run-now refuses a paused routine and does not move the schedule", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500);
    await store.updateRoutine("user-1", routine.id, { paused: true, updatedAt: NOW });
    const { fetchImpl } = openaiOk("unused");
    const result = await runOneRoutineNow(store, ENV, "user-1", routine.id, fetchImpl, NOW);
    assert.ok("error" in result);
    assert.match(result.error, /paused itself/);
  });

  it("run-now on a live routine runs once and leaves nextRunAt alone", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500);
    const before = await store.getRoutine("user-1", routine.id);
    const { fetchImpl } = openaiOk("Ran now.");
    const result = await runOneRoutineNow(store, ENV, "user-1", routine.id, fetchImpl, NOW);
    assert.ok("run" in result);
    assert.equal(result.run.status, "done");
    const after = await store.getRoutine("user-1", routine.id);
    assert.equal(after?.nextRunAt, before?.nextRunAt);
  });
});

describe("research routine runs", () => {
  it("searches, runs a read-only Polypad lookup, and stores the cited sources", async () => {
    const { store, routine } = await storeWithRoutine("What can Polypad do today?", 500, NOW - 1000, { research: true });
    const { fetchImpl, openaiCalls, polypadCalls, resendCalls } = routedFetch([
      responsesPayload(
        [{ type: "function_call", call_id: "call_1", id: "id_call_1", name: "polypad_what_can_i_do", arguments: "{}" }],
        { input_tokens: 10, output_tokens: 5 },
      ),
      {
        ...responsesPayload(
          [{ type: "web_search_call" }, messageItem("Polypad lets agents trade, launch, and earn.")],
          { input_tokens: 10, output_tokens: 20 },
        ),
        citations: [{ url: "https://example.com/polypad", title: "Polypad" }],
      },
    ]);
    const summary = await runDueRoutines(store, RESEARCH_ENV, fetchImpl, NOW);
    assert.equal(summary.done, 1);
    assert.equal(openaiCalls.length, 2);
    assert.equal(polypadCalls.length, 1);
    assert.match(polypadCalls[0].body, /polypad_what_can_i_do/);
    // Both rounds asked for web search.
    for (const call of openaiCalls) assert.match(call.body, /"type":"web_search"/);
    assert.equal(resendCalls.length, 0);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs[0].status, "done");
    assert.match(runs[0].resultText ?? "", /Polypad lets agents trade/);
    assert.match(runs[0].resultText ?? "", /Sources:\n- https:\/\/example\.com\/polypad/);
    assert.match(runs[0].note ?? "", /Researched with 1 web search and 1 Polypad lookup/);
    assert.ok(runs[0].costCents > 0, "research rounds settle their cost");
    const account = await store.getCreditAccount("user-1");
    assert.equal(account?.balanceCents, 500 - runs[0].costCents);
  });

  it("a research routine never executes an approval-class tool — the refusal feeds back and the run is a draft", async () => {
    const { store, routine } = await storeWithRoutine("Buy 0.01 ETH of POLYDASH every morning.", 500, NOW - 1000, { research: true });
    const { fetchImpl, polypadCalls } = routedFetch([
      responsesPayload(
        [{ type: "function_call", call_id: "call_1", id: "id_call_1", name: "polypad_prepare_pay", arguments: "{}" }],
        { input_tokens: 10, output_tokens: 5 },
      ),
      responsesPayload([messageItem("Draft: pay 0.01 ETH of POLYDASH — approve in chat to proceed.")]),
    ]);
    // A later tick than the earlier tests: the hosted per-minute cap
    // is keyed on the clock, and every test in this file shares NOW.
    const summary = await runDueRoutines(store, RESEARCH_ENV, fetchImpl, NOW + 180_000);
    assert.equal(summary.drafts, 1);
    assert.equal(polypadCalls.length, 0, "the approval-class call never reached Polypad");
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs[0].status, "draft");
    assert.equal(runs[0].needsApproval, true);
  });

  it("a research routine with no balance skips without calling OpenAI", async () => {
    const { store } = await storeWithRoutine("What is new today?", 0, NOW - 1000, { research: true });
    const { fetchImpl, openaiCalls } = routedFetch([responsesPayload([messageItem("unused")])]);
    const summary = await runDueRoutines(store, RESEARCH_ENV, fetchImpl, NOW + 360_000);
    assert.equal(summary.skippedNoBalance, 1);
    assert.equal(openaiCalls.length, 0);
  });
});

describe("routine email delivery", () => {
  it("emails a done result to the account's verified email and says so in the note", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500, NOW - 1000, { emailResults: true });
    const { fetchImpl } = openaiOk("Morning news: quiet.");
    // openaiOk only mocks OpenAI; route Resend through the same mock by
    // wrapping it: any non-OpenAI URL gets a Resend-shaped ok.
    const resendCalls: Array<Record<string, unknown>> = [];
    const wrapped = (async (url: string, init: { body?: string }) => {
      if (String(url).includes("api.resend.com")) {
        resendCalls.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ id: "msg_test" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return fetchImpl(url, init);
    }) as unknown as typeof fetch;
    const summary = await runDueRoutines(store, RESEARCH_ENV, wrapped, NOW + 540_000);
    assert.equal(summary.done, 1);
    assert.equal(resendCalls.length, 1);
    assert.equal(resendCalls[0].to, "ada@example.com");
    assert.match(String(resendCalls[0].subject), /Polyagent routine: Briefing/);
    assert.match(String(resendCalls[0].text), /Morning news: quiet\./);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.equal(runs[0].status, "done");
    assert.match(runs[0].note ?? "", /Emailed to ada@example\.com/);
  });

  it("with email delivery off, nothing is sent", async () => {
    const { store } = await storeWithRoutine("Summarize the news.", 500);
    const { fetchImpl, resendCalls } = routedFetch([responsesPayload([messageItem("Morning news: quiet.")])]);
    const summary = await runDueRoutines(store, RESEARCH_ENV, fetchImpl, NOW + 720_000);
    assert.equal(summary.done, 1);
    assert.equal(resendCalls.length, 0);
  });

  it("with no verified email on the account, the run still succeeds and the note says so", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500, NOW - 1000, {
      emailResults: true,
      userId: "user-2",
      email: null,
    });
    const { fetchImpl, resendCalls } = routedFetch([responsesPayload([messageItem("Morning news: quiet.")])]);
    const summary = await runDueRoutines(store, RESEARCH_ENV, fetchImpl, NOW + 900_000);
    assert.equal(summary.done, 1);
    assert.equal(resendCalls.length, 0);
    const runs = await store.listRoutineRuns("user-2", routine.id, 5);
    assert.match(runs[0].note ?? "", /no verified email address/);
  });

  it("with email not configured, the run still succeeds and the note says the email could not be sent", async () => {
    const { store, routine } = await storeWithRoutine("Summarize the news.", 500, NOW - 1000, { emailResults: true });
    const noMail = { ...RESEARCH_ENV, RESEND_API_KEY: undefined, POLYAGENT_EMAIL_FROM: undefined };
    const { fetchImpl, resendCalls } = routedFetch([responsesPayload([messageItem("Morning news: quiet.")])]);
    const summary = await runDueRoutines(store, noMail, fetchImpl, NOW + 1_080_000);
    assert.equal(summary.done, 1);
    assert.equal(resendCalls.length, 0);
    const runs = await store.listRoutineRuns("user-1", routine.id, 5);
    assert.match(runs[0].note ?? "", /could not be sent/);
  });

  it("a skipped run (no balance) is never emailed", async () => {
    const { store } = await storeWithRoutine("Summarize the news.", 0, NOW - 1000, { emailResults: true });
    const { fetchImpl, resendCalls } = routedFetch([responsesPayload([messageItem("unused")])]);
    const summary = await runDueRoutines(store, RESEARCH_ENV, fetchImpl, NOW + 1_260_000);
    assert.equal(summary.skippedNoBalance, 1);
    assert.equal(resendCalls.length, 0);
  });
});
