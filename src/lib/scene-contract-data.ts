import { db } from "@/lib/db";
import { scenes, shots } from "@/lib/db/schema";
import { eq, lt, desc, and, asc } from "drizzle-orm";
import type { SceneContractInput } from "@/lib/ai/prompts/scene-contract";

export interface SceneContractData {
  scene: SceneContractInput | null;
  previousSceneTitle: string | null;
  shotSceneDescription: string | null;
  /** The clock every shot of this scene must show. */
  canonicalClock: string | null;
}

/** The "00:19" style clock inside a shot text. */
export function extractClock(text: string): string | null {
  const m = text.match(/\d{1,2}:\d{2}/);
  return m ? m[0] : null;
}

/**
 * One clock per scene.
 *
 * The shot split writes the story time into every shot ("2078年6月1日00:02",
 * "01:07"), so two shots in the same room could show different times — the
 * light and the mood shifted and the scene looked like it wobbled. The first
 * shot of the scene decides the clock; every other shot in it uses the same
 * one.
 */
export async function loadSceneCanonicalClock(params: {
  projectId: string;
  episodeId?: string | null;
  sceneId?: string | null;
}): Promise<string | null> {
  if (!params.sceneId) return null;
  const conds = [
    eq(shots.projectId, params.projectId),
    eq(shots.sceneId, params.sceneId),
  ];
  if (params.episodeId) conds.push(eq(shots.episodeId, params.episodeId));
  const rows = await db
    .select({ prompt: shots.prompt })
    .from(shots)
    .where(and(...conds))
    .orderBy(asc(shots.sequence))
    .limit(1);
  return extractClock(rows[0]?.prompt ?? "");
}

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

  const canonicalClock = await loadSceneCanonicalClock(params);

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
    canonicalClock,
  };
}