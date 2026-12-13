import { db } from "@/lib/db";
import { scenes, shots } from "@/lib/db/schema";
import { eq, lt, desc, and } from "drizzle-orm";
import type { SceneContractInput } from "@/lib/ai/prompts/scene-contract";

export interface SceneContractData {
  scene: SceneContractInput | null;
  previousSceneTitle: string | null;
  shotSceneDescription: string | null;
}

/**
 * Collect everything the video prompt needs to know about WHERE the shot
 * happens: the scene contract (the same 360 spatial description the master
 * plate was built from), the scene of the previous shot (same title = same
 * room, so the clip has to join onto it seamlessly) and the shot-level
 * scene description.
 */
export async function loadSceneContractData(params: {
  projectId: string;
  episodeId?: string | null;
  sceneId?: string | null;
  sequence?: number | null;
  shotSceneDescription?: string | null;
}): Promise<SceneContractData> {
  let sceneRow: typeof scenes.$inferSelect | null = null;
  if (params.sceneId) {
    const rows = await db
      .select()
      .from(scenes)
      .where(eq(scenes.id, params.sceneId))
      .limit(1);
    sceneRow = rows[0] ?? null;
  }

  let previousSceneTitle: string | null = null;
  if (params.episodeId && params.sequence) {
    const prevShots = await db
      .select({ sceneId: shots.sceneId, prompt: shots.prompt })
      .from(shots)
      .where(
        and(
          eq(shots.episodeId, params.episodeId),
          lt(shots.sequence, params.sequence),
        ),
      )
      .orderBy(desc(shots.sequence))
      .limit(1);
    const prevSceneId = prevShots[0]?.sceneId;
    if (prevSceneId) {
      if (prevSceneId === params.sceneId) {
        previousSceneTitle = sceneRow?.title ?? null;
      } else {
        const prevSceneRows = await db
          .select({ title: scenes.title })
          .from(scenes)
          .where(eq(scenes.id, prevSceneId))
          .limit(1);
        previousSceneTitle = prevSceneRows[0]?.title ?? null;
      }
    }
  }

  return {
    scene: sceneRow
      ? {
          title: sceneRow.title,
          environmentPrompt: sceneRow.environmentPrompt,
          timeOfDay: sceneRow.timeOfDay,
          variantPrompt: sceneRow.variantPrompt,
          previousSceneTitle,
        }
      : null,
    previousSceneTitle,
    shotSceneDescription: params.shotSceneDescription ?? null,
  };
}