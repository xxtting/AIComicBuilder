import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  matchDialogueCharacter,
  layoutDialogueRatios,
  stripVisualHint,
  isNarratorSpeaker,
} from "@/lib/dialogue-matching";

const cast = [
  { id: "c1", name: "沈砚", visualHint: "束发旧纸" },
  { id: "c2", name: "赵樾", visualHint: "喉伤刀疤" },
  { id: "c3", name: "旁白", visualHint: null },
];

describe("dialogue speaker matching", () => {
  it("matches the exact name", () => {
    assert.equal(matchDialogueCharacter("沈砚", cast)?.id, "c1");
  });

  it("matches a name carrying its visual hint", () => {
    assert.equal(matchDialogueCharacter("沈砚（束发旧纸）", cast)?.id, "c1");
  });

  it("matches a name with stray whitespace", () => {
    assert.equal(matchDialogueCharacter("  赵樾 ", cast)?.id, "c2");
  });

  it("matches when the speaker carries the character name inside a longer line", () => {
    assert.equal(matchDialogueCharacter("沈砚（束发旧纸）低声说", cast)?.id, "c1");
  });

  it("prefers the longest contained name", () => {
    const long = [
      { id: "a", name: "流民", visualHint: null },
      { id: "b", name: "流民乙", visualHint: null },
    ];
    assert.equal(matchDialogueCharacter("流民乙", long)?.id, "b");
  });

  it("routes narration to the narrator character", () => {
    assert.equal(matchDialogueCharacter("旁白", cast)?.id, "c3");
    assert.equal(matchDialogueCharacter("画外音", cast)?.id, "c3");
  });

  it("returns null for an unknown speaker instead of guessing", () => {
    assert.equal(matchDialogueCharacter("卖粟汉子", cast), null);
  });

  it("detects narrator speakers", () => {
    assert.equal(isNarratorSpeaker("旁白"), true);
    assert.equal(isNarratorSpeaker("解说"), true);
    assert.equal(isNarratorSpeaker("沈砚"), false);
  });

  it("strips a trailing visual hint", () => {
    assert.equal(stripVisualHint("沈砚（束发旧纸）"), "沈砚");
    assert.equal(stripVisualHint("沈砚(束发旧纸)"), "沈砚");
    assert.equal(stripVisualHint("沈砚"), "沈砚");
  });
});

describe("dialogue timing layout", () => {
  it("gives a single line the whole shot", () => {
    const r = layoutDialogueRatios(["一句台词"]);
    assert.equal(r[0].startRatio, "0.0000");
    assert.equal(r[0].endRatio, "1.0000");
  });

  it("lays several lines out back to back in proportion to length", () => {
    const r = layoutDialogueRatios(["短", "长长长长长长长"]);
    assert.equal(r.length, 2);
    assert.equal(r[0].endRatio, r[1].startRatio);
    assert.ok(Number(r[1].endRatio) > Number(r[0].endRatio));
    assert.equal(r[1].endRatio, "1.0000");
  });
});