import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applyTemplatePlaceholders,
  collectOutputFiles,
  isVideoFile,
  pickImageFile,
  pickVideoFile,
  resolveDimensions,
} from "@/lib/ai/providers/comfyui";

describe("applyTemplatePlaceholders", () => {
  it("replaces known placeholders", () => {
    const out = applyTemplatePlaceholders(
      '{"text": "{{prompt}}", "seed": {{seed}}, "w": {{width}}}',
      { prompt: "a cat", seed: 42, width: 1024 },
    );
    assert.match(out, /"a cat"/);
    assert.match(out, /42/);
    assert.match(out, /1024/);
  });

  it("leaves unknown placeholders untouched", () => {
    const out = applyTemplatePlaceholders('"{{nope}}"', { prompt: "x" });
    assert.equal(out, '"{{nope}}"');
  });

  it("tolerates whitespace inside the braces", () => {
    const out = applyTemplatePlaceholders("{{ prompt }}", { prompt: "hi" });
    assert.equal(out, "hi");
  });

  it("keeps a valid JSON document valid", () => {
    const template = JSON.stringify({
      "1": { class_type: "KSampler", inputs: { text: "{{prompt}}", seed: "{{seed}}" } },
    });
    const out = applyTemplatePlaceholders(template, { prompt: "a dog", seed: 7 });
    const parsed = JSON.parse(out);
    assert.equal(parsed["1"].inputs.text, "a dog");
    assert.equal(parsed["1"].inputs.seed, "7");
  });
});

describe("resolveDimensions", () => {
  it("parses an explicit size", () => {
    assert.deepEqual(resolveDimensions("1280x720"), { width: 1280, height: 720 });
    assert.deepEqual(resolveDimensions("512*512"), { width: 512, height: 512 });
  });

  it("maps aspect ratios", () => {
    const sixteenNine = resolveDimensions(undefined, "16:9");
    assert.ok(sixteenNine.width > sixteenNine.height);
    const nineSixteen = resolveDimensions(undefined, "9:16");
    assert.ok(nineSixteen.height > nineSixteen.width);
  });

  it("falls back to a square", () => {
    assert.deepEqual(resolveDimensions(), { width: 1024, height: 1024 });
    assert.deepEqual(resolveDimensions(undefined, "weird"), { width: 1024, height: 1024 });
  });
});

describe("collectOutputFiles", () => {
  it("gathers video (gifs) and image outputs", () => {
    const history = {
      "abc": {
        outputs: {
          "9": { gifs: [{ filename: "v.mp4", subfolder: "", type: "output" }] },
          "12": { images: [{ filename: "f.png", subfolder: "", type: "output" }] },
        },
      },
    };
    const files = collectOutputFiles(history);
    assert.equal(files.length, 2);
    assert.ok(pickVideoFile(files));
    assert.ok(pickImageFile(files));
  });

  it("returns an empty list for an empty history", () => {
    assert.deepEqual(collectOutputFiles({}), []);
  });
});

describe("file kind detection", () => {
  it("detects video extensions", () => {
    assert.ok(isVideoFile("clip.MP4"));
    assert.ok(isVideoFile("clip.webm"));
    assert.ok(!isVideoFile("frame.png"));
  });
});
