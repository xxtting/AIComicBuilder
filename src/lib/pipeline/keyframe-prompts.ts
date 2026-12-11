import { db } from "@/lib/db";
import {
  shots,
  episodes,
  projects,
  characters,
  episodeCharacters,
  characterRelations,
} from "@/lib/db/schema";
import { eq, and, asc, inArray } from "drizzle-orm";
import { resolveAIProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { resolvePrompt } from "@/lib/ai/prompts/resolver";
import { extractJSON } from "@/lib/ai/ai-sdk";
import {
  buildKeyframePromptsRequest,
  buildShotLanguagePlan,
  parseShotLanguagePlan,
} from "@/lib/ai/prompts/keyframe-prompts";
import { insertAssetVersion, getActiveAsset } from "@/lib/shot-asset-utils";
import { mapWithConcurrency, getBatchConcurrencyLimit } from "@/lib/utils/concurrency";
import type { Task } from "@/lib/task-queue";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

export interface KeyframePromptsResult {
  updatedCount: number;
  totalShots: number;
  skipped: number;
  failed: number;
}

export interface KeyframePromptsParams {
  projectId: string;
  userId: string;
  episodeId?: string;
  versionId?: string;
  modelConfig?: ModelConfigPayload;
  /** Regenerate even when the shot already has first/last frame prompts. */
  overwrite?: boolean;
  /** Restrict the run to these shots (sample / partial re-render). */
  shotIds?: string[];
  onProgress?: (done: number, total: number) => void;
}

async function getEpisodeCharacters(projectId: string, epId?: string) {
  if (epId) {
    const linkedIds = await db
      .select({ characterId: episodeCharacters.characterId })
      .from(episodeCharacters)
      .where(eq(episodeCharacters.episodeId, epId));
    if (linkedIds.length > 0) {
      return db
        .select()
        .from(characters)
        .where(inArray(characters.id, linkedIds.map((r) => r.characterId)));
    }
    return [] as typeof characters.$inferSelect[];
  }
  return db.select().from(characters).where(eq(characters.projectId, projectId));
}

/**
 * Generate the first/last frame prompts for every shot of an episode.
 *
 * One LLM call per shot. For a full episode that is hundreds of calls and
 * well over an hour, so:
 *   - shots that already have both prompts are skipped (resume support),
 *   - the caller can run it as a background task and follow the progress,
 *   - the progress callback reports the running counter.
 */
export async function generateKeyframePrompts(
  params: KeyframePromptsParams,
): Promise<KeyframePromptsResult> {
  const { projectId, userId } = params;
  const episodeId = params.episodeId;
  const batchVersionId = params.versionId;

  if (!params.modelConfig?.text) {
    throw new Error("No text model configured");
  }

  const buildWhere = (includeVersion: boolean) => {
    const conds = [eq(shots.projectId, projectId)];
    if (includeVersion && batchVersionId) conds.push(eq(shots.versionId, batchVersionId));
    if (episodeId) conds.push(eq(shots.episodeId, episodeId));
    return and(...conds);
  };

  let allShots = await db
    .select()
    .from(shots)
    .where(buildWhere(true))
    .orderBy(asc(shots.sequence));

  if (allShots.length === 0 && batchVersionId) {
    console.warn(
      `[GenerateKeyframePrompts] strict filter empty (versionId=${batchVersionId}), falling back to no-version filter`,
    );
    allShots = await db
      .select()
      .from(shots)
      .where(buildWhere(false))
      .orderBy(asc(shots.sequence));
  }

  if (allShots.length === 0) {
    throw new Error("No shots found");
  }

  // Optional partial run: only the given shots (sample / spot re-render).
  if (params.shotIds && params.shotIds.length > 0) {
    const wanted = new Set(params.shotIds);
    const filtered = allShots.filter((s) => wanted.has(s.id));
    console.log(
      `[GenerateKeyframePrompts] restricted to ${filtered.length}/${allShots.length} shots by shotIds`,
    );
    allShots = filtered;
  }

  const projectCharacters = await getEpisodeCharacters(projectId, episodeId);

  // Resume support: skip shots whose prompts already exist.
  let pendingShots = allShots;
  if (!params.overwrite) {
    const withPrompts = new Set<string>();
    for (const shot of allShots) {
      const first = await getActiveAsset(shot.id, "first_frame", 0);
      const last = await getActiveAsset(shot.id, "last_frame", 0);
      if (first?.prompt && last?.prompt) withPrompts.add(shot.id);
    }
    pendingShots = allShots.filter((s) => !withPrompts.has(s.id));
    if (withPrompts.size > 0) {
      console.log(
        `[GenerateKeyframePrompts] resuming: ${withPrompts.size} shots already done, ${pendingShots.length} pending`,
      );
    }
  }

  // Pull visual style meta from script (same regex as ref prompts handler)
  const scriptSource = episodeId
    ? await db.select({ script: episodes.script }).from(episodes).where(eq(episodes.id, episodeId))
    : await db.select({ script: projects.script }).from(projects).where(eq(projects.id, projectId));
  const script = scriptSource[0]?.script || "";

  const pickField = (label: string): string => {
    const re = new RegExp(`${label}[：:]\\s*(.+?)(?:\\n|$)`);
    const m = script.match(re);
    return m?.[1]?.trim() || "";
  };
  const visualStyle = [
    pickField("视觉风格") || pickField("Visual Style"),
    pickField("色彩基调") && `色彩基调：${pickField("色彩基调")}`,
    pickField("时代美学") && `时代美学：${pickField("时代美学")}`,
    pickField("氛围情绪") && `氛围情绪：${pickField("氛围情绪")}`,
    pickField("画幅比例") && `画幅比例：${pickField("画幅比例")}`,
  ].filter(Boolean).join("；");

  // Load character relationships — drives on-screen interaction framing.
  // Enemies must face each other as live combatants, not background icons.
  const kfRelations = await db
    .select()
    .from(characterRelations)
    .where(eq(characterRelations.projectId, projectId));
  let kfRelationsText = "";
  if (kfRelations.length > 0) {
    kfRelationsText = "\n\n## 角色关系（必须用于决定站位、眼神、肢体对抗、画面张力）\n";
    for (const rel of kfRelations) {
      const charA = projectCharacters.find((c) => c.id === rel.characterAId);
      const charB = projectCharacters.find((c) => c.id === rel.characterBId);
      if (charA && charB) {
        kfRelationsText += `- ${charA.name} ↔ ${charB.name}：${rel.relationType}${rel.description ? `（${rel.description}）` : ""}\n`;
      }
    }
    kfRelationsText += `
**关系驱动构图规则（最高优先级）**：
- **敌对 / 对立 / 仇人**：两人必须都是**活人角色同屏对峙**，直接对视、肢体对抗、武器对准彼此。严禁把任一方画成背景的雕像/神像/虚影/浮雕/壁画。
- **友好 / 盟友**：并肩站位、相互掩护、眼神交流。
- **爱慕 / 亲密**：靠近、牵手、拥抱、温柔对视。
- **父女 / 师徒**：长辈在前或侧，晚辈跟随。
- 凡是出现在 characters 列表里的角色，在首尾帧画面里都必须是真实的活人，不允许以雕像/虚影形式出场。
`;
  }

  const textProvider = resolveAIProvider(params.modelConfig);
  const keyframeSystemPrompt = await resolvePrompt("shot_split_keyframe_assets", {
    userId,
    projectId,
  });

  // Concurrent per-shot generation: each shot is one LLM call.
  const total = pendingShots.length;
  let doneCount = 0;
  console.log(`[GenerateKeyframePrompts] Starting concurrent generation: 0/${total}`);
  params.onProgress?.(0, total);

  const results = await mapWithConcurrency(
    pendingShots,
    getBatchConcurrencyLimit(),
    async (shot) => {
      try {
        // Framing decided at the shot-split layer wins. The rotation table
        // is only a fallback for shots that predate it (no framing stored).
        const decidedFraming = parseShotLanguagePlan(shot.compositionGuide);
        const shotLanguage = decidedFraming
          ? { ...buildShotLanguagePlan(shot.sequence), ...decidedFraming }
          : buildShotLanguagePlan(shot.sequence);

        const basePromptRequest = buildKeyframePromptsRequest(
          [{
            sequence: shot.sequence,
            prompt: shot.prompt || "",
            motionScript: shot.motionScript,
            cameraDirection: shot.cameraDirection,
            compositionGuide: shot.compositionGuide,
            focalPoint: shot.focalPoint,
            depthOfField: shot.depthOfField,
          }],
          projectCharacters.map((c) => ({
            name: c.name,
            description: c.description,
            visualHint: c.visualHint,
          })),
          visualStyle,
          // Deterministic shot-language rotation: without it the model picks
          // the same framing for nearly every shot and the episode turns into
          // one long group portrait.
          shotLanguage,
          decidedFraming ? "shot" : "fallback",
        );
        const promptRequest = kfRelationsText
          ? basePromptRequest + kfRelationsText
          : basePromptRequest;

        const result = await textProvider.generateText(promptRequest, {
          systemPrompt: keyframeSystemPrompt,
          temperature: 0.5,
        });

        // Extract the JSON block properly. A greedy /\[[\s\S]*\]/ match breaks
        // as soon as the response contains a nested array (e.g. "characters":
        // ["..."]) — it would swallow the closing braces in between.
        const parsed = JSON.parse(extractJSON(result)) as unknown;
        const entries = Array.isArray(parsed)
          ? (parsed as unknown[])
          : Array.isArray((parsed as { shots?: unknown[] })?.shots)
            ? ((parsed as { shots: unknown[] }).shots)
            : [parsed];
        const entry = (entries.find(
          (e) => (e as { shotSequence?: number })?.shotSequence === shot.sequence,
        ) ?? entries[0]) as
          | {
              shotSequence?: number;
              characters?: string[];
              prompts?: string[] | { firstFrame?: string; lastFrame?: string };
              startFrame?: string;
              endFrame?: string;
            }
          | undefined;

        if (!entry) {
          throw new Error(`Shot ${shot.sequence}: no shot entry in the response`);
        }

        // The prompt shape differs per model: MiniMax returns
        // prompts: { firstFrame, lastFrame }, others return prompts: [a, b].
        const prompts = entry.prompts;
        const firstFrame = Array.isArray(prompts)
          ? prompts[0]
          : (prompts?.firstFrame ?? entry.startFrame);
        const lastFrame = Array.isArray(prompts)
          ? prompts[1]
          : (prompts?.lastFrame ?? entry.endFrame);

        if (!firstFrame || !lastFrame) {
          throw new Error(
            `Shot ${shot.sequence}: expected first/last frame prompts, got ${JSON.stringify(prompts).slice(0, 120)}`,
          );
        }

        // Use LLM-provided per-shot character list (only visible chars in this shot).
        const charsForShot = Array.isArray(entry.characters) ? entry.characters : [];
        await insertAssetVersion({
          shotId: shot.id,
          type: "first_frame",
          sequenceInType: 0,
          prompt: firstFrame,
          status: "pending",
          characters: charsForShot,
        });
        await insertAssetVersion({
          shotId: shot.id,
          type: "last_frame",
          sequenceInType: 0,
          prompt: lastFrame,
          status: "pending",
          characters: charsForShot,
        });
        doneCount++;
        console.log(`[GenerateKeyframePrompts] ✓ shot ${shot.sequence} (${doneCount}/${total})`);
        params.onProgress?.(doneCount, total);
        return shot.sequence;
      } catch (err) {
        doneCount++;
        console.warn(
          `[GenerateKeyframePrompts] ✗ shot ${shot.sequence} (${doneCount}/${total}): ${String(err)}`,
        );
        params.onProgress?.(doneCount, total);
        throw err;
      }
    }
  );

  const updatedCount = results.filter((r) => r.status === "fulfilled").length;
  const failed = results.filter((r) => r.status === "rejected").length;
  if (failed > 0) {
    console.warn(`[GenerateKeyframePrompts] ${failed} shots failed`);
  }
  console.log(
    `[GenerateKeyframePrompts] Updated ${updatedCount}/${total} shots (${allShots.length - total} skipped)`,
  );
  return {
    updatedCount,
    totalShots: allShots.length,
    skipped: allShots.length - total,
    failed,
  };
}

export async function handleKeyframePromptGenerate(task: Task) {
  const payload = task.payload as {
    projectId: string;
    userId?: string;
    episodeId?: string;
    versionId?: string;
    overwrite?: boolean;
    shotIds?: string[];
    modelConfig?: ModelConfigPayload;
  };

  const modelConfig = await resolveTaskModelConfig(payload);
  return generateKeyframePrompts({
    projectId: payload.projectId,
    userId: payload.userId ?? "",
    episodeId: payload.episodeId,
    versionId: payload.versionId,
    overwrite: payload.overwrite,
    shotIds: payload.shotIds,
    modelConfig,
  });
}
