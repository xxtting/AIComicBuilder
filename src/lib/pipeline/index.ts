import { registerHandlers } from "@/lib/task-queue";

/**
 * Register the pipeline handlers with the task worker.
 *
 * Each handler is wrapped in a dynamic import on purpose: the worker starts
 * once (from instrumentation.ts) and then lives for the whole server
 * lifetime. A static import would pin the module version that existed at
 * boot, so a code change would only take effect after a server restart —
 * in development that means the task worker silently runs old code.
 * The dynamic import re-resolves the module on every call, so the worker
 * always executes the current implementation.
 */
export function registerPipelineHandlers() {
  registerHandlers({
    script_outline: async (task) => (await import("./script-outline")).handleScriptOutline(task),
    script_parse: async (task) => (await import("./script-parse")).handleScriptParse(task),
    character_extract: async (task) => (await import("./character-extract")).handleCharacterExtract(task),
    character_image: async (task) => (await import("./character-image")).handleCharacterImage(task),
    prop_extract: async (task) => (await import("./prop-extract")).handlePropExtract(task),
    prop_image: async (task) => (await import("./prop-image")).handlePropImage(task),
    scene_extract: async (task) => (await import("./scene-extract")).handleSceneExtract(task),
    scene_image: async (task) => (await import("./scene-image")).handleSceneImage(task),
    keyframe_prompt_generate: async (task) => (await import("./keyframe-prompts")).handleKeyframePromptGenerate(task),
    shot_split: async (task) => (await import("./shot-split")).handleShotSplit(task),
    frame_generate: async (task) => (await import("./frame-generate")).handleFrameGenerate(task),
    video_generate: async (task) => (await import("./video-generate")).handleVideoGenerate(task),
    voice_generate: async (task) => (await import("./voice-generate")).handleVoiceGenerate(task),
    video_assemble: async (task) => (await import("./video-assemble")).handleVideoAssemble(task),
  });
}
