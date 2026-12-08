import { describe, expect, it } from "vitest";
import type { TaskRecord } from "./memory";
import { describeTaskSchedule, taskDue, taskToolPolicy } from "./tasks";

function task(patch: Partial<TaskRecord>): TaskRecord {
  return {
    id: "t1",
    projectId: null,
    name: "Digest",
    prompt: "Summarize the news.",
    kind: "cron",
    cron: "0 8 * * *",
    runAt: null,
    status: "queued",
    conversationId: null,
    result: null,
    enabled: true,
    lastRunAt: null,
    runner: "local",
    createdAt: 0,
    updatedAt: 0,
    ...patch,
  };
}

describe("tasks", () => {
  it("runs a local cron when that minute has not already run", () => {
    const morning = new Date(2026, 5, 2, 8, 0, 30);
    expect(taskDue(task({}), morning)).toBe(true);
    expect(taskDue(task({ lastRunAt: morning.getTime() - 10_000 }), morning)).toBe(false);
    expect(taskDue(task({ cron: "0 9 * * *" }), morning)).toBe(false);
    expect(taskDue(task({ enabled: false }), morning)).toBe(false);
    expect(taskDue(task({ status: "running" }), morning)).toBe(false);
    expect(taskDue(task({ status: "waiting" }), morning)).toBe(false);
  });

  it("starts a background task only while it is queued", () => {
    const now = new Date(2026, 5, 2, 8, 0, 0);
    expect(taskDue(task({ kind: "background", cron: null }), now)).toBe(true);
    expect(taskDue(task({ kind: "background", cron: null, status: "done" }), now)).toBe(false);
    expect(taskDue(task({ kind: "background", cron: null, status: "failed" }), now)).toBe(false);
  });

  it("starts a one-shot task at its time and leaves a future one queued", () => {
    const now = new Date(2026, 5, 2, 8, 0, 0);
    expect(taskDue(task({ kind: "once", cron: null, runAt: now.getTime() - 1_000 }), now)).toBe(true);
    expect(taskDue(task({ kind: "once", cron: null, runAt: now.getTime() + 60_000 }), now)).toBe(false);
    expect(taskDue(task({ kind: "once", cron: null, runAt: now.getTime() - 1_000, status: "done" }), now)).toBe(false);
  });

  it("leaves cloud-runner rows for a future server", () => {
    const now = new Date(2026, 5, 2, 8, 0, 0);
    expect(taskDue(task({ runner: "cloud" }), now)).toBe(false);
    expect(taskDue(task({ kind: "background", cron: null, runner: "cloud" }), now)).toBe(false);
  });

  it("ignores a cron the user could not save", () => {
    expect(taskDue(task({ cron: "not cron" }), new Date())).toBe(false);
  });

  it("queues approval for anything the chat gate would ask about", () => {
    expect(taskToolPolicy({ requiresApproval: false })).toBe("allow");
    expect(taskToolPolicy({ requiresApproval: true })).toBe("wait");
  });

  it("describes a saved task's schedule in plain words", () => {
    expect(describeTaskSchedule(task({ kind: "background", cron: null }))).toBe("Runs now, in the background");
    expect(describeTaskSchedule(task({ kind: "cron", cron: "0 8 * * *" }))).toBe("Every day at 8:00 AM");
    expect(describeTaskSchedule(task({ kind: "cron", cron: "0 9 * * 1-5" }))).toBe("Weekdays at 9:00 AM");
    expect(describeTaskSchedule(task({ kind: "once", cron: null, runAt: new Date(2026, 5, 2, 8, 0, 0).getTime() }))).toMatch(
      /^Once, on /,
    );
    expect(describeTaskSchedule(task({ kind: "once", cron: null, runAt: null }))).toBe("Once, at a set time");
  });
});
