import { db } from "@/lib/db";
import { scenes } from "@/lib/db/schema";
import { resolveAIProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { buildSceneExtractPrompt, type SceneRequirement } from "@/lib/ai/prompts/scene-extract";
import { parseJSONLoose } from "@/lib/ai/json-extract";
import { eq } from "drizzle-orm";
import { id as genId } from "@/lib/id";
import type { Task } from "@/lib/task-queue";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

/**
 * Extract the locations of an episode.
 *
 * Every scene becomes a row; the master plate is rendered separately and
 * then reused by every shot that happens there.
 */
export async function handleSceneExtract(task: Task) {
  const payload = task.payload as {
    projectId: string;
    episodeId?: string;
    modelConfig?: ModelConfigPayload;
    userId?: string;
  };

  // Scenes are episode-scoped in this schema, so fall back to the
  // project's first episode when the caller did not name one.
  const episodeId = payload.episodeId ?? (await firstEpisodeId(payload.projectId));
  if (!episodeId) {
    return { created: 0, updated: 0, total: 0 };
  }

  const screenplay = await loadScreenplay(payload.projectId, episodeId);
  if (!screenplay.trim()) {
    return { created: 0, updated: 0, total: 0 };
  }

  const existing = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, payload.projectId));

  // The task payload never carries the provider config (it holds API
  // keys) - resolve the stored configuration at run time.
  const modelConfig = await resolveTaskModelConfig(payload);
  const ai = resolveAIProvider(modelConfig);
  const result = await ai.generateText(
    buildSceneExtractPrompt(
      screenplay,
      existing.map((s) => s.title),
    ),
    { temperature: 0.4 },
  );

  const parsed = parseJSONLoose<SceneRequirement[]>(result, "scene extract");
  const list = Array.isArray(parsed) ? parsed : [];

  let created = 0;
  let updated = 0;
  let sequence = existing.length;

  for (const item of list) {
    const title = (item?.name ?? "").trim();
    if (!title) continue;
    const environmentPrompt = (item?.environmentPrompt ?? "").trim();
    const variantId = (item?.variantId ?? "").trim();

    const [match] = await db
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, payload.projectId));

    const existingScene = match
      ? (await db
          .select()
          .from(scenes)
          .where(eq(scenes.title, title))
          .limit(1))[0]
      : undefined;

    if (existingScene) {
      await db
        .update(scenes)
        .set({
          environmentPrompt: environmentPrompt || existingScene.environmentPrompt,
          description: (item?.description ?? "").trim() || (existingScene.description ?? ""),
          sceneType: item?.sceneType ?? existingScene.sceneType,
          variantId: variantId || existingScene.variantId,
          timeOfDay: (item?.timeOfDay ?? "").trim() || existingScene.timeOfDay,
          variantPrompt: (item?.variantPrompt ?? "").trim() || existingScene.variantPrompt,
          updatedAt: new Date(),
        })
        .where(eq(scenes.id, existingScene.id));
      updated++;
      continue;
    }

    await db.insert(scenes).values({
      id: genId(),
      projectId: payload.projectId,
      episodeId: episodeId,
      title,
      aliases: Array.isArray(item?.aliases) ? item.aliases.map((a) => String(a)) : [],
      sceneType: item?.sceneType ?? "interior",
      baseSceneId: null,
      variantId,
      timeOfDay: (item?.timeOfDay ?? "").trim(),
      environmentPrompt,
      variantPrompt: (item?.variantPrompt ?? "").trim(),
      description: (item?.description ?? "").trim() || "",
      lighting: "",
      colorPalette: "",
      referenceImage: null,
      notes: "",
      sequence: sequence++,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    created++;
  }

  console.log(
    `[SceneExtract] ${payload.projectId}: ${created} new, ${updated} updated, ${list.length} proposed`,
  );
  return { created, updated, total: list.length };
}

async function firstEpisodeId(projectId: string): Promise<string | null> {
  const { episodes } = await import("@/lib/db/schema");
  const [row] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(eq(episodes.projectId, projectId))
    .limit(1);
  return row?.id ?? null;
}

async function loadScreenplay(
  projectId: string,
  episodeId?: string,
): Promise<string> {
  const { episodes, projects } = await import("@/lib/db/schema");
  if (episodeId) {
    const [episode] = await db
      .select()
      .from(episodes)
      .where(eq(episodes.id, episodeId));
    if (episode?.script) return episode.script;
  }
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId));
  return project?.script ?? "";
}
