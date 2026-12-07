import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BATCH_CONCURRENCY_LIMIT,
  getBatchConcurrencyLimit,
  mapWithConcurrency,
  mapWithConcurrencySettled,
  mapWithConcurrencyValues,
} from "@/lib/utils/concurrency";

describe("mapWithConcurrency", () => {
  it("returns an empty array for empty input without calling the task", async () => {
    let called = 0;
    const res = await mapWithConcurrency([], 4, async () => {
      called++;
      return 1;
    });
    assert.deepEqual(res, []);
    assert.equal(called, 0);
  });

  it("keeps results in input order", async () => {
    const items = [5, 1, 4, 2, 3];
    const res = await mapWithConcurrency(items, 2, async (n) => {
      await new Promise((r) => setTimeout(r, n * 10));
      return n * 10;
    });
    assert.deepEqual(
      res.map((r) => (r.status === "fulfilled" ? r.value : null)),
      [50, 10, 40, 20, 30]
    );
  });

  it("never exceeds the concurrency limit", async () => {
    let inFlight = 0;
    let peak = 0;
    await mapWithConcurrency(Array.from({ length: 20 }, (_, i) => i), 3, async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return null;
    });
    assert.ok(peak <= 3, `peak concurrency was ${peak}`);
    assert.ok(peak > 1, "expected real concurrency, got serial execution");
  });

  it("captures rejections instead of throwing", async () => {
    const res = await mapWithConcurrency([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error("boom");
      return n;
    });
    assert.equal(res[0].status, "fulfilled");
    assert.equal(res[1].status, "rejected");
    assert.equal(res[2].status, "fulfilled");
  });

  it("rejects an invalid limit", async () => {
    await assert.rejects(() => mapWithConcurrency([1], 0, async () => 1), /limit/);
    await assert.rejects(() => mapWithConcurrency([1], -1, async () => 1), /limit/);
    await assert.rejects(() => mapWithConcurrency([1], NaN, async () => 1), /limit/);
  });
});

describe("mapWithConcurrencySettled", () => {
  it("drops rejected results", async () => {
    const res = await mapWithConcurrencySettled([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error("boom");
      return n;
    });
    assert.deepEqual(res, [1, 3]);
  });
});

describe("mapWithConcurrencyValues", () => {
  it("behaves like Promise.all: values in input order", async () => {
    const res = await mapWithConcurrencyValues([5, 1, 4], 2, async (n) => {
      await new Promise((r) => setTimeout(r, n * 10));
      return n * 2;
    });
    assert.deepEqual(res, [10, 2, 8]);
  });

  it("rethrows the first rejection once every task settled", async () => {
    let settledCount = 0;
    await assert.rejects(
      () =>
        mapWithConcurrencyValues([1, 2, 3], 2, async (n) => {
          if (n === 1) throw new Error("first-boom");
          await new Promise((r) => setTimeout(r, 5));
          settledCount++;
          return n;
        }),
      /first-boom/
    );
    assert.equal(settledCount, 2, "the other tasks should have been awaited");
  });
});

describe("getBatchConcurrencyLimit", () => {
  it("defaults to 3", () => {
    assert.equal(getBatchConcurrencyLimit({}), DEFAULT_BATCH_CONCURRENCY_LIMIT);
    assert.equal(DEFAULT_BATCH_CONCURRENCY_LIMIT, 3);
  });

  it("reads a valid limit from the environment", () => {
    assert.equal(getBatchConcurrencyLimit({ BATCH_CONCURRENCY_LIMIT: "5" }), 5);
    assert.equal(getBatchConcurrencyLimit({ BATCH_CONCURRENCY_LIMIT: " 2 " }), 2);
  });

  it("falls back to the default for invalid values", () => {
    assert.equal(getBatchConcurrencyLimit({ BATCH_CONCURRENCY_LIMIT: "0" }), 3);
    assert.equal(getBatchConcurrencyLimit({ BATCH_CONCURRENCY_LIMIT: "-1" }), 3);
    assert.equal(getBatchConcurrencyLimit({ BATCH_CONCURRENCY_LIMIT: "abc" }), 3);
    assert.equal(getBatchConcurrencyLimit({ BATCH_CONCURRENCY_LIMIT: "" }), 3);
  });
});
