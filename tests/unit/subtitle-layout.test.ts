import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  wrapSubtitleText,
  displayWidth,
  buildAssDocument,
  escapeAssText,
  formatAssTime,
} from "@/lib/video/subtitle-layout";

describe("subtitle layout", () => {
  it("keeps a short line on one row", () => {
    assert.deepEqual(wrapSubtitleText("册子上我的名字被划掉了。"), ["册子上我的名字被划掉了。"]);
  });

  it("breaks after punctuation when the line is too long", () => {
    const long = "这是一句很长的台词，需要被正确地折成两行显示，否则会被裁掉。";
    const lines = wrapSubtitleText(long);
    assert.equal(lines.length, 2);
    assert.ok(lines[0].endsWith("，") || lines[0].endsWith("。"));
    assert.equal(lines.join(""), long.replace(/\s+/gu, ""));
  });

  it("breaks at the width limit when there is no punctuation", () => {
    const long = "没有标点的一句话但是非常非常长需要被切开否则就会溢出裁切掉";
    const lines = wrapSubtitleText(long);
    assert.equal(lines.length, 2);
    assert.ok(displayWidth(lines[0]) <= 42);
  });

  it("counts CJK as double width", () => {
    assert.equal(displayWidth("中"), 2);
    assert.equal(displayWidth("ab"), 2);
  });

  it("escapes ASS control characters", () => {
    assert.equal(escapeAssText("a{b}c"), "a\\{b\\}c");
    assert.equal(escapeAssText("line1\nline2"), "line1\\Nline2");
  });

  it("formats ASS timestamps", () => {
    assert.equal(formatAssTime(0), "0:00:00.00");
    assert.equal(formatAssTime(3661.5), "1:01:01.50");
  });

  it("writes PlayRes from the real video size", () => {
    const doc = buildAssDocument({
      cues: [{ start: 0, end: 2, text: "台词" }],
      width: 1152,
      height: 640,
    });
    assert.match(doc, /PlayResX: 1152/);
    assert.match(doc, /PlayResY: 640/);
    assert.match(doc, /WrapStyle: 2/);
    assert.match(doc, /Dialogue: 0,0:00:00\.00,0:00:02\.00/);
  });
});
