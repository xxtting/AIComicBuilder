import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractJSON } from "@/lib/ai/ai-sdk";

describe("extractJSON (ai-sdk)", () => {
  it("returns plain JSON unchanged", () => {
    assert.equal(extractJSON('{"a":1}'), '{"a":1}');
  });

  it("unwraps a markdown fence", () => {
    assert.equal(extractJSON('```json\n{"a":1}\n```'), '{"a":1}');
  });

  it("drops a chatty preamble", () => {
    assert.equal(extractJSON('好的，结果如下：{"a":1}'), '{"a":1}');
  });

  it("drops trailing commentary", () => {
    assert.equal(extractJSON('{"a":1}\n希望有帮助'), '{"a":1}');
  });

  it("keeps non-JSON text as-is (minus control characters)", () => {
    assert.equal(extractJSON("just text"), "just text");
  });
});
