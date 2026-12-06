import { describe, expect, it } from "vitest";
import { cronMatches, parseCron, routineDue } from "./routines";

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
});
