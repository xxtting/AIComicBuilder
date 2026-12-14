import path from "path";
import { db } from "@/lib/db";
import { shots, characters, dialogues, storyboardVersions } from "@/lib/db/schema";
import { resolveVideoProvider, resolveAIProvider } from "@/lib/ai/provider-factory";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { checkVideoQuality } from "./video-quality-check";
import { buildVideoPrompt, extractMotionBeats } from "@/lib/ai/prompts/video-generate";
import { loadSceneContractData } from "@/lib/scene-contract-data";
import { resolveSlotContents } from "@/lib/ai/prompts/resolver";
import { getModelMaxDuration } from "@/lib/ai/model-limits";
import { eq } from "drizzle-orm";
import type { Task } from "@/lib/task-queue";
import { getActiveAsset, insertAssetVersion } from "@/lib/shot-asset-utils";
import { isNarratorSpeaker } from "@/lib/dialogue-matching";
import { resolveTaskModelConfig } from "./resolve-task-model-config";

async function getVersionedUploadDirFromPipeline(versionId: string | null | undefined): Promise<string> {
  if (!versionId) return process.env.UPLOAD_DIR || "./uploads";
  const [version] = await db
    .select({ label: storyboardVersions.label, projectId: storyboardVersions.projectId })
    .from(storyboardVersions)
    .where(eq(storyboardVersions.id, versionId));
  if (!version) return process.env.UPLOAD_DIR || "./uploads";
  return path.join(process.env.UPLOAD_DIR || "./uploads", "projects", version.projectId, version.label);
}

export async function handleVideoGenerate(task: Task) {
  const payload = task.payload as { shotId: string; projectId?: string; userId?: string; ratio?: string; modelConfig?: ModelConfigPayload };

  const [shot] = await db
    .select()
    .from(shots)
    .where(eq(shots.id, payload.shotId));

  if (!shot) throw new Error("Shot not found");

  // Read first/last frame URL from shot_assets
  const firstFrameAsset = await getActiveAsset(payload.shotId, "first_frame", 0);
  const lastFrameAsset = await getActiveAsset(payload.shotId, "last_frame", 0);

  const firstFrameUrl = firstFrameAsset?.fileUrl;
  const lastFrameUrl = lastFrameAsset?.fileUrl;

  if (!firstFrameUrl || !lastFrameUrl) {
    throw new Error("Shot frames not generated yet");
  }

  const projectCharacters = await db
    .select()
    .from(characters)
    .where(eq(characters.projectId, shot.projectId));

  const versionedUploadDir = await getVersionedUploadDirFromPipeline(shot.versionId);
  const modelConfig = await resolveTaskModelConfig(payload);
  const videoProvider = resolveVideoProvider(modelConfig, versionedUploadDir);

  const videoModelId = modelConfig?.video?.modelId;
  const modelMaxDuration = getModelMaxDuration(videoModelId);
  const effectiveDuration = Math.min(shot.duration ?? 10, modelMaxDuration);

  const userId = payload.userId ?? "";
  const projectId = payload.projectId ?? shot.projectId;
  const videoSlots = await resolveSlotContents("video_generate", { userId, projectId });

  await db
    .update(shots)
    .set({ status: "generating" })
    .where(eq(shots.id, payload.shotId));

  const videoScript = shot.videoScript || shot.motionScript || shot.prompt || "";
  // The shot's dialogue. Without this the video prompt carries no speech at
  // all, so the model invents audio instead of saying the written lines.
  const shotDialogues = await db
    .select({
      text: dialogues.text,
      characterName: characters.name,
      characterId: dialogues.characterId,
      sequence: dialogues.sequence,
    })
    .from(dialogues)
    .innerJoin(characters, eq(dialogues.characterId, characters.id))
    .where(eq(dialogues.shotId, payload.shotId))
    .orderBy(dialogues.sequence);

  // Where the shot happens — the video prompt has to pin the room, the light
  // and the fixed fixtures, otherwise the model rebuilds the scene and the
  // clip stops matching its neighbours.
  const sceneContractData = await loadSceneContractData({
    projectId: shot.projectId,
    episodeId: shot.episodeId,
    sceneId: shot.sceneId,
    sequence: shot.sequence,
    shotSceneDescription: shot.prompt,
  });

  // A stored prompt (written by the batch prompt step) wins; otherwise the
  // prompt is built here — with the scene and continuity contracts.
  const motionBeats = extractMotionBeats(shot.motionScript || "");
  const prompt = shot.videoPrompt || buildVideoPrompt({
    videoScript,
    cameraDirection: shot.cameraDirection || "static",
    // The beats describe the states the frames must match; the asset prompt
    // is the whole image prompt and would only repeat the scene.
    startFrameDesc: motionBeats.start ?? firstFrameAsset?.prompt ?? undefined,
    endFrameDesc: motionBeats.end ?? lastFrameAsset?.prompt ?? undefined,
    scene: sceneContractData.scene
      ? {
          ...sceneContractData.scene,
          previousSceneTitle: sceneContractData.previousSceneTitle,
          shotSceneDescription: sceneContractData.shotSceneDescription,
        }
      : null,
    duration: effectiveDuration,
    // Only the characters in this shot: the whole cast with reference
    // sheets would make the prompt say "3 people" for a one-person shot.
    characters: projectCharacters.filter((c) =>
      (shot.motionScript || "").includes(c.name),
    ),
    compositionGuide: shot.compositionGuide,
    slotContents: videoSlots,
    dialogues: shotDialogues.map((d) => ({
      characterName: d.characterName,
      text: d.text,
      offscreen: isNarratorSpeaker(d.characterName),
    })),
    // Ambient bed + sound effects travel with the shot ("环境声：…；音效：…").
    soundDesign: shot.soundDesign,
  });

  const result = await videoProvider.generateVideo({
    firstFrame: firstFrameUrl,
    lastFrame: lastFrameUrl,
    prompt,
    duration: effectiveDuration,
    ratio: payload.ratio ?? "16:9",
  });

  // Persist the keyframe video output as a new versioned asset row.
  await insertAssetVersion({
    shotId: payload.shotId,
    type: "keyframe_video",
    sequenceInType: 0,
    prompt,
    fileUrl: result.filePath,
    status: "completed",
  });

  await db
    .update(shots)
    .set({ status: "completed" })
    .where(eq(shots.id, payload.shotId));

  // Best-effort video quality check — does not block or fail generation
  try {
    const textProvider = resolveAIProvider(modelConfig);
    if (textProvider) {
      const qualityResult = await checkVideoQuality(
        textProvider,
        result.filePath,
        firstFrameUrl
      );

      console.log(
        `[VideoQuality] Shot ${payload.shotId}: score=${qualityResult.score}, pass=${qualityResult.pass}`
      );

      if (!qualityResult.pass) {
        console.warn(`[VideoQuality] Issues: ${qualityResult.issues.join(", ")}`);
      }

      return {
        videoPath: result.filePath,
        qualityScore: qualityResult.score,
        qualityIssues: qualityResult.issues,
      };
    }
  } catch (e) {
    console.warn("[VideoQuality] Quality check skipped:", e);
  }

  return { videoPath: result.filePath };
}
