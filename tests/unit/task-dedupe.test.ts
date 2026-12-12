import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isSameTaskWork } from "@/lib/task-queue/queue";

describe("isSameTaskWork", () => {
  const base = {
    type: "frame_generate",
    projectId: "p1",
    episodeId: "e1",
    payload: { shotId: "s1", ratio: "16:9" },
  };

  it("matches an identical task", () => {
    assert.equal(isSameTaskWork(base, { ...base }), true);
  });

  it("ignores key order in the payload", () => {
    assert.equal(
      isSameTaskWork(
        { ...base, payload: { ratio: "16:9", shotId: "s1" } },
        { ...base },
      ),
      true,
    );
  });

  it("treats a payload stored as a JSON string the same as an object", () => {
    assert.equal(
      isSameTaskWork(
        { ...base, payload: JSON.stringify(base.payload) },
        { ...base },
      ),
      true,
    );
  });

  it("does not match a different shot", () => {
    assert.equal(
      isSameTaskWork(base, { ...base, payload: { shotId: "s2", ratio: "16:9" } }),
      false,
    );
  });

  it("does not match a different episode", () => {
    assert.equal(isSameTaskWork(base, { ...base, episodeId: "e2" }), false);
  });

  it("does not match a different type", () => {
    assert.equal(isSameTaskWork(base, { ...base, type: "video_generate" }), false);
  });

  it("does not match a null episode against an episode id", () => {
    assert.equal(
      isSameTaskWork({ ...base, episodeId: null }, { ...base }),
      false,
    );
  });
});
