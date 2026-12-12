import { db } from "@/lib/db";
import { shots, dialogues, characters, characterRelations, scenes, projects, episodes, props as propTable, shotProps } from "@/lib/db/schema";
import { resolveAIProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { buildShotSplitPrompt } from "@/lib/ai/prompts/shot-split";
import { resolvePrompt } from "@/lib/ai/prompts/resolver";
import { eq, and, or, isNull } from "drizzle-orm";
import { id as genId } from "@/lib/id";
import {
  matchDialogueCharacter,
  layoutDialogueRatios,
  isNarratorSpeaker,
} from "@/lib/dialogue-matching";
import type { Task } from "@/lib/task-queue";


/**
 * Find or create the project's narrator character.
 */
async function ensureNarratorCharacter(
  projectId: string,
  projectCharacters: Array<{ id: string; name: string }>,
): Promise<{ id: string; name: string } | null> {
  const existing = projectCharacters.find((c) => isNarratorSpeaker(c.name));
  if (existing) return existing;

  const [created] = await db
    .insert(characters)
    .values({
      id: genId(),
      projectId,
      name: "旁白",
      description: "画外旁白，声音不属于画面中的任何角色。",
      scope: "main",
    })
    .returning();
  if (created) {
    projectCharacters.push(created as unknown as { id: string; name: string });
  }
  return created ?? null;
}


/** Aliases are stored as a JSON array; tolerate a malformed value. */
function safeParseAliases(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

export async function handleShotSplit(task: Task) {
  // Speakers that matched no character in the cast. Surfaced in the result so
  // a lost line is visible instead of silently disappearing.
  const unmatchedDialogueSpeakers = new Set<string>();
  const payload = task.payload as {
    projectId: string;
    screenplay: string;
    modelConfig?: ModelConfigPayload;
    episodeId?: string;
    userId?: string;
  };

  // Get characters for this project (include main + episode-scoped)
  const projectCharacters = await db
    .select()
    .from(characters)
    .where(
      payload.episodeId
        ? and(eq(characters.projectId, payload.projectId), or(isNull(characters.episodeId), eq(characters.episodeId, payload.episodeId)))
        : eq(characters.projectId, payload.projectId)
    );

  const characterDescriptions = projectCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  // Load character relations
  const relations = await db
    .select()
    .from(characterRelations)
    .where(eq(characterRelations.projectId, payload.projectId));

  let relationsText = "";
  if (relations.length > 0) {
    relationsText = "\n\n## CHARACTER RELATIONSHIPS\n";
    for (const rel of relations) {
      const charA = projectCharacters.find(c => c.id === rel.characterAId);
      const charB = projectCharacters.find(c => c.id === rel.characterBId);
      if (charA && charB) {
        relationsText += `- ${charA.name} \u2194 ${charB.name}: ${rel.relationType}${rel.description ? ` (${rel.description})` : ""}\n`;
      }
    }
    relationsText += "\nUse these relationships to inform framing, character proximity, and eye direction in compositions.\n";
  }

  // Fetch project data
  const [project] = await db.select().from(projects).where(eq(projects.id, payload.projectId));

  // Fetch color palette from project or episode
  let colorPalette = "";
  let targetDuration = project?.targetDuration || 0;
  if (payload.episodeId) {
    const [episode] = await db.select().from(episodes).where(eq(episodes.id, payload.episodeId));
    if (episode?.colorPalette) colorPalette = episode.colorPalette;
    if (episode?.targetDuration && episode.targetDuration > 0) targetDuration = episode.targetDuration;
  }
  if (!colorPalette) {
    if (project?.colorPalette) colorPalette = project.colorPalette;
  }

  const systemPrompt = await resolvePrompt("shot_split", {
    userId: payload.userId ?? "",
    projectId: payload.projectId,
  });

  const ai = resolveAIProvider(payload.modelConfig);
  const performanceStyles = projectCharacters
    .filter(c => c.performanceStyle)
    .map(c => ({ name: c.name, performanceStyle: c.performanceStyle! }));

  const propRows = await db
    .select()
    .from(propTable)
    .where(eq(propTable.projectId, payload.projectId));
  const propNames = propRows.map((p) => p.name);
  const sceneRows = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, payload.projectId));
  const sceneNames = sceneRows.map((s) => s.title);

  let userPrompt = buildShotSplitPrompt(
    payload.screenplay,
    characterDescriptions,
    undefined,
    colorPalette || undefined,
    performanceStyles.length > 0 ? performanceStyles : undefined,
    propNames.length > 0 ? propNames : undefined,
    sceneNames.length > 0 ? sceneNames : undefined,
  ) + relationsText;

  // Inject world setting
  if (project?.worldSetting) {
    userPrompt = `【World Setting】\n${project.worldSetting}\n\nAll shots must be consistent with this world setting.\n\n` + userPrompt;
  }

  // Inject target duration
  if (targetDuration && targetDuration > 0) {
    userPrompt += `\n\nTarget total duration: ${targetDuration} seconds (${Math.floor(targetDuration / 60)}m${targetDuration % 60}s). Ensure all shot durations sum to approximately this target.\n`;
  }
  const result = await ai.generateText(
    userPrompt,
    { systemPrompt, temperature: 0.5 }
  );

  const parsed = parseJSONLoose<Array<Record<string, unknown>>>(result, "shot split");

  // Handle both formats: scene-grouped array or flat shot array (backwards compat)
  const isSceneGrouped = parsed.length > 0 && Array.isArray((parsed[0] as Record<string, unknown>).shots);

  const created = [];

  const insertShot = async (
    shotData: Record<string, unknown>,
    sceneId?: string
  ) => {
    const shotId = genId();
    // Metadata-only insert. Image/video assets live in the shot_assets table
    // and are produced by independent downstream pipelines (keyframe / reference).
    const [record] = await db
      .insert(shots)
      .values({
        id: shotId,
        projectId: payload.projectId,
        sequence: (shotData.sequence as number) || 0,
        prompt: (shotData.prompt as string) || "",
        motionScript: (shotData.motionScript as string) || "",
        videoScript: (shotData.videoScript as string) || "",
        cameraDirection: (shotData.cameraDirection as string) || "static",
        duration: (shotData.duration as number) || 10,
        transitionIn: (shotData.transitionIn as string) || "cut",
        transitionOut: (shotData.transitionOut as string) || "cut",
        compositionGuide: (shotData.compositionGuide as string) || "",
        focalPoint: (shotData.focalPoint as string) || "",
        depthOfField: (shotData.depthOfField as string) || "medium",
        soundDesign: (shotData.soundDesign as string) || "",
        musicCue: (shotData.musicCue as string) || "",
        episodeId: payload.episodeId ?? null,
        sceneId: sceneId ?? null,
      })
      .returning();

    // Bind the shot to its scene (场景). The scene master plate is then
    // the anchor that keeps the location identical across shots.
    const shotSceneName = ((shotData.scene as string) || "").trim();
    if (shotSceneName) {
      const matched = sceneRows.find(
        (sc) =>
          sc.title === shotSceneName ||
          safeParseAliases(sc.aliases).includes(shotSceneName),
      );
      if (matched) {
        await db
          .update(shots)
          .set({ sceneId: matched.id })
          .where(eq(shots.id, shotId));
      } else {
        console.warn(`[ShotSplit] unknown scene referenced: ${shotSceneName}`);
      }
    }

    // Record which props appear in this shot (and their state). The names
    // come from the prop menu, so they map 1:1 onto the tracked props.
    const shotPropNames = (shotData.props as string[]) || [];
    const shotPropStates = (shotData.propStates as Array<{ prop: string; state?: string; stateDescription?: string }>) || [];
    for (const rawName of shotPropNames) {
      const propName = (rawName ?? "").trim();
      if (!propName) continue;
      const prop = propRows.find(
        (p) => p.name === propName || (safeParseAliases(p.aliases).includes(propName)),
      );
      if (!prop) {
        console.warn(`[ShotSplit] unknown prop referenced: ${propName}`);
        continue;
      }
      const stateRow = shotPropStates.find((s) => (s.prop ?? "").trim() === propName);
      await db.insert(shotProps).values({
        id: genId(),
        shotId,
        episodeId: payload.episodeId ?? null,
        propId: prop.id,
        propName,
        state: (stateRow?.state ?? "").trim(),
        stateDescription: (stateRow?.stateDescription ?? "").trim(),
        createdAt: new Date(),
      });
    }

    // Create dialogues for this shot
  const shotDialogues = (shotData.dialogues as Array<{ character: string; text: string; emotion?: string; delivery?: string }>) || [];
    const dialogueRatios = layoutDialogueRatios(shotDialogues.map((d) => d.text ?? ""));
    for (let i = 0; i < shotDialogues.length; i++) {
      const dialogue = shotDialogues[i];
      // Exact-name matching dropped most lines on the floor (the model
      // writes "沈砚（束发旧纸）", "卖粟汉子", ...), which left the
      // subtitles empty and the video prompts without any speech.
      let matchedChar = matchDialogueCharacter(dialogue.character, projectCharacters);
      if (!matchedChar && isNarratorSpeaker(dialogue.character)) {
        // A narration line has no visible speaker, but the dialogue row needs
        // a real character to point at. Keep one narrator per project so the
        // line survives (the subtitle shows it without a name).
        matchedChar = await ensureNarratorCharacter(payload.projectId, projectCharacters);
      }
      if (matchedChar) {
        await db.insert(dialogues).values({
          id: genId(),
          shotId,
          characterId: matchedChar.id,
          text: dialogue.text,
          emotion: typeof dialogue.emotion === "string" ? dialogue.emotion : "",
          delivery: typeof dialogue.delivery === "string" ? dialogue.delivery : "",
          sequence: i,
          startRatio: dialogueRatios[i]?.startRatio ?? "0",
          endRatio: dialogueRatios[i]?.endRatio ?? "1",
        });
      } else {
        unmatchedDialogueSpeakers.add(dialogue.character);
      }
    }

    return record;
  };

  if (isSceneGrouped) {
    let globalSequence = 1;
    for (let sceneIdx = 0; sceneIdx < parsed.length; sceneIdx++) {
      const scene = parsed[sceneIdx] as Record<string, unknown>;
      const sceneTitle = (scene.sceneTitle as string) || "";
      // Reuse the tracked scene when the split names it. Creating a fresh row
      // here would give the shot a scene without a master plate, so the
      // location would drift again in every shot of that scene.
      const tracked = sceneRows.find(
        (sc) =>
          sc.title === sceneTitle ||
          safeParseAliases(sc.aliases).includes(sceneTitle),
      );
      let sceneId = tracked?.id;
      if (!sceneId) {
        sceneId = genId();
        await db.insert(scenes).values({
          id: sceneId,
          episodeId: payload.episodeId || "",
          projectId: payload.projectId,
          title: sceneTitle,
          description: (scene.sceneDescription as string) || "",
          lighting: (scene.lighting as string) || "",
          colorPalette: (scene.colorPalette as string) || "",
          sequence: sceneIdx + 1,
        });
      } else {
        console.log(
          `[ShotSplit] scene "${sceneTitle}" → reusing tracked scene ${sceneId}`,
        );
      }

      const sceneShots = (scene.shots as Array<Record<string, unknown>>) || [];
      for (const shotData of sceneShots) {
        shotData.sequence = globalSequence++;
        const record = await insertShot(shotData, sceneId);
        created.push(record);
      }
    }
  } else {
    // Flat shot array (backwards compat)
    for (const shotData of parsed) {
      const record = await insertShot(shotData);
      created.push(record);
    }
  }

  if (unmatchedDialogueSpeakers.size > 0) {
    console.warn(
      `[ShotSplit] ${unmatchedDialogueSpeakers.size} dialogue speaker(s) matched no character and were dropped: ${[...unmatchedDialogueSpeakers].join(", ")}`,
    );
  }
  return {
    shots: created,
    unmatchedDialogueSpeakers: [...unmatchedDialogueSpeakers],
  };
}
import { parseJSONLoose } from "@/lib/ai/json-extract";
