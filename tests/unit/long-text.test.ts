import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { describeModelError } from "@/lib/ai/long-text";

describe("describeModelError", () => {
  it("explains the undici headers timeout in actionable terms", () => {
    const msg = describeModelError(
      new Error("Cannot connect to API: Headers Timeout Error"),
    );
    assert.match(msg, /5 分钟/);
    assert.match(msg, /Headers Timeout Error/);
  });

  it("keeps the original message for unknown errors", () => {
    assert.equal(describeModelError(new Error("boom")), "boom");
  });

  it("recognises retry exhaustion", () => {
    const msg = describeModelError(
      new Error("Failed after 3 attempts. Last error: boom"),
    );
    assert.match(msg, /重试/);
  });
});
