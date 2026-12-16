/**
 * Small async guards for startup and background work.
 *
 * Boot-time keychain/session checks must finish before the Setup gate is
 * decided (otherwise signed-in users see Setup flash), but a hung keychain
 * must never hang the whole app — `withTimeout` bounds the wait.
 * `singleFlight` collapses overlapping calls (the 60s sync timer racing a
 * manual "Sync now") into one run whose result every caller shares.
 */

export function withTimeout<T>(work: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, timeoutMs);
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

export function singleFlight<Args extends unknown[], Result>(
  run: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  let inFlight: Promise<Result> | null = null;
  return (...args: Args) => {
    if (inFlight) return inFlight;
    inFlight = run(...args).finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}
