import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createAIProvider, createVideoProvider } from "@/lib/ai/provider-factory";

const TEXT_PROTOCOLS = ["openai", "gemini", "kling", "dashscope", "comfyui"];
const VIDEO_PROTOCOLS = ["seedance", "gemini", "kling", "wan", "ucloud-seedance", "comfyui"];

describe("provider factory", () => {
  it("builds a text provider for every supported protocol", () => {
    for (const protocol of TEXT_PROTOCOLS) {
      const provider = createAIProvider({
        protocol,
        baseUrl: "https://example.invalid/v1",
        apiKey: "test-key",
        modelId: "test-model",
      });
      assert.ok(provider, `no provider for ${protocol}`);
      assert.equal(typeof provider.generateText, "function");
    }
  });

  it("builds a video provider for every supported protocol", () => {
    for (const protocol of VIDEO_PROTOCOLS) {
      const provider = createVideoProvider({
        protocol,
        baseUrl: "https://example.invalid/v1",
        apiKey: "test-key",
        modelId: "test-model",
      });
      assert.ok(provider, `no provider for ${protocol}`);
    }
  });

  it("throws on an unknown text protocol", () => {
    assert.throws(
      () =>
        createAIProvider({
          protocol: "not-a-protocol",
          baseUrl: "https://example.invalid/v1",
          apiKey: "k",
          modelId: "m",
        }),
      /Unsupported AI protocol/
    );
  });

  it("throws on an unknown video protocol", () => {
    assert.throws(
      () =>
        createVideoProvider({
          protocol: "not-a-protocol",
          baseUrl: "https://example.invalid/v1",
          apiKey: "k",
          modelId: "m",
        }),
      /Unsupported video protocol/
    );
  });
});
