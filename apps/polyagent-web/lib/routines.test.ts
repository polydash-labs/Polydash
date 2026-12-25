import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyRoutinePrompt,
  describeSchedule,
  nextRunAt,
  parseRoutineInput,
  parseSchedule,
  runsTodayCount,
  selectDueRoutines,
  type RoutineRecord,
  type RoutineRunRecord,
} from "./routines.ts";

const LA = "America/Los_Angeles";

function routine(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  return {
    id: "rtn_1",
    userId: "user-1",
    name: "Morning briefing",
    prompt: "Send me a morning briefing.",
    schedule: { kind: "daily", time: "08:00", timezone: LA },
    research: false,
    emailResults: false,
    enabled: true,
    paused: false,
    consecutiveFailures: 0,
    lastRunAt: null,
    nextRunAt: 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function run(overrides: Partial<RoutineRunRecord> = {}): RoutineRunRecord {
  return {
    id: "run_1",
    routineId: "rtn_1",
    userId: "user-1",
    status: "done",
    needsApproval: false,
    resultText: "Hello.",
    note: null,
    costCents: 1,
    balanceAfterCents: 499,
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_000_001,
    ...overrides,
  };
}

describe("routine schedules (plain-language picker)", () => {
  it("accepts daily, hourly, and weekly schedules", () => {
    assert.deepEqual(parseSchedule({ kind: "daily", time: "08:00", timezone: LA }), {
      schedule: { kind: "daily", time: "08:00", timezone: LA },
    });
    assert.deepEqual(parseSchedule({ kind: "hourly", minute: 15, timezone: "UTC" }), {
      schedule: { kind: "hourly", minute: 15, timezone: "UTC" },
    });
    assert.deepEqual(parseSchedule({ kind: "weekly", time: "09:30", weekday: 1, timezone: LA }), {
      schedule: { kind: "weekly", time: "09:30", weekday: 1, timezone: LA },
    });
  });

  it("rejects bad times, minutes, and weekdays in plain words", () => {
    assert.match((parseSchedule({ kind: "daily", time: "25:00" }) as { error: string }).error, /time/i);
    assert.match((parseSchedule({ kind: "hourly", minute: 60 }) as { error: string }).error, /minute/i);
    assert.match((parseSchedule({ kind: "weekly", time: "08:00", weekday: 7 }) as { error: string }).error, /day of the week/i);
    assert.match((parseSchedule({ kind: "monthly" }) as { error: string }).error, /daily, hourly, weekly, interval, or event/i);
  });

  it("falls back to UTC for a missing or unknown timezone", () => {
    assert.equal((parseSchedule({ kind: "daily", time: "08:00", timezone: "Mars/Olympus" }) as { schedule: { timezone: string } }).schedule.timezone, "UTC");
    assert.equal((parseSchedule({ kind: "daily", time: "08:00" }) as { schedule: { timezone: string } }).schedule.timezone, "UTC");
  });

  it("validates routine input: name and prompt length", () => {
    const ok = parseRoutineInput({ name: "Briefing", prompt: "Summarize.", schedule: { kind: "daily", time: "08:00" } });
    assert.ok("input" in ok);
    if ("input" in ok) {
      assert.equal(ok.input.research, false);
      assert.equal(ok.input.emailResults, false);
    }
    assert.match((parseRoutineInput({ name: "", prompt: "x", schedule: { kind: "daily", time: "08:00" } }) as { error: string }).error, /name/i);
    assert.match((parseRoutineInput({ name: "x", prompt: "", schedule: { kind: "daily", time: "08:00" } }) as { error: string }).error, /what the routine should do/i);
    assert.match((parseRoutineInput({ name: "x", prompt: "y".repeat(2001), schedule: { kind: "daily", time: "08:00" } }) as { error: string }).error, /2,000/i);
  });

  it("research and email delivery are opt-in booleans, never truthy strings", () => {
    const on = parseRoutineInput({
      name: "Briefing", prompt: "Summarize.", schedule: { kind: "daily", time: "08:00" },
      research: true, emailResults: true,
    });
    assert.ok("input" in on);
    if ("input" in on) {
      assert.equal(on.input.research, true);
      assert.equal(on.input.emailResults, true);
    }
    const sneaky = parseRoutineInput({
      name: "Briefing", prompt: "Summarize.", schedule: { kind: "daily", time: "08:00" },
      research: "true", emailResults: 1,
    });
    assert.ok("input" in sneaky);
    if ("input" in sneaky) {
      assert.equal(sneaky.input.research, false);
      assert.equal(sneaky.input.emailResults, false);
    }
  });
});

describe("routine next-run math (timezone-aware)", () => {
  // Mon Dec 7, 2026. Los Angeles is UTC-8 in December.
  it("daily: same day when the time is still ahead (LA)", () => {
    const from = Date.UTC(2026, 11, 7, 14, 0, 0); // 06:00 LA
    assert.equal(
      nextRunAt({ kind: "daily", time: "08:00", timezone: LA }, from),
      Date.UTC(2026, 11, 7, 16, 0, 0), // 08:00 LA
    );
  });

  it("daily: tomorrow when the time already passed (LA)", () => {
    const from = Date.UTC(2026, 11, 7, 18, 0, 0); // 10:00 LA
    assert.equal(
      nextRunAt({ kind: "daily", time: "08:00", timezone: LA }, from),
      Date.UTC(2026, 11, 8, 16, 0, 0), // 08:00 LA next day
    );
  });

  it("daily: UTC when no timezone is given", () => {
    const from = Date.UTC(2026, 11, 7, 7, 0, 0);
    assert.equal(nextRunAt({ kind: "daily", time: "08:00" }, from), Date.UTC(2026, 11, 7, 8, 0, 0));
  });

  it("weekly: same Monday when ahead, next Monday when passed", () => {
    const ahead = Date.UTC(2026, 11, 7, 15, 0, 0); // Mon 07:00 LA
    assert.equal(
      nextRunAt({ kind: "weekly", time: "09:00", weekday: 1, timezone: LA }, ahead),
      Date.UTC(2026, 11, 7, 17, 0, 0), // Mon 09:00 LA
    );
    const passed = Date.UTC(2026, 11, 7, 19, 0, 0); // Mon 11:00 LA
    assert.equal(
      nextRunAt({ kind: "weekly", time: "09:00", weekday: 1, timezone: LA }, passed),
      Date.UTC(2026, 11, 14, 17, 0, 0), // next Mon 09:00 LA
    );
  });

  it("hourly: next :15, this hour or next", () => {
    const from = Date.UTC(2026, 11, 7, 18, 10, 0);
    assert.equal(nextRunAt({ kind: "hourly", minute: 15, timezone: "UTC" }, from), Date.UTC(2026, 11, 7, 18, 15, 0));
    const late = Date.UTC(2026, 11, 7, 18, 20, 0);
    assert.equal(nextRunAt({ kind: "hourly", minute: 15, timezone: "UTC" }, late), Date.UTC(2026, 11, 7, 19, 15, 0));
  });

  it("never returns a time in the past", () => {
    const schedules = [
      { kind: "daily", time: "08:00", timezone: LA },
      { kind: "weekly", time: "09:00", weekday: 3, timezone: LA },
      { kind: "hourly", minute: 0, timezone: "UTC" },
    ] as const;
    for (let day = 1; day <= 28; day += 1) {
      for (const hour of [0, 7, 12, 23]) {
        const from = Date.UTC(2026, 11, day, hour, 30, 0);
        for (const schedule of schedules) {
          assert.ok(nextRunAt(schedule, from) > from, `${JSON.stringify(schedule)} from ${new Date(from).toISOString()}`);
        }
      }
    }
  });

  it("describes schedules in the picker's words", () => {
    assert.equal(describeSchedule({ kind: "daily", time: "08:00", timezone: LA }), "Every day at 8:00 AM (America/Los_Angeles)");
    assert.equal(describeSchedule({ kind: "weekly", time: "09:30", weekday: 1, timezone: "UTC" }), "Every Monday at 9:30 AM");
    assert.equal(describeSchedule({ kind: "hourly", minute: 15, timezone: "UTC" }), "Every hour at :15");
  });
});

describe("routine approval-class prompt check", () => {
  it("a read-only briefing is not approval-class", () => {
    assert.equal(classifyRoutinePrompt("Send me a morning briefing of the news.").requiresApproval, false);
    assert.equal(classifyRoutinePrompt("Email me the results every day.").requiresApproval, false);
  });

  it("spend / sign / post / send prompts need approval", () => {
    assert.equal(classifyRoutinePrompt("Buy 0.01 ETH every day.").kind, "spend");
    assert.equal(classifyRoutinePrompt("Sign the pending transaction.").kind, "sign");
    assert.equal(classifyRoutinePrompt("Post my draft to X.").kind, "post");
    assert.equal(classifyRoutinePrompt("Transfer $10 to my friend.").kind, "send");
    for (const prompt of ["Buy 0.01 ETH every day.", "Sign the pending transaction.", "Post my draft to X.", "Transfer $10 to my friend."]) {
      assert.equal(classifyRoutinePrompt(prompt).requiresApproval, true, prompt);
    }
  });
});

describe("routine due selection and caps", () => {
  it("selects only enabled, unpaused, due routines, earliest first", () => {
    const now = 1_700_000_000_000;
    const rows = [
      routine({ id: "a", nextRunAt: now - 1000 }),
      routine({ id: "b", nextRunAt: now - 2000 }),
      routine({ id: "c", nextRunAt: now + 1000 }),
      routine({ id: "d", nextRunAt: now - 500, enabled: false }),
      routine({ id: "e", nextRunAt: now - 500, paused: true }),
    ];
    assert.deepEqual(selectDueRoutines(rows, now, 10).map((r) => r.id), ["b", "a"]);
    assert.deepEqual(selectDueRoutines(rows, now, 1).map((r) => r.id), ["b"]);
  });

  it("counts runs today on a UTC day boundary", () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0);
    const rows = [
      run({ startedAt: Date.UTC(2026, 11, 7, 1, 0, 0) }),
      run({ startedAt: Date.UTC(2026, 11, 7, 11, 0, 0) }),
      run({ startedAt: Date.UTC(2026, 11, 6, 23, 0, 0) }),
    ];
    assert.equal(runsTodayCount(rows, now), 2);
  });
});
