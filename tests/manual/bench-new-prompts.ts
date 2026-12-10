import { createRequire } from "node:module";
(globalThis as unknown as { require: unknown }).require = createRequire(import.meta.url);

async function main() {
  const { db } = await import("@/lib/db");
  const { shots, characters, characterRelations } = await import("@/lib/db/schema");
  const { eq } = await import("drizzle-orm");
  const { resolveAIProvider } = await import("@/lib/ai/provider-factory");
  const { resolvePrompt } = await import("@/lib/ai/prompts/resolver");
  const { extractJSON } = await import("@/lib/ai/ai-sdk");
  const { buildKeyframePromptsRequest, buildShotLanguagePlan } = await import("@/lib/ai/prompts/keyframe-prompts");
  const { resolveTaskModelConfig } = await import("@/lib/pipeline/resolve-task-model-config");
  const { ComfyUIProvider } = await import("@/lib/ai/providers/comfyui");
  const fs = await import("node:fs");

  const PROJECT = "6sD1qqMmVIlT";
  const USER = "77f5d503c753465bbb4daa6164620d05";
  const TARGETS = [3, 30, 60, 90, 120, 150];

  const all = await db.select().from(shots).where(eq(shots.projectId, PROJECT));
  all.sort((a, b) => a.sequence - b.sequence);
  const picks = TARGETS.map((t) => all.find((s) => s.sequence === t)).filter(Boolean);
  const chars = await db.select().from(characters).where(eq(characters.projectId, PROJECT));
  const relations = await db.select().from(characterRelations).where(eq(characterRelations.projectId, PROJECT));

  const systemPrompt = await resolvePrompt("shot_split_keyframe_assets", { userId: USER, projectId: PROJECT });
  const modelConfig = await resolveTaskModelConfig({ userId: USER });
  const provider = resolveAIProvider(modelConfig);

  let relationsText = "";
  if (relations.length > 0) {
    relationsText = "\n\n## 角色关系（必须用于决定站位、眼神、肢体对抗、画面张力）\n";
    for (const rel of relations) {
      const a = chars.find((c) => c.id === rel.characterAId);
      const b = chars.find((c) => c.id === rel.characterBId);
      if (a && b) relationsText += `- ${a.name} ↔ ${b.name}：${rel.relationType}${rel.description ? `（${rel.description}）` : ""}\n`;
    }
  }

  const workflow = fs.readFileSync("/tmp/comfy_workflow.json", "utf8");
  const img = new ComfyUIProvider({ baseUrl: "http://192.168.0.33:8188", workflow, uploadDir: "./uploads" });

  const results: any[] = [];
  for (const shot of picks) {
    const plan = buildShotLanguagePlan(shot.sequence);
    const req = buildKeyframePromptsRequest(
      [{ sequence: shot.sequence, prompt: shot.prompt || "", motionScript: shot.motionScript, cameraDirection: shot.cameraDirection }],
      chars.map((c) => ({ name: c.name, description: c.description, visualHint: c.visualHint })),
      undefined,
      plan,
    );
    const out = await provider.generateText(req + relationsText, { systemPrompt, temperature: 0.5 });
    const parsed = JSON.parse(extractJSON(out));
    const entries = Array.isArray(parsed) ? parsed : parsed?.shots ?? [parsed];
    const entry = entries[0] ?? {};
    const first = String(entry.prompts?.[0] ?? entry.startFrame ?? "");
    const last = String(entry.prompts?.[1] ?? entry.endFrame ?? "");
    console.log("=== shot", shot.sequence, "| 建议", plan.size, plan.angle, "| 长度", first.length);
    console.log("   ", first.slice(0, 160), "…");
    const refs = chars.filter((c) => first.includes(c.name)).map((c) => c.referenceImage).filter(Boolean) as string[];
    const t0 = Date.now();
    const file = await img.generateImage(first, { size: "1152x640", aspectRatio: "16:9", quality: "hd", referenceImages: refs.slice(0, 3) });
    console.log("    渲染完成", ((Date.now() - t0) / 1000).toFixed(0), "秒 ->", file);
    results.push({ sequence: shot.sequence, size: plan.size, angle: plan.angle, prompt: first, file });
    fs.writeFileSync("/tmp/new_prompts.json", JSON.stringify(results, null, 2));
  }
  console.log("ALL_DONE");
}

const keepAlive = setInterval(() => {}, 500);
main().catch((e) => console.error("FAILED", e)).finally(() => clearInterval(keepAlive));
