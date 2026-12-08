import { db } from "@/lib/db";
import { characters, shots } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { resolveImageProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { buildCharacterTurnaroundPrompt } from "@/lib/ai/prompts/character-image";
import { loadShotLegacyViewsBatch, patchAsset } from "@/lib/shot-asset-utils";
import type { Task } from "@/lib/task-queue";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

export interface CharacterTurnaroundResult {
  characterId: string;
  imagePath: string;
  staleShots: number;
}

/**
 * Generate the four-view turnaround sheet for one character and wire the
 * result into the project.
 *
 * Shared by the synchronous HTTP route and the background task handler —
 * a turnaround render takes minutes on a consumer GPU, so the browser must
 * not be the only thing keeping it alive.
 */
export async function generateCharacterTurnaround(params: {
  characterId: string;
  modelConfig?: ModelConfigPayload;
}): Promise<CharacterTurnaroundResult> {
  const { characterId } = params;

  const [character] = await db
    .select()
    .from(characters)
    .where(eq(characters.id, characterId));

  if (!character) throw new Error("Character not found");
  if (!params.modelConfig?.image) throw new Error("No image model configured");

  const ai = resolveImageProvider(params.modelConfig);
  const prompt = buildCharacterTurnaroundPrompt(
    character.description || character.name,
    character.name,
  );

  const imagePath = await ai.generateImage(prompt, {
    size: "2560x1440",
    aspectRatio: "16:9",
    quality: "hd",
  });

  // Append to history
  let history: string[] = [];
  try {
    history = JSON.parse(character.referenceImageHistory || "[]");
  } catch {}
  if (character.referenceImage && !history.includes(character.referenceImage)) {
    history.push(character.referenceImage);
  }
  if (!history.includes(imagePath)) {
    history.push(imagePath);
  }

  await db
    .update(characters)
    .set({ referenceImage: imagePath, referenceImageHistory: JSON.stringify(history) })
    .where(eq(characters.id, characterId));

  // Mark downstream ref images stale: any shot's referenceImages that include
  // this character as a "characters" entry should have its generated items
  // reset to pending so they get regenerated with the new reference image.
  const allShots = await db.select().from(shots).where(eq(shots.projectId, character.projectId));
  const legacyMap = await loadShotLegacyViewsBatch(allShots.map((s) => s.id));
  let staleCount = 0;
  for (const shot of allShots) {
    const view = legacyMap.get(shot.id);
    if (!view) continue;
    const refItems = view.referenceImages;
    let modified = false;
    for (const item of refItems) {
      if (item.characters?.includes(character.name) && item.status === "completed") {
        await patchAsset(item.id, { status: "pending", fileUrl: null });
        modified = true;
      }
    }
    if (modified) {
      staleCount++;
    }
  }

  return { characterId, imagePath, staleShots: staleCount };
}

export async function handleCharacterImage(task: Task) {
  const payload = task.payload as {
    characterId: string;
    projectId?: string;
    userId?: string;
    modelConfig?: ModelConfigPayload;
  };

  const modelConfig = await resolveTaskModelConfig(payload);
  const result = await generateCharacterTurnaround({
    characterId: payload.characterId,
    modelConfig,
  });

  console.log(
    `[CharacterImage] ${payload.characterId} regenerated; marked ${result.staleShots} shots' ref images as stale`,
  );
  return result;
}
