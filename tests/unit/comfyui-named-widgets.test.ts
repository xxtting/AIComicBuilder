import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { convertUItoAPI } from "@/lib/ai/providers/comfyui-graph";

const INPUT_TYPES = {
  SaveImageAdvanced: {
    input: {
      required: {
        images: ["IMAGE", {}],
        filename_prefix: ["STRING", {}],
        format: ["COMFY_DYNAMICCOMBO_V3", {}],
      },
    },
  },
};

describe("convertUItoAPI with widgets_values_named", () => {
  it("uses named widget values instead of guessing positions", () => {
    const ui = {
      nodes: [
        {
          id: 461,
          type: "SaveImageAdvanced",
          inputs: [{ name: "images", type: "IMAGE", link: 10 }],
          outputs: [],
          widgets_values: ["prefix", "png", "8-bit", "sRGB"],
          widgets_values_named: {
            filename_prefix: "prefix",
            format: "png",
            "format.bit_depth": "8-bit",
            "format.input_color_space": "sRGB",
          },
        },
      ],
      links: [[10, 1, 0, 461, 0, "IMAGE"]],
    };
    const api = convertUItoAPI(ui, INPUT_TYPES);
    const inputs = api["461"].inputs as Record<string, unknown>;
    assert.equal(inputs.filename_prefix, "prefix");
    assert.equal(inputs.format, "png");
    assert.equal(inputs["format.bit_depth"], "8-bit");
    assert.equal(inputs["format.input_color_space"], "sRGB");
    assert.deepEqual(inputs.images, ["1", 0]);
  });
});
