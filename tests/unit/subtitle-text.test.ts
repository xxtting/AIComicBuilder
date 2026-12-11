import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { stripStageDirections, formatSubtitleLine } from "@/lib/video/subtitle-layout";

describe("subtitle text", () => {
  it("removes performance directions from the spoken line", () => {
    assert.equal(stripStageDirections("（低声）册子上我的名字被划掉了。"), "册子上我的名字被划掉了。");
    assert.equal(stripStageDirections("（握紧铜钱）那这钱，是你给的。"), "那这钱，是你给的。");
    assert.equal(stripStageDirections("册子上我的名字被划掉了。"), "册子上我的名字被划掉了。");
  });

  it("keeps the speaker name but drops the direction", () => {
    assert.equal(formatSubtitleLine("沈砚", "（低声）册子上我的名字被划掉了。"), "沈砚：册子上我的名字被划掉了。");
  });

  it("drops the visual hint from the speaker name", () => {
    assert.equal(formatSubtitleLine("沈砚（束发旧纸）", "谁划的？"), "沈砚：谁划的？");
  });

  it("does not name a narrator on screen", () => {
    assert.equal(formatSubtitleLine("旁白", "天亮之前，他们已经排了两个时辰。"), "天亮之前，他们已经排了两个时辰。");
    assert.equal(formatSubtitleLine("画外音", "不是我。"), "不是我。");
  });
});
