import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { MemoryStore } from "./memory";
import { describeCron, routineDue } from "./routines";
import {
  MORNING_CHECKIN_CRON,
  MORNING_CHECKIN_DESCRIPTION,
  MORNING_CHECKIN_ID,
  MORNING_CHECKIN_NAME,
  MORNING_CHECKIN_PROMPT,
  MORNING_CHECKIN_RUNS_WHILE_NOTE,
  ensureMorningCheckin,
  formatMorningSummary,
  isMorningCheckin,
} from "./morning-checkin";

const require = createRequire(import.meta.url);

let SQL: Awaited<ReturnType<typeof initSqlJs>>;

beforeAll(async () => {
  const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
  SQL = await initSqlJs({ wasmBinary: readFileSync(wasmPath) });
});

function openStore(): MemoryStore {
  return MemoryStore.open(new SQL.Database() as never);
}

describe("morning check-in routine definition", () => {
  it("is a daily 7:00 AM local routine with a plain name", () => {
    expect(MORNING_CHECKIN_ID).toBe("morning-checkin");
    expect(MORNING_CHECKIN_NAME).toBe("Morning check-in");
    expect(MORNING_CHECKIN_CRON).toBe("0 7 * * *");
    expect(describeCron(MORNING_CHECKIN_CRON)).toBe("Every day at 7:00 AM");
    expect(routineDue({ cron: MORNING_CHECKIN_CRON, lastRunAt: null, enabled: true }, new Date(2026, 11, 7, 7, 0, 10))).toBe(true);
    expect(routineDue({ cron: MORNING_CHECKIN_CRON, lastRunAt: null, enabled: true }, new Date(2026, 11, 7, 8, 0, 10))).toBe(false);
    expect(routineDue({ cron: MORNING_CHECKIN_CRON, lastRunAt: null, enabled: false }, new Date(2026, 11, 7, 7, 0, 10))).toBe(false);
  });

  it("describes itself in plain words and states its one limit", () => {
    expect(MORNING_CHECKIN_DESCRIPTION).toMatch(/Every morning at 7/);
    expect(MORNING_CHECKIN_DESCRIPTION).not.toMatch(/cron|MCP|escrow/i);
    expect(MORNING_CHECKIN_RUNS_WHILE_NOTE).toMatch(/open or sitting in the tray/);
    expect(MORNING_CHECKIN_RUNS_WHILE_NOTE).toMatch(/can't run while the computer is off/);
  });

  it("prompts for an honest, short, read-only summary", () => {
    expect(MORNING_CHECKIN_PROMPT).toMatch(/Nothing new overnight/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/read-only Polypad tools/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/saved notes/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/agent's score/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/paid job/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/Never guess a number, a score, or a job/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/Do not send, post, spend, sign, save, or change anything/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/If anything would need your approval, stop and say so/);
    expect(MORNING_CHECKIN_PROMPT).toMatch(/no more than 5 short lines/);
    // No jargon in the prompt a 12-year-old would trip over.
    expect(MORNING_CHECKIN_PROMPT).not.toMatch(/cron|MCP|TWAP|ERC-4337/i);
  });

  it("never instructs an approval-class action", () => {
    // The routine runs through the same chat turn as a user message,
    // so the approval dialog still guards any tool call — but the
    // prompt itself must never ask for one. Every spend/sign/send
    // verb in the prompt appears only inside a "do not" instruction.
    const lines = MORNING_CHECKIN_PROMPT.split("\n");
    for (const line of lines) {
      if (/send|post|spend|sign|buy|swap/i.test(line)) {
        expect(line).toMatch(/Do not|would need your approval/);
      }
    }
  });
});

describe("formatMorningSummary", () => {
  const date = new Date(2026, 11, 7, 7, 0);

  it("reports real findings, short and plain", () => {
    const summary = formatMorningSummary({
      date,
      findings: [
        { section: "agents", text: "Pilot Agent's score went up from 340 to 345." },
        { section: "jobs", text: "Pilot Agent finished a $10 paid job and was paid $9.75." },
        { section: "notes", text: "You saved a note: call Simon about the MLO meeting." },
      ],
      unavailable: [],
    });
    expect(summary).toContain("Good morning — Monday, December 7.");
    expect(summary).toContain("Pilot Agent's score went up from 340 to 345.");
    expect(summary).toContain("Pilot Agent finished a $10 paid job");
    expect(summary).toContain("call Simon about the MLO meeting");
    expect(summary).not.toContain("Nothing new overnight");
  });

  it("says plainly when nothing is new, and never invents activity", () => {
    const summary = formatMorningSummary({ date, findings: [], unavailable: [] });
    expect(summary).toBe("Good morning — Monday, December 7.\nNothing new overnight.");
    // No score, amount, or job appears unless a finding supplied it.
    expect(summary).not.toMatch(/score|\$|paid job|finished/i);
  });

  it("says which sources it could not check", () => {
    const summary = formatMorningSummary({
      date,
      findings: [],
      unavailable: ["your Polypad agent tools"],
    });
    expect(summary).toContain("Nothing new overnight.");
    expect(summary).toContain("I couldn't check your Polypad agent tools this morning");
    const partial = formatMorningSummary({
      date,
      findings: [{ section: "agents", text: "One agent's score went up." }],
      unavailable: ["your saved notes"],
    });
    expect(partial).toContain("One agent's score went up.");
    expect(partial).toContain("I couldn't check your saved notes this morning");
  });

  it("caps long summaries and drops blank findings", () => {
    const summary = formatMorningSummary({
      date,
      findings: [
        { section: "notes", text: "   " },
        ...Array.from({ length: 10 }, (_, i) => ({ section: "notes" as const, text: `Note ${i + 1}.` })),
      ],
      unavailable: [],
    });
    const bullets = summary.split("\n").filter((line) => line.startsWith("• "));
    expect(bullets).toHaveLength(6);
  });
});

describe("ensureMorningCheckin seeding", () => {
  it("seeds once, keeps pause/delete working, and never re-adds after delete", () => {
    const store = openStore();
    expect(ensureMorningCheckin(store)).toBe("created");
    const [routine] = store.listRoutines();
    expect(routine.id).toBe(MORNING_CHECKIN_ID);
    expect(routine.name).toBe(MORNING_CHECKIN_NAME);
    expect(routine.cron).toBe(MORNING_CHECKIN_CRON);
    expect(routine.prompt).toBe(MORNING_CHECKIN_PROMPT);
    expect(routine.enabled).toBe(true);
    expect(isMorningCheckin(routine)).toBe(true);

    // Second boot: no duplicate.
    expect(ensureMorningCheckin(store)).toBe("skipped");
    expect(store.listRoutines()).toHaveLength(1);

    // Pause and delete work like any other routine.
    store.updateRoutine(routine.id, { enabled: false });
    expect(store.listRoutines()[0].enabled).toBe(false);
    store.updateRoutine(routine.id, { enabled: true });
    store.deleteRoutine(routine.id);
    expect(store.listRoutines()).toEqual([]);

    // Deleted stays deleted — the next boot does not bring it back.
    expect(ensureMorningCheckin(store)).toBe("skipped");
    expect(store.listRoutines()).toEqual([]);
  });

  it("adopts an existing routine with the same id instead of duplicating", () => {
    const store = openStore();
    store.createRoutine({ id: MORNING_CHECKIN_ID, name: "Morning check-in", cron: "0 7 * * *", prompt: "custom" });
    expect(ensureMorningCheckin(store)).toBe("already-there");
    expect(store.listRoutines()).toHaveLength(1);
    expect(store.listRoutines()[0].prompt).toBe("custom");
  });
});
