import { db } from "@/lib/db";
import { props } from "@/lib/db/schema";
import { resolveImageProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { buildPropReferencePrompt } from "@/lib/ai/prompts/prop-image";
import { eq } from "drizzle-orm";
import type { Task } from "@/lib/task-queue";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

/**
 * Render the three-view reference sheet for one prop.
 *
 * Mirrors dramaclaw's prop_reference runner: the sheet is a product
 * photograph (front / side / back) on a clean background, with no readable
 * text and nobody holding the prop.
 */
export async function generatePropReference(params: {
  propId: string;
  modelConfig?: ModelConfigPayload;
}): Promise<{ propId: string; imagePath: string }> {
  const [prop] = await db.select().from(props).where(eq(props.id, params.propId));
  if (!prop) throw new Error("Prop not found");
  if (!params.modelConfig?.image) throw new Error("No image model configured");

  const ai = resolveImageProvider(params.modelConfig);
  const prompt = buildPropReferencePrompt({
    visualPrompt: prop.visualPrompt || prop.description || prop.name,
    name: prop.name,
  });

  const imagePath = await ai.generateImage(prompt, {
    size: "2560x1440",
    aspectRatio: "16:9",
    quality: "hd",
  });

  await db
    .update(props)
    .set({ referenceImage: imagePath, updatedAt: new Date() })
    .where(eq(props.id, prop.id));

  return { propId: prop.id, imagePath };
}

export async function handlePropImage(task: Task) {
  const payload = task.payload as {
    propId: string;
    projectId?: string;
    userId?: string;
    modelConfig?: ModelConfigPayload;
  };

  const modelConfig = await resolveTaskModelConfig(payload);
  const result = await generatePropReference({
    propId: payload.propId,
    modelConfig,
  });

  console.log("[PropImage] " + payload.propId + " -> " + result.imagePath);
  return result;
}

/**
 * Render every prop of a project that has no reference sheet yet.
 * Idempotent: props that already have an image are skipped.
 */
export async function generateMissingPropReferences(params: {
  projectId: string;
  modelConfig?: ModelConfigPayload;
}): Promise<{ generated: number; skipped: number }> {
  const rows = await db
    .select()
    .from(props)
    .where(eq(props.projectId, params.projectId));

  let generated = 0;
  let skipped = 0;
  for (const prop of rows) {
    if (prop.referenceImage) {
      skipped++;
      continue;
    }
    await generatePropReference({ propId: prop.id, modelConfig: params.modelConfig });
    generated++;
  }
  return { generated, skipped };
}
