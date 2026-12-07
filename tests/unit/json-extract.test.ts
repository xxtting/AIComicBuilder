import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractFencedBlock,
  extractJSONBlock,
  parseJSONLoose,
} from "@/lib/ai/json-extract";

describe("parseJSONLoose", () => {
  it("parses plain JSON", () => {
    assert.deepEqual(parseJSONLoose('{"a":1}'), { a: 1 });
    assert.deepEqual(parseJSONLoose('[1,2,3]'), [1, 2, 3]);
  });

  it("parses JSON inside a markdown fence", () => {
    const text = '```json\n{"a": 1}\n```';
    assert.deepEqual(parseJSONLoose(text), { a: 1 });
  });

  it("ignores a chatty preamble", () => {
    const text = '好的，这是解析结果：\n{"a": 1}';
    assert.deepEqual(parseJSONLoose(text), { a: 1 });
  });

  it("ignores trailing commentary", () => {
    const text = '{"a": 1}\n\n以上是解析结果，希望有帮助。';
    assert.deepEqual(parseJSONLoose(text), { a: 1 });
  });

  it("handles braces and quotes inside strings", () => {
    const text = 'prefix {"desc": "a {weird} value", "q": "say \\"hi\\""} suffix';
    assert.deepEqual(parseJSONLoose(text), { desc: "a {weird} value", q: 'say "hi"' });
  });

  it("strips control characters as a last resort", () => {
    const text = '{"a": "x\u0007y"}';
    assert.deepEqual(parseJSONLoose(text), { a: "xy" });
  });

  it("throws a descriptive error for unparsable output", () => {
    assert.throws(() => parseJSONLoose("not json at all", "script parse"), /Could not parse JSON for script parse/);
  });

  it("throws on empty output", () => {
    assert.throws(() => parseJSONLoose("   "), /Empty JSON response/);
  });
});

describe("extractJSONBlock", () => {
  it("returns the first balanced block", () => {
    assert.equal(extractJSONBlock('x {"a":{"b":1}} y'), '{"a":{"b":1}}');
    assert.equal(extractJSONBlock('[1,[2,3]]'), '[1,[2,3]]');
  });

  it("returns null when there is no JSON", () => {
    assert.equal(extractJSONBlock("nothing here"), null);
  });
});

describe("extractFencedBlock", () => {
  it("returns the fence content", () => {
    assert.equal(extractFencedBlock('```json\n{"a":1}\n```'), '{"a":1}');
  });

  it("returns null without a fence", () => {
    assert.equal(extractFencedBlock('{"a":1}'), null);
  });
});
