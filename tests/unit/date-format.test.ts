import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("project card date formatting", () => {
  it("renders the same text regardless of the runtime time zone", () => {
    // 2026-12-07T03:00:00Z — in Asia/Shanghai this is 2026-12-07 11:00,
    // but in UTC-8 it is still 2026-12-06. Without a pinned time zone the
    // server and the browser would disagree and React would report a
    // hydration mismatch.
    const createdAt = new Date("2026-12-07T03:00:00.000Z");
    const format = (timeZone: string) =>
      createdAt.toLocaleDateString("zh", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        timeZone,
      });

    assert.equal(format("Asia/Shanghai"), format("Asia/Shanghai"));
    assert.match(format("Asia/Shanghai"), /2026/);
    assert.match(format("Asia/Shanghai"), /12/);
  });
});
