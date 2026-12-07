import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { modelConfigFromState } from "@/lib/ai/server-model-config";

const STATE = {
  providers: [
    {
      id: "comfy",
      name: "ComfyUI",
      protocol: "comfyui",
      capability: "image",
      baseUrl: "http://192.168.0.27:8188",
      apiKey: "",
      workflow: "{\"1\":{\"class_type\":\"X\"}}",
      models: [{ id: "default", name: "default", checked: true }],
    },
    {
      id: "oa",
      name: "OpenAI",
      protocol: "openai",
      capability: "text",
      baseUrl: "https://api.openai.com",
      apiKey: "sk-test",
      secretKey: "sk-secret",
      models: [{ id: "gpt", name: "gpt", checked: true }],
    },
  ],
  defaultTextModel: { providerId: "oa", modelId: "gpt" },
  defaultImageModel: { providerId: "comfy", modelId: "default" },
  defaultVideoModel: null,
};

describe("modelConfigFromState", () => {
  it("resolves the default model of each capability", () => {
    const config = modelConfigFromState(STATE);
    assert.equal(config.text?.protocol, "openai");
    assert.equal(config.text?.modelId, "gpt");
    assert.equal(config.text?.apiKey, "sk-test");
    assert.equal(config.text?.secretKey, "sk-secret");
    assert.equal(config.image?.protocol, "comfyui");
    assert.equal(config.image?.baseUrl, "http://192.168.0.27:8188");
    assert.equal(config.video, null);
  });

  it("carries the ComfyUI workflow template along", () => {
    const config = modelConfigFromState(STATE);
    assert.ok(config.image?.workflow?.includes("class_type"));
  });

  it("returns null when the referenced provider is gone", () => {
    const config = modelConfigFromState({
      ...STATE,
      defaultImageModel: { providerId: "missing", modelId: "default" },
    });
    assert.equal(config.image, null);
  });
});
