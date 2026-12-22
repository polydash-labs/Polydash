import { describe, expect, it, vi } from "vitest";
import { singleFlight, withTimeout } from "./async-utils";

describe("withTimeout", () => {
  it("resolves with the value when work finishes in time", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 1_000, "fallback")).resolves.toBe("ok");
  });

  it("resolves with the fallback when work hangs", async () => {
    vi.useFakeTimers();
    try {
      const pending = withTimeout(new Promise<string>(() => {}), 5_000, "fallback");
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toBe("fallback");
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves with the fallback instead of rejecting when work fails", async () => {
    await expect(withTimeout(Promise.reject(new Error("keychain down")), 1_000, "fallback")).resolves.toBe("fallback");
  });
});

describe("singleFlight", () => {
  it("collapses overlapping calls into one run", async () => {
    let runs = 0;
    let release: (value: string) => void = () => {};
    const guarded = singleFlight(async () => {
      runs += 1;
      return new Promise<string>((resolve) => {
        release = resolve;
      });
    });
    const first = guarded();
    const second = guarded();
    expect(runs).toBe(1);
    release("done");
    await expect(first).resolves.toBe("done");
    await expect(second).resolves.toBe("done");
    // After settling, the next call runs fresh.
    const third = guarded();
    expect(runs).toBe(2);
    release("again");
    await expect(third).resolves.toBe("again");
  });

  it("clears the guard after a rejection so a retry can run", async () => {
    let runs = 0;
    const guarded = singleFlight(async () => {
      runs += 1;
      if (runs === 1) throw new Error("sync failed");
      return "ok";
    });
    await expect(guarded()).rejects.toThrow("sync failed");
    await expect(guarded()).resolves.toBe("ok");
    expect(runs).toBe(2);
  });
});
