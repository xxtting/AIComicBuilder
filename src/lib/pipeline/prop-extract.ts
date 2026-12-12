import { db } from "@/lib/db";
import { props, episodes, projects } from "@/lib/db/schema";
import { resolveAIProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { buildPropExtractPrompt, type PropRequirement } from "@/lib/ai/prompts/prop-extract";
import { parseJSONLoose } from "@/lib/ai/json-extract";
import { eq, and } from "drizzle-orm";
import { id as genId } from "@/lib/id";
import { propMarkerColor } from "@/lib/prop-reference";
import type { Task } from "@/lib/task-queue";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

/**
 * Extract the props (道具) of an episode.
 *
 * A prop is an object that has to look the same in every shot it appears
 * in — a sword, a pouch, a ledger. The model only proposes names; the
 * verbatim-name rule keeps "[[prop]]" markers traceable.
 */
export async function handlePropExtract(task: Task) {
  const payload = task.payload as {
    projectId: string;
    episodeId?: string;
    modelConfig?: ModelConfigPayload;
    userId?: string;
  };

  const screenplay = await loadScreenplay(payload.projectId, payload.episodeId);
  if (!screenplay.trim()) {
    return { created: 0, updated: 0, total: 0 };
  }

  const existing = await db
    .select()
    .from(props)
    .where(eq(props.projectId, payload.projectId));

  // The task payload never carries the provider config (it holds API
  // keys) - resolve the stored configuration at run time.
  const modelConfig = await resolveTaskModelConfig(payload);
  const ai = resolveAIProvider(modelConfig);
  const result = await ai.generateText(
    buildPropExtractPrompt(
      screenplay,
      existing.map((p) => p.name),
    ),
    { temperature: 0.4 },
  );

  const parsed = parseJSONLoose<PropRequirement[]>(result, "prop extract");
  const list = Array.isArray(parsed) ? parsed : [];

  let created = 0;
  let updated = 0;
  let index = existing.length;

  for (const item of list) {
    const name = (item?.propName ?? "").trim();
    if (!name) continue;
    const visualPrompt = (item?.visualPrompt ?? "").trim();
    const description = (item?.description ?? "").trim();
    const propType = item?.propType ?? "object";
    const owner = (item?.owner ?? "").trim();

    const [match] = await db
      .select()
      .from(props)
      .where(and(eq(props.projectId, payload.projectId), eq(props.name, name)));

    if (match) {
      await db
        .update(props)
        .set({
          visualPrompt: visualPrompt || match.visualPrompt,
          description: description || match.description,
          propType,
          ownerCharacterId: owner || match.ownerCharacterId,
          episodeId: payload.episodeId ?? match.episodeId,
          updatedAt: new Date(),
        })
        .where(eq(props.id, match.id));
      updated++;
      continue;
    }

    await db.insert(props).values({
      id: genId(),
      projectId: payload.projectId,
      episodeId: payload.episodeId ?? null,
      name,
      aliases: [],
      propType,
      visualPrompt,
      description,
      ownerCharacterId: owner || null,
      referenceImage: null,
      markerColor: propMarkerColor(index++),
      scope: "episode",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    created++;
  }

  console.log(
    `[PropExtract] ${payload.projectId}: ${created} new, ${updated} updated, ${list.length} proposed`,
  );
  return { created, updated, total: list.length };
}

async function loadScreenplay(
  projectId: string,
  episodeId?: string,
): Promise<string> {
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
