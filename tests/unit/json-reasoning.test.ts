import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseJSONLoose, stripReasoningBlocks } from "@/lib/ai/json-extract";

describe("stripReasoningBlocks", () => {
  it("removes a <think> block", () => {
    const text =
      '<think>We need answer only JSON array, despite developer says JSON object. ' +
      'Need list [a, b] of names.</think>\n{"characters":[{"name":"沈母"}]}';
    const out = stripReasoningBlocks(text);
    assert.ok(!out.includes("<think>"));
    assert.ok(out.startsWith("{"));
  });

  it("removes <reasoning> blocks", () => {
    const out = stripReasoningBlocks('<reasoning>thinking</reasoning>{"a":1}');
    assert.equal(out, '{"a":1}');
  });
});

describe("parseJSONLoose with reasoning models", () => {
  it("ignores the reasoning block and parses the real answer", () => {
    const text =
      '<think>We need answer only JSON array. Need list [沈母, 卖粟汉子].</think>\n' +
      '{"characters":[{"name":"沈母"}],"relationships":[]}';
    const parsed = parseJSONLoose<{ characters: Array<{ name: string }> }>(text, "import chars");
    assert.equal(parsed.characters[0].name, "沈母");
  });

  it("still handles a fenced answer after reasoning", () => {
    const text = '<think>hmm</think>\n```json\n{"characters":[{"name":"A"}]}\n```';
    const parsed = parseJSONLoose<{ characters: Array<{ name: string }> }>(text);
    assert.equal(parsed.characters[0].name, "A");
  });
});
