import { describe, expect, it } from "vitest";
import { buildCron, cronMatches, describeCron, formatTime12h, parseCron, routineDue } from "./routines";

describe("routines", () => {
  it("matches a five-field cron in local time", () => {
    const morning = new Date(2026, 11, 6, 9, 0, 30);
    expect(cronMatches("0 9 * * *", morning)).toBe(true);
    expect(cronMatches("15 9 * * *", morning)).toBe(false);
    expect(cronMatches("*/15 * * * *", new Date(2026, 11, 6, 9, 45))).toBe(true);
    expect(cronMatches("0 9 * * 1", morning)).toBe(morning.getDay() === 1);
    expect(() => parseCron("* * *")).toThrow(/5 fields/);
    expect(() => parseCron("60 * * * *")).not.toThrow();
    expect(cronMatches("60 * * * *", morning)).toBe(false);
  });

  it("runs once per matching minute and skips a disabled routine", () => {
    const now = new Date(2026, 11, 6, 9, 0, 10);
    expect(routineDue({ cron: "0 9 * * *", lastRunAt: null, enabled: true }, now)).toBe(true);
    expect(routineDue({ cron: "0 9 * * *", lastRunAt: now.getTime() - 5_000, enabled: true }, now)).toBe(false);
    expect(routineDue({ cron: "0 9 * * *", lastRunAt: now.getTime() - 60_000, enabled: true }, now)).toBe(true);
    expect(routineDue({ cron: "0 9 * * *", lastRunAt: null, enabled: false }, now)).toBe(false);
  });

  it("builds a cron from a plain schedule pick and describes it back", () => {
    expect(buildCron("daily", "08:00")).toBe("0 8 * * *");
    expect(buildCron("weekdays", "09:30")).toBe("30 9 * * 1-5");
    expect(buildCron("weekends", "10:05")).toBe("5 10 * * 0,6");
    expect(describeCron("0 8 * * *")).toBe("Every day at 8:00 AM");
    expect(describeCron("30 9 * * 1-5")).toBe("Weekdays at 9:30 AM");
    expect(describeCron("0 10 * * 0,6")).toBe("Weekends at 10:00 AM");
    expect(describeCron("0 9 * * 1")).toBe("Every Monday at 9:00 AM");
    expect(describeCron("0 12 * * *")).toBe("Every day at 12:00 PM");
    expect(describeCron("0 0 * * *")).toBe("Every day at 12:00 AM");
    expect(describeCron("not cron")).toBe("On schedule not cron");
    expect(describeCron("*/15 * * * *")).toBe("On schedule */15 * * * *");
    expect(formatTime12h(0, 5)).toBe("12:05 AM");
    expect(formatTime12h(13, 0)).toBe("1:00 PM");
  });
});
