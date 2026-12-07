import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { substituteInValue } from "@/lib/ai/providers/comfyui";

describe("substituteInValue", () => {
  it("keeps a multi-line prompt valid", () => {
    const template = {
      "4": { class_type: "TextEncode", inputs: { text: "{{prompt}}" } },
    };
    const prompt = "line one\nline two\nline three";
    const out = substituteInValue(template, { prompt }) as any;
    assert.equal(out["4"].inputs.text, prompt);
    assert.doesNotThrow(() => JSON.stringify(out));
  });

  it("preserves numeric types for exact placeholders", () => {
    const out = substituteInValue({ seed: "{{seed}}", w: "{{width}}" }, { seed: 42, width: 1024 }) as any;
    assert.equal(out.seed, 42);
    assert.equal(out.w, 1024);
  });

  it("substitutes inside longer strings and keeps unknown placeholders", () => {
    const out = substituteInValue({ a: "prefix {{prompt}} suffix", b: "{{nope}}" }, { prompt: "X" }) as any;
    assert.equal(out.a, "prefix X suffix");
    assert.equal(out.b, "{{nope}}");
  });

  it("walks arrays and nested objects", () => {
    const out = substituteInValue({ inputs: { list: ["{{seed}}", { x: "{{prompt}}" }] } }, { seed: 7, prompt: "p" }) as any;
    assert.equal(out.inputs.list[0], 7);
    assert.equal(out.inputs.list[1].x, "p");
  });
});
