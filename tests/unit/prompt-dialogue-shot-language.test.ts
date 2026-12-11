import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getPromptDefinition,
  getDefaultSlotContents,
} from "@/lib/ai/prompts/registry";
import {
  buildVideoPrompt,
  buildReferenceVideoPrompt,
} from "@/lib/ai/prompts/video-generate";
import {
  buildKeyframePromptsRequest,
  parseShotLanguagePlan,
} from "@/lib/ai/prompts/keyframe-prompts";
import {
  formatVoiceSummary,
  mergeVoiceIntoPerformanceStyle,
  extractVoiceSummary,
} from "@/lib/voice-profile";

function slotKeys(key: string): string[] {
  const def = getPromptDefinition(key);
  assert.ok(def, `missing prompt definition: ${key}`);
  return def.slots.map((s) => s.key);
}

function fullPrompt(key: string): string {
  const def = getPromptDefinition(key);
  assert.ok(def);
  return def.buildFullPrompt(getDefaultSlotContents(key)!);
}

describe("shot_split dialogue contract", () => {
  it("adds the dialogue_contract and shot_language slots", () => {
    const keys = slotKeys("shot_split");
    assert.ok(keys.includes("dialogue_contract"));
    assert.ok(keys.includes("shot_language"));
  });

  it("pins the speaker / channel / length / quote rules", () => {
    const full = fullPrompt("shot_split");
    assert.match(full, /说话人必须逐字一致/);
    assert.match(full, /onscreen/);
    assert.match(full, /offscreen/);
    assert.match(full, /4 字\/秒/);
    assert.match(full, /不加双引号/);
    assert.match(full, /纯空镜/);
  });

  it("asks for the framing and the per-line channel in the output format", () => {
    const format = getDefaultSlotContents("shot_split")!.output_format;
    assert.match(format, /compositionGuide/);
    assert.match(format, /景别/);
    assert.match(format, /角度/);
    assert.match(format, /"channel"/);
    assert.match(format, /emotion/);
    assert.match(format, /delivery/);
    assert.match(format, /soundDesign/);
  });
});

describe("character_extract voice profile", () => {
  it("adds a voice_profile slot", () => {
    assert.ok(slotKeys("character_extract").includes("voice_profile"));
  });

  it("requires gender / age / timbre / speed / tone habits / catchphrase", () => {
    const full = fullPrompt("character_extract");
    for (const field of [
      "gender",
      "ageRange",
      "timbre",
      "speed",
      "toneHabits",
      "catchphrase",
    ]) {
      assert.ok(full.includes(field), `voice profile misses ${field}`);
    }
    assert.match(full, /口头禅/);
  });

  it("emits a structured voice object in the output format", () => {
    const format = getDefaultSlotContents("character_extract")!.output_format;
    assert.match(format, /"voice"/);
    assert.match(format, /"catchphrase"/);
  });

  it("merges the voice summary into the performance style", () => {
    const merged = mergeVoiceIntoPerformanceStyle("标志性动作：蹲下攥紧铁箍", {
      gender: "男声",
      ageRange: "青年",
      timbre: "低沉沙哑",
      speed: "偏慢",
      toneHabits: "句尾压低",
      catchphrase: "这事我来扛，你别掺和",
    });
    assert.match(merged, /标志性动作/);
    assert.match(merged, /声音：/);
    assert.match(merged, /口头禅：这事我来扛，你别掺和/);
    assert.equal(
      extractVoiceSummary(merged),
      formatVoiceSummary({
        gender: "男声",
        ageRange: "青年",
        timbre: "低沉沙哑",
        speed: "偏慢",
        toneHabits: "句尾压低",
        catchphrase: "这事我来扛，你别掺和",
      }),
    );
  });

  it("keeps an existing performance style when there is no voice", () => {
    assert.equal(
      mergeVoiceIntoPerformanceStyle("动作幅度小", null),
      "动作幅度小",
    );
  });
});

describe("video_generate motion-only template", () => {
  it("keeps the legacy slot keys and adds the new ones", () => {
    const keys = slotKeys("video_generate");
    for (const legacy of ["interpolation_header", "dialogue_format", "frame_anchors"]) {
      assert.ok(keys.includes(legacy), `missing legacy slot ${legacy}`);
    }
    assert.ok(keys.includes("motion_only_rules"));
    assert.ok(keys.includes("dialogue_dialect"));
  });

  it("states the motion-only discipline in its own slot", () => {
    const rules = getDefaultSlotContents("video_generate")!.motion_only_rules;
    assert.match(rules, /图生视频专属纪律/);
    assert.match(rules, /禁止重述首尾帧已有的信息/);
    assert.match(rules, /一个镜头只用一种运镜/);
  });

  it("switches the dialogue dialect through the dialect slot", () => {
    const dialect = getDefaultSlotContents("video_generate")!.dialogue_dialect;
    assert.match(dialect, /当前方言：seedance-cn/);
    assert.match(dialect, /不加引号/);
  });

  it("splits the sound into dialogue / sfx / ambient", () => {
    const format = getDefaultSlotContents("video_generate")!.dialogue_format;
    assert.match(format, /声音三层/);
    assert.match(format, /音效/);
    assert.match(format, /环境声/);
  });

  it("describes the frame anchors as state deltas", () => {
    const anchors = getDefaultSlotContents("video_generate")!.frame_anchors;
    assert.match(anchors, /首帧状态/);
    assert.match(anchors, /尾帧状态/);
  });
});

describe("buildVideoPrompt output", () => {
  const base = {
    videoScript: "沈砚把铜钱拢进旧布，镜头缓慢上移到抿紧的嘴唇。",
    cameraDirection: "dolly in",
    startFrameDesc: "沈砚蹲在草席前捏着铜钱",
    endFrameDesc: "沈砚把铜钱拢进旧布",
    duration: 10,
    characters: [{ name: "沈砚", visualHint: "蜡黄瘦脸" }],
    dialogues: [
      {
        characterName: "沈砚",
        text: "这钱，是娘的。",
        offscreen: false,
        visualHint: "蜡黄瘦脸",
      },
      {
        characterName: "旁白",
        text: "那一夜，风比刀还冷。",
        offscreen: true,
      },
    ],
    soundDesign: "环境声：破庙外的风声持续；音效：铜钱碰撞的脆响",
    slotContents: getDefaultSlotContents("video_generate"),
  };

  it("never wraps a line in double quotes", () => {
    const prompt = buildVideoPrompt(base);
    assert.ok(!prompt.includes('"这钱'), "dialogue must not be quoted");
    assert.ok(!prompt.includes('"那一夜'), "narration must not be quoted");
  });

  it("puts sound effects and ambient on their own lines", () => {
    const lines = buildVideoPrompt(base).split("\n");
    assert.ok(lines.some((l) => l.startsWith("音效：铜钱碰撞的脆响")));
    assert.ok(lines.some((l) => l.startsWith("环境声：破庙外的风声持续")));
  });

  it("marks the off-screen line separately", () => {
    const prompt = buildVideoPrompt(base);
    assert.match(prompt, /【画外音】旁白/);
    assert.match(prompt, /【对白口型】沈砚/);
  });

  it("drops the character appearance line (motion only)", () => {
    assert.ok(!buildVideoPrompt(base).includes("角色形象"));
  });

  it("switches dialect through the slot", () => {
    const veoSlots = {
      ...getDefaultSlotContents("video_generate"),
      dialogue_dialect: "当前方言：veo",
    };
    const prompt = buildVideoPrompt({ ...base, slotContents: veoSlots });
    assert.ok(!prompt.includes("【对白口型】"));
    // Veo syntax: "角色名（语气, 语言）: 台词原文" — still no quotes around it
    assert.match(prompt, /沈砚（蜡黄瘦脸, 中文）: 这钱，是娘的。/);
    assert.ok(!prompt.includes('"这钱'));
  });

  it("keeps the reference-mode prompt on the character-appearance line", () => {
    const prompt = buildReferenceVideoPrompt({
      videoScript: base.videoScript,
      cameraDirection: base.cameraDirection,
      duration: 10,
      characters: base.characters,
      dialogues: base.dialogues,
      soundDesign: base.soundDesign,
      slotContents: getDefaultSlotContents("ref_video_generate"),
    });
    assert.match(prompt, /角色形象/);
    assert.ok(!prompt.includes('"这钱'));
  });
});

describe("shot language hand-off", () => {
  it("parses the framing the shot layer decided", () => {
    const parsed = parseShotLanguagePlan(
      "rule_of_thirds | 景别:中景 | 角度:过肩 | 层次:前景虚化肩背，中景主体清晰",
    );
    assert.equal(parsed?.size, "中景");
    assert.equal(parsed?.angle, "过肩");
    assert.match(parsed?.focus ?? "", /前景虚化肩背/);
  });

  it("returns null for legacy rows so the caller falls back", () => {
    assert.equal(parseShotLanguagePlan("rule_of_thirds"), null);
    assert.equal(parseShotLanguagePlan(""), null);
    assert.equal(parseShotLanguagePlan(null), null);
  });

  it("tells the keyframe layer which source the framing came from", () => {
    const req = buildKeyframePromptsRequest(
      [{ sequence: 3, prompt: "破庙内景" }],
      [{ name: "沈砚", description: "瘦脸", visualHint: "灰褐短褐" }],
      "写实",
      { size: "特写", angle: "仰拍", focus: "只有手部", motion: "正在发力" },
      "shot",
    );
    assert.match(req, /来自分镜层已定/);
    assert.match(req, /景别：特写/);
  });
});

