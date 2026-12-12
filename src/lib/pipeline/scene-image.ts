import { db } from "@/lib/db";
import { scenes } from "@/lib/db/schema";
import { resolveImageProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { buildSceneMasterPrompt } from "@/lib/ai/prompts/scene-image";
import { buildSceneEffectivePrompt } from "@/lib/scene-reference";
import { eq } from "drizzle-orm";
import type { Task } from "@/lib/task-queue";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

/**
 * Render the master plate of one scene.
 *
 * One establishing shot per scene. Every shot in that scene reuses the same
 * image, which is what keeps the location identical across the episode.
 */
export async function generateSceneMaster(params: {
  sceneId: string;
  modelConfig?: ModelConfigPayload;
}): Promise<{ sceneId: string; imagePath: string }> {
  const [scene] = await db.select().from(scenes).where(eq(scenes.id, params.sceneId));
  if (!scene) throw new Error("Scene not found");
  if (!params.modelConfig?.image) throw new Error("No image model configured");

  const base = scene.baseSceneId
    ? (
        await db.select().from(scenes).where(eq(scenes.id, scene.baseSceneId))
      )[0]
    : null;

  const ai = resolveImageProvider(params.modelConfig);
  const effective = buildSceneEffectivePrompt(
    {
      title: scene.title,
      environmentPrompt: scene.environmentPrompt ?? "",
      description: scene.description ?? "",
      variantPrompt: scene.variantPrompt,
      variantId: scene.variantId,
      timeOfDay: scene.timeOfDay,
      baseSceneId: scene.baseSceneId,
    },
    base
      ? {
          environmentPrompt: base.environmentPrompt ?? "",
          description: base.description ?? "",
        }
      : null,
  );

  const prompt = buildSceneMasterPrompt({
    name: scene.title,
    environmentPrompt: effective || scene.description || scene.title,
    variantPrompt: scene.variantPrompt,
    timeOfDay: scene.timeOfDay,
  });

  // A derived scene (variant / time plate) keeps the base scene's master as
  // a reference image, so the variant still reads as the same location.
  const referenceImages: string[] = [];
  if (base?.referenceImage) referenceImages.push(base.referenceImage);

  const imagePath = await ai.generateImage(prompt, {
    size: "2560x1440",
    aspectRatio: "16:9",
    quality: "hd",
    ...(referenceImages.length > 0
      ? {
          referenceImages,
          referenceLabels: [`基础场景母图·${base?.title ?? ""}`],
        }
      : {}),
  });

  await db
    .update(scenes)
    .set({ referenceImage: imagePath, updatedAt: new Date() })
    .where(eq(scenes.id, scene.id));

  return { sceneId: scene.id, imagePath };
}

export async function handleSceneImage(task: Task) {
  const payload = task.payload as {
    sceneId: string;
    projectId?: string;
    userId?: string;
    modelConfig?: ModelConfigPayload;
  };

  const modelConfig = await resolveTaskModelConfig(payload);
  const result = await generateSceneMaster({
    sceneId: payload.sceneId,
    modelConfig,
  });

  console.log("[SceneImage] " + payload.sceneId + " -> " + result.imagePath);
  return result;
}

/** Render every scene that has no master plate yet. Idempotent. */
export async function generateMissingSceneMasters(params: {
  projectId: string;
  modelConfig?: ModelConfigPayload;
}): Promise<{ generated: number; skipped: number }> {
  const rows = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, params.projectId));

  let generated = 0;
  let skipped = 0;
  for (const scene of rows) {
    if (scene.referenceImage) {
      skipped++;
      continue;
    }
    await generateSceneMaster({ sceneId: scene.id, modelConfig: params.modelConfig });
    generated++;
  }
  return { generated, skipped };
}
