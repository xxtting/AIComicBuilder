import { getPromptDefinition, getDefaultSlotContents } from "@/lib/ai/prompts/registry";

async function main() {
  const def = getPromptDefinition("shot_split");
  if (!def) throw new Error("no def");
  const slots = getDefaultSlotContents("shot_split") ?? {};
  const rendered = def.buildFullPrompt(slots, { minDuration: 3, maxDuration: 12 });
  console.log("长度:", rendered.length);
  console.log("含对白契约:", rendered.includes("对白契约"));
  console.log("含 dialogues 字段:", rendered.includes('"dialogues"'));
  const k = rendered.indexOf("output_format");
  console.log("---- 输出结构区 ----");
  console.log(rendered.slice(rendered.indexOf("[\n  {"), rendered.indexOf("[\n  {") + 2200));
  const j = rendered.indexOf("dialogues");
  console.log("---- dialogues 上下文 ----");
  console.log(rendered.slice(Math.max(0, j - 900), j + 400));
  const i = rendered.indexOf("对白契约");
  console.log("---- 契约片段 ----");
  console.log(i >= 0 ? rendered.slice(Math.max(0, i - 100), i + 600) : "(未找到)");
}

main();
