/**
 * Serialized, latest-wins database persistence.
 *
 * `persist()` fires after nearly every mutation. Firing each export as an
 * independent async write let a slow older write land after a newer one
 * (rolling the on-disk database backwards) and let concurrent writes race
 * on the same temp file in Rust. This queue runs one write at a time and,
 * while a write is in flight, keeps only the newest pending snapshot —
 * intermediate snapshots are worthless once a newer one exists.
 */
export class PersistQueue {
  private writing = false;
  private pending: Uint8Array | null = null;
  private waiters: Array<{ resolve: () => void; reject: (err: unknown) => void }> = [];

  constructor(private readonly write: (bytes: Uint8Array) => Promise<void>) {}

  /** Queue a snapshot. Resolves once this snapshot (or a newer one) is on disk. */
  enqueue(bytes: Uint8Array): Promise<void> {
    this.pending = bytes;
    const done = new Promise<void>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
    void this.pump();
    return done;
  }

  private async pump(): Promise<void> {
    if (this.writing) return;
    this.writing = true;
    try {
      while (this.pending) {
        const bytes = this.pending;
        this.pending = null;
        const waiters = this.waiters;
        this.waiters = [];
        try {
          await this.write(bytes);
          for (const waiter of waiters) waiter.resolve();
        } catch (err) {
          for (const waiter of waiters) waiter.reject(err);
        }
      }
    } finally {
      this.writing = false;
    }
  }
}
