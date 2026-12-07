import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  convertUItoAPI,
  isAPIGraph,
  isUIGraph,
} from "@/lib/ai/providers/comfyui-graph";

const INPUT_TYPES = {
  KSampler: {
    input: {
      required: {
        model: ["MODEL", {}],
        seed: ["INT", { control_after_generate: true }],
        steps: ["INT", {}],
        cfg: ["FLOAT", {}],
        sampler_name: [["euler", "ddim"], {}],
      },
    },
  },
  CLIPTextEncode: {
    input: {
      required: {
        text: ["STRING", { multiline: true }],
        clip: ["CLIP", {}],
      },
    },
  },
  SaveImage: {
    input: {
      required: {
        images: ["IMAGE", {}],
        filename_prefix: ["STRING", {}],
      },
    },
  },
};

const UI_GRAPH = {
  nodes: [
    {
      id: 1,
      type: "KSampler",
      inputs: [{ name: "model", type: "MODEL", link: 10 }],
      outputs: [{ name: "LATENT", type: "LATENT", links: [11] }],
      widgets_values: [123, "fixed", 20, 8, "euler"],
    },
    {
      id: 2,
      type: "CLIPTextEncode",
      inputs: [{ name: "clip", type: "CLIP", link: 12 }],
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING", links: [10] }],
      widgets_values: ["a red panda"],
    },
    {
      id: 3,
      type: "SaveImage",
      inputs: [{ name: "images", type: "IMAGE", link: 11 }],
      outputs: [],
      widgets_values: ["out"],
    },
    {
      id: 4,
      type: "MarkdownNote",
      inputs: [],
      outputs: [],
      widgets_values: ["just a note"],
    },
  ],
  links: [
    [10, 2, 0, 1, 0, "MODEL"],
    [11, 1, 0, 3, 0, "LATENT"],
    [12, 2, 0, 2, 0, "CLIP"],
  ],
};

describe("convertUItoAPI", () => {
  it("maps connections to [originId, originSlot] with a string id", () => {
    const api = convertUItoAPI(UI_GRAPH, INPUT_TYPES);
    assert.deepEqual(api["1"].inputs.model, ["2", 0]);
    assert.deepEqual(api["3"].inputs.images, ["1", 0]);
    assert.equal(typeof api["1"].inputs.model[0], "string");
  });

  it("maps widget values in INPUT_TYPES order", () => {
    const api = convertUItoAPI(UI_GRAPH, INPUT_TYPES);
    assert.equal(api["1"].inputs.seed, 123);
    assert.equal(api["1"].inputs.steps, 20);
    assert.equal(api["1"].inputs.cfg, 8);
    assert.equal(api["1"].inputs.sampler_name, "euler");
    assert.equal(api["2"].inputs.text, "a red panda");
    assert.equal(api["3"].inputs.filename_prefix, "out");
  });

  it("skips the control_after_generate widget entry", () => {
    const api = convertUItoAPI(UI_GRAPH, INPUT_TYPES);
    assert.equal(api["1"].inputs.seed, 123);
    assert.equal(api["1"].inputs.steps, 20, "steps must not be shifted by the seed mode");
  });

  it("drops frontend-only nodes that the backend does not know", () => {
    const api = convertUItoAPI(UI_GRAPH, INPUT_TYPES);
    assert.equal(api["4"], undefined);
  });

  it("keeps the node title as _meta when present", () => {
    const graph = {
      ...UI_GRAPH,
      nodes: [{ ...UI_GRAPH.nodes[2], title: "My Output" }],
    };
    const api = convertUItoAPI(graph, INPUT_TYPES);
    assert.deepEqual(api["3"]._meta, { title: "My Output" });
  });
});

describe("graph format detection", () => {
  it("detects UI graphs", () => {
    assert.ok(isUIGraph(UI_GRAPH));
    assert.ok(!isAPIGraph(UI_GRAPH));
  });

  it("detects API graphs", () => {
    const api = { "1": { class_type: "KSampler", inputs: {} } };
    assert.ok(isAPIGraph(api));
    assert.ok(!isUIGraph(api));
  });

  it("is false for garbage", () => {
    assert.ok(!isAPIGraph(null));
    assert.ok(!isAPIGraph("nope"));
    assert.ok(!isUIGraph({}));
  });
});
