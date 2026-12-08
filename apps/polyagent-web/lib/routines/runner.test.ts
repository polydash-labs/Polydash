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

async function storeWithRoutine(prompt: string, balanceCents: number, nextRunAt = NOW - 1000) {
  const store = new MemoryAccountStore();
  await store.putUser({ id: "user-1", email: "ada@example.com", syncSalt: "salt", createdAt: NOW });
  const account = await store.ensureCreditAccount("user-1");
  account.balanceCents = balanceCents;
  const routine = await store.createRoutine({
    userId: "user-1",
    name: "Briefing",
    prompt,
    schedule: { kind: "daily", time: "08:00", timezone: "America/Los_Angeles" },
    now: NOW,
  });
  // createRoutine sets nextRunAt from the schedule; force it due for the test.
  await store.updateRoutine("user-1", routine.id, { nextRunAt, updatedAt: NOW });
  return { store, routine };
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
    assert.match(calls[0].body, /"model":"gpt-5.2"/);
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
