import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { emotionToVoiceParams } from "@/lib/tts/minimax-tts";

describe("emotion to voice params", () => {
  it("speeds up angry lines and slows down broken ones", () => {
    const angry = emotionToVoiceParams("愤怒");
    const broken = emotionToVoiceParams("哽咽");
    assert.ok(angry.speed > 1, "angry should be faster");
    assert.ok(broken.speed < 1, "broken should be slower");
    assert.ok(angry.pitch > broken.pitch, "angry should be higher pitched");
  });

  it("keeps a calm line near the default", () => {
    const calm = emotionToVoiceParams("克制");
    assert.ok(calm.speed <= 1 && calm.speed >= 0.9);
    assert.ok(calm.pitch <= 1 && calm.pitch >= 0.9);
  });

  it("falls back to neutral without an emotion", () => {
    assert.deepEqual(emotionToVoiceParams(""), { speed: 1, pitch: 1 });
    assert.deepEqual(emotionToVoiceParams(null), { speed: 1, pitch: 1 });
    assert.deepEqual(emotionToVoiceParams(undefined), { speed: 1, pitch: 1 });
  });

  it("maps a low, suppressed delivery", () => {
    const low = emotionToVoiceParams("低沉");
    assert.ok(low.pitch < 0.95, "low voice should be lower pitched");
  });
});
