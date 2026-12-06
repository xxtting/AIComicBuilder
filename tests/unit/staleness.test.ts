import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hashScript } from "@/lib/staleness";

describe("hashScript", () => {
  it("is deterministic for the same input", () => {
    assert.equal(hashScript("场景一：雨夜"), hashScript("场景一：雨夜"));
  });

  it("changes when the script changes", () => {
    assert.notEqual(hashScript("场景一：雨夜"), hashScript("场景一：晴天"));
  });

  it("treats empty and missing scripts identically", () => {
    assert.equal(hashScript(""), hashScript(undefined as unknown as string));
  });

  it("returns a short hex digest", () => {
    const h = hashScript("abc");
    assert.equal(h.length, 16);
    assert.match(h, /^[0-9a-f]{16}$/);
  });
});
