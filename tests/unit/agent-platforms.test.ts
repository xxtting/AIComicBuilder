import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_PLATFORMS,
  getAgentPlatform,
  isAgentPlatformId,
  parseAgentExtra,
  readJsonPath,
} from "@/lib/ai/agent-platforms";

describe("agent platform registry", () => {
  it("exposes the platforms the UI and API agree on", () => {
    const ids = AGENT_PLATFORMS.map((p) => p.id);
    assert.deepEqual(ids, ["bailian", "dify", "coze", "openai", "custom"]);
    for (const id of ids) assert.equal(isAgentPlatformId(id), true);
    assert.equal(isAgentPlatformId("nope"), false);
  });

  it("marks which platforms need an endpoint and a model", () => {
    assert.deepEqual(getAgentPlatform("openai")?.fields, ["baseUrl", "modelId"]);
    assert.deepEqual(getAgentPlatform("custom")?.fields, ["extra"]);
    assert.equal(getAgentPlatform("custom")?.requiresApiKey, false);
    assert.equal(getAgentPlatform("dify")?.supportsStreaming, true);
  });
});

describe("parseAgentExtra", () => {
  it("parses a JSON string, an object and garbage", () => {
    assert.deepEqual(parseAgentExtra('{"url":"http://x/y"}'), { url: "http://x/y" });
    assert.deepEqual(parseAgentExtra({ url: "http://x/y" }), { url: "http://x/y" });
    assert.deepEqual(parseAgentExtra("not json"), {});
    assert.deepEqual(parseAgentExtra(null), {});
  });
});

describe("readJsonPath", () => {
  it("walks a dot path", () => {
    const src = { data: { answer: "ok" }, list: [{ id: 1 }] };
    assert.equal(readJsonPath(src, "data.answer"), "ok");
    assert.equal(readJsonPath(src, "list.0.id"), 1);
    assert.equal(readJsonPath(src, "data.missing"), undefined);
    assert.equal(readJsonPath(src, "nope.deep"), undefined);
    assert.equal(readJsonPath(src, ""), src);
  });
});
