import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PROMPT_REGISTRY,
  PROMPT_REGISTRY_MAP,
  getDefaultSlotContents,
  getPromptDefinition,
} from "@/lib/ai/prompts/registry";

describe("prompt registry", () => {
  it("registers every prompt definition with a unique key", () => {
    const keys = PROMPT_REGISTRY.map((d) => d.key);
    assert.ok(keys.length >= 16, `expected >= 16 definitions, got ${keys.length}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  it("every definition has a valid category, slots and a buildFullPrompt", () => {
    const categories = ["script", "character", "shot", "frame", "video"];
    for (const def of PROMPT_REGISTRY) {
      assert.ok(categories.includes(def.category), `bad category: ${def.category}`);
      assert.ok(Array.isArray(def.slots));
      assert.ok(def.slots.length > 0, `${def.key} has no slots`);
      assert.equal(typeof def.buildFullPrompt, "function");
    }
  });

  it("slot keys are unique inside each definition", () => {
    for (const def of PROMPT_REGISTRY) {
      const slotKeys = def.slots.map((s) => s.key);
      assert.equal(new Set(slotKeys).size, slotKeys.length, `${def.key} has duplicate slots`);
    }
  });

  it("getPromptDefinition returns undefined for unknown keys", () => {
    assert.equal(getPromptDefinition("definitely_not_a_prompt"), undefined);
    assert.equal(getDefaultSlotContents("definitely_not_a_prompt"), undefined);
  });

  it("getDefaultSlotContents mirrors the definition slots", () => {
    for (const def of PROMPT_REGISTRY) {
      const contents = getDefaultSlotContents(def.key);
      assert.ok(contents, `no defaults for ${def.key}`);
      for (const s of def.slots) {
        assert.equal(contents![s.key], s.defaultContent);
      }
    }
  });

  it("PROMPT_REGISTRY_MAP is consistent with PROMPT_REGISTRY", () => {
    assert.equal(Object.keys(PROMPT_REGISTRY_MAP).length, PROMPT_REGISTRY.length);
    for (const def of PROMPT_REGISTRY) {
      assert.equal(PROMPT_REGISTRY_MAP[def.key], def);
    }
  });

  it("buildFullPrompt produces a non-empty prompt from the defaults", () => {
    for (const def of PROMPT_REGISTRY) {
      const defaults = getDefaultSlotContents(def.key)!;
      const full = def.buildFullPrompt(defaults);
      assert.equal(typeof full, "string");
      assert.ok(full.length > 0, `${def.key} produced an empty prompt`);
    }
  });

  it("buildFullPrompt honours a customised slot", () => {
    for (const def of PROMPT_REGISTRY) {
      const defaults = getDefaultSlotContents(def.key)!;
      const custom = { ...defaults, [def.slots[0].key]: "__CUSTOM_MARKER__" };
      assert.ok(def.buildFullPrompt(custom).includes("__CUSTOM_MARKER__"));
    }
  });
});
