import { createRequire } from "node:module";
(globalThis as unknown as { require: unknown }).require = createRequire(import.meta.url);

async function main() {
  const { db } = await import("@/lib/db");
  const { shots, characters, shotAssets } = await import("@/lib/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const { buildFirstFramePrompt } = await import("@/lib/ai/prompts/frame-generate");
  const { ComfyUIProvider } = await import("@/lib/ai/providers/comfyui");
  const fs = await import("node:fs");

  const PROJECT = "6sD1qqMmVIlT";
  const workflow = fs.readFileSync("/tmp/comfy_workflow.json", "utf8");
  const img = new ComfyUIProvider({ baseUrl: "http://192.168.0.33:8188", workflow, uploadDir: "./uploads" });

  const chars = await db.select().from(characters).where(eq(characters.projectId, PROJECT));

  for (const seq of [40, 44]) {
    const shot = await db.select().from(shots).where(and(eq(shots.projectId, PROJECT), eq(shots.sequence, seq))).limit(1);
    const s = shot[0];
    if (!s) { console.log("no shot", seq); continue; }
    const asset = await db.select().from(shotAssets).where(and(eq(shotAssets.shotId, s.id), eq(shotAssets.type, "first_frame"), eq(shotAssets.isActive, 1))).limit(1);
    const a = asset[0];
    if (!a?.prompt) { console.log("no prompt", seq); continue; }
    const relevant = a.characters ?? [];
    const charDesc = chars
      .filter((c) => relevant.length === 0 || relevant.includes(c.name))
      .map((c) => `${c.name}: ${c.description ?? ""}`)
      .join("\n");
    const prompt = buildFirstFramePrompt({
      sceneDescription: s.prompt ?? "",
      startFrameDesc: a.prompt,
      characterDescriptions: charDesc,
    });
    console.log(`===== shot ${seq} | 拼装后提示词长度 ${prompt.length}`);
    console.log(prompt.slice(0, 300).replace(/\n/g, " | "));
    const refs = chars.filter((c) => a.prompt?.includes(c.name) && c.referenceImage).map((c) => c.referenceImage as string);
    const t0 = Date.now();
    const file = await img.generateImage(prompt, { size: "1152x640", aspectRatio: "16:9", quality: "hd", referenceImages: refs.slice(0, 3) });
    console.log(`    渲染 ${((Date.now() - t0) / 1000).toFixed(0)} 秒 -> ${file}`);
  }
  console.log("VALIDATE_DONE");
}

const keep = setInterval(() => {}, 500);
main().catch((e) => console.error("FAILED", e)).finally(() => clearInterval(keep));
