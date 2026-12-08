import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLocalLogId } from "@/lib/local-log-id";

describe("createLocalLogId", () => {
  it("never returns the same id twice, even inside the same millisecond", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) ids.add(createLocalLogId());
    assert.equal(ids.size, 1000);
  });

  it("looks like a sortable local id", () => {
    const id = createLocalLogId();
    assert.match(id, /^local-\d+-\d+$/);
  });
});
