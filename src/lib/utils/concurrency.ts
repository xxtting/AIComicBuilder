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
