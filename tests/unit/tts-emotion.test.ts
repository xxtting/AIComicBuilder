import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { emotionToVoiceParams } from "@/lib/tts/minimax-tts";

describe("emotion to voice params", () => {
  it("speeds up angry lines and slows down broken ones", () => {
    const angry = emotionToVoiceParams("愤怒");
    const broken = emotionToVoiceParams("哽咽");
    assert.equal(angry.speed, 2, "angry should be fast");
    assert.equal(broken.speed, 0, "broken should be slow");
    const sad = emotionToVoiceParams("悲伤");
    assert.ok(angry.pitch > sad.pitch, "angry should be higher pitched than grief");
  });

  it("keeps a calm line at the default", () => {
    assert.deepEqual(emotionToVoiceParams("克制"), { speed: 1, pitch: 0 });
  });

  it("falls back to neutral without an emotion", () => {
    assert.deepEqual(emotionToVoiceParams(""), { speed: 1, pitch: 0 });
    assert.deepEqual(emotionToVoiceParams(null), { speed: 1, pitch: 0 });
    assert.deepEqual(emotionToVoiceParams(undefined), { speed: 1, pitch: 0 });
  });

  it("maps a low, suppressed delivery", () => {
    const low = emotionToVoiceParams("低沉");
    assert.ok(low.pitch <= -2, "low voice should be at least two steps down");
  });

  it("only produces integer speed and pitch (the endpoint rejects floats)", () => {
    for (const emotion of ["愤怒", "哽咽", "低沉", "高兴", "克制", "试探", "悲伤"]) {
      const p = emotionToVoiceParams(emotion);
      assert.ok(Number.isInteger(p.speed), `speed for ${emotion} must be an integer`);
      assert.ok(Number.isInteger(p.pitch), `pitch for ${emotion} must be an integer`);
    }
  });
});
