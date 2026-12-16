import { describe, expect, it } from "vitest";
import { PersistQueue } from "./persist-queue";

const bytes = (value: number) => new Uint8Array([value]);

describe("PersistQueue", () => {
  it("never runs two writes at once and drops superseded snapshots", async () => {
    const written: number[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    let releaseFirst: () => void = () => {};
    const queue = new PersistQueue(async (snapshot) => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      if (written.length === 0) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      written.push(snapshot[0]);
      concurrent -= 1;
    });

    const first = queue.enqueue(bytes(1));
    const second = queue.enqueue(bytes(2));
    const third = queue.enqueue(bytes(3));
    releaseFirst();
    await Promise.all([first, second, third]);

    expect(maxConcurrent).toBe(1);
    // Snapshot 2 was superseded by 3 before it ever reached disk.
    expect(written).toEqual([1, 3]);
  });

  it("rejects the waiters of a failed write and keeps working after", async () => {
    let fail = true;
    const queue = new PersistQueue(async () => {
      if (fail) throw new Error("disk full");
    });
    await expect(queue.enqueue(bytes(1))).rejects.toThrow("disk full");
    fail = false;
    await expect(queue.enqueue(bytes(2))).resolves.toBeUndefined();
  });
});
