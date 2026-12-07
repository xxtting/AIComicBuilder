/**
 * Bounded-concurrency helpers.
 *
 * Why: batch generation used to fan out every shot at once with a bare
 * `Promise.all` / `Promise.allSettled`, which hammered upstream model APIs
 * with 20+ simultaneous requests and tripped provider rate limits.
 *
 * These helpers keep the original call-site semantics (results in input order,
 * failures captured instead of thrown) while capping how many tasks are in
 * flight at the same time.
 */

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  if (!Number.isFinite(limit) || limit < 1) {
    throw new RangeError(`concurrency limit must be a finite number >= 1, got ${limit}`);
  }
  if (items.length === 0) return [];

  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = {
          status: "fulfilled",
          value: await fn(items[index], index),
        };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  };

  const workers: Promise<void>[] = [];
  const workerCount = Math.min(limit, items.length);
  for (let i = 0; i < workerCount; i++) {
    workers.push(worker());
  }

  await Promise.all(workers);
  return results;
}

/**
 * Same as mapWithConcurrency but resolves with the fulfilled values only,
 * dropping rejected ones. Handy when partial success is acceptable.
 */
export async function mapWithConcurrencySettled<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const settled = await mapWithConcurrency(items, limit, fn);
  const values: R[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") values.push(result.value);
  }
  return values;
}

/**
 * Drop-in replacement for `Promise.all(items.map(fn))` with a concurrency cap.
 *
 * - Resolves with the values in input order (same shape as Promise.all).
 * - If one or more tasks reject, the first rejection is re-thrown after all
 *   tasks have settled, so no task is left running unattended.
 */
export async function mapWithConcurrencyValues<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const settled = await mapWithConcurrency(items, limit, fn);
  const values: R[] = new Array(settled.length);
  let firstReason: unknown;
  let hasFailure = false;
  for (let i = 0; i < settled.length; i++) {
    const result = settled[i];
    if (result.status === "fulfilled") {
      values[i] = result.value;
    } else if (!hasFailure) {
      hasFailure = true;
      firstReason = result.reason;
    }
  }
  if (hasFailure) throw firstReason;
  return values;
}

/** Default number of upstream model calls allowed in flight at once. */
export const DEFAULT_BATCH_CONCURRENCY_LIMIT = 3;

/**
 * Resolve the batch concurrency limit from the environment.
 *
 * Different providers have very different rate limits (Seedance 5.x allows
 * 50 IPM, a self-hosted gateway may allow far less), so the cap is
 * configurable instead of hard-coded.
 *
 * @param env environment to read (defaults to process.env)
 */
export function getBatchConcurrencyLimit(env: Record<string, string | undefined> = process.env): number {
  const raw = env.BATCH_CONCURRENCY_LIMIT;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return DEFAULT_BATCH_CONCURRENCY_LIMIT;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) {
    console.warn(`[concurrency] invalid BATCH_CONCURRENCY_LIMIT="${raw}", falling back to ${DEFAULT_BATCH_CONCURRENCY_LIMIT}`);
    return DEFAULT_BATCH_CONCURRENCY_LIMIT;
  }
  return Math.floor(parsed);
}
