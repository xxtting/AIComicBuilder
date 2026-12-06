import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  mapWithConcurrency,
  mapWithConcurrencySettled,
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
