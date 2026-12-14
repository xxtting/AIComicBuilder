import { NextResponse } from "next/server";
import { streamText } from "ai";
import { createLanguageModel, extractJSON } from "@/lib/ai/ai-sdk";
import { generateLongText } from "@/lib/ai/long-text";
import type { ProviderConfig } from "@/lib/ai/ai-sdk";
import { db } from "@/lib/db";
import { projects, episodes, characters, shots, dialogues, storyboardVersions, episodeCharacters, characterRelations, agentBindings, agents, tasks, props, scenes, shotProps } from "@/lib/db/schema";
import {
  matchDialogueCharacter,
  layoutDialogueRatios,
  isNarratorSpeaker,
} from "@/lib/dialogue-matching";
import { formatSubtitleLine } from "@/lib/video/subtitle-layout";
import { callAgent, callAgentStream, validateAgentOutput, type AgentCategory, type AgentConfig } from "@/lib/ai/agent-caller";
import { getBatchConcurrencyLimit, mapWithConcurrency, mapWithConcurrencyValues } from "@/lib/utils/concurrency";
import { resolveStoredModelConfig, hydrateMissingWorkflows } from "@/lib/ai/server-model-config";

/** Wrap agent call + validation, returning user-friendly error response on failure */
async function callAndValidateAgent(
  agent: { platform: string; appId: string; apiKey: string; baseUrl?: string | null; modelId?: string | null; extra?: string | null },
  category: AgentCategory,
  prompt: string,
): Promise<{ text: string } | NextResponse> {
  try {
    const rawText = await callAgent(
      agentRowToConfig(agent),
      prompt,
    );
    if (category !== "keyframe_prompts" && category !== "video_prompts") {
      validateAgentOutput(category, rawText);
    }
    return { text: rawText };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Agent ${category}] Error:`, message);
    return NextResponse.json({ error: message }, { status: 422 });
  }
}
import { eq, asc, and, lt, gt, desc, or, isNull, inArray } from "drizzle-orm";
import { getUserIdFromRequest } from "@/lib/get-user-id";
import path from "path";
import fs from "node:fs";
import { prepareCharacterReference } from "@/lib/character-reference";
import { stableSeed } from "@/lib/ai/providers/comfyui";
import { id as genId } from "@/lib/id";
import { enqueueTask } from "@/lib/task-queue";
import type { TaskType } from "@/lib/task-queue";
import { buildScriptParsePrompt } from "@/lib/ai/prompts/script-parse";
import { buildScriptGeneratePrompt } from "@/lib/ai/prompts/script-generate";
import { buildCharacterExtractPrompt } from "@/lib/ai/prompts/character-extract";
import {
  mergeVoiceIntoPerformanceStyle,
  type CharacterVoiceProfile,
} from "@/lib/voice-profile";
import { buildShotSplitPrompt } from "@/lib/ai/prompts/shot-split";
import {
  attachSceneAndProps,
  loadTrackedAssets,
} from "@/lib/pipeline/shot-assets";
import { resolvePrompt, resolveSlotContents } from "@/lib/ai/prompts/resolver";
import { getPromptDefinition } from "@/lib/ai/prompts/registry";
import { getModelMaxDuration } from "@/lib/ai/model-limits";
import {
  buildFirstFramePrompt,
  buildLastFramePrompt,
} from "@/lib/ai/prompts/frame-generate";
import { buildSceneFramePrompt } from "@/lib/ai/prompts/scene-frame-generate";
import { resolveImageProvider, resolveVideoProvider, resolveAIProvider } from "@/lib/ai/provider-factory";
import { buildVideoPrompt, buildReferenceVideoPrompt, extractMotionBeats } from "@/lib/ai/prompts/video-generate";
import { loadSceneContractData } from "@/lib/scene-contract-data";
import { buildRefVideoPromptRequest } from "@/lib/ai/prompts/ref-video-prompt-generate";
import { buildCharacterTurnaroundPrompt } from "@/lib/ai/prompts/character-image";
import { generateCharacterTurnaround } from "@/lib/pipeline/character-image";
import { generateKeyframePrompts } from "@/lib/pipeline/keyframe-prompts";
import { handleVoiceGenerate } from "@/lib/pipeline/voice-generate";
import { assembleVideo } from "@/lib/video/ffmpeg";
import { parseRefImages, serializeRefImages, appendToHistory, type RefImage } from "@/lib/ref-image-utils";
import {
  loadShotLegacyView,
  loadShotLegacyViewsBatch,
  getActiveAsset,
  insertAssetVersion,
  patchAsset,
} from "@/lib/shot-asset-utils";
import { buildRefImagePromptsRequest } from "@/lib/ai/prompts/ref-image-prompts";
import { buildKeyframePromptsRequest } from "@/lib/ai/prompts/keyframe-prompts";

// ComfyUI renders can take minutes per frame (Qwen-Image on a 10GB GPU is
// ~95s per image, the MiniMax H3 video model ~90s per clip), so a batch
// generation easily outlives the old 300s cap.
export const maxDuration = 1800;

import { ratioToImageOpts } from "@/lib/ai/image-options";

/** Fetch characters linked to an episode via episode_characters, or all project characters if no episode. */
async function getEpisodeCharacters(projectId: string, epId?: string | null) {
  if (epId) {
    const linkedIds = await db
      .select({ characterId: episodeCharacters.characterId })
      .from(episodeCharacters)
      .where(eq(episodeCharacters.episodeId, epId));
    if (linkedIds.length > 0) {
      return db.select().from(characters).where(inArray(characters.id, linkedIds.map((r) => r.characterId)));
    }
    // No links yet (the episode was created before the cast was linked, or
    // the character extraction never ran for it): fall back to the project's
    // cast instead of an empty list. An empty cast silently drops every
    // character reference from the prompt.
    return db.select().from(characters).where(eq(characters.projectId, projectId));
  }
  return db.select().from(characters).where(eq(characters.projectId, projectId));
}

/**
 * Check if a character is visible on-screen by looking for their name
 * in the videoScript or startFrameDesc fields.
 */
function isCharacterOnScreen(
  characterName: string,
  videoScript: string,
  startFrameDesc: string | null | undefined
): boolean {
  const text = `${videoScript} ${startFrameDesc ?? ""}`;
  return text.includes(characterName);
}


/**
 * Build character mapping prompt prefix for image generation.
 * Includes character name, height, body type, description, and strict
 * proportion enforcement when multiple characters are present.
 */
function buildCharMappingPrefix(chars: Array<typeof characters.$inferSelect>): string {
  if (chars.length === 0) return "";
  const charMapping = chars.map((c, i) => `图片${i + 1}=${c.name}`).join("，");
  const charDescriptions = chars
    .map((c) => {
      const heightInfo = c.heightCm ? `身高约${c.heightCm}cm` : "";
      const bodyInfo = c.bodyType ? `${c.bodyType}体型` : "";
      const physicalTags = [heightInfo, bodyInfo].filter(Boolean).join("，");
      return `${c.name}${physicalTags ? `（${physicalTags}）` : ""}: ${c.description || ""}`;
    })
    .join("\n");
  const heightHint = chars.length > 1
    ? `\n\n【角色比例严格要求】画面中角色的相对身高/体型必须严格遵循上述身高数据。儿童必须明显小于成人，体型矮小、头身比例符合实际年龄，绝不可画成与成人同等大小。`
    : "";
  return `角色映射：${charMapping}\n\n角色描述：\n${charDescriptions}${heightHint}\n\n严格按照参考图的角色外观（面部、服装、发型）和相对比例生成。\n\n场景描述：`;
}

async function getVersionedUploadDir(versionId: string | null | undefined): Promise<string> {
  if (!versionId) return process.env.UPLOAD_DIR || "./uploads";
  const [version] = await db
    .select({ label: storyboardVersions.label, projectId: storyboardVersions.projectId })
    .from(storyboardVersions)
    .where(eq(storyboardVersions.id, versionId));
  if (!version) return process.env.UPLOAD_DIR || "./uploads";
  return path.join(process.env.UPLOAD_DIR || "./uploads", "projects", version.projectId, version.label);
}

function extractErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  // Try to parse JSON error bodies (e.g. Google GenAI ApiError)
  try {
    const parsed = JSON.parse(err.message) as { error?: { message?: string } };
    if (parsed?.error?.message) return parsed.error.message;
  } catch {}
  return err.message;
}

interface ModelConfig {
  text?: ProviderConfig | null;
  image?: ProviderConfig | null;
  video?: ProviderConfig | null;
}

async function findBoundAgent(projectId: string, category: AgentCategory) {
  const [binding] = await db
    .select({ agentId: agentBindings.agentId })
    .from(agentBindings)
    .where(
      and(
        eq(agentBindings.projectId, projectId),
        eq(agentBindings.category, category),
      ),
    );
  if (!binding?.agentId) {
    console.log(`[findBoundAgent] ${category}: no binding for project ${projectId}`);
    return null;
  }
  const [agent] = await db.select().from(agents).where(eq(agents.id, binding.agentId));
  console.log(`[findBoundAgent] ${category}: found agent "${agent?.name}" (platform=${agent?.platform}, appId=${agent?.appId?.slice(0, 10)}...)`);
  return agent ?? null;
}


/** Build an agent caller config from a stored agent row. */
function agentRowToConfig(agent: {
  platform: string;
  appId: string;
  apiKey: string;
  baseUrl?: string | null;
  modelId?: string | null;
  extra?: string | null;
}): AgentConfig {
  return {
    platform: agent.platform as AgentConfig["platform"],
    appId: agent.appId,
    apiKey: agent.apiKey,
    baseUrl: agent.baseUrl ?? undefined,
    modelId: agent.modelId ?? undefined,
    extra: agent.extra ?? undefined,
  };
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: projectId } = await params;
  const userId = getUserIdFromRequest(request);

  // Verify project ownership
  const [ownerCheck] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));
  if (!ownerCheck) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = (await request.json()) as {
    action: string;
    payload?: Record<string, unknown>;
    modelConfig?: ModelConfig;
    episodeId?: string;
  };

  const { action, payload, modelConfig: requestedModelConfig, episodeId } = body;
  // Fall back to the server-side configuration when the caller did not send
  // one (e.g. a request from another device, or a plain API call).
  const storedConfig = requestedModelConfig
    ? null
    : await resolveStoredModelConfig(userId);
  const rawModelConfig =
    requestedModelConfig ??
    (storedConfig
      ? {
          text: storedConfig.text ?? undefined,
          image: storedConfig.image ?? undefined,
          video: storedConfig.video ?? undefined,
        }
      : undefined);
  // The browser may send a stale provider config (or one without the
  // ComfyUI workflow template) — fall back to the stored server-side copy.
  const modelConfig = await hydrateMissingWorkflows(rawModelConfig, userId);
  console.log(`[Generate] action=${action}, projectId=${projectId}, episodeId=${episodeId || "none"}`);

  if (action === "script_outline") {
    return handleScriptOutlineAction(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "script_generate") {
    return handleScriptGenerate(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "script_parse") {
    return handleScriptParseStream(projectId, userId, modelConfig, episodeId);
  }

  if (action === "character_extract") {
    return handleCharacterExtract(projectId, userId, modelConfig, episodeId);
  }

  if (action === "scene_extract") {
    return handleSceneExtract(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "scene_image") {
    return handleSceneImage(projectId, userId, payload, modelConfig);
  }

  if (action === "batch_scene_image") {
    return handleBatchSceneImage(projectId, userId, payload, modelConfig);
  }

  if (action === "prop_extract") {
    return handlePropExtract(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "prop_image") {
    return handlePropImage(projectId, userId, payload, modelConfig);
  }

  if (action === "batch_prop_image") {
    return handleBatchPropImage(projectId, userId, payload, modelConfig);
  }

  if (action === "single_character_image") {
    return handleSingleCharacterImage(projectId, userId, payload, modelConfig);
  }

  if (action === "batch_character_image") {
    return handleBatchCharacterImage(projectId, modelConfig, episodeId);
  }

  if (action === "shot_split") {
    return handleShotSplitStream(projectId, userId, modelConfig, episodeId);
  }

  if (action === "attach_shot_assets") {
    return handleAttachShotAssets(projectId, userId, episodeId);
  }

  if (action === "generate_keyframe_prompts") {
    return handleGenerateKeyframePrompts(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_shot_rewrite") {
    return handleSingleShotRewrite(projectId, payload, modelConfig, episodeId);
  }

  if (action === "batch_frame_generate") {
    return handleBatchFrameGenerate(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_frame_generate") {
    return handleSingleFrameGenerate(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_video_generate") {
    return handleSingleVideoGenerate(projectId, userId, payload, modelConfig);
  }

  if (action === "batch_video_generate") {
    return handleBatchVideoGenerate(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_scene_frame") {
    return handleSingleSceneFrame(projectId, userId, payload, modelConfig);
  }

  if (action === "batch_scene_frame") {
    return handleBatchSceneFrame(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_reference_video") {
    return handleSingleReferenceVideo(projectId, userId, payload, modelConfig);
  }

  if (action === "batch_reference_video") {
    return handleBatchReferenceVideo(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_video_prompt") {
    return handleSingleVideoPrompt(projectId, userId, payload, modelConfig);
  }

  if (action === "batch_video_prompt") {
    return handleBatchVideoPrompt(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "ai_optimize_text") {
    return handleAiOptimizeText(payload, modelConfig);
  }

  if (action === "video_assemble") {
    return handleVideoAssembleSync(projectId, payload, episodeId);
  }

  if (action === "voice_generate") {
    return handleVoiceGenerateSync(projectId, userId, payload, episodeId);
  }

  if (action === "batch_ref_image_generate") {
    return handleBatchRefImageGenerate(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_ref_image_generate") {
    return handleSingleRefImageGenerate(projectId, userId, payload, modelConfig);
  }

  if (action === "generate_ref_prompts") {
    return handleGenerateRefPrompts(projectId, userId, payload, modelConfig, episodeId);
  }

  if (action === "single_ref_image_generate_all") {
    return handleSingleShotRefImageGenerateAll(projectId, userId, payload, modelConfig);
  }

  // Image/video generation - keep in task queue
  const task = await enqueueTask({
    type: action as NonNullable<TaskType>,
    projectId,
    payload: { projectId, ...payload, modelConfig, episodeId, userId },
    ...(episodeId ? { episodeId } : {}),
  });

  return NextResponse.json(task, { status: 201 });
}

// --- script_outline: stream plain text outline from an idea ---

async function handleScriptOutlineAction(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  const idea = (payload?.idea as string) || "";
  if (!idea.trim()) {
    return NextResponse.json({ error: "No idea provided" }, { status: 400 });
  }

  // === 智能体路由（流式）===
  const boundAgent = await findBoundAgent(projectId, "script_outline");
  if (boundAgent) {
    try {
      const agentStream = await callAgentStream(
        agentRowToConfig(boundAgent),
        `创意构想：${idea}`,
      );
      // TransformStream: accumulate chunks, save to DB in flush (tied to response lifecycle)
      const decoder = new TextDecoder();
      let outlineBuf = "";
      const saveTransform = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          outlineBuf += decoder.decode(chunk, { stream: true });
          controller.enqueue(chunk);
        },
        async flush() {
          const outline = outlineBuf.trim();
          if (!outline) return;
          try {
            if (episodeId) {
              await db.update(episodes).set({ outline, updatedAt: new Date() }).where(eq(episodes.id, episodeId));
            } else {
              await db.update(projects).set({ outline, updatedAt: new Date() }).where(eq(projects.id, projectId));
            }
            console.log(`[ScriptOutline Agent] Saved outline (${outline.length} chars)`);
          } catch (err) {
            console.error(`[ScriptOutline Agent] DB save failed:`, err);
          }
        },
      });
      return new Response(agentStream.pipeThrough(saveTransform), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Transfer-Encoding": "chunked" },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[Agent script_outline] Error:`, message);
      return NextResponse.json({ error: message }, { status: 422 });
    }
  }
  // === 智能体路由结束 ===

  if (!modelConfig?.text) {
    return NextResponse.json(
      { error: "No text model configured" },
      { status: 400 }
    );
  }

  const model = createLanguageModel(modelConfig.text);
  const outlineSystem = await resolvePrompt("script_outline", { userId, projectId });

  const result = streamText({
    model,
    system: outlineSystem,
    prompt: `创意构想：${idea}`,
    temperature: 0.7,
    onFinish: async ({ text }) => {
      try {
        const outline = text.trim();
        if (episodeId) {
          await db
            .update(episodes)
            .set({ outline, updatedAt: new Date() })
            .where(eq(episodes.id, episodeId));
        } else {
          await db
            .update(projects)
            .set({ outline, updatedAt: new Date() })
            .where(eq(projects.id, projectId));
        }
        console.log(`[ScriptOutline] Saved outline for ${episodeId || projectId}`);
      } catch (err) {
        console.error("[ScriptOutline] onFinish error:", err);
      }
    },
  });

  return result.toTextStreamResponse();
}

// --- script_generate: stream plain text screenplay from an idea ---

async function handleScriptGenerate(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  const idea = (payload?.idea as string) || "";
  if (!idea.trim()) {
    return NextResponse.json({ error: "No idea provided" }, { status: 400 });
  }

  // Save the original idea before generating
  if (episodeId) {
    await db
      .update(episodes)
      .set({ idea, updatedAt: new Date() })
      .where(eq(episodes.id, episodeId));
  } else {
    await db
      .update(projects)
      .set({ idea, updatedAt: new Date() })
      .where(eq(projects.id, projectId));
  }

  // === 智能体路由（流式）===
  const sgBoundAgent = await findBoundAgent(projectId, "script_generate");
  if (sgBoundAgent) {
    try {
      const outline = (payload?.outline as string) || "";
      const agentPrompt = outline
        ? `创意构想：${idea}\n\n故事大纲：${outline}`
        : `创意构想：${idea}`;
      const agentStream = await callAgentStream(
        agentRowToConfig(sgBoundAgent),
        agentPrompt,
      );
      const sgDecoder = new TextDecoder();
      let scriptBuf = "";
      const sgSaveTransform = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          scriptBuf += sgDecoder.decode(chunk, { stream: true });
          controller.enqueue(chunk);
        },
        async flush() {
          const script = scriptBuf.trim();
          if (!script) return;
          try {
            if (episodeId) {
              await db.update(episodes).set({ script, updatedAt: new Date() }).where(eq(episodes.id, episodeId));
            } else {
              await db.update(projects).set({ script, updatedAt: new Date() }).where(eq(projects.id, projectId));
            }
            console.log(`[ScriptGenerate Agent] Saved script (${script.length} chars)`);
          } catch (err) {
            console.error(`[ScriptGenerate Agent] DB save failed:`, err);
          }
        },
      });
      return new Response(agentStream.pipeThrough(sgSaveTransform), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Transfer-Encoding": "chunked" },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[Agent script_generate] Error:`, message);
      return NextResponse.json({ error: message }, { status: 422 });
    }
  }
  // === 智能体路由结束 ===

  if (!modelConfig?.text) {
    return NextResponse.json(
      { error: "No text model configured" },
      { status: 400 }
    );
  }

  // Use outline from payload (latest from UI) or fallback to DB
  let outline = (payload?.outline as string) || "";
  if (!outline) {
    if (episodeId) {
      const [ep] = await db.select({ outline: episodes.outline }).from(episodes).where(eq(episodes.id, episodeId));
      outline = ep?.outline || "";
    } else {
      const [proj] = await db.select({ outline: projects.outline }).from(projects).where(eq(projects.id, projectId));
      outline = proj?.outline || "";
    }
  }

  const outlineContext = outline
    ? `\n\n【故事大纲 - 请严格按照以下大纲结构展开剧本】\n${outline}\n\n`
    : "";

  // Fetch world setting from project
  let worldSettingContext = "";
  const [projForWorld] = await db.select({ worldSetting: projects.worldSetting }).from(projects).where(eq(projects.id, projectId));
  if (projForWorld?.worldSetting) {
    worldSettingContext = `\n\n【世界观设定】\n${projForWorld.worldSetting}\n\n剧本必须与此世界观设定保持一致。\n\n`;
  }

  const model = createLanguageModel(modelConfig.text);
  const scriptGenerateSystem = await resolvePrompt("script_generate", { userId, projectId });

  const result = streamText({
    model,
    system: scriptGenerateSystem,
    prompt: worldSettingContext + outlineContext + buildScriptGeneratePrompt(idea),
    temperature: 0.8,
    onFinish: async ({ text }) => {
      try {
        if (episodeId) {
          await db
            .update(episodes)
            .set({ script: text, updatedAt: new Date() })
            .where(eq(episodes.id, episodeId));
        } else {
          await db
            .update(projects)
            .set({ script: text, updatedAt: new Date() })
            .where(eq(projects.id, projectId));
        }
        console.log(`[ScriptGenerate] Saved generated script for ${episodeId || projectId}`);
      } catch (err) {
        console.error("[ScriptGenerate] onFinish error:", err);
      }
    },
  });

  return result.toTextStreamResponse();
}

// --- script_parse: parse user script into structured screenplay ---

async function handleScriptParseStream(
  projectId: string,
  userId: string,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  let script: string | null = null;

  if (episodeId) {
    const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId));
    script = episode?.script ?? null;
  } else {
    const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
    script = project?.script ?? null;
  }

  if (!script) {
    return NextResponse.json(
      { error: "Project or script not found" },
      { status: 404 }
    );
  }

    // === 智能体路由（流式）===
  const boundAgent = await findBoundAgent(projectId, "script_parse");
  if (boundAgent) {
    try {
      const agentStream = await callAgentStream(
        agentRowToConfig(boundAgent),
        script,
      );
      const spSaveTransform = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) { controller.enqueue(chunk); },
        async flush() {
          try {
            if (episodeId) {
              await db.update(episodes).set({ updatedAt: new Date() }).where(eq(episodes.id, episodeId));
            } else {
              await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
            }
            console.log(`[ScriptParse Agent] Updated timestamp`);
          } catch (err) {
            console.error(`[ScriptParse Agent] DB update failed:`, err);
          }
        },
      });
      return new Response(agentStream.pipeThrough(spSaveTransform), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Transfer-Encoding": "chunked" },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[Agent script_parse] Error:`, message);
      return NextResponse.json({ error: message }, { status: 422 });
    }
  }
  // === 智能体路由结束 ===

  if (!modelConfig?.text) {
    return NextResponse.json(
      { error: "No text model configured" },
      { status: 400 }
    );
  }

  const model = createLanguageModel(modelConfig.text);
  const scriptParseSystem = await resolvePrompt("script_parse", { userId, projectId });

  const result = streamText({
    model,
    system: scriptParseSystem,
    prompt: buildScriptParsePrompt(script),
    temperature: 0.7,
    onFinish: async ({ text }) => {
      try {
        const screenplay = extractJSON(text);
        JSON.parse(screenplay); // validate JSON
        if (episodeId) {
          await db.update(episodes).set({ updatedAt: new Date() }).where(eq(episodes.id, episodeId));
        } else {
          await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
        }
        console.log(`[ScriptParse] Parsed screenplay for ${episodeId || projectId}`);
      } catch (err) {
        console.error("[ScriptParse] onFinish error:", err);
      }
    },
  });

  return result.toTextStreamResponse();
}

// --- character_extract: stream character extraction from script ---

async function handleCharacterExtract(
  projectId: string,
  userId: string,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  let script: string | null = null;

  if (episodeId) {
    const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId));
    script = episode?.script ?? null;
  } else {
    const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
    script = project?.script ?? null;
  }

  if (!script) {
    return NextResponse.json(
      { error: "Project or script not found" },
      { status: 404 }
    );
  }

  // Fetch all existing project characters for dedup
  const existingChars = await db
    .select()
    .from(characters)
    .where(eq(characters.projectId, projectId));
  const existingByName = new Map(
    existingChars.map((c) => [c.name.toLowerCase().trim(), c])
  );

  // If extracting for an episode, capture the old episode-linked character ids
  // BEFORE deleting the links, so we can scope relation cleanup to this episode only.
  let oldEpisodeCharIds: string[] = [];
  if (episodeId) {
    const oldLinks = await db
      .select({ characterId: episodeCharacters.characterId })
      .from(episodeCharacters)
      .where(eq(episodeCharacters.episodeId, episodeId));
    oldEpisodeCharIds = oldLinks.map((l) => l.characterId);
    // The links are cleared just before the new ones are written (below),
    // not here: a failure during the model call must not leave the episode
    // without any characters.
  }

  let aiText: string;
  const boundAgent = await findBoundAgent(projectId, "character_extract");
  if (boundAgent) {
    const agentResult = await callAndValidateAgent(boundAgent, "character_extract", buildCharacterExtractPrompt(script));
    if (agentResult instanceof NextResponse) return agentResult;
    aiText = agentResult.text;
  } else {
    if (!modelConfig?.text) {
      return NextResponse.json({ error: "No text model configured" }, { status: 400 });
    }
    const model = createLanguageModel(modelConfig.text);
    const charExtractSystem = await resolvePrompt("character_extract", { userId, projectId });
    console.log("[CharacterExtract] resolved system prompt:\n", charExtractSystem);
    const { text } = await generateLongText({
      model,
      system: charExtractSystem,
      prompt: buildCharacterExtractPrompt(script),
    });
    aiText = text;
  }

  const parsed = JSON.parse(extractJSON(aiText));

  // Support both formats: new { characters, relationships } and legacy array
  const extracted: Array<{
    name: string;
    description: string;
    visualHint?: string;
    scope?: string;
    heightCm?: number;
    bodyType?: string;
    performanceStyle?: string;
    voice?: CharacterVoiceProfile;
  }> = Array.isArray(parsed) ? parsed : (parsed.characters || []);
  const extractedRelations: Array<{
    characterA: string;
    characterB: string;
    relationType: string;
    description?: string;
  }> = Array.isArray(parsed) ? [] : (parsed.relationships || []);

  let reusedCount = 0;
  let createdCount = 0;
  const linkedCharIds: string[] = [];

  for (const char of extracted) {
    // The model sometimes returns a partial entry (no name / no
    // description). Skip it instead of crashing the whole extraction.
    const rawName = typeof char.name === "string" ? char.name.trim() : "";
    if (!rawName) {
      console.warn("[CharacterExtract] skipped an entry without a name");
      continue;
    }
    const key = rawName.toLowerCase();
    const description = typeof char.description === "string" ? char.description : "";
    const existing = existingByName.get(key);

    if (existing) {
      // Reuse existing character — always update description from new extraction
      await db.update(characters)
        .set({
          description,
          visualHint: char.visualHint ?? existing.visualHint ?? "",
          scope: (char.scope === "guest" ? "guest" : "main") as "main" | "guest",
          performanceStyle: mergeVoiceIntoPerformanceStyle(
            existing.performanceStyle,
            char.voice,
          ),
        })
        .where(eq(characters.id, existing.id));
      console.log(`[CharacterExtract] Updated existing character "${rawName}" (${existing.id}), desc length: ${description.length}`);
      linkedCharIds.push(existing.id);
      reusedCount++;
    } else {
      // Create new character
      const charId = genId();
      const scope = char.scope === "guest" ? "guest" : "main";
      await db.insert(characters).values({
        id: charId,
        projectId,
        name: rawName,
        description,
        visualHint: char.visualHint ?? "",
        heightCm: char.heightCm || 0,
        bodyType: char.bodyType || "average",
        performanceStyle: mergeVoiceIntoPerformanceStyle(
          char.performanceStyle,
          char.voice,
        ),
        scope,
        episodeId: null,
      });
      existingByName.set(key, { id: charId, name: rawName } as typeof existingChars[0]);
      linkedCharIds.push(charId);
      createdCount++;
    }
  }

  // Create episode_characters links
  if (episodeId) {
    await db.delete(episodeCharacters).where(eq(episodeCharacters.episodeId, episodeId));
    for (const charId of linkedCharIds) {
      await db.insert(episodeCharacters).values({
        id: genId(),
        episodeId,
        characterId: charId,
      });
    }
  }

  // Auto-create character relationships from extraction — replace existing on re-run.
  // Scoping rule: a relation belongs to this episode iff BOTH endpoints are in the
  // episode's character list. Project-level extraction clears all project relations.
  if (extractedRelations.length > 0) {
    if (episodeId) {
      // Episode-scoped: only clear relations whose both endpoints were in this episode.
      if (oldEpisodeCharIds.length > 0) {
        await db
          .delete(characterRelations)
          .where(
            and(
              eq(characterRelations.projectId, projectId),
              inArray(characterRelations.characterAId, oldEpisodeCharIds),
              inArray(characterRelations.characterBId, oldEpisodeCharIds)
            )
          );
      }
    } else {
      // Project-level: clear everything for the project.
      await db.delete(characterRelations).where(eq(characterRelations.projectId, projectId));
    }

    const allChars = await db.select().from(characters).where(eq(characters.projectId, projectId));
    const nameToId = new Map(allChars.map((c) => [c.name, c.id]));

    for (const rel of extractedRelations) {
      const aId = nameToId.get(rel.characterA);
      const bId = nameToId.get(rel.characterB);
      if (aId && bId && aId !== bId) {
        try {
          await db.insert(characterRelations).values({
            id: genId(),
            projectId,
            characterAId: aId,
            characterBId: bId,
            relationType: rel.relationType || "neutral",
            description: rel.description || "",
          });
        } catch {
          // Skip duplicates
        }
      }
    }
  }

  console.log(
    `[CharacterExtract] ${extracted.length} characters: ${reusedCount} reused, ${createdCount} new, ${linkedCharIds.length} linked to episode, ${extractedRelations.length} relations`
  );

  return NextResponse.json({ characters: extracted });
}


// --- scenes (场景) ----------------------------------------------------------

/**
 * Extract the locations of an episode. Each scene becomes a master plate
 * that every shot in that location reuses.
 */
async function handleSceneExtract(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string,
) {
  const task = await enqueueTask({
    type: "scene_extract",
    projectId,
    priority: 6,
    dedupe: true,
    payload: { projectId, episodeId, userId },
  });
  console.log(`[SceneExtract] Queued scene_extract task ${task.id}`);
  return NextResponse.json({ mode: "async", taskId: task.id }, { status: 202 });
}

/** Render the master plate of one scene. */
async function handleSceneImage(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
) {
  const sceneId = payload?.sceneId as string;
  if (!sceneId) {
    return NextResponse.json({ error: "No sceneId provided" }, { status: 400 });
  }
  const task = await enqueueTask({
    type: "scene_image",
    projectId,
    priority: 5,
    dedupe: true,
    payload: { sceneId, projectId, userId },
  });
  console.log(`[SceneImage] Queued scene_image task ${task.id}`);
  return NextResponse.json({ mode: "async", taskId: task.id }, { status: 202 });
}

/** Render the master plates of every scene that still misses one. */
async function handleBatchSceneImage(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
) {
  const sceneRows = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, projectId));
  const missing = sceneRows.filter((s) => !s.referenceImage);
  if (!missing.length) {
    return NextResponse.json({ mode: "async", queued: 0, total: sceneRows.length });
  }
  const taskIds: string[] = [];
  for (const scene of missing) {
    const task = await enqueueTask({
      type: "scene_image",
      projectId,
      priority: 5,
      dedupe: true,
      payload: { sceneId: scene.id, projectId, userId },
    });
    taskIds.push(task.id);
  }
  console.log(`[SceneImage] Queued ${taskIds.length} scene_image tasks`);
  return NextResponse.json(
    { mode: "async", taskIds, queued: taskIds.length, total: sceneRows.length },
    { status: 202 },
  );
}

// --- props (道具) -----------------------------------------------------------

/**
 * Extract the tracked props of an episode and queue the reference-sheet
 * renders for the ones that do not have one yet.
 */
async function handlePropExtract(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string,
) {
  const task = await enqueueTask({
    type: "prop_extract",
    projectId,
    priority: 6,
    dedupe: true,
    payload: { projectId, episodeId, userId },
  });
  console.log(`[PropExtract] Queued prop_extract task ${task.id}`);
  return NextResponse.json({ mode: "async", taskId: task.id }, { status: 202 });
}

/** Render the three-view reference sheet for one prop. */
async function handlePropImage(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
) {
  const propId = payload?.propId as string;
  if (!propId) {
    return NextResponse.json({ error: "No propId provided" }, { status: 400 });
  }
  const task = await enqueueTask({
    type: "prop_image",
    projectId,
    priority: 5,
    dedupe: true,
    payload: { propId, projectId, userId },
  });
  console.log(`[PropImage] Queued prop_image task ${task.id}`);
  return NextResponse.json({ mode: "async", taskId: task.id }, { status: 202 });
}

/** Render the reference sheets of every prop that still misses one. */
async function handleBatchPropImage(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
) {
  const propRows = await db
    .select()
    .from(props)
    .where(eq(props.projectId, projectId));
  const missing = propRows.filter((p) => !p.referenceImage);
  if (!missing.length) {
    return NextResponse.json({ mode: "async", queued: 0, total: propRows.length });
  }
  const taskIds: string[] = [];
  for (const prop of missing) {
    const task = await enqueueTask({
      type: "prop_image",
      projectId,
      priority: 5,
      dedupe: true,
      payload: { propId: prop.id, projectId, userId },
    });
    taskIds.push(task.id);
  }
  console.log(`[PropImage] Queued ${taskIds.length} prop_image tasks`);
  return NextResponse.json(
    { mode: "async", taskIds, queued: taskIds.length, total: propRows.length },
    { status: 202 },
  );
}

// --- single_character_image: generate turnaround image for one character ---

async function handleSingleCharacterImage(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const characterId = payload?.characterId as string;
  if (!characterId) {
    return NextResponse.json({ error: "No characterId provided" }, { status: 400 });
  }

  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  // ── Async mode ──
  // A turnaround render takes minutes on a consumer GPU. Holding the HTTP
  // request open that long means any client-side timeout kills the render,
  // so the work is queued as a background task instead.
  if (payload?.async === true) {
    const task = await enqueueTask({
      type: "character_image",
      projectId,
      priority: 5,
      dedupe: true,
      payload: { characterId, projectId, userId },
    });
    console.log(`[SingleCharacterImage] Queued character_image task ${task.id}`);
    return NextResponse.json(
      { mode: "async", taskId: task.id, characterId },
      { status: 202 }
    );
  }

  try {
    const result = await generateCharacterTurnaround({
      characterId,
      modelConfig,
    });
    return NextResponse.json({
      characterId,
      imagePath: result.imagePath,
      status: "ok",
      staleShots: result.staleShots,
    });
  } catch (err) {
    console.error(`[SingleCharacterImage] Error for ${characterId}:`, err);
    return NextResponse.json({ characterId, status: "error", error: extractErrorMessage(err) }, { status: 500 });
  }
}

// --- batch_character_image: generate turnaround images for all characters ---

async function handleBatchCharacterImage(
  projectId: string,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  if (!modelConfig?.image) {
    return NextResponse.json(
      { error: "No image model configured" },
      { status: 400 }
    );
  }

  const allCharacters: typeof characters.$inferSelect[] =
    await getEpisodeCharacters(projectId, episodeId);

  const needImages = allCharacters.filter((c) => !c.referenceImage);
  if (needImages.length === 0) {
    return NextResponse.json({ results: [], message: "All characters already have images" });
  }

  const ai = resolveImageProvider(modelConfig);

  const results = await mapWithConcurrencyValues(
    needImages,
    getBatchConcurrencyLimit(),
    async (character) => {
      try {
        const prompt = buildCharacterTurnaroundPrompt(character.description || character.name, character.name);
        const imagePath = await ai.generateImage(prompt, {
          size: "2560x1440",
          aspectRatio: "16:9",
          quality: "hd",
        });

        // Append to history
        let history: string[] = [];
        try { history = JSON.parse(character.referenceImageHistory || "[]"); } catch {}
        if (character.referenceImage && !history.includes(character.referenceImage)) history.push(character.referenceImage);
        if (!history.includes(imagePath)) history.push(imagePath);

        await db
          .update(characters)
          .set({ referenceImage: imagePath, referenceImageHistory: JSON.stringify(history) })
          .where(eq(characters.id, character.id));
        return { characterId: character.id, name: character.name, imagePath, status: "ok" };
      } catch (err) {
        console.error(`[BatchCharacterImage] Error for ${character.name}:`, err);
        return { characterId: character.id, name: character.name, status: "error", error: extractErrorMessage(err) };
      }
    }
  );

  return NextResponse.json({ results });
}

// --- attach_shot_assets: (re)bind the shots of an episode to the tracked
// scenes and props. The split writes the shot text; this writes the links
// that make the reference sheets reach the renderer. Running it again after
// a re-extraction of the prop/scene lists repairs the old shots.

async function handleAttachShotAssets(
  projectId: string,
  userId: string,
  episodeId?: string,
) {
  const targetEpisode = episodeId
    ? episodeId
    : (
        await db
          .select({ id: episodes.id })
          .from(episodes)
          .where(eq(episodes.projectId, projectId))
          .orderBy(desc(episodes.createdAt))
          .limit(1)
      )[0]?.id;
  if (!targetEpisode) {
    return NextResponse.json({ error: "No episode" }, { status: 400 });
  }

  const { propRows, sceneRows } = await loadTrackedAssets(projectId);
  const shotRows = await db
    .select()
    .from(shots)
    .where(eq(shots.episodeId, targetEpisode));

  // Re-binding means replacing: clear the old links first, otherwise every
  // re-run would add a second row per prop.
  if (shotRows.length > 0) {
    await db
      .delete(shotProps)
      .where(inArray(shotProps.shotId, shotRows.map((s) => s.id)));
  }

  let sceneLinks = 0;
  let propLinks = 0;
  for (const shot of shotRows) {
    const text = [
      shot.prompt,
      shot.motionScript,
      shot.videoScript,
      shot.focalPoint,
      shot.compositionGuide,
    ]
      .map((v) => (typeof v === "string" ? v : ""))
      .join("\n");
    const result = await attachSceneAndProps({
      shotId: shot.id,
      projectId,
      episodeId: targetEpisode,
      shot: { ...shot, startFrame: shot.prompt, endFrame: "", prompt: shot.prompt, text },
      propRows,
      sceneRows,
    });
    if (result.sceneId) sceneLinks++;
    propLinks += result.propCount;
  }

  console.log(
    `[AttachAssets] episode ${targetEpisode}: ${shotRows.length} shots, ${sceneLinks} scene links, ${propLinks} prop links`,
  );
  return NextResponse.json({
    status: "ok",
    episodeId: targetEpisode,
    shots: shotRows.length,
    sceneLinks,
    propLinks,
  });
}

// --- shot_split: stream shot splitting ---

/**
 * Find or create the project's narrator character.
 *
 * A narration line has no visible speaker, but the dialogue row needs a real
 * character to point at. The subtitle shows the line without a name.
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

async function handleShotSplitStream(
  projectId: string,
  userId: string,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  // Speakers that matched no character in the cast. Surfaced in the result
  // so a lost line is visible instead of silently disappearing.
  const unmatchedDialogueSpeakers = new Set<string>();
  let script: string | null = null;
  let generationMode: string = "keyframe";
  if (episodeId) {
    const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId));
    if (!episode) {
      return NextResponse.json({ error: "Episode not found" }, { status: 404 });
    }
    script = episode.script ?? null;
    generationMode = episode.generationMode ?? "keyframe";
  } else {
    const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }
    script = project.script ?? null;
    generationMode = project.generationMode ?? "keyframe";
  }

  // === 智能体路由 ===
  console.log(`[ShotSplit] projectId=${projectId}, episodeId=${episodeId}, script length=${script?.length ?? 0}`);
  {
    const boundAgent = await findBoundAgent(projectId, "shot_split");
    if (boundAgent) {
      if (!script) {
        // Agent 模式下也需要剧本 — 尝试从 episode 或 project 重新获取
        if (episodeId) {
          const [ep] = await db.select().from(episodes).where(eq(episodes.id, episodeId));
          script = ep?.script ?? null;
        }
        if (!script) {
          const [proj] = await db.select().from(projects).where(eq(projects.id, projectId));
          script = proj?.script ?? null;
        }
        if (!script) {
          return NextResponse.json({ error: "没有剧本内容，请先编写或生成剧本" }, { status: 400 });
        }
      }
      const agentResult = await callAndValidateAgent(boundAgent, "shot_split", script);
      if (agentResult instanceof NextResponse) return agentResult;

      // Parse agent output and save to DB (same logic as built-in pipeline)
      const agentParsed = JSON.parse(extractJSON(agentResult.text));
      let agentShots: ParsedShot[];
      if (Array.isArray(agentParsed) && agentParsed.length > 0 && agentParsed[0].shots) {
        agentShots = agentParsed.flatMap((scene: { sceneDescription?: string; shots?: ParsedShot[] }) =>
          (scene.shots || []).map((s) => ({ ...s, sceneDescription: s.sceneDescription || scene.sceneDescription || "" }))
        );
      } else if (Array.isArray(agentParsed)) {
        agentShots = agentParsed;
      } else {
        agentShots = agentParsed.shots || [];
      }
      agentShots.forEach((s, i) => { s.sequence = i + 1; });

      if (agentShots.length === 0) {
        return NextResponse.json({ error: "智能体未返回有效分镜数据" }, { status: 422 });
      }

      // Fetch characters for dialogue matching
      const agentCharacters = await getEpisodeCharacters(projectId, episodeId);

      // Create version
      const agentVerWhere = episodeId
        ? and(eq(storyboardVersions.projectId, projectId), eq(storyboardVersions.episodeId, episodeId))
        : eq(storyboardVersions.projectId, projectId);
      const [agentMaxVer] = await db.select({ maxNum: storyboardVersions.versionNum })
        .from(storyboardVersions).where(agentVerWhere).orderBy(desc(storyboardVersions.versionNum)).limit(1);
      const agentNextVer = (agentMaxVer?.maxNum ?? 0) + 1;
      const agentDate = new Date();
      const agentDateStr = agentDate.getUTCFullYear().toString() +
        String(agentDate.getUTCMonth() + 1).padStart(2, "0") +
        String(agentDate.getUTCDate()).padStart(2, "0");
      const agentVersionId = genId();
      await db.insert(storyboardVersions).values({
        id: agentVersionId, projectId, label: `${agentDateStr}-V${agentNextVer}`,
        versionNum: agentNextVer, createdAt: agentDate, episodeId: episodeId ?? null,
      });

      for (const shot of agentShots) {
        const shotId = genId();
        await db.insert(shots).values({
          id: shotId, projectId, versionId: agentVersionId,
          sequence: shot.sequence,
          prompt: shot.startFrame || shot.sceneDescription || "",
          motionScript: shot.motionScript || "",
          videoScript: shot.videoScript ?? null,
          cameraDirection: shot.cameraDirection || "static",
          duration: shot.duration || 8,
          transitionIn: shot.transitionIn || "cut",
          transitionOut: shot.transitionOut || "cut",
          compositionGuide: shot.compositionGuide || "",
          focalPoint: shot.focalPoint || "",
          depthOfField: shot.depthOfField || "medium",
          soundDesign: shot.soundDesign || "",
          musicCue: shot.musicCue || "",
          episodeId: episodeId ?? null,
        });
        for (let i = 0; i < (shot.dialogues ?? []).length; i++) {
          const d = shot.dialogues![i];
          const agentRatios = layoutDialogueRatios((shot.dialogues || []).map((x) => x.text ?? ""));
          let mc = matchDialogueCharacter(d.character, agentCharacters);
          if (!mc && isNarratorSpeaker(d.character)) {
            mc = await ensureNarratorCharacter(projectId, agentCharacters);
          }
          if (mc) {
            await db.insert(dialogues).values({
              id: genId(),
              shotId,
              characterId: mc.id,
              text: d.text,
              emotion: typeof d.emotion === "string" ? d.emotion : "",
              delivery: typeof d.delivery === "string" ? d.delivery : "",
              sequence: i,
              startRatio: agentRatios[i]?.startRatio ?? "0",
              endRatio: agentRatios[i]?.endRatio ?? "1",
            });
          } else {
            unmatchedDialogueSpeakers.add(d.character);
          }
        }
      }
      console.log(`[ShotSplit Agent] Created ${agentShots.length} shots`);
      return NextResponse.json({ shots: agentShots.length });
    }
  }
  // === 智能体路由结束 ===

  if (!modelConfig?.text) {
    return NextResponse.json(
      { error: "No text model configured" },
      { status: 400 }
    );
  }

  // Fetch only characters linked to this episode
  let shotCharacters: typeof characters.$inferSelect[];
  if (episodeId) {
    const linkedIds = await db
      .select({ characterId: episodeCharacters.characterId })
      .from(episodeCharacters)
      .where(eq(episodeCharacters.episodeId, episodeId));
    shotCharacters = linkedIds.length > 0
      ? await db.select().from(characters).where(inArray(characters.id, linkedIds.map((r) => r.characterId)))
      : // No episode links yet: fall back to the project's main cast so a
        // fresh episode still knows its characters (and their dialogue can
        // be matched instead of being dropped).
        await db
          .select()
          .from(characters)
          .where(and(eq(characters.projectId, projectId), isNull(characters.episodeId)));
  } else {
    shotCharacters = await db.select().from(characters).where(eq(characters.projectId, projectId));
  }

  const characterDescriptions = shotCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  const characterVisualHints = shotCharacters
    .filter((c) => c.visualHint)
    .map((c) => ({ name: c.name, visualHint: c.visualHint! }));

  const characterPerformanceStyles = shotCharacters
    .filter((c) => c.performanceStyle)
    .map((c) => ({ name: c.name, performanceStyle: c.performanceStyle! }));

  // Load character relationships — CRITICAL for shot planning. Without
  // this block the LLM treats enemies as bystanders (e.g. "如来佛祖" gets
  // rendered as a Buddha statue in the background instead of an active
  // combatant against 孙悟空).
  // The tracked props (道具) and scenes (场景) of this project.
  //
  // The split prompt can only reference names it was given. Without these
  // lists the model had nothing to pick from, so every shot came back with
  // an empty "props" array and no scene — the reference sheets were built
  // but never reached the renderer.
  const [trackedPropRows, trackedSceneRows] = await Promise.all([
    db
      .select({ id: props.id, name: props.name, aliases: props.aliases })
      .from(props)
      .where(eq(props.projectId, projectId)),
    db
      .select({ id: scenes.id, title: scenes.title, aliases: scenes.aliases })
      .from(scenes)
      .where(eq(scenes.projectId, projectId)),
  ]);
  const trackedPropNames = trackedPropRows.map((p) => p.name);
  const trackedSceneNames = trackedSceneRows.map((s) => s.title);

  const shotRelations = await db
    .select()
    .from(characterRelations)
    .where(eq(characterRelations.projectId, projectId));
  let relationsText = "";
  if (shotRelations.length > 0) {
    relationsText = "\n\n## 角色关系（必须用于决定站位、眼神、肢体对抗、画面张力）\n";
    for (const rel of shotRelations) {
      const charA = shotCharacters.find((c) => c.id === rel.characterAId);
      const charB = shotCharacters.find((c) => c.id === rel.characterBId);
      if (charA && charB) {
        relationsText += `- ${charA.name} ↔ ${charB.name}：${rel.relationType}${rel.description ? `（${rel.description}）` : ""}\n`;
      }
    }
    relationsText += `
**关系驱动构图规则（最高优先级）**：
- **敌对 / 对立 / 仇人**：两人必须都是**活人角色同屏对峙**——直接对视、肢体对抗、武器对准彼此。禁止把任一方画成背景的雕像/神像/虚影/浮雕。
- **友好 / 盟友**：并肩、相互掩护、眼神交流。
- **爱慕 / 亲密**：靠近、牵手、拥抱、温柔对视。
- **父女 / 师徒**：长辈在前/侧，晚辈在后/侧随从。
- 任何被标记为角色关系的双方，在包含他们的镜头中都必须作为**真实的活人**出现，而不是背景装饰。
`;
  }

  // Fetch world setting and target duration from project
  const [projData] = await db.select({ worldSetting: projects.worldSetting, targetDuration: projects.targetDuration }).from(projects).where(eq(projects.id, projectId));
  let targetDuration = projData?.targetDuration || 0;
  if (episodeId) {
    const [epDur] = await db.select({ targetDuration: episodes.targetDuration }).from(episodes).where(eq(episodes.id, episodeId));
    if (epDur?.targetDuration && epDur.targetDuration > 0) targetDuration = epDur.targetDuration;
  }

  const model = createLanguageModel(modelConfig.text);
  const videoMaxDuration = getModelMaxDuration(modelConfig?.video?.modelId);
  const shotSplitSlots = await resolveSlotContents("shot_split", { userId, projectId });
  const shotSplitDef = getPromptDefinition("shot_split")!;
  const systemPrompt = shotSplitDef.buildFullPrompt(shotSplitSlots, { maxDuration: videoMaxDuration });
  const jsonMode = { openai: { response_format: { type: "json_object" } } };

  // Split screenplay into chunks by SCENE markers (~8 scenes per chunk)
  const fullScript = script || "";
  const sceneChunks = splitScriptByScenes(fullScript, 8);
  // Log scene detection details
  const sceneRe = /^[\s*#]*(?:SCENE|场景)\s*\d+/i;
  const sceneMatches = fullScript.split("\n").filter((l) => sceneRe.test(l.trim()));
  console.log(`[ShotSplit] Detected ${sceneMatches.length} scenes, split into ${sceneChunks.length} chunk(s) of ~8 scenes each`);
  sceneChunks.forEach((c, i) => {
    const sceneCount = c.split("\n").filter((l) => sceneRe.test(l.trim())).length;
    console.log(`[ShotSplit] Chunk ${i + 1}: ${sceneCount} scenes, ${c.length} chars`);
  });

  type ParsedShot = {
    sequence: number;
    sceneDescription: string;
    startFrame: string;
    endFrame: string;
    motionScript: string;
    videoScript?: string;
    duration: number;
    dialogues?: Array<{ character: string; text: string; emotion?: string; delivery?: string }>;
    cameraDirection?: string;
    transitionIn?: string;
    transitionOut?: string;
    compositionGuide?: string;
    focalPoint?: string;
    depthOfField?: string;
    soundDesign?: string;
    musicCue?: string;
    characters?: string[];
    referenceImagePrompts?: string[];
    /** Names of the tracked props (道具) in this shot. */
    props?: string[];
    /** The tracked scene (场景) this shot happens in. */
    scene?: string;
    /** Per-prop state (condition / what changed). */
    propStates?: Array<{ prop?: string; state?: string; stateDescription?: string }>;
  };

  // Process chunks concurrently
  const chunkResults = await mapWithConcurrencyValues(
    sceneChunks,
    getBatchConcurrencyLimit(),
    async (chunk, idx) => {
      let prompt = buildShotSplitPrompt(
        chunk,
        characterDescriptions,
        characterVisualHints,
        undefined,
        characterPerformanceStyles.length > 0 ? characterPerformanceStyles : undefined,
        trackedPropNames.length > 0 ? trackedPropNames : undefined,
        trackedSceneNames.length > 0 ? trackedSceneNames : undefined,
      );

      // Inject character relations (drives on-screen interaction framing)
      if (relationsText) prompt += relationsText;

      // Inject world setting
      if (projData?.worldSetting) {
        prompt = `【世界观设定】\n${projData.worldSetting}\n\n所有镜头必须与此世界观设定保持一致。\n\n` + prompt;
      }

      // Inject target duration
      if (targetDuration && targetDuration > 0) {
        prompt += `\n\n目标总时长：${targetDuration}秒（${Math.floor(targetDuration / 60)}分${targetDuration % 60}秒）。请确保所有镜头的时长之和接近此目标。\n`;
      }
      try {
        const result = await generateLongText({
          model,
          system: systemPrompt,
          prompt,
          providerOptions: jsonMode,
        });
        const parsed = JSON.parse(extractJSON(result.text));
        // Handle multiple formats:
        // 1. Scene-grouped: [{ sceneTitle, shots: [...] }]
        // 2. Flat with wrapper: { shots: [...] }
        // 3. Flat array: [{ sequence, ... }]
        let shotList: ParsedShot[];
        if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].shots) {
          // Scene-grouped format — flatten shots and inherit scene description
          shotList = parsed.flatMap((scene: { sceneDescription?: string; shots?: ParsedShot[] }) =>
            (scene.shots || []).map((s) => ({
              ...s,
              sceneDescription: s.sceneDescription || scene.sceneDescription || "",
            }))
          );
        } else if (Array.isArray(parsed)) {
          shotList = parsed;
        } else {
          shotList = parsed.shots || [];
        }
        console.log(`[ShotSplit] Chunk ${idx + 1}/${sceneChunks.length}: ${shotList.length} shots, keys: ${shotList[0] ? Object.keys(shotList[0]).join(",") : "empty"}`);
        return shotList as ParsedShot[];
      } catch (err) {
        console.error(`[ShotSplit] Chunk ${idx + 1} failed:`, err);
        return [] as ParsedShot[];
      }
    }
  );

  // Merge and re-sequence
  const allShots = chunkResults.flat();
  allShots.forEach((s, i) => { s.sequence = i + 1; });

  if (allShots.length === 0) {
    return NextResponse.json({ error: "Failed to generate shots" }, { status: 500 });
  }

  // Create version record
  const versionWhereClause = episodeId
    ? and(eq(storyboardVersions.projectId, projectId), eq(storyboardVersions.episodeId, episodeId))
    : eq(storyboardVersions.projectId, projectId);
  const [maxVersionRow] = await db
    .select({ maxNum: storyboardVersions.versionNum })
    .from(storyboardVersions)
    .where(versionWhereClause)
    .orderBy(desc(storyboardVersions.versionNum))
    .limit(1);
  const nextVersionNum = (maxVersionRow?.maxNum ?? 0) + 1;
  const today = new Date();
  const dateStr = today.getUTCFullYear().toString() +
    String(today.getUTCMonth() + 1).padStart(2, "0") +
    String(today.getUTCDate()).padStart(2, "0");
  const versionLabel = `${dateStr}-V${nextVersionNum}`;
  const versionId = genId();
  await db.insert(storyboardVersions).values({
    id: versionId,
    projectId,
    label: versionLabel,
    versionNum: nextVersionNum,
    createdAt: new Date(),
    episodeId: episodeId ?? null,
  });

  const splitCharacters = await getEpisodeCharacters(projectId, episodeId);

  for (const shot of allShots) {
    const shotId = genId();
    await db.insert(shots).values({
      id: shotId,
      projectId,
      versionId,
      sequence: shot.sequence,
      prompt: shot.sceneDescription,
      motionScript: shot.motionScript,
      videoScript: shot.videoScript ?? null,
      cameraDirection: shot.cameraDirection || "static",
      duration: shot.duration,
      transitionIn: shot.transitionIn || "cut",
      transitionOut: shot.transitionOut || "cut",
      compositionGuide: shot.compositionGuide || "",
      focalPoint: shot.focalPoint || "",
      depthOfField: shot.depthOfField || "medium",
      soundDesign: shot.soundDesign || "",
      musicCue: shot.musicCue || "",
      episodeId: episodeId ?? null,
    });
    // The split wrote a start/end frame description for this shot. Keep
    // them as the frame prompts — without these rows the frame generator
    // falls back to the scene description for BOTH frames, the two frames
    // come out identical and the video model has nothing to animate.
    const castIn = (text: string) =>
      splitCharacters
        .filter((c) => c.name && text.includes(c.name))
        .map((c) => c.name);
    if (shot.startFrame) {
      await insertAssetVersion({
        shotId,
        type: "first_frame",
        sequenceInType: 0,
        prompt: shot.startFrame,
        fileUrl: null,
        status: "pending",
        characters: castIn(shot.startFrame),
      });
    }
    if (shot.endFrame) {
      await insertAssetVersion({
        shotId,
        type: "last_frame",
        sequenceInType: 0,
        prompt: shot.endFrame,
        fileUrl: null,
        status: "pending",
        characters: castIn(shot.endFrame),
      });
    }
    // No automatic asset seeding — shot_assets rows are only created when
    // the user explicitly clicks "生成首尾帧提示词" or "生成参考图提示词".
    // Each generation button writes only its own asset type.

    // Bind the shot to its scene and props. This used to live only in the
    // background-task path, so the streaming split (the one the platform
    // button uses) threw the model's scene/props away and the three-layer
    // reference images never reached the renderer.
    await attachSceneAndProps({
      shotId,
      projectId,
      episodeId: episodeId ?? null,
      shot: shot as unknown as Record<string, unknown>,
      propRows: trackedPropRows,
      sceneRows: trackedSceneRows,
    });

    const shotDialogues = shot.dialogues || [];
    const dialogueRatios = layoutDialogueRatios(shotDialogues.map((d) => d.text ?? ""));
    for (let i = 0; i < shotDialogues.length; i++) {
      const dialogue = shot.dialogues![i];
      // Exact-name matching dropped most lines on the floor (the model
      // writes "沈砚（束发旧纸）", "卖粟汉子", ...), which left the
      // subtitles empty and the video prompts without any speech.
      let matchedChar = matchDialogueCharacter(dialogue.character, shotCharacters);
      if (!matchedChar && isNarratorSpeaker(dialogue.character)) {
        matchedChar = await ensureNarratorCharacter(projectId, shotCharacters);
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
  }

  console.log(`[ShotSplit] Created ${allShots.length} shots from ${sceneChunks.length} chunks`);
  if (unmatchedDialogueSpeakers.size > 0) {
    console.warn(
      `[ShotSplit] ${unmatchedDialogueSpeakers.size} dialogue speaker(s) matched no character and were dropped: ${[...unmatchedDialogueSpeakers].join(", ")}`,
    );
  }
  return NextResponse.json({ shots: allShots.length });
}

/** Split screenplay text into chunks by SCENE markers, ~maxScenes per chunk.
 *  Preserves the header (VISUAL STYLE + CHARACTERS) and prepends it to every chunk. */
function splitScriptByScenes(script: string, maxScenes: number): string[] {
  // Match SCENE markers with optional markdown bold (**), whitespace, or other decorators
  const scenePattern = /^[\s*#]*(?:SCENE|场景)\s*\d+/i;
  const lines = script.split("\n");

  // Find scene boundary line indices
  const boundaries: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (scenePattern.test(lines[i].trim())) {
      boundaries.push(i);
    }
  }

  // If no scene markers found or few scenes, return as single chunk
  if (boundaries.length <= maxScenes) {
    return [script];
  }

  // Everything before the first SCENE marker is the header (VISUAL STYLE + CHARACTERS)
  const header = lines.slice(0, boundaries[0]).join("\n").trim();

  // Group scenes into chunks, prepend header to each
  const chunks: string[] = [];
  for (let i = 0; i < boundaries.length; i += maxScenes) {
    const start = boundaries[i];
    const end = i + maxScenes < boundaries.length
      ? boundaries[i + maxScenes]
      : lines.length;
    const scenesText = lines.slice(start, end).join("\n");
    chunks.push(header ? `${header}\n\n${scenesText}` : scenesText);
  }

  return chunks;
}

// --- single_shot_rewrite: regenerate text fields for one shot ---

async function handleSingleShotRewrite(
  projectId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  const shotId = payload?.shotId as string;
  if (!shotId) {
    return NextResponse.json({ error: "No shotId provided" }, { status: 400 });
  }
  if (!modelConfig?.text) {
    return NextResponse.json({ error: "No text model configured" }, { status: 400 });
  }

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId));
  if (!shot) {
    return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  }
  const shotView = await loadShotLegacyView(shot.id);

  const shotEpisodeId = episodeId || shot.episodeId;
  const projectCharacters = await getEpisodeCharacters(projectId, shotEpisodeId);
  const characterDescriptions = projectCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");
  const characterVisualHints = projectCharacters
    .filter((c) => c.visualHint)
    .map((c) => `${c.name}：${c.visualHint}`)
    .join("\n");

  const model = createLanguageModel(modelConfig.text);

  const prompt = `You are a storyboard director. Rewrite the text fields for a single shot so the descriptions are vivid, safe for AI image generation, and free of any potentially sensitive content.

Current shot (sequence ${shot.sequence}):
- Scene description: ${shot.prompt || ""}
- Start frame: ${shotView.startFrameDesc || ""}
- End frame: ${shotView.endFrameDesc || ""}
- Motion script: ${shot.motionScript || ""}
- Video script: ${shot.videoScript || ""}
- Camera direction: ${shot.cameraDirection || "static"}
- Duration: ${shot.duration}s

Character references:
${characterDescriptions || "none"}
${characterVisualHints ? `\nCHARACTER VISUAL IDs (MANDATORY — whenever a character appears in any field, write their name followed by exactly this identifier in parentheses, e.g. 天枢真君（银发金瞳）. Never invent alternatives):\n${characterVisualHints}` : ""}

Return ONLY a JSON object (no markdown fences) with these fields:
{
  "prompt": "rewritten scene description",
  "startFrameDesc": "rewritten start frame description",
  "endFrameDesc": "rewritten end frame description",
  "motionScript": "rewritten motion script in time-segmented format (0-Xs: ... Xs-Ys: ...)",
  "videoScript": "rewritten concise video model prompt: 1-2 sentences, no timestamps, just core motion and camera arc",
  "cameraDirection": "camera direction (keep original or adjust)"
}

IMPORTANT: Keep the same scene, characters, and narrative intent. Only rephrase to avoid safety filter triggers. Match the language of the original text.`;

  console.log(`[SingleShotRewrite] Shot ${shot.sequence} prompt:\n${prompt}`);

  try {
    const { text } = await generateLongText({ model, prompt, temperature: 0.7 });

    const parsed = JSON.parse(extractJSON(text)) as {
      prompt: string;
      startFrameDesc: string;
      endFrameDesc: string;
      motionScript: string;
      videoScript?: string;
      cameraDirection: string;
    };

    await db
      .update(shots)
      .set({
        prompt: parsed.prompt,
        motionScript: parsed.motionScript,
        videoScript: parsed.videoScript ?? null,
        cameraDirection: parsed.cameraDirection,
      })
      .where(eq(shots.id, shotId));
    // Update first/last frame prompts in shot_assets
    {
      const ff = await getActiveAsset(shotId, "first_frame", 0);
      if (ff) {
        await patchAsset(ff.id, { prompt: parsed.startFrameDesc });
      } else {
        await insertAssetVersion({
          shotId, type: "first_frame", sequenceInType: 0,
          prompt: parsed.startFrameDesc, status: "pending",
        });
      }
      const lf = await getActiveAsset(shotId, "last_frame", 0);
      if (lf) {
        await patchAsset(lf.id, { prompt: parsed.endFrameDesc });
      } else {
        await insertAssetVersion({
          shotId, type: "last_frame", sequenceInType: 0,
          prompt: parsed.endFrameDesc, status: "pending",
        });
      }
    }

    return NextResponse.json({ shotId, status: "ok", ...parsed });
  } catch (err) {
    console.error(`[SingleShotRewrite] Error for shot ${shotId}:`, err);
    return NextResponse.json({ shotId, status: "error", error: extractErrorMessage(err) }, { status: 500 });
  }
}

// --- batch_frame_generate: sequential frame generation with continuity chain ---

async function handleBatchFrameGenerate(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  if (!modelConfig?.image) {
    return NextResponse.json(
      { error: "No image model configured" },
      { status: 400 }
    );
  }

  const batchVersionId = payload?.versionId as string | undefined;
  const imageOpts = ratioToImageOpts(payload?.ratio as string | undefined);
  const shotWhereConditions = [eq(shots.projectId, projectId)];
  if (batchVersionId) shotWhereConditions.push(eq(shots.versionId, batchVersionId));
  if (episodeId) shotWhereConditions.push(eq(shots.episodeId, episodeId));
  // Optional: restrict the run to specific shots (sample / spot re-render).
  const shotIdsFilter = Array.isArray(payload?.shotIds)
    ? (payload?.shotIds as string[]).filter(Boolean)
    : [];
  if (shotIdsFilter.length > 0) shotWhereConditions.push(inArray(shots.id, shotIdsFilter));
  const allShots = await db
    .select()
    .from(shots)
    .where(and(...shotWhereConditions))
    .orderBy(asc(shots.sequence));

  if (allShots.length === 0) {
    return NextResponse.json({ results: [], message: "No shots found" });
  }
  const allShotsLegacy = await loadShotLegacyViewsBatch(allShots.map((s) => s.id));

  const versionedUploadDir = batchVersionId
    ? await getVersionedUploadDir(batchVersionId)
    : process.env.UPLOAD_DIR || "./uploads";

  // Characters linked to this episode (falls back to the project cast when
  // the episode has no links yet).
  const frameCharacters: typeof characters.$inferSelect[] =
    await getEpisodeCharacters(projectId, episodeId);

  const characterDescriptions = frameCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  const charsWithImages = frameCharacters.filter((c) => c.referenceImage);

  const ai = resolveImageProvider(modelConfig, versionedUploadDir);
  const results: Array<{ shotId: string; sequence: number; status: string; firstFrame?: string; lastFrame?: string; error?: string }> = [];

  const overwrite = payload?.overwrite === true;
  const needProcess = allShots.filter((s) => {
    const v = allShotsLegacy.get(s.id);
    return overwrite || !v?.firstFrame || !v?.lastFrame;
  });
  const skipCount = allShots.length - needProcess.length;

  console.log(`[BatchFrameGenerate] Total: ${allShots.length} shots, need: ${needProcess.length}, skip: ${skipCount}, characters: ${frameCharacters.length}`);

  // ── Async mode ──
  // Rendering a frame takes minutes on a consumer GPU, so a synchronous
  // request either exceeds every proxy/browser timeout or gets cancelled
  // half-way through. In async mode the per-shot work is queued as
  // background tasks and the client follows the progress by polling
  // GET /api/projects/:id/tasks.
  if (payload?.async === true) {
    // Do not queue the same render twice: clicking the button again while a
    // batch is still queued would render every shot a second time (hours of
    // wasted GPU time).
    const queuedRows = await db
      .select({ payload: tasks.payload })
      .from(tasks)
      .where(
        and(
          eq(tasks.type, "frame_generate"),
          inArray(tasks.status, ["pending", "running"]),
        ),
      );
    const queuedShots = new Set<string>();
    for (const row of queuedRows) {
      const shotId = (row.payload as { shotId?: string } | null)?.shotId;
      if (shotId) queuedShots.add(shotId);
    }

    const taskIds: string[] = [];
    let alreadyQueued = 0;
    for (const shot of needProcess) {
      if (queuedShots.has(shot.id)) {
        alreadyQueued++;
        continue;
      }
      const task = await enqueueTask({
        type: "frame_generate",
        projectId,
        episodeId: episodeId ?? shot.episodeId ?? undefined,
        // Rendering needs a live ComfyUI box. A long outage must not burn the
        // task: retry with backoff for a long time instead.
        maxRetries: 50,
        // Clicking "批量生成首尾帧" twice must not render every shot twice.
        dedupe: true,
        payload: {
          shotId: shot.id,
          projectId,
          userId,
          ratio: (payload?.ratio as string) || undefined,
        },
      });
      taskIds.push(task.id);
    }
    console.log(
      `[BatchFrameGenerate] Queued ${taskIds.length} frame_generate tasks (async)` +
        (alreadyQueued > 0 ? `, skipped ${alreadyQueued} already queued` : ""),
    );
    return NextResponse.json(
      { mode: "async", taskIds, total: taskIds.length, skipped: skipCount },
      { status: 202 }
    );
  }

  const frameFirstSlots = await resolveSlotContents("frame_generate_first", { userId, projectId });
  const frameLastSlots = await resolveSlotContents("frame_generate_last", { userId, projectId });

  // ── Concurrent per-shot generation ──
  // Each shot is fully independent under the new shot_assets architecture:
  // first/last frame prompts are pre-generated and stored, no continuity
  // chain needed. Run all shots in parallel via Promise.allSettled.
  const total = allShots.length;
  let doneCount = 0;
  console.log(`[BatchFrameGenerate] Starting concurrent generation: 0/${total}`);

  const settled = await mapWithConcurrency(
    allShots,
    getBatchConcurrencyLimit(),
    async (shot) => {
      const shotLegacy = allShotsLegacy.get(shot.id);

      if (!overwrite && shotLegacy?.firstFrame && shotLegacy?.lastFrame) {
        doneCount++;
        console.log(`[BatchFrameGenerate] ⊙ shot ${shot.sequence} skipped (${doneCount}/${total})`);
        return {
          shotId: shot.id,
          sequence: shot.sequence,
          status: "skipped" as const,
        };
      }

      const startTime = Date.now();
      try {
        await db.update(shots).set({ status: "generating" }).where(eq(shots.id, shot.id));

        // Per-shot character filter: read the first_frame / last_frame asset
        // characters metadata (set by handleGenerateKeyframePrompts). Only
        // inject those characters' ref images into the image model, so shots
        // only see their relevant characters.
        const ffAssetExisting = await getActiveAsset(shot.id, "first_frame", 0);
        const lfAssetExisting = await getActiveAsset(shot.id, "last_frame", 0);
        const shotCharNameSet = new Set<string>([
          ...(ffAssetExisting?.characters ?? []),
          ...(lfAssetExisting?.characters ?? []),
        ]);
        const filteredChars = shotCharNameSet.size > 0
          ? charsWithImages.filter((c) => shotCharNameSet.has(c.name))
          : charsWithImages;
        // A four-view sheet reads as "four people" to the image model, so
        // feed the front view of each character instead of the whole sheet.
        const shotCharRefImages = await Promise.all(
          filteredChars.map((c) => prepareCharacterReference(c.referenceImage!)),
        );
        const shotCharRefLabels = filteredChars.map((c) => c.name);
        const shotCharsForPersist = filteredChars.length > 0 ? filteredChars.map((c) => c.name) : undefined;

        // Each shot is independent — generate its own first frame from prompt.
        const firstPrompt = buildFirstFramePrompt({
          sceneDescription: shot.prompt || "",
          startFrameDesc: shotLegacy?.startFrameDesc || shot.prompt || "",
          characterDescriptions,
          slotContents: frameFirstSlots,
        });
        const frameSeed = stableSeed(`${shot.id}:${filteredChars.map((c) => c.id).join(",")}`);
        const firstFramePath = await ai.generateImage(firstPrompt, {
          ...imageOpts,
          quality: "hd",
          referenceImages: shotCharRefImages,
          referenceLabels: shotCharRefLabels,
          seed: frameSeed,
        });

        const lastPrompt = buildLastFramePrompt({
          sceneDescription: shot.prompt || "",
          endFrameDesc: shotLegacy?.endFrameDesc || shot.prompt || "",
          characterDescriptions,
          firstFramePath,
          slotContents: frameLastSlots,
        });
        const lastFramePath = await ai.generateImage(lastPrompt, {
          ...imageOpts,
          quality: "hd",
          referenceImages: [firstFramePath, ...shotCharRefImages],
          referenceLabels: ["首帧/First Frame", ...shotCharRefLabels],
        });

        await db.update(shots).set({ status: "completed" }).where(eq(shots.id, shot.id));

        if (ffAssetExisting) await patchAsset(ffAssetExisting.id, { fileUrl: firstFramePath, status: "completed" });
        else
          await insertAssetVersion({
            shotId: shot.id,
            type: "first_frame",
            sequenceInType: 0,
            prompt: shotLegacy?.startFrameDesc ?? "",
            fileUrl: firstFramePath,
            status: "completed",
            characters: shotCharsForPersist,
          });
        if (lfAssetExisting) await patchAsset(lfAssetExisting.id, { fileUrl: lastFramePath, status: "completed" });
        else
          await insertAssetVersion({
            shotId: shot.id,
            type: "last_frame",
            sequenceInType: 0,
            prompt: shotLegacy?.endFrameDesc ?? "",
            fileUrl: lastFramePath,
            status: "completed",
            characters: shotCharsForPersist,
          });

        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        doneCount++;
        console.log(`[BatchFrameGenerate] ✓ shot ${shot.sequence} (${doneCount}/${total}) ${elapsed}s`);

        return {
          shotId: shot.id,
          sequence: shot.sequence,
          status: "ok" as const,
          firstFrame: firstFramePath,
          lastFrame: lastFramePath,
        };
      } catch (err) {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        doneCount++;
        console.error(`[BatchFrameGenerate] ✗ shot ${shot.sequence} (${doneCount}/${total}) ${elapsed}s:`, err);
        await db.update(shots).set({ status: "failed" }).where(eq(shots.id, shot.id));
        return {
          shotId: shot.id,
          sequence: shot.sequence,
          status: "error" as const,
          error: extractErrorMessage(err),
        };
      }
    }
  );

  for (const r of settled) {
    if (r.status === "fulfilled") results.push(r.value);
    else
      results.push({
        shotId: "",
        sequence: -1,
        status: "error",
        error: String(r.reason),
      });
  }

  const okCount = results.filter((r) => r.status === "ok").length;
  const errCount = results.filter((r) => r.status === "error").length;
  console.log(`[BatchFrameGenerate] Done: ${okCount} ok, ${errCount} errors, ${skipCount} skipped`);

  return NextResponse.json({ results });
}

// --- single_frame_generate: synchronous frame generation for one shot ---

async function handleSingleFrameGenerate(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  const shotId = payload?.shotId as string;
  if (!shotId) {
    return NextResponse.json({ error: "No shotId provided" }, { status: 400 });
  }
  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId));
  if (!shot) {
    return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  }

  // Read prompts from shot_assets — they were generated by the dedicated
  // "生成首尾帧提示词" step. Each shot is independent: no continuity chain.
  const ffAsset = await getActiveAsset(shotId, "first_frame", 0);
  const lfAsset = await getActiveAsset(shotId, "last_frame", 0);
  const startFramePromptText = ffAsset?.prompt || shot.prompt || "";
  const endFramePromptText = lfAsset?.prompt || shot.prompt || "";

  const versionedUploadDir = await getVersionedUploadDir(shot.versionId);
  const shotEpisodeId = episodeId || shot.episodeId;
  const projectCharacters = await getEpisodeCharacters(projectId, shotEpisodeId);

  const characterDescriptions = projectCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  // Per-shot character filter: only inject refs for characters declared
  // on the first_frame / last_frame asset metadata for this shot.
  const shotCharNameSet = new Set<string>([
    ...(ffAsset?.characters ?? []),
    ...(lfAsset?.characters ?? []),
  ]);
  const filteredChars = shotCharNameSet.size > 0
    ? projectCharacters.filter((c) => c.referenceImage && shotCharNameSet.has(c.name))
    : projectCharacters.filter((c) => c.referenceImage);
  // Feed the front view of each character instead of the whole four-view
  // sheet (the model reads a sheet as four different people).
  const shotCharRefImages = await Promise.all(
    filteredChars.map((c) => prepareCharacterReference(c.referenceImage as string)),
  );

  const ai = resolveImageProvider(modelConfig, versionedUploadDir);
  const imageOpts = ratioToImageOpts(payload?.ratio as string | undefined);

  const frameFirstSlots = await resolveSlotContents("frame_generate_first", { userId, projectId });
  const frameLastSlots = await resolveSlotContents("frame_generate_last", { userId, projectId });

  try {
    await db.update(shots).set({ status: "generating" }).where(eq(shots.id, shotId));

    const firstPrompt = buildFirstFramePrompt({
      sceneDescription: shot.prompt || "",
      startFrameDesc: startFramePromptText,
      characterDescriptions,
      slotContents: frameFirstSlots,
    });
    const firstFramePath = await ai.generateImage(firstPrompt, {
      ...imageOpts,
      quality: "hd",
      referenceImages: shotCharRefImages,
      seed: stableSeed(`${shot.id}:${filteredChars.map((c) => c.id).join(",")}`),
    });

    const lastPrompt = buildLastFramePrompt({
      sceneDescription: shot.prompt || "",
      endFrameDesc: endFramePromptText,
      characterDescriptions,
      firstFramePath,
      slotContents: frameLastSlots,
    });
    const lastFramePath = await ai.generateImage(lastPrompt, {
      ...imageOpts,
      quality: "hd",
      referenceImages: [firstFramePath, ...shotCharRefImages],
    });

    await db.update(shots).set({ status: "completed" }).where(eq(shots.id, shotId));

    if (ffAsset) await patchAsset(ffAsset.id, { fileUrl: firstFramePath, status: "completed" });
    else
      await insertAssetVersion({
        shotId,
        type: "first_frame",
        sequenceInType: 0,
        prompt: startFramePromptText,
        fileUrl: firstFramePath,
        status: "completed",
      });
    if (lfAsset) await patchAsset(lfAsset.id, { fileUrl: lastFramePath, status: "completed" });
    else
      await insertAssetVersion({
        shotId,
        type: "last_frame",
        sequenceInType: 0,
        prompt: endFramePromptText,
        fileUrl: lastFramePath,
        status: "completed",
      });

    return NextResponse.json({ shotId, firstFrame: firstFramePath, lastFrame: lastFramePath, status: "ok" });
  } catch (err) {
    console.error(`[SingleFrameGenerate] Error for shot ${shotId}:`, err);
    await db.update(shots).set({ status: "failed" }).where(eq(shots.id, shotId));
    return NextResponse.json({ shotId, status: "error", error: extractErrorMessage(err) }, { status: 500 });
  }
}

// --- single_video_generate: synchronous video generation for one shot ---

async function handleSingleVideoGenerate(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const shotId = payload?.shotId as string;
  if (!shotId) {
    return NextResponse.json({ error: "No shotId provided" }, { status: 400 });
  }
  if (!modelConfig?.video) {
    return NextResponse.json({ error: "No video model configured" }, { status: 400 });
  }

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId));
  if (!shot) {
    return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  }
  const shotView = await loadShotLegacyView(shot.id);
  if (!shotView.firstFrame || !shotView.lastFrame) {
    return NextResponse.json({ error: "Shot frames not generated yet" }, { status: 400 });
  }

  const versionedUploadDir = await getVersionedUploadDir(shot.versionId);

  const shotCharacters = await db
    .select()
    .from(characters)
    .where(eq(characters.projectId, shot.projectId));
  const characterDescriptions = shotCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  const shotDialogues = await db
    .select({ text: dialogues.text, characterId: dialogues.characterId, sequence: dialogues.sequence })
    .from(dialogues)
    .where(eq(dialogues.shotId, shotId))
    .orderBy(asc(dialogues.sequence));

  const videoProvider = resolveVideoProvider(modelConfig, versionedUploadDir);
  const videoSlots = await resolveSlotContents("video_generate", { userId, projectId });

  try {
    await db.update(shots).set({ status: "generating" }).where(eq(shots.id, shotId));

    const ratio = (payload?.ratio as string) || "16:9";

    const videoModelId = modelConfig?.video?.modelId;
    const videoMaxDuration = getModelMaxDuration(videoModelId);
    const effectiveDuration = Math.min(shot.duration ?? 10, videoMaxDuration);

    const videoScript = shot.videoScript || shot.motionScript || shot.prompt || "";
    const videoContextForDialogue = videoScript;
    const onScreenDialogueChars = shotDialogues
      .map((d) => shotCharacters.find((c) => c.id === d.characterId)?.name ?? "Unknown")
      .filter((name) => isCharacterOnScreen(name, videoContextForDialogue, shotView.startFrameDesc));

    const dialogueList = shotDialogues.map((d) => {
      const char = shotCharacters.find((c) => c.id === d.characterId);
      const characterName = char?.name ?? "Unknown";
      const onScreen = isCharacterOnScreen(characterName, videoContextForDialogue, shotView.startFrameDesc);
      const visualHint = onScreen ? (char?.visualHint || undefined) : undefined;
      return {
        characterName,
        text: d.text,
        offscreen: !onScreen,
        visualHint,
      };
    });
    const sceneContractSingle = await loadSceneContractData({
      projectId,
      episodeId: shot.episodeId,
      sceneId: shot.sceneId,
      sequence: shot.sequence,
      shotSceneDescription: shot.prompt,
    });
    const singleBeats = extractMotionBeats(shot.motionScript || "");
    const videoPrompt = shot.videoPrompt || buildVideoPrompt({
      videoScript,
      cameraDirection: shot.cameraDirection || "static",
      scene: sceneContractSingle.scene
        ? {
            ...sceneContractSingle.scene,
            previousSceneTitle: sceneContractSingle.previousSceneTitle,
            shotSceneDescription: sceneContractSingle.shotSceneDescription,
          }
        : null,
      startFrameDesc: singleBeats.start ?? shotView.startFrameDesc ?? undefined,
      endFrameDesc: singleBeats.end ?? shotView.endFrameDesc ?? undefined,
      duration: effectiveDuration,
      characters: shotCharacters.filter((c) =>
        (shot.motionScript || "").includes(c.name),
      ),
      compositionGuide: shot.compositionGuide,
      dialogues: dialogueList.length > 0 ? dialogueList : undefined,
      soundDesign: shot.soundDesign,
      slotContents: videoSlots,
    });

    const result = await videoProvider.generateVideo({
      firstFrame: shotView.firstFrame,
      lastFrame: shotView.lastFrame,
      prompt: videoPrompt,
      duration: effectiveDuration,
      ratio,
    });

    // Track video history via shot_assets keyframe_video slot
    await insertAssetVersion({
      shotId, type: "keyframe_video", sequenceInType: 0,
      prompt: videoPrompt, fileUrl: result.filePath, status: "completed",
    });

    await db
      .update(shots)
      .set({ status: "completed" })
      .where(eq(shots.id, shotId));

    return NextResponse.json({ shotId, videoUrl: result.filePath, status: "ok" });
  } catch (err) {
    console.error(`[SingleVideoGenerate] Error for shot ${shotId}:`, err);
    await db.update(shots).set({ status: "failed" }).where(eq(shots.id, shotId));
    return NextResponse.json({ shotId, status: "error", error: extractErrorMessage(err) }, { status: 500 });
  }
}

// --- batch_video_generate: sequential video generation for all eligible shots ---

async function handleBatchVideoGenerate(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  if (!modelConfig?.video) {
    return NextResponse.json({ error: "No video model configured" }, { status: 400 });
  }

  const batchVersionId = payload?.versionId as string | undefined;
  const shotWhereConditions = [eq(shots.projectId, projectId)];
  if (batchVersionId) shotWhereConditions.push(eq(shots.versionId, batchVersionId));
  if (episodeId) shotWhereConditions.push(eq(shots.episodeId, episodeId));
  // Optional: restrict the run to specific shots (sample / spot re-render).
  const shotIdsFilter = Array.isArray(payload?.shotIds)
    ? (payload?.shotIds as string[]).filter(Boolean)
    : [];
  if (shotIdsFilter.length > 0) shotWhereConditions.push(inArray(shots.id, shotIdsFilter));
  const allShots = await db
    .select()
    .from(shots)
    .where(and(...shotWhereConditions))
    .orderBy(asc(shots.sequence));

  const versionedUploadDir = batchVersionId
    ? await getVersionedUploadDir(batchVersionId)
    : process.env.UPLOAD_DIR || "./uploads";

  const overwrite = payload?.overwrite === true;
  const allShotsLegacy = await loadShotLegacyViewsBatch(allShots.map((s) => s.id));
  const eligible = allShots.filter((s) => {
    const v = allShotsLegacy.get(s.id);
    return v?.firstFrame && v?.lastFrame && (overwrite || !v?.videoUrl);
  });
  if (eligible.length === 0) {
    return NextResponse.json({ results: [], message: "No eligible shots" });
  }

  // ── Async mode ──
  // A video render takes ~90s per clip; a batch of them must not keep one
  // HTTP request open. Queue the clips as background tasks and let the
  // client poll GET /api/projects/:id/tasks.
  if (payload?.async === true) {
    const taskIds: string[] = [];
    for (const shot of eligible) {
      const task = await enqueueTask({
        type: "video_generate",
        projectId,
        episodeId: episodeId ?? shot.episodeId ?? undefined,
        maxRetries: 50,
        // Same rule as frames: a second click reuses the queued task.
        dedupe: true,
        payload: {
          shotId: shot.id,
          projectId,
          userId,
          ratio: (payload?.ratio as string) || "16:9",
        },
      });
      taskIds.push(task.id);
    }
    console.log(`[BatchVideoGenerate] Queued ${taskIds.length} video_generate tasks (async)`);
    return NextResponse.json(
      { mode: "async", taskIds, total: taskIds.length },
      { status: 202 }
    );
  }

  const batchCharacters = await getEpisodeCharacters(projectId, episodeId);
  const characterDescriptions = batchCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  const videoProvider = resolveVideoProvider(modelConfig, versionedUploadDir);
  const ratio = (payload?.ratio as string) || "16:9";
  const videoMaxDuration = getModelMaxDuration(modelConfig?.video?.modelId);
  const videoSlots = await resolveSlotContents("video_generate", { userId, projectId });

  // Mark all as generating
  await Promise.all(
    eligible.map((shot) =>
      db.update(shots).set({ status: "generating" }).where(eq(shots.id, shot.id))
    )
  );

  const results = await mapWithConcurrencyValues(
    eligible,
    getBatchConcurrencyLimit(),
    async (shot): Promise<{ shotId: string; sequence: number; status: "ok" | "error"; videoUrl?: string; error?: string }> => {
      try {
        const shotLegacy = allShotsLegacy.get(shot.id);
        const effectiveDuration = Math.min(shot.duration ?? 10, videoMaxDuration);
        const shotDialogues = await db
          .select({ text: dialogues.text, characterId: dialogues.characterId, sequence: dialogues.sequence })
          .from(dialogues)
          .where(eq(dialogues.shotId, shot.id))
          .orderBy(asc(dialogues.sequence));

        const videoScript = shot.videoScript || shot.motionScript || shot.prompt || "";
        const videoContextForDialogue = videoScript;
        const onScreenDialogueChars = shotDialogues
          .map((d) => batchCharacters.find((c) => c.id === d.characterId)?.name ?? "Unknown")
          .filter((name) => isCharacterOnScreen(name, videoContextForDialogue, shotLegacy?.startFrameDesc ?? null));

        const dialogueList = shotDialogues.map((d) => {
          const char = batchCharacters.find((c) => c.id === d.characterId);
          const characterName = char?.name ?? "Unknown";
          const onScreen = isCharacterOnScreen(characterName, videoContextForDialogue, shotLegacy?.startFrameDesc ?? null);
          const visualHint = onScreen ? (char?.visualHint || undefined) : undefined;
          return {
            characterName,
            text: d.text,
            offscreen: !onScreen,
            visualHint,
          };
        });

        const sceneContractBatch = await loadSceneContractData({
          projectId,
          episodeId: shot.episodeId,
          sceneId: shot.sceneId,
          sequence: shot.sequence,
          shotSceneDescription: shot.prompt,
        });
        const videoPrompt = shot.videoPrompt || buildVideoPrompt({
          videoScript,
          cameraDirection: shot.cameraDirection || "static",
          scene: sceneContractBatch.scene
            ? {
                ...sceneContractBatch.scene,
                previousSceneTitle: sceneContractBatch.previousSceneTitle,
                shotSceneDescription: sceneContractBatch.shotSceneDescription,
              }
            : null,
          startFrameDesc: shotLegacy?.startFrameDesc ?? undefined,
          endFrameDesc: shotLegacy?.endFrameDesc ?? undefined,
          duration: effectiveDuration,
          characters: batchCharacters,
          dialogues: dialogueList.length > 0 ? dialogueList : undefined,
          soundDesign: shot.soundDesign,
          slotContents: videoSlots,
        });

        const result = await videoProvider.generateVideo({
          firstFrame: shotLegacy!.firstFrame!,
          lastFrame: shotLegacy!.lastFrame!,
          prompt: videoPrompt,
          duration: effectiveDuration,
          ratio,
        });

        await insertAssetVersion({
          shotId: shot.id, type: "keyframe_video", sequenceInType: 0,
          prompt: videoPrompt, fileUrl: result.filePath, status: "completed",
        });
        await db
          .update(shots)
          .set({ status: "completed" })
          .where(eq(shots.id, shot.id));

        console.log(`[BatchVideoGenerate] Shot ${shot.sequence} completed`);
        return { shotId: shot.id, sequence: shot.sequence, status: "ok", videoUrl: result.filePath };
      } catch (err) {
        console.error(`[BatchVideoGenerate] Error for shot ${shot.sequence}:`, err);
        await db.update(shots).set({ status: "failed" }).where(eq(shots.id, shot.id));
        return { shotId: shot.id, sequence: shot.sequence, status: "error", error: extractErrorMessage(err) };
      }
    }
  );

  return NextResponse.json({ results });
}

// --- single_scene_frame: generate Toonflow-style scene reference frame only ---

async function handleSingleSceneFrame(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const shotId = payload?.shotId as string | undefined;
  if (!shotId) {
    return NextResponse.json({ error: "No shotId provided" }, { status: 400 });
  }
  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId));
  if (!shot) {
    return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  }

  const versionedUploadDir = await getVersionedUploadDir(shot.versionId);

  try {
    await db.update(shots).set({ status: "generating" }).where(eq(shots.id, shotId));

    const imageProvider = resolveImageProvider(modelConfig, versionedUploadDir);
    const slotContents = await resolveSlotContents("scene_frame_generate", { userId, projectId });
    const sceneFrameView = await loadShotLegacyView(shot.id);
    const sceneFramePrompt = buildSceneFramePrompt({
      sceneDescription: shot.prompt || "",
      charRefMapping: "",
      characterDescriptions: "",
      cameraDirection: shot.cameraDirection,
      startFrameDesc: sceneFrameView.startFrameDesc,
      motionScript: shot.motionScript,
      slotContents,
    });

    console.log(`[SingleSceneFrame] Shot ${shot.sequence}: generating scene-only frame (no character refs)`);

    // Scene-only: no character reference images injected.
    const sceneFramePath = await imageProvider.generateImage(sceneFramePrompt, {
      quality: "hd",
    });

    {
      const refEx = await getActiveAsset(shotId, "reference", 0);
      if (refEx) {
        // Preserve pre-existing characters metadata on regeneration.
        await patchAsset(refEx.id, { fileUrl: sceneFramePath, status: "completed" });
      } else {
        // Fresh creation: copy characters from sibling ref assets if any.
        const siblingChars = sceneFrameView.referenceImages[0]?.characters ?? undefined;
        await insertAssetVersion({
          shotId,
          type: "reference",
          sequenceInType: 0,
          prompt: "",
          fileUrl: sceneFramePath,
          status: "completed",
          characters: siblingChars,
        });
      }
    }
    await db
      .update(shots)
      .set({ status: "pending" })
      .where(eq(shots.id, shotId));

    return NextResponse.json({ shotId, sceneRefFrame: sceneFramePath, status: "ok" });
  } catch (err) {
    console.error(`[SingleSceneFrame] Error for shot ${shot.sequence}:`, err);
    await db.update(shots).set({ status: "failed" }).where(eq(shots.id, shotId));
    return NextResponse.json(
      { shotId, status: "error", error: extractErrorMessage(err) },
      { status: 500 }
    );
  }
}

// --- batch_scene_frame: generate scene reference frames for all eligible shots ---

async function handleBatchSceneFrame(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  const overwrite = payload?.overwrite === true;
  const ratio = (payload?.ratio as string) || "16:9";
  const imageOpts = ratioToImageOpts(ratio);
  const batchVersionId = payload?.versionId as string | undefined;

  const shotWhereConditions = [eq(shots.projectId, projectId)];
  if (batchVersionId) shotWhereConditions.push(eq(shots.versionId, batchVersionId));
  if (episodeId) shotWhereConditions.push(eq(shots.episodeId, episodeId));
  const allShots = await db.select().from(shots).where(and(...shotWhereConditions)).orderBy(asc(shots.sequence));

  const versionedUploadDir = batchVersionId
    ? await getVersionedUploadDir(batchVersionId)
    : process.env.UPLOAD_DIR || "./uploads";

  const imageProvider = resolveImageProvider(modelConfig, versionedUploadDir);
  const allShotsLegacy = await loadShotLegacyViewsBatch(allShots.map((s) => s.id));

  // Mark all eligible shots as generating
  const eligible = allShots.filter((shot) => {
    const refImages = allShotsLegacy.get(shot.id)?.referenceImages ?? [];
    const targets = overwrite
      ? refImages.filter((r) => r.prompt.trim())
      : refImages.filter((r) => r.status === "pending" && r.prompt.trim());
    return targets.length > 0;
  });

  await Promise.all(
    eligible.map((shot) => db.update(shots).set({ status: "generating" }).where(eq(shots.id, shot.id)))
  );

  // Process all shots concurrently
  const results = await mapWithConcurrencyValues(
    allShots,
    getBatchConcurrencyLimit(),
    async (shot) => {
      const refImages = allShotsLegacy.get(shot.id)?.referenceImages ?? [];
      const targets = overwrite
        ? refImages.filter((r) => r.prompt.trim())
        : refImages.filter((r) => r.status === "pending" && r.prompt.trim());

      if (targets.length === 0) {
        return { shotId: shot.id, sequence: shot.sequence, status: "ok" as const, generated: 0 };
      }

      console.log(`[BatchSceneFrame] Shot ${shot.sequence}: ${targets.length} scene-only refs (no character injection)`);

      // Generate all ref images for this shot concurrently.
      // Scene-only: NO character reference images passed to the image model.
      // But the per-shot `characters` metadata is preserved so downstream
      // video generation knows which characters belong to this shot.
      const genResults = await mapWithConcurrencyValues(
        targets,
        getBatchConcurrencyLimit(),
        async (entry) => {
          try {
            const imagePath = await imageProvider.generateImage(entry.prompt, {
              quality: "hd",
              ...imageOpts,
            });
            // Persist as a new version of this reference slot
            await insertAssetVersion({
              shotId: shot.id, type: "reference", sequenceInType: entry.sequenceInType,
              prompt: entry.prompt, fileUrl: imagePath, status: "completed",
              characters: entry.characters ?? undefined,
            });
            console.log(`[BatchRefImage] Shot ${shot.sequence}: ref "${entry.id}" done`);
            return true;
          } catch (err) {
            console.warn(`[BatchRefImage] Shot ${shot.sequence} ref ${entry.id} failed:`, err);
            return false;
          }
        }
      );

      const generated = genResults.filter(Boolean).length;

      await db
        .update(shots)
        .set({ status: "pending" })
        .where(eq(shots.id, shot.id));

      return { shotId: shot.id, sequence: shot.sequence, status: "ok" as const, generated };
    }
  );

  return NextResponse.json({ results });
}

// --- single_reference_video: text2video with character reference images ---

async function handleSingleReferenceVideo(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const shotId = payload?.shotId as string | undefined;
  if (!shotId) {
    return NextResponse.json({ error: "No shotId provided" }, { status: 400 });
  }
  if (!modelConfig?.video) {
    return NextResponse.json({ error: "No video model configured" }, { status: 400 });
  }
  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId));
  if (!shot) {
    return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  }
  const shotView = await loadShotLegacyView(shot.id);

  const versionedUploadDir = await getVersionedUploadDir(shot.versionId);

  const projectCharacters = await db
    .select()
    .from(characters)
    .where(eq(characters.projectId, shot.projectId));

  // Collect the union of character names declared on this shot's
  // reference assets — this is the precise set of characters the AI said
  // will act in this shot. Only these get passed to the video model.
  const shotCharNameSet = new Set<string>();
  for (const r of shotView.referenceImages) {
    for (const n of r.characters ?? []) shotCharNameSet.add(n);
  }

  const charRefs = projectCharacters
    .filter((c) => !!c.referenceImage && shotCharNameSet.has(c.name))
    .map((c) => ({ name: c.name, imagePath: c.referenceImage as string }));

  // charRefs may be empty — that's legal for shots with no characters
  // (pure environment / transition shots). Scene-only videos will be
  // generated from scene frames alone.

  // Seedance @ syntax mapping: "@图1是角色A，@图2是角色B"
  const charRefMapping = charRefs.map((c, i) => `@图片${i + 1}是${c.name}`).join("，");

  const characterDescriptions = projectCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  const shotDialogues = await db
    .select({ text: dialogues.text, characterId: dialogues.characterId, sequence: dialogues.sequence })
    .from(dialogues)
    .where(eq(dialogues.shotId, shotId))
    .orderBy(asc(dialogues.sequence));
  const videoContextForDialogue = shot.motionScript || shot.videoScript || shot.prompt || "";
  const onScreenDialogueChars = shotDialogues
    .map((d) => projectCharacters.find((c) => c.id === d.characterId)?.name ?? "Unknown")
    .filter((name) => isCharacterOnScreen(name, videoContextForDialogue, shotView.startFrameDesc));

  const dialogueList = shotDialogues.map((d) => {
    const char = projectCharacters.find((c) => c.id === d.characterId);
    const characterName = char?.name ?? "Unknown";
    const onScreen = isCharacterOnScreen(characterName, videoContextForDialogue, shotView.startFrameDesc);
    const visualHint = onScreen ? (char?.visualHint || undefined) : undefined;
    return {
      characterName,
      text: d.text,
      offscreen: !onScreen,
      visualHint,
    };
  });

  const ratio = (payload?.ratio as string) || "16:9";
  const refVideoSlots = await resolveSlotContents("ref_video_generate", { userId, projectId });

  try {
    await db.update(shots).set({ status: "generating" }).where(eq(shots.id, shotId));

    // Step 1: Collect scene frames (pure environment) — may be multiple per shot
    //         (e.g. ground → sky transitions in an action beat).
    const sceneFramePaths: string[] = shotView.referenceImages
      .filter((r) => r.fileUrl)
      .sort((a, b) => a.sequenceInType - b.sequenceInType)
      .map((r) => r.fileUrl as string);

    if (sceneFramePaths.length === 0) {
      return NextResponse.json(
        { error: "No scene reference images. Please generate scene reference images first." },
        { status: 400 }
      );
    }

    console.log(`[SingleReferenceVideo] Shot ${shot.sequence}: ${sceneFramePaths.length} scene frame(s), ${charRefs.length} character ref(s)`);

    // Step 2: Build Seedance 2 multi-reference image list.
    //         Order matters — it becomes 图1, 图2, … in the mapping.
    const orderedRefImages: string[] = [
      ...charRefs.map((c) => c.imagePath),
      ...sceneFramePaths,
    ];

    // Build explicit index mapping for the prompt builder
    const characterRefInfos = charRefs.map((c, i) => ({
      name: c.name,
      index: i + 1,
      visualHint: projectCharacters.find((pc) => pc.name === c.name)?.visualHint,
    }));
    const sceneAssetList = shotView.referenceImages
      .filter((r) => r.fileUrl)
      .sort((a, b) => a.sequenceInType - b.sequenceInType);
    const sceneFrameInfos = sceneFramePaths.map((_, i) => {
      const metaObj = sceneAssetList[i]?.meta as { sceneName?: string } | null;
      const name = metaObj?.sceneName || (sceneFramePaths.length > 1 ? `场景-${i + 1}` : `场景`);
      return { label: name, index: charRefs.length + i + 1 };
    });
    const fullMapping = [
      ...characterRefInfos.map((c) => `@图片${c.index}是${c.name}`),
      ...sceneFrameInfos.map((s) => `@图片${s.index}是${s.label}`),
    ].join("，") + "。";

    const videoProvider = resolveVideoProvider(modelConfig, versionedUploadDir);

    const videoModelId = modelConfig?.video?.modelId;
    const videoMaxDuration = getModelMaxDuration(videoModelId);
    const effectiveDuration = Math.min(shot.duration ?? 10, videoMaxDuration);

    // Step 3: Use stored videoPrompt if available; otherwise auto-plan via AI
    let videoPrompt: string;
    if (shot.videoPrompt) {
      // If the stored prompt already has mapping, trust it; otherwise prepend.
      videoPrompt = shot.videoPrompt.includes("图像映射")
        ? shot.videoPrompt
        : `图像映射：${fullMapping}。\n\n${shot.videoPrompt}`;
    } else {
      const textProvider = resolveAIProvider(modelConfig);
      const refVideoSystem = await resolvePrompt("ref_video_prompt", { userId, projectId });
      try {
        const motionContext = shot.motionScript || shot.videoScript || shot.prompt || "";
        const promptRequest = buildRefVideoPromptRequest({
          motionScript: motionContext,
          cameraDirection: shot.cameraDirection || "static",
          duration: effectiveDuration,
          characters: characterRefInfos,
          sceneFrames: sceneFrameInfos,
          dialogues: dialogueList.length > 0 ? dialogueList : undefined,
        });
        console.log(`[SingleReferenceVideo] Shot ${shot.sequence} promptRequest:\n${promptRequest}`);
        const rawPrompt = await textProvider.generateText(promptRequest, {
          systemPrompt: refVideoSystem,
          images: sceneFramePaths,
          temperature: 0.7,
        });
        videoPrompt = `Duration: ${effectiveDuration}s.\n\n${rawPrompt.trim()}`;
      } catch (err) {
        console.warn("[SingleReferenceVideo] Vision prompt generation failed, falling back:", err);
        const fallback = buildReferenceVideoPrompt({
          videoScript: shot.videoScript || shot.motionScript || shot.prompt || "",
          cameraDirection: shot.cameraDirection || "static",
          duration: effectiveDuration,
          characters: projectCharacters,
          dialogues: dialogueList.length > 0 ? dialogueList : undefined,
          soundDesign: shot.soundDesign,
          slotContents: refVideoSlots,
        });
        videoPrompt = `图像映射：${fullMapping}。\n\n${fallback}`;
      }
    }

    console.log(`[SingleReferenceVideo] Shot ${shot.sequence}: generating video with ${orderedRefImages.length} reference images`);

    const result = await videoProvider.generateVideo({
      initialImage: sceneFramePaths[0],
      prompt: videoPrompt,
      duration: effectiveDuration,
      ratio,
      referenceImages: orderedRefImages,
    });

    await insertAssetVersion({
      shotId, type: "reference_video", sequenceInType: 0,
      prompt: videoPrompt, fileUrl: result.filePath, status: "completed",
      meta: result.lastFrameUrl ? { lastFrameUrl: result.lastFrameUrl } : null,
    });
    await db
      .update(shots)
      .set({ status: "completed" })
      .where(eq(shots.id, shotId));

    return NextResponse.json({ shotId, referenceVideoUrl: result.filePath, status: "ok" });
  } catch (err) {
    console.error(`[SingleReferenceVideo] Error for shot ${shot.sequence}:`, err);
    await db.update(shots).set({ status: "failed" }).where(eq(shots.id, shotId));
    return NextResponse.json(
      { shotId, status: "error", error: extractErrorMessage(err) },
      { status: 500 }
    );
  }
}

// --- batch_reference_video: sequential text2video for all eligible shots ---

async function handleBatchReferenceVideo(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  if (!modelConfig?.video) {
    return NextResponse.json({ error: "No video model configured" }, { status: 400 });
  }
  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  const batchVersionId = payload?.versionId as string | undefined;
  const shotWhereConditions = [eq(shots.projectId, projectId)];
  if (batchVersionId) shotWhereConditions.push(eq(shots.versionId, batchVersionId));
  if (episodeId) shotWhereConditions.push(eq(shots.episodeId, episodeId));
  const allShots = await db
    .select()
    .from(shots)
    .where(and(...shotWhereConditions))
    .orderBy(asc(shots.sequence));

  const versionedUploadDir = batchVersionId
    ? await getVersionedUploadDir(batchVersionId)
    : process.env.UPLOAD_DIR || "./uploads";

  const overwrite = payload?.overwrite === true;
  const allShotsLegacy = await loadShotLegacyViewsBatch(allShots.map((s) => s.id));
  const eligible = allShots.filter((s) => {
    const v = allShotsLegacy.get(s.id);
    return s.status !== "generating" && (overwrite || !v?.referenceVideoUrl);
  });
  if (eligible.length === 0) {
    return NextResponse.json({ results: [], message: "No eligible shots" });
  }

  const projectCharacters = await getEpisodeCharacters(projectId, episodeId);

  // Character list is now per-shot (derived from that shot's reference
  // assets' `characters` metadata). Project-wide charRefs is not used in
  // the batch pipeline anymore; it's computed fresh inside the shot loop.
  const charsWithRefsAll = projectCharacters.filter((c) => !!c.referenceImage);
  if (charsWithRefsAll.length === 0) {
    return NextResponse.json(
      { error: "No character reference images available." },
      { status: 400 }
    );
  }

  const characterDescriptions = projectCharacters
    .map((c) => `${c.name}: ${c.description}`)
    .join("\n");

  const imageProvider = resolveImageProvider(modelConfig, versionedUploadDir);
  const videoProvider = resolveVideoProvider(modelConfig, versionedUploadDir);
  const textProvider = resolveAIProvider(modelConfig);
  const refVideoSystem = await resolvePrompt("ref_video_prompt", { userId, projectId });
  const ratio = (payload?.ratio as string) || "16:9";
  const videoMaxDuration = getModelMaxDuration(modelConfig?.video?.modelId);
  const refVideoSlots = await resolveSlotContents("ref_video_generate", { userId, projectId });

  await Promise.all(
    eligible.map((shot) =>
      db.update(shots).set({ status: "generating" }).where(eq(shots.id, shot.id))
    )
  );

  const results = await mapWithConcurrencyValues(
    eligible,
    getBatchConcurrencyLimit(),
    async (shot): Promise<{ shotId: string; sequence: number; status: "ok" | "error"; referenceVideoUrl?: string; error?: string }> => {
      try {
        const shotLegacy = allShotsLegacy.get(shot.id)!;
        const effectiveDuration = Math.min(shot.duration ?? 10, videoMaxDuration);
        const shotDialogues = await db
          .select({ text: dialogues.text, characterId: dialogues.characterId, sequence: dialogues.sequence })
          .from(dialogues)
          .where(eq(dialogues.shotId, shot.id))
          .orderBy(asc(dialogues.sequence));
        const videoContextForDialogue = shot.motionScript || shot.videoScript || shot.prompt || "";
        const onScreenDialogueChars = shotDialogues
          .map((d) => projectCharacters.find((c) => c.id === d.characterId)?.name ?? "Unknown")
          .filter((name) => isCharacterOnScreen(name, videoContextForDialogue, shotLegacy.startFrameDesc));

        const dialogueList = shotDialogues.map((d) => {
          const char = projectCharacters.find((c) => c.id === d.characterId);
          const characterName = char?.name ?? "Unknown";
          const onScreen = isCharacterOnScreen(characterName, videoContextForDialogue, shotLegacy.startFrameDesc);
          const visualHint = onScreen ? (char?.visualHint || undefined) : undefined;
          return {
            characterName,
            text: d.text,
            offscreen: !onScreen,
            visualHint,
          };
        });

        // Step 1: Collect all scene frames (pure environments, ordered by sequenceInType)
        const sceneFramePaths: string[] = shotLegacy.referenceImages
          .filter((r) => r.fileUrl)
          .sort((a, b) => a.sequenceInType - b.sequenceInType)
          .map((r) => r.fileUrl as string);

        if (sceneFramePaths.length === 0) {
          throw new Error("No scene reference images. Generate scene reference images first.");
        }

        // Per-shot character set from ref assets' metadata
        const shotCharNameSet = new Set<string>();
        for (const r of shotLegacy.referenceImages) {
          for (const n of r.characters ?? []) shotCharNameSet.add(n);
        }
        const charRefs = charsWithRefsAll
          .filter((c) => shotCharNameSet.size === 0 || shotCharNameSet.has(c.name))
          .map((c) => ({ name: c.name, imagePath: c.referenceImage as string }));

        // Step 2: Build ordered Seedance 2 reference image list (chars first, scenes second)
        const orderedRefImages: string[] = [
          ...charRefs.map((c) => c.imagePath),
          ...sceneFramePaths,
        ];
        const characterRefInfos = charRefs.map((c, i) => ({
          name: c.name,
          index: i + 1,
          visualHint: projectCharacters.find((pc) => pc.name === c.name)?.visualHint,
        }));
        // Scene labels: prefer AI-generated sceneName from meta, fall back to index
        const sceneAssetList = shotLegacy.referenceImages
          .filter((r) => r.fileUrl)
          .sort((a, b) => a.sequenceInType - b.sequenceInType);
        const sceneFrameInfos = sceneFramePaths.map((_, i) => {
          const metaObj = sceneAssetList[i]?.meta as { sceneName?: string } | null;
          const name = metaObj?.sceneName || (sceneFramePaths.length > 1 ? `场景-${i + 1}` : `场景`);
          return { label: name, index: charRefs.length + i + 1 };
        });
        const fullMapping = [
          ...characterRefInfos.map((c) => `@图片${c.index}是${c.name}`),
          ...sceneFrameInfos.map((s) => `@图片${s.index}是${s.label}`),
        ].join("，") + "。";

        // Step 3: Resolve video prompt
        let videoPrompt: string;
        if (shot.videoPrompt) {
          videoPrompt = shot.videoPrompt.includes("图像映射")
            ? shot.videoPrompt
            : `图像映射：${fullMapping}。\n\n${shot.videoPrompt}`;
        } else {
          try {
            const motionContext = shot.motionScript || shot.videoScript || shot.prompt || "";
            const promptRequest = buildRefVideoPromptRequest({
              motionScript: motionContext,
              cameraDirection: shot.cameraDirection || "static",
              duration: effectiveDuration,
              characters: characterRefInfos,
              sceneFrames: sceneFrameInfos,
              dialogues: dialogueList.length > 0 ? dialogueList : undefined,
            });
            const rawPrompt = await textProvider.generateText(promptRequest, {
              systemPrompt: refVideoSystem,
              images: sceneFramePaths,
              temperature: 0.7,
            });
            videoPrompt = `Duration: ${effectiveDuration}s.\n\n${rawPrompt.trim()}`;
          } catch (err) {
            console.warn("[BatchReferenceVideo] Vision prompt generation failed, falling back:", err);
            const fallback = buildReferenceVideoPrompt({
              videoScript: shot.videoScript || shot.motionScript || shot.prompt || "",
              cameraDirection: shot.cameraDirection || "static",
              duration: effectiveDuration,
              characters: projectCharacters,
              dialogues: dialogueList.length > 0 ? dialogueList : undefined,
              soundDesign: shot.soundDesign,
              slotContents: refVideoSlots,
            });
            videoPrompt = `图像映射：${fullMapping}。\n\n${fallback}`;
          }
        }

        console.log(`[BatchReferenceVideo] Shot ${shot.sequence}: ${sceneFramePaths.length} scenes + ${charRefs.length} chars → video`);

        const result = await videoProvider.generateVideo({
          initialImage: sceneFramePaths[0],
          prompt: videoPrompt,
          duration: effectiveDuration,
          ratio,
          referenceImages: orderedRefImages,
        });

        await insertAssetVersion({
          shotId: shot.id, type: "reference_video", sequenceInType: 0,
          prompt: videoPrompt, fileUrl: result.filePath, status: "completed",
          meta: result.lastFrameUrl ? { lastFrameUrl: result.lastFrameUrl } : null,
        });
        await db
          .update(shots)
          .set({ status: "completed" })
          .where(eq(shots.id, shot.id));

        console.log(`[BatchReferenceVideo] Shot ${shot.sequence} completed`);
        return { shotId: shot.id, sequence: shot.sequence, status: "ok", referenceVideoUrl: result.filePath };
      } catch (err) {
        console.error(`[BatchReferenceVideo] Error for shot ${shot.sequence}:`, err);
        await db.update(shots).set({ status: "failed" }).where(eq(shots.id, shot.id));
        return {
          shotId: shot.id,
          sequence: shot.sequence,
          status: "error",
          error: extractErrorMessage(err),
        };
      }
    }
  );

  return NextResponse.json({ results });
}

// --- video_assemble: synchronous ffmpeg concat + subtitle burn ---


/**
 * Generate the spoken audio for the episode's dialogue lines.
 */
async function handleVoiceGenerateSync(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  episodeId?: string,
) {
  const shotIds = Array.isArray(payload?.shotIds) ? (payload!.shotIds as string[]) : undefined;
  const result = await handleVoiceGenerate({
    id: genId(),
    type: "voice_generate",
    status: "running",
    payload: { projectId, userId, episodeId, shotIds },
  } as never);
  return NextResponse.json(result);
}

async function handleVideoAssembleSync(projectId: string, payload?: Record<string, unknown>, episodeId?: string) {
  let generationModeValue: string = "keyframe";
  if (episodeId) {
    const [episode] = await db.select({ generationMode: episodes.generationMode }).from(episodes).where(eq(episodes.id, episodeId));
    generationModeValue = episode?.generationMode ?? "keyframe";
  } else {
    const [project] = await db.select({ generationMode: projects.generationMode }).from(projects).where(eq(projects.id, projectId));
    generationModeValue = project?.generationMode ?? "keyframe";
  }

  let versionId = payload?.versionId as string | undefined;

  // If no versionId provided, fall back to the latest version for this project/episode
  if (!versionId) {
    const versionWhere = episodeId
      ? and(eq(storyboardVersions.projectId, projectId), eq(storyboardVersions.episodeId, episodeId))
      : eq(storyboardVersions.projectId, projectId);
    const [latestVersion] = await db
      .select({ id: storyboardVersions.id })
      .from(storyboardVersions)
      .where(versionWhere)
      .orderBy(desc(storyboardVersions.versionNum))
      .limit(1);
    versionId = latestVersion?.id;
  }

  const shotWhereConditions = [eq(shots.projectId, projectId)];
  if (versionId) shotWhereConditions.push(eq(shots.versionId, versionId));
  if (episodeId) shotWhereConditions.push(eq(shots.episodeId, episodeId));
  const projectShots = await db
    .select()
    .from(shots)
    .where(and(...shotWhereConditions))
    .orderBy(asc(shots.sequence));

  const isReference = generationModeValue === "reference";
  const projectShotsLegacy = await loadShotLegacyViewsBatch(projectShots.map((s) => s.id));
  const videoPaths = projectShots
    .map((s) => {
      const v = projectShotsLegacy.get(s.id);
      return isReference ? v?.referenceVideoUrl : v?.videoUrl;
    })
    .filter(Boolean) as string[];

  if (videoPaths.length === 0) {
    return NextResponse.json({ error: "No video clips to assemble" }, { status: 400 });
  }

  // Build transitions array from shot transitionOut / transitionIn fields
  type TransitionType = "cut" | "dissolve" | "fade_in" | "fade_out" | "wipeleft" | "slideright" | "circleopen";
  const completedShots = projectShots.filter((s) => {
    const v = projectShotsLegacy.get(s.id);
    return isReference ? v?.referenceVideoUrl : v?.videoUrl;
  });
  const transitions: TransitionType[] = completedShots.slice(0, -1).map((shot, i) => {
    const nextShot = completedShots[i + 1];
    return ((shot.transitionOut && shot.transitionOut !== "cut")
      ? shot.transitionOut
      : (nextShot?.transitionIn || "cut")) as TransitionType;
  });

  // Get dialogues for subtitles
  const allSubtitles: {
    text: string;
    shotSequence: number;
    dialogueSequence: number;
    dialogueCount: number;
    startRatio?: number;
    endRatio?: number;
    /** Measured length of the voice clip - the subtitle uses it. */
    audioDuration?: number;
  }[] = [];
  for (const shot of completedShots) {
    const shotDialogues = await db
      .select({
        text: dialogues.text,
        characterName: characters.name,
        sequence: dialogues.sequence,
        shotSequence: shots.sequence,
        startRatio: dialogues.startRatio,
        endRatio: dialogues.endRatio,
        audioUrl: dialogues.audioUrl,
        audioDuration: dialogues.audioDuration,
      })
      .from(dialogues)
      .innerJoin(characters, eq(dialogues.characterId, characters.id))
      .innerJoin(shots, eq(dialogues.shotId, shots.id))
      .where(eq(dialogues.shotId, shot.id))
      .orderBy(asc(dialogues.sequence));

    const count = shotDialogues.length;
    shotDialogues.forEach((d, idx) => {
      const sr = d.startRatio ? parseFloat(String(d.startRatio)) : undefined;
      const er = d.endRatio ? parseFloat(String(d.endRatio)) : undefined;
      allSubtitles.push({
        text: formatSubtitleLine(d.characterName, d.text),
        shotSequence: d.shotSequence,
        dialogueSequence: idx,
        dialogueCount: count,
        startRatio: sr,
        endRatio: er,
        audioDuration: d.audioDuration ?? undefined,
      });
    });
  }

  // Spoken lines, laid onto the same timeline as the subtitles.
  const voiceTracks: { path: string; startSeconds: number }[] = [];
  {
    const shotStart: number[] = [];
    let acc = 0;
    for (const shot of completedShots) {
      shotStart.push(acc);
      acc += shot.duration ?? 10;
    }
    // Position of each shot in the assembled timeline. Indexing by the
    // database sequence instead shifts every later line as soon as one shot
    // has no video.
    const shotIndexBySeq = new Map(
      completedShots.map((shot, index) => [shot.sequence, index]),
    );
    for (const shot of completedShots) {
      const rows = await db
        .select({
          text: dialogues.text,
          audioUrl: dialogues.audioUrl,
          startRatio: dialogues.startRatio,
          sequence: dialogues.sequence,
        })
        .from(dialogues)
        .where(eq(dialogues.shotId, shot.id))
        .orderBy(asc(dialogues.sequence));
      for (const row of rows) {
        if (!row.audioUrl) continue;
        const audioPath = path.resolve(process.env.UPLOAD_DIR || "./uploads", row.audioUrl);
        if (!fs.existsSync(audioPath)) continue;
        const sr = row.startRatio ? parseFloat(String(row.startRatio)) : 0;
        const shotIndex = shotIndexBySeq.get(shot.sequence);
        if (shotIndex === undefined) continue;
        const start = shotStart[shotIndex] ?? 0;
        voiceTracks.push({ path: audioPath, startSeconds: start + sr * (shot.duration ?? 10) });
      }
    }
  }

  try {
    const result = await assembleVideo({
      videoPaths,
      subtitles: allSubtitles,
      voiceTracks,
      shotTimeline: (() => {
        let acc = 0;
        return completedShots.map((s) => {
          const entry = { sequence: s.sequence, start: acc, duration: s.duration ?? 10 };
          acc += s.duration ?? 10;
          return entry;
        });
      })(),
      projectId,
      shotDurations: completedShots.map((s) => s.duration ?? 10),
      transitions,
    });

    if (episodeId) {
      await db
        .update(episodes)
        .set({ status: "completed", finalVideoUrl: result.videoPath, updatedAt: new Date() })
        .where(eq(episodes.id, episodeId));
    } else {
      await db
        .update(projects)
        .set({ status: "completed", finalVideoUrl: result.videoPath, updatedAt: new Date() })
        .where(eq(projects.id, projectId));
    }

    console.log(`[VideoAssemble] Completed: ${result.videoPath}`);
    return NextResponse.json({ outputPath: result.videoPath, srtPath: result.srtPath, status: "ok" });
  } catch (err) {
    console.error("[VideoAssemble] Error:", err);
    return NextResponse.json({ status: "error", error: extractErrorMessage(err) }, { status: 500 });
  }
}

// ─── Generate Video Prompt (single) ──────────────────────────────────────────

async function handleSingleVideoPrompt(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const shotId = payload?.shotId as string;
  console.log(`[SingleVideoPrompt] called, shotId=${shotId}`);
  if (!shotId) return NextResponse.json({ error: "shotId required" }, { status: 400 });

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId)).limit(1);
  if (!shot) return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  const shotView = await loadShotLegacyView(shot.id);

  // Determine generation mode to decide which frames to pass
  let genMode = "keyframe";
  if (shot.episodeId) {
    const [ep] = await db.select({ generationMode: episodes.generationMode }).from(episodes).where(eq(episodes.id, shot.episodeId));
    genMode = ep?.generationMode ?? "keyframe";
  } else {
    const [proj] = await db.select({ generationMode: projects.generationMode }).from(projects).where(eq(projects.id, projectId));
    genMode = proj?.generationMode ?? "keyframe";
  }

  // Keyframe mode: pass first + last frames for transition description
  // Reference mode: pass ALL scene reference frames (ordered) so multi-
  // scene shots (ground → sky etc.) get the full spatial context.
  const visionFrames: string[] = [];
  let sceneMetaList: Array<{ sceneName?: string } | null> = [];
  if (genMode === "reference") {
    const sceneAssets = shotView.referenceImages
      .filter((r) => r.fileUrl)
      .sort((a, b) => a.sequenceInType - b.sequenceInType);
    for (const r of sceneAssets) {
      visionFrames.push(r.fileUrl as string);
      sceneMetaList.push((r.meta as { sceneName?: string } | null) ?? null);
    }
    if (visionFrames.length === 0 && shotView.sceneRefFrame) {
      visionFrames.push(shotView.sceneRefFrame);
      sceneMetaList.push(null);
    }
  } else {
    if (shotView.firstFrame) visionFrames.push(shotView.firstFrame);
    if (shotView.lastFrame) visionFrames.push(shotView.lastFrame);
    if (visionFrames.length === 0 && shotView.sceneRefFrame) visionFrames.push(shotView.sceneRefFrame);
  }
  console.log(`[SingleVideoPrompt] shot.sequence=${shot.sequence}, mode=${genMode}, frames=${visionFrames.length}`);
  if (visionFrames.length === 0) {
    // Say which step is missing — "generate frames first" is useless when
    // the project is in reference mode and the reference images are the
    // missing piece.
    const hint =
      genMode === "reference"
        ? "该镜头还没有参考图（参考图模式下生成视频提示词需要参考图）。请先执行第 2 步：生成参考图提示词 → 批量生成参考图。"
        : "该镜头还没有首尾帧。请先执行第 2 步：生成首尾帧提示词 → 批量生成首尾帧。";
    return NextResponse.json(
      { error: `No frame available. ${hint}` },
      { status: 400 },
    );
  }

  const shotCharacters = await db.select().from(characters).where(eq(characters.projectId, shot.projectId));
  const shotDialogues = await db
    .select({ text: dialogues.text, characterId: dialogues.characterId, sequence: dialogues.sequence })
    .from(dialogues)
    .where(eq(dialogues.shotId, shotId))
    .orderBy(asc(dialogues.sequence));
  const videoContextForDialogue = shot.videoScript || shot.motionScript || shot.prompt || "";
  const onScreenDialogueChars = shotDialogues
    .map((d) => shotCharacters.find((c) => c.id === d.characterId)?.name ?? "Unknown")
    .filter((name) => isCharacterOnScreen(name, videoContextForDialogue, shotView.startFrameDesc));

  const dialogueList = shotDialogues.map((d) => {
    const char = shotCharacters.find((c) => c.id === d.characterId);
    const characterName = char?.name ?? "Unknown";
    const onScreen = isCharacterOnScreen(characterName, videoContextForDialogue, shotView.startFrameDesc);
    const visualHint = onScreen ? (char?.visualHint || undefined) : undefined;
    return {
      characterName,
      text: d.text,
      offscreen: !onScreen,
      visualHint,
    };
  });

  try {
    const videoModelId = modelConfig?.video?.modelId;
    const videoMaxDuration = getModelMaxDuration(videoModelId);
    const effectiveDuration = Math.min(shot.duration ?? 10, videoMaxDuration);
    const textProvider = resolveAIProvider(modelConfig);
    const refVideoSystem = await resolvePrompt("ref_video_prompt", { userId, projectId });
    const motionContext = shot.motionScript || shot.videoScript || shot.prompt || "";
    // Filter to characters declared on this shot's reference assets
    const shotCharNameSetVP = new Set<string>();
    for (const r of shotView.referenceImages) {
      for (const n of r.characters ?? []) shotCharNameSetVP.add(n);
    }
    const charsWithRefsHere = shotCharacters.filter(
      (c) => !!c.referenceImage && (shotCharNameSetVP.size === 0 || shotCharNameSetVP.has(c.name))
    );
    const characterRefInfos = charsWithRefsHere.map((c, i) => ({
      name: c.name,
      index: i + 1,
      visualHint: c.visualHint,
    }));
    const sceneFrameInfos = visionFrames.map((_, i) => {
      const name = sceneMetaList[i]?.sceneName || (visionFrames.length > 1 ? `场景-${i + 1}` : `场景`);
      return { label: name, index: charsWithRefsHere.length + i + 1 };
    });
    const promptRequest = buildRefVideoPromptRequest({
      motionScript: motionContext,
      cameraDirection: shot.cameraDirection || "static",
      duration: effectiveDuration,
      characters: characterRefInfos,
      sceneFrames: sceneFrameInfos,
      dialogues: dialogueList.length > 0 ? dialogueList : undefined,
    });
    console.log(`[SingleVideoPrompt] Shot ${shot.sequence} promptRequest:\n${promptRequest}`);
    const rawPrompt = await textProvider.generateText(promptRequest, {
      systemPrompt: refVideoSystem,
      images: visionFrames,
    });
    const videoPrompt = `Duration: ${effectiveDuration}s.\n\n${rawPrompt.trim()}`;
    console.log(`[SingleVideoPrompt] Shot ${shot.sequence} videoPrompt:\n${videoPrompt}`);
    await db.update(shots).set({ videoPrompt }).where(eq(shots.id, shotId));
    return NextResponse.json({ shotId, videoPrompt, status: "ok" });
  } catch (err) {
    console.error("[SingleVideoPrompt] Error:", err);
    return NextResponse.json({ status: "error", error: extractErrorMessage(err) }, { status: 500 });
  }
}

// ─── Generate Video Prompt (batch) ───────────────────────────────────────────

async function handleBatchVideoPrompt(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  // === 智能体路由 ===
  // Check generation mode to decide which agent category to use
  const vpModeSource = episodeId
    ? await db.select({ mode: episodes.generationMode }).from(episodes).where(eq(episodes.id, episodeId))
    : await db.select({ mode: projects.generationMode }).from(projects).where(eq(projects.id, projectId));
  const vpCategory: AgentCategory = vpModeSource[0]?.mode === "reference" ? "ref_video_prompts" : "video_prompts";
  const vpBoundAgent = await findBoundAgent(projectId, vpCategory);
  if (vpBoundAgent) {
    // Build prompt from shots data (same info as built-in pipeline)
    const vpVersionId = payload?.versionId as string | undefined;
    const vpWhereConds = [eq(shots.projectId, projectId)];
    if (vpVersionId) vpWhereConds.push(eq(shots.versionId, vpVersionId));
    if (episodeId) vpWhereConds.push(eq(shots.episodeId, episodeId));
    const vpAgentShots = await db.select().from(shots).where(and(...vpWhereConds)).orderBy(asc(shots.sequence));
    if (vpAgentShots.length === 0) {
      return NextResponse.json({ error: "没有分镜数据，请先生成分镜" }, { status: 400 });
    }
    const vpAgentChars = await getEpisodeCharacters(projectId, episodeId);
    const vpPrompt = JSON.stringify({
      shots: vpAgentShots.map((s) => ({
        sequence: s.sequence,
        sceneDescription: s.prompt,
        motionScript: s.motionScript,
        videoScript: s.videoScript,
        cameraDirection: s.cameraDirection,
        duration: s.duration,
      })),
      characters: vpAgentChars.map((c) => ({ name: c.name, visualHint: c.visualHint })),
    }, null, 2);

    const agentResult = await callAndValidateAgent(vpBoundAgent, "video_prompts", vpPrompt);
    if (agentResult instanceof NextResponse) return agentResult;

    // Parse agent output and save videoPrompt to each shot
    try {
      const vpParsed = JSON.parse(extractJSON(agentResult.text)) as Array<Record<string, unknown>>;

      let updatedCount = 0;
      for (const entry of vpParsed) {
        const seq = (entry.sequence as number) ?? (entry.shotSequence as number);
        const shot = vpAgentShots.find((s) => s.sequence === seq);
        if (!shot) continue;
        const videoPrompt = (entry.videoPrompt || entry.prompt || "") as string;
        if (videoPrompt) {
          await db.update(shots).set({ videoPrompt: `Duration: ${shot.duration || 8}s.\n\n${videoPrompt.trim()}` }).where(eq(shots.id, shot.id));
          updatedCount++;
        }
      }
      console.log(`[VideoPrompts Agent] Updated ${updatedCount} shots`);
      return NextResponse.json({ results: vpParsed.map((e) => ({ shotId: e.sequence, status: "ok" })), status: "ok" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ error: `智能体视频提示词解析失败: ${msg}` }, { status: 422 });
    }
  }
  // === 智能体路由结束 ===

  const batchVersionId = payload?.versionId as string | undefined;

  const shotWhereConditions = [eq(shots.projectId, projectId)];
  if (batchVersionId) shotWhereConditions.push(eq(shots.versionId, batchVersionId));
  if (episodeId) shotWhereConditions.push(eq(shots.episodeId, episodeId));
  const batchShots = await db.select().from(shots).where(and(...shotWhereConditions)).orderBy(asc(shots.sequence));
  const batchShotsLegacy = await loadShotLegacyViewsBatch(batchShots.map((s) => s.id));

  const batchCharacters = await getEpisodeCharacters(projectId, episodeId);

  // Only process shots that have frames
  const eligible = batchShots.filter((s) => {
    const v = batchShotsLegacy.get(s.id);
    return v?.firstFrame || v?.lastFrame || v?.sceneRefFrame;
  });

  // Determine generation mode for frame selection
  let batchGenMode = "keyframe";
  if (episodeId) {
    const [ep] = await db.select({ generationMode: episodes.generationMode }).from(episodes).where(eq(episodes.id, episodeId));
    batchGenMode = ep?.generationMode ?? "keyframe";
  } else {
    const [proj] = await db.select({ generationMode: projects.generationMode }).from(projects).where(eq(projects.id, projectId));
    batchGenMode = proj?.generationMode ?? "keyframe";
  }

  const textProvider = resolveAIProvider(modelConfig);
  const refVideoSystem = await resolvePrompt("ref_video_prompt", { userId, projectId });
  const videoMaxDuration = getModelMaxDuration(modelConfig?.video?.modelId);
  // The keyframe path builds the prompt from the slots (the user can edit
  // them on the settings page); the reference path asks the LLM for a
  // Seedance prompt instead.
  const videoSlots = await resolveSlotContents("video_generate", { userId, projectId });

  console.log(`[BatchVideoPrompt] Processing ${eligible.length} shots (${batchShots.length} total, ${batchCharacters.length} chars, mode=${batchGenMode})`);
  const bvpStartTime = Date.now();

  const results = await mapWithConcurrencyValues(
    eligible,
    getBatchConcurrencyLimit(),
    async (shot) => {
      try {
        const shotLegacy = batchShotsLegacy.get(shot.id);
        const shotStart = Date.now();
        const effectiveDuration = Math.min(shot.duration ?? 10, videoMaxDuration);
        // Keyframe: first + last frames. Reference: ALL scene reference frames (ordered).
        const visionFrames: string[] = [];
        let sceneMetaList: Array<{ sceneName?: string } | null> = [];
        if (batchGenMode === "reference") {
          const sceneAssets = (shotLegacy?.referenceImages ?? [])
            .filter((r) => r.fileUrl)
            .sort((a, b) => a.sequenceInType - b.sequenceInType);
          for (const r of sceneAssets) {
            visionFrames.push(r.fileUrl as string);
            sceneMetaList.push((r.meta as { sceneName?: string } | null) ?? null);
          }
          if (visionFrames.length === 0 && shotLegacy?.sceneRefFrame) {
            visionFrames.push(shotLegacy.sceneRefFrame);
            sceneMetaList.push(null);
          }
        } else {
          if (shotLegacy?.firstFrame) visionFrames.push(shotLegacy.firstFrame);
          if (shotLegacy?.lastFrame) visionFrames.push(shotLegacy.lastFrame);
          if (visionFrames.length === 0 && shotLegacy?.sceneRefFrame) visionFrames.push(shotLegacy.sceneRefFrame);
          sceneMetaList = visionFrames.map(() => null);
        }
        const shotDialogues = await db
          .select({ text: dialogues.text, characterId: dialogues.characterId, sequence: dialogues.sequence })
          .from(dialogues)
          .where(eq(dialogues.shotId, shot.id))
          .orderBy(asc(dialogues.sequence));
        const videoContextForDialogue = shot.videoScript || shot.motionScript || shot.prompt || "";

        const dialogueList = shotDialogues.map((d) => {
          const char = batchCharacters.find((c) => c.id === d.characterId);
          const characterName = char?.name ?? "Unknown";
          const onScreen = isCharacterOnScreen(characterName, videoContextForDialogue, shotLegacy?.startFrameDesc ?? null);
          const visualHint = onScreen ? (char?.visualHint || undefined) : undefined;
          return {
            characterName,
            text: d.text,
            offscreen: !onScreen,
            visualHint,
          };
        });

        const motionContext = shot.videoScript || shot.motionScript || shot.prompt || "";
        // Filter characters to those declared on this shot's reference assets
        const shotCharNameSetBVP = new Set<string>();
        for (const r of shotLegacy?.referenceImages ?? []) {
          for (const n of r.characters ?? []) shotCharNameSetBVP.add(n);
        }
        const batchCharsWithRefs = batchCharacters.filter(
          (c) => !!c.referenceImage && (shotCharNameSetBVP.size === 0 || shotCharNameSetBVP.has(c.name))
        );
        const characterRefInfos = batchCharsWithRefs.map((c, i) => ({
          name: c.name,
          index: i + 1,
          visualHint: c.visualHint,
        }));
        let videoPrompt: string;
        if (batchGenMode === "reference") {
          const sceneFrameInfos = visionFrames.map((_, i) => {
            const name = sceneMetaList[i]?.sceneName || (visionFrames.length > 1 ? `场景-${i + 1}` : `场景`);
            return { label: name, index: batchCharsWithRefs.length + i + 1 };
          });
          const promptRequest = buildRefVideoPromptRequest({
            motionScript: motionContext,
            cameraDirection: shot.cameraDirection || "static",
            duration: effectiveDuration,
            characters: characterRefInfos,
            sceneFrames: sceneFrameInfos,
            dialogues: dialogueList.length > 0 ? dialogueList : undefined,
          });
          const rawPrompt = await textProvider.generateText(promptRequest, {
            systemPrompt: refVideoSystem,
            images: visionFrames,
          });
          videoPrompt = `Duration: ${effectiveDuration}s.\n\n${rawPrompt.trim()}`;
        } else {
          // Keyframe mode interpolates BETWEEN the two frames: the prompt has
          // to describe the motion and the place. Writing a "@图片N" reference
          // prompt here (as the reference branch does) is wrong for the
          // keyframe model and it was the reason the clips drifted.
          const sceneContract = await loadSceneContractData({
            projectId,
            episodeId: shot.episodeId,
            sceneId: shot.sceneId,
            sequence: shot.sequence,
            shotSceneDescription: shot.prompt,
          });
          const keyframeBeats = extractMotionBeats(shot.motionScript || "");
          videoPrompt = buildVideoPrompt({
            videoScript: shot.videoScript || shot.motionScript || shot.prompt || "",
            cameraDirection: shot.cameraDirection || "static",
            startFrameDesc: keyframeBeats.start ?? shotLegacy?.startFrameDesc ?? undefined,
            endFrameDesc: keyframeBeats.end ?? shotLegacy?.endFrameDesc ?? undefined,
            duration: effectiveDuration,
            // Only the characters that are actually in THIS shot. Passing
            // every character with a reference sheet made the prompt claim
            // "3 people in the frame" for a shot with one.
            characters: batchCharsWithRefs
              .filter((c) => motionContext.includes(c.name))
              .map((c) => ({
                name: c.name,
                visualHint: c.visualHint,
              })),
            compositionGuide: shot.compositionGuide,
            dialogues: dialogueList.length > 0 ? dialogueList : undefined,
            soundDesign: shot.soundDesign,
            scene: sceneContract.scene
              ? {
                  ...sceneContract.scene,
                  previousSceneTitle: sceneContract.previousSceneTitle,
                  shotSceneDescription: sceneContract.shotSceneDescription,
                }
              : null,
            slotContents: videoSlots,
          });
        }
        await db.update(shots).set({ videoPrompt }).where(eq(shots.id, shot.id));
        console.log(`[BatchVideoPrompt] Shot ${shot.sequence} done (${((Date.now() - shotStart) / 1000).toFixed(1)}s, ${visionFrames.length} frames)`);
        return { shotId: shot.id, status: "ok" };
      } catch (err) {
        console.error(`[BatchVideoPrompt] Shot ${shot.sequence} failed:`, err);
        return { shotId: shot.id, status: "error" };
      }
    }
  );

  const okCount = results.filter((r) => r.status === "ok").length;
  const errCount = results.filter((r) => r.status === "error").length;
  console.log(`[BatchVideoPrompt] Done: ${okCount} ok, ${errCount} errors, total ${((Date.now() - bvpStartTime) / 1000).toFixed(1)}s`);
  return NextResponse.json({ results, status: "ok" });
}

// --- ai_optimize_text: use AI to optimize a text field ---

async function handleAiOptimizeText(
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const originalText = payload?.originalText as string;
  const instruction = payload?.instruction as string;
  const images = (payload?.images as string[] | undefined) || [];

  if (!originalText || !instruction) {
    return NextResponse.json({ error: "Missing originalText or instruction" }, { status: 400 });
  }
  if (!modelConfig?.text) {
    return NextResponse.json({ error: "No text model configured" }, { status: 400 });
  }

  const systemPrompt = images.length > 0
    ? `你是一位专业的AI动画内容优化专家。用户会给你一段原始文本、当前生成的图片以及优化指令。请仔细观察图片中的不合理之处（如比例失调、角色错位、风格不一致、细节缺失等），结合优化指令重写原始文本。
规则：
- 只输出优化后的文本，不要添加任何解释、前言或标记
- 保持原文的语言（中文输入→中文输出）
- 保持原文的整体结构和用途
- 必须分析图片中存在的问题，并在优化后的文本中明确修复这些问题
- 例如：如果图片中儿童被画得跟成人一样大，优化文本要强调"儿童身高约110cm，明显矮于成人"
- 例如：如果角色服装与原文不符，优化文本要更明确地描述服装细节`
    : `你是一位专业的AI动画内容优化专家。用户会给你一段原始文本和优化指令，请根据指令优化原始文本。
规则：
- 只输出优化后的文本，不要添加任何解释、前言或标记
- 保持原文的语言（中文输入→中文输出）
- 保持原文的整体结构和用途
- 根据优化指令做针对性改进`;

  // Use vision-capable text provider when images present
  if (images.length > 0) {
    const ai = resolveAIProvider(modelConfig);
    const result = await ai.generateText(
      `原始文本：\n${originalText}\n\n优化指令：\n${instruction}\n\n请观察上方图片中的问题，结合指令输出优化后的文本：`,
      {
        systemPrompt,
        images,
        temperature: 0.7,
      }
    );
    return NextResponse.json({ optimizedText: result.trim() });
  }

  const model = createLanguageModel(modelConfig.text);
  const { text } = await generateLongText({
    model,
    system: systemPrompt,
    prompt: `原始文本：
${originalText}

优化指令：
${instruction}

请输出优化后的文本：`,
  });

  return NextResponse.json({ optimizedText: text.trim() });
}

// --- batch_ref_image_generate: generate all pending reference images across shots ---

async function handleBatchRefImageGenerate(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  const batchVersionId = payload?.versionId as string | undefined;
  const shotWhereConditions = [eq(shots.projectId, projectId)];
  if (batchVersionId) shotWhereConditions.push(eq(shots.versionId, batchVersionId));
  if (episodeId) shotWhereConditions.push(eq(shots.episodeId, episodeId));

  const allShots = await db
    .select()
    .from(shots)
    .where(and(...shotWhereConditions))
    .orderBy(asc(shots.sequence));

  const versionedUploadDir = batchVersionId
    ? await getVersionedUploadDir(batchVersionId)
    : process.env.UPLOAD_DIR || "./uploads";

  const imageProvider = resolveImageProvider(modelConfig, versionedUploadDir);

  const results: Array<{
    shotId: string;
    sequence: number;
    generated: number;
    failed: number;
  }> = [];

  const allShotsLegacy = await loadShotLegacyViewsBatch(allShots.map((s) => s.id));
  for (const shot of allShots) {
    const refImages = allShotsLegacy.get(shot.id)?.referenceImages ?? [];
    const pending = refImages.filter((r) => r.status === "pending" && r.prompt.trim());

    if (pending.length === 0) {
      results.push({ shotId: shot.id, sequence: shot.sequence, generated: 0, failed: 0 });
      continue;
    }

    let generated = 0;
    let failed = 0;

    for (const entry of pending) {
      try {
        const batchRatio = (payload?.ratio as string) || "16:9";
        const batchImageOpts = ratioToImageOpts(batchRatio);

        // Scene-only: do NOT inject character references. Scene frames are
        // pure environments; character consistency is handled at the video
        // generation step via Seedance 2 multi-reference mode.
        const imagePath = await imageProvider.generateImage(entry.prompt, {
          quality: "hd",
          ...batchImageOpts,
        });
        await insertAssetVersion({
          shotId: shot.id, type: "reference", sequenceInType: entry.sequenceInType,
          prompt: entry.prompt, fileUrl: imagePath, status: "completed",
          characters: entry.characters ?? undefined,
        });
        generated++;
        console.log(`[BatchRefImage] Shot ${shot.sequence}: generated ref image "${entry.id}"`);
      } catch (err) {
        failed++;
        console.warn(`[BatchRefImage] Shot ${shot.sequence}: failed ref image "${entry.id}":`, err);
      }
    }

    results.push({ shotId: shot.id, sequence: shot.sequence, generated, failed });
  }

  return NextResponse.json({ results });
}

// --- single_ref_image_generate: generate or regenerate a single reference image ---

async function handleSingleRefImageGenerate(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const shotId = payload?.shotId as string;
  const refImageId = payload?.refImageId as string;

  if (!shotId || !refImageId) {
    return NextResponse.json({ error: "Missing shotId or refImageId" }, { status: 400 });
  }
  if (!modelConfig?.image) {
    return NextResponse.json({ error: "No image model configured" }, { status: 400 });
  }

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId));
  if (!shot) {
    return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  }

  const shotView = await loadShotLegacyView(shot.id);
  const refImages = shotView.referenceImages;
  const entry = refImages.find((r) => r.id === refImageId);
  if (!entry) {
    return NextResponse.json({ error: "Reference image not found" }, { status: 404 });
  }
  if (!entry.prompt.trim()) {
    return NextResponse.json({ error: "No prompt provided" }, { status: 400 });
  }

  console.log(`[SingleRefImage] Shot ${shot.sequence}: generating scene-only ref image "${refImageId}"`);

  const ratio = (payload?.ratio as string) || "16:9";
  const imgOpts = ratioToImageOpts(ratio);
  const imageProvider = resolveImageProvider(modelConfig);

  try {
    // Scene-only: do NOT inject character references here.
    const imagePath = await imageProvider.generateImage(entry.prompt, {
      quality: "hd",
      ...imgOpts,
    });

    await insertAssetVersion({
      shotId, type: "reference", sequenceInType: entry.sequenceInType,
      prompt: entry.prompt, fileUrl: imagePath, status: "completed",
      characters: entry.characters ?? undefined,
    });

    return NextResponse.json({ ok: true, imagePath });
  } catch (err) {
    return NextResponse.json({ error: `Generation failed: ${err}` }, { status: 500 });
  }
}

// --- generate_ref_prompts: AI generates 1-4 reference image prompts per shot ---

async function handleGenerateRefPrompts(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  // === 智能体路由 ===
  const refBoundAgent = await findBoundAgent(projectId, "ref_image_prompts");
  if (refBoundAgent) {
    const refVersionId = payload?.versionId as string | undefined;
    const refWhereConds = [eq(shots.projectId, projectId)];
    if (refVersionId) refWhereConds.push(eq(shots.versionId, refVersionId));
    if (episodeId) refWhereConds.push(eq(shots.episodeId, episodeId));
    const refAgentShots = await db.select().from(shots).where(and(...refWhereConds)).orderBy(asc(shots.sequence));
    if (refAgentShots.length === 0) {
      return NextResponse.json({ error: "没有分镜数据，请先生成分镜" }, { status: 400 });
    }
    const refAgentChars = await getEpisodeCharacters(projectId, episodeId);
    const refPrompt = JSON.stringify({
      shots: refAgentShots.map((s) => ({
        sequence: s.sequence,
        sceneDescription: s.prompt,
        motionScript: s.motionScript,
        cameraDirection: s.cameraDirection,
        duration: s.duration,
      })),
      characters: refAgentChars.map((c) => ({ name: c.name, description: c.description, visualHint: c.visualHint })),
    }, null, 2);

    const agentResult = await callAndValidateAgent(refBoundAgent, "ref_image_prompts", refPrompt);
    if (agentResult instanceof NextResponse) return agentResult;

    try {
      const refParsed = JSON.parse(extractJSON(agentResult.text)) as Array<Record<string, unknown>>;
      if (!Array.isArray(refParsed)) {
        return NextResponse.json({ error: "智能体必须返回 JSON 数组格式的参考图提示词" }, { status: 422 });
      }

      let savedCount = 0;
      console.log(`[RefImagePrompts Agent] Parsed ${refParsed.length} entries, keys: ${refParsed[0] ? Object.keys(refParsed[0]).join(",") : "empty"}`);
      for (const entry of refParsed) {
        const seq = (entry.sequence as number) ?? (entry.shotSequence as number) ?? 0;
        const shot = refAgentShots.find((s) => s.sequence === seq);
        if (!shot) { console.log(`[RefImagePrompts Agent] No shot found for seq=${seq}`); continue; }

        const scenes = (entry.scenes || entry.prompts || []) as Array<Record<string, unknown>>;
        const chars = Array.isArray(entry.characters) ? entry.characters as string[] : [];
        console.log(`[RefImagePrompts Agent] seq=${seq}, scenes=${scenes.length}, chars=${chars.length}`);

        for (let i = 0; i < scenes.length; i++) {
          const scene = scenes[i];
          const prompt = (scene.prompt || scene as unknown as string || "") as string;
          const name = (scene.name || `scene_${i}`) as string;
          if (prompt && typeof prompt === "string") {
            await insertAssetVersion({
              shotId: shot.id,
              type: "reference",
              sequenceInType: i,
              prompt,
              status: "pending",
              characters: chars,
              meta: { sceneName: name },
            });
            savedCount++;
          }
        }
      }
      console.log(`[RefImagePrompts Agent] Saved ${savedCount} reference prompts`);
      return NextResponse.json({ updatedCount: refParsed.length, totalShots: refAgentShots.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ error: `智能体参考图提示词解析失败: ${msg}` }, { status: 422 });
    }
  }
  // === 智能体路由结束 ===

  if (!modelConfig?.text) {
    return NextResponse.json({ error: "No text model configured" }, { status: 400 });
  }

  const batchVersionId = payload?.versionId as string | undefined;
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

  // Fallback: if the strict version filter returns empty (e.g. stale
  // selectedVersionId on the client), retry without version — use the
  // shots that actually exist for this project+episode.
  if (allShots.length === 0 && batchVersionId) {
    console.warn(`[GenerateRefPrompts] strict filter empty (versionId=${batchVersionId}), falling back to no-version filter`);
    allShots = await db
      .select()
      .from(shots)
      .where(buildWhere(false))
      .orderBy(asc(shots.sequence));
  }

  if (allShots.length === 0) {
    return NextResponse.json({ error: "No shots found" }, { status: 400 });
  }

  const projectCharacters = await getEpisodeCharacters(projectId, episodeId);

  // Get visual style from script — parse the fixed machine-readable meta block
  // (see src/lib/ai/prompts/script-generate.ts VISUAL STYLE section)
  const scriptSource = episodeId
    ? await db.select({ script: episodes.script }).from(episodes).where(eq(episodes.id, episodeId))
    : await db.select({ script: projects.script }).from(projects).where(eq(projects.id, projectId));
  const script = scriptSource[0]?.script || "";

  const pickField = (label: string): string => {
    const re = new RegExp(`${label}[：:]\\s*(.+?)(?:\\n|$)`);
    const m = script.match(re);
    return m?.[1]?.trim() || "";
  };
  const metaVisualStyle = pickField("视觉风格") || pickField("Visual Style");
  const metaColorTone = pickField("色彩基调");
  const metaEra = pickField("时代美学");
  const metaMood = pickField("氛围情绪");
  const metaRatio = pickField("画幅比例");
  // 参考导演 is intentionally NOT injected into visualStyle anymore —
  // it carries real person names that trigger content filters at both
  // the text LLM (400) and the image API (400 invalid_request_error).

  const visualStyle = [
    metaVisualStyle,
    metaColorTone && `色彩基调：${metaColorTone}`,
    metaEra && `时代美学：${metaEra}`,
    metaMood && `氛围情绪：${metaMood}`,
    metaRatio && `画幅比例：${metaRatio}`,
  ].filter(Boolean).join("；");

  // Load character relationships — drives on-screen interaction framing
  // when scene frames plan out the space for enemies / allies.
  const refRelations = await db
    .select()
    .from(characterRelations)
    .where(eq(characterRelations.projectId, projectId));
  let refRelationsText = "";
  if (refRelations.length > 0) {
    refRelationsText = "\n\n## 角色关系（必须用于决定场景空间规划）\n";
    for (const rel of refRelations) {
      const charA = projectCharacters.find((c) => c.id === rel.characterAId);
      const charB = projectCharacters.find((c) => c.id === rel.characterBId);
      if (charA && charB) {
        refRelationsText += `- ${charA.name} ↔ ${charB.name}：${rel.relationType}${rel.description ? `（${rel.description}）` : ""}\n`;
      }
    }
    refRelationsText += `
**关系驱动场景规划规则**：
- **敌对**：场景需要有明确的对峙空间轴线——两个站位点之间留出视觉通道。
- **友好/父女/师徒**：场景留出并肩站位的空间。
- 这些只影响场景帧的空间布局（景别/构图/空间轴线），场景帧本身**仍然不画任何人物**。
`;
  }

  const textProvider = resolveAIProvider(modelConfig);
  const refImageSystem = await resolvePrompt("ref_image_prompts", { userId, projectId });
  const { deleteAssetsByType } = await import("@/lib/shot-asset-utils");

  // Batch generation strategy — each LLM call receives a chunk of 8
  // consecutive shots so the AI can maintain narrative continuity across
  // them (lighting evolution, spatial flow, prop reuse). Batches run
  // SEQUENTIALLY so each batch can see the previous batch's last shot as
  // continuity context. Concurrent per-shot calls broke story coherence —
  // each shot got a near-duplicate "intro scene" from the LLM.
  const total = allShots.length;
  const BATCH_SIZE = 8;
  const batches: typeof allShots[] = [];
  for (let i = 0; i < allShots.length; i += BATCH_SIZE) {
    batches.push(allShots.slice(i, i + BATCH_SIZE));
  }
  console.log(`[GenerateRefPrompts] Starting sequential batched generation: ${batches.length} batch(es) of up to ${BATCH_SIZE} shots, total ${total}`);

  let updatedCount = 0;
  const failed: Array<{ seq: number; err: string }> = [];
  let previousBatchTail: { sequence: number; sceneName?: string; prompt: string } | null = null;

  for (let bi = 0; bi < batches.length; bi++) {
    const batch = batches[bi];
    const batchStart = Date.now();
    try {
      const baseRefRequest = buildRefImagePromptsRequest(
        batch.map((s) => ({
          sequence: s.sequence,
          prompt: s.prompt || "",
          motionScript: s.motionScript,
          cameraDirection: s.cameraDirection,
          duration: s.duration,
        })),
        projectCharacters.map((c) => ({ name: c.name, description: c.description })),
        visualStyle
      );

      let promptRequest = refRelationsText
        ? baseRefRequest + refRelationsText
        : baseRefRequest;

      // Continuity context from the last shot of the previous batch.
      if (previousBatchTail) {
        promptRequest += `\n\n## 剧情连续性上下文\n本批次的镜头 ${batch[0].sequence} 紧接上一批次镜头 ${previousBatchTail.sequence} 之后。上一个镜头的结束场景是"${previousBatchTail.sceneName || "未命名"}"：${previousBatchTail.prompt.slice(0, 160)}...\n请让本批次第一个镜头的场景在空间/光线/色调上与之自然衔接，避免突兀重置到"起始场景"风格。`;
      }

      const result = await textProvider.generateText(promptRequest, {
        systemPrompt: refImageSystem,
        temperature: 0.7,
      });

      const jsonMatch = result.match(/\[[\s\S]*\]/);
      if (!jsonMatch) {
        throw new Error(`Batch ${bi + 1}: invalid JSON response`);
      }
      const parsed = JSON.parse(jsonMatch[0]) as Array<{
        shotSequence: number;
        characters?: string[];
        scenes?: Array<{ name: string; prompt: string }>;
        prompts?: string[]; // legacy shape
      }>;

      let batchUpdated = 0;
      let lastEntryForContinuity: { sequence: number; sceneName?: string; prompt: string } | null = null;
      for (const shot of batch) {
        try {
          const entry = parsed.find((e) => e.shotSequence === shot.sequence);
          if (!entry) {
            console.warn(`[GenerateRefPrompts] batch ${bi + 1}: shot ${shot.sequence} missing from LLM output`);
            failed.push({ seq: shot.sequence, err: "missing from batch output" });
            continue;
          }

          // Normalize: accept new { scenes: [{name, prompt}] } or legacy
          // { prompts: [string] } format.
          let sceneList: Array<{ name: string; prompt: string }> = [];
          if (Array.isArray(entry.scenes) && entry.scenes.length > 0) {
            sceneList = entry.scenes.filter((s) => s && typeof s.prompt === "string" && s.prompt.trim());
          } else if (Array.isArray(entry.prompts) && entry.prompts.length > 0) {
            sceneList = entry.prompts.map((p, i) => ({ name: `场景 ${i + 1}`, prompt: p }));
          }
          if (sceneList.length === 0) {
            failed.push({ seq: shot.sequence, err: "empty scenes/prompts" });
            continue;
          }

          const shotCharacters = Array.isArray(entry.characters) ? entry.characters : [];
          if (shotCharacters.length === 0) {
            console.warn(`[GenerateRefPrompts] Shot ${shot.sequence}: AI did not emit 'characters' field`);
          }
          await deleteAssetsByType(shot.id, "reference");
          for (let pi = 0; pi < sceneList.length; pi++) {
            const scene = sceneList[pi];
            await insertAssetVersion({
              shotId: shot.id,
              type: "reference",
              sequenceInType: pi,
              prompt: scene.prompt,
              status: "pending",
              characters: shotCharacters,
              meta: { sceneName: scene.name || `场景 ${pi + 1}` },
            });
          }
          updatedCount++;
          batchUpdated++;
          // Track the last successfully parsed shot in this batch — fed
          // into the next batch as continuity context.
          const lastScene = sceneList[sceneList.length - 1];
          lastEntryForContinuity = {
            sequence: shot.sequence,
            sceneName: lastScene.name,
            prompt: lastScene.prompt,
          };
        } catch (shotErr) {
          failed.push({ seq: shot.sequence, err: String(shotErr) });
        }
      }
      if (lastEntryForContinuity) previousBatchTail = lastEntryForContinuity;
      const elapsed = ((Date.now() - batchStart) / 1000).toFixed(1);
      console.log(`[GenerateRefPrompts] ✓ batch ${bi + 1}/${batches.length} (${batch[0].sequence}..${batch[batch.length - 1].sequence}): ${batchUpdated}/${batch.length} shots in ${elapsed}s`);
    } catch (err) {
      const elapsed = ((Date.now() - batchStart) / 1000).toFixed(1);
      console.warn(`[GenerateRefPrompts] ✗ batch ${bi + 1}/${batches.length} failed in ${elapsed}s: ${String(err)}`);
      for (const shot of batch) failed.push({ seq: shot.sequence, err: String(err) });
    }
  }

  if (failed.length > 0) {
    console.warn(`[GenerateRefPrompts] ${failed.length} shots failed:`, failed);
  }
  console.log(`[GenerateRefPrompts] Updated ${updatedCount}/${total} shots (sequential batched)`);
  return NextResponse.json({ updatedCount, totalShots: total });
}

// --- single_ref_image_generate_all: generate all pending ref images for one shot ---

async function handleSingleShotRefImageGenerateAll(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig
) {
  const shotId = payload?.shotId as string;
  if (!shotId) return NextResponse.json({ error: "No shotId" }, { status: 400 });
  if (!modelConfig?.image) return NextResponse.json({ error: "No image model" }, { status: 400 });

  const [shot] = await db.select().from(shots).where(eq(shots.id, shotId));
  if (!shot) return NextResponse.json({ error: "Shot not found" }, { status: 404 });
  const shotView = await loadShotLegacyView(shot.id);

  const refImages = shotView.referenceImages;
  const pending = refImages.filter((r) => r.status === "pending" && r.prompt.trim());
  if (pending.length === 0) {
    return NextResponse.json({ message: "No pending ref images", generated: 0 });
  }

  // Scope characters to the shot's episode (or fall back to project-wide if shot has no episode)
  const projectCharacters = await getEpisodeCharacters(projectId, shot.episodeId);
  const charsWithRefs = projectCharacters.filter((c) => !!c.referenceImage);

  // Use pre-stored character names from ref prompt generation (no AI matching needed)
  const storedCharNames = pending[0]?.characters || [];
  const relevantChars = storedCharNames.length > 0
    ? charsWithRefs.filter((c) => storedCharNames.includes(c.name))
    : charsWithRefs.slice(0, 3); // fallback for legacy data without characters field
  const charRefsForShot = relevantChars.map((c) => c.referenceImage as string);

  // Build character mapping prompt prefix
  const promptPrefix = buildCharMappingPrefix(relevantChars);

  console.log(`[RefImageGenAll] Shot ${shot.sequence}: using ${relevantChars.length} chars: ${relevantChars.map(c => c.name).join(", ")}`);

  const ratio = (payload?.ratio as string) || "16:9";
  const imgOpts = ratioToImageOpts(ratio);
  const imageProvider = resolveImageProvider(modelConfig);

  let generated = 0;
  for (const entry of pending) {
    try {
      const fullPrompt = promptPrefix + entry.prompt;
      const imagePath = await imageProvider.generateImage(fullPrompt, {
        quality: "hd",
        ...imgOpts,
        referenceImages: charRefsForShot,
      });
      await insertAssetVersion({
        shotId, type: "reference", sequenceInType: entry.sequenceInType,
        prompt: entry.prompt, fileUrl: imagePath, status: "completed",
        characters: entry.characters ?? undefined,
      });
      generated++;
      console.log(`[RefImageGenAll] Shot ${shot.sequence}: generated ref "${entry.id}"`);
    } catch (err) {
      console.warn(`[RefImageGenAll] Shot ${shot.sequence} ref ${entry.id} failed:`, err);
    }
  }

  return NextResponse.json({ generated, total: pending.length });
}

// --- generate_keyframe_prompts: synchronous batch — AI generates first/last
// frame prompts for all shots in one call, writes them into shot_assets ---

async function handleGenerateKeyframePrompts(
  projectId: string,
  userId: string,
  payload?: Record<string, unknown>,
  modelConfig?: ModelConfig,
  episodeId?: string
) {
  // === 智能体路由 ===
  const kpBoundAgent = await findBoundAgent(projectId, "keyframe_prompts");
  if (kpBoundAgent) {
    // Build prompt from shots data (same info as built-in pipeline)
    const batchVersionId = payload?.versionId as string | undefined;
    const kpWhereConds = [eq(shots.projectId, projectId)];
    if (batchVersionId) kpWhereConds.push(eq(shots.versionId, batchVersionId));
    if (episodeId) kpWhereConds.push(eq(shots.episodeId, episodeId));
    const kpAgentShots = await db.select().from(shots).where(and(...kpWhereConds)).orderBy(asc(shots.sequence));
    if (kpAgentShots.length === 0) {
      return NextResponse.json({ error: "没有分镜数据，请先生成分镜" }, { status: 400 });
    }
    const kpAgentChars = await getEpisodeCharacters(projectId, episodeId);
    const kpPrompt = JSON.stringify({
      shots: kpAgentShots.map((s) => ({
        sequence: s.sequence,
        sceneDescription: s.prompt,
        motionScript: s.motionScript,
        cameraDirection: s.cameraDirection,
        duration: s.duration,
      })),
      characters: kpAgentChars.map((c) => ({ name: c.name, description: c.description, visualHint: c.visualHint })),
    }, null, 2);

    const agentResult = await callAndValidateAgent(kpBoundAgent, "keyframe_prompts", kpPrompt);
    if (agentResult instanceof NextResponse) return agentResult;

    // Parse agent output — must be JSON array
    try {
      const kpParsed = JSON.parse(extractJSON(agentResult.text)) as Array<Record<string, unknown>>;
      if (!Array.isArray(kpParsed)) {
        return NextResponse.json({ error: "智能体必须返回 JSON 数组格式的首尾帧提示词" }, { status: 422 });
      }

      let savedCount = 0;
      for (const entry of kpParsed) {
        const seq = (entry.sequence as number) ?? (entry.shotSequence as number) ?? 0;
        const shot = kpAgentShots.find((s) => s.sequence === seq);
        if (!shot) continue;

        const startFrame = (entry.startFrame || (entry.prompts as string[])?.[0] || "") as string;
        const endFrame = (entry.endFrame || (entry.prompts as string[])?.[1] || "") as string;
        const chars = Array.isArray(entry.characters) ? entry.characters as string[] : [];

        if (startFrame) {
          await insertAssetVersion({ shotId: shot.id, type: "first_frame", sequenceInType: 0, prompt: startFrame, status: "pending", characters: chars });
          savedCount++;
        }
        if (endFrame) {
          await insertAssetVersion({ shotId: shot.id, type: "last_frame", sequenceInType: 0, prompt: endFrame, status: "pending", characters: chars });
          savedCount++;
        }
      }
      console.log(`[KeyframePrompts Agent] Saved ${savedCount} assets from ${kpParsed.length} shots`);
      return NextResponse.json({ updatedCount: kpParsed.length, totalShots: kpAgentShots.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json({ error: `智能体首尾帧提示词解析失败: ${msg}` }, { status: 422 });
    }
  }
  // === 智能体路由结束 ===

  // ── Async mode ──
  // One LLM call per shot: a full episode is hundreds of calls and well over
  // an hour of work. Running it inside the HTTP request means any client
  // timeout kills the whole run, so it becomes a background task instead.
  if (payload?.async === true) {
    const task = await enqueueTask({
      type: "keyframe_prompt_generate",
      projectId,
      episodeId,
      dedupe: true,
      // Prompt tasks run before render tasks: rendering a frame without its
      // prompt wastes GPU time and queues behind hundreds of other renders.
      priority: 10,
      payload: {
        projectId,
        userId,
        episodeId,
        versionId: payload?.versionId as string | undefined,
        overwrite: payload?.overwrite === true,
        // Optional: limit the run to specific shots (sample / spot re-render).
        shotIds: Array.isArray(payload?.shotIds)
          ? (payload?.shotIds as string[]).filter(Boolean)
          : undefined,
      },
    });
    console.log(`[GenerateKeyframePrompts] Queued keyframe_prompt_generate task ${task.id}`);
    return NextResponse.json({ mode: "async", taskId: task.id }, { status: 202 });
  }

  try {
    const result = await generateKeyframePrompts({
      projectId,
      userId,
      episodeId,
      versionId: payload?.versionId as string | undefined,
      overwrite: payload?.overwrite === true,
      modelConfig,
    });
    return NextResponse.json({
      updatedCount: result.updatedCount,
      totalShots: result.totalShots,
      skipped: result.skipped,
      failed: result.failed,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[GenerateKeyframePrompts] Error:`, msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
