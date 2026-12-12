/**
 * Scene helpers (场景工具).
 *
 * Ported from dramaclaw's models.build_scene_effective_prompt: a derived
 * scene stores only the delta against its base scene, and the effective
 * prompt is assembled at render time.
 */

export interface SceneLike {
  title: string;
  environmentPrompt: string;
  description: string;
  variantPrompt: string;
  variantId: string;
  timeOfDay: string;
  baseSceneId: string | null;
}

export interface SceneBaseLike {
  environmentPrompt: string;
  description: string;
}

/**
 * Build the prompt that describes the scene for a shot.
 *
 * Base scene + variant delta + time-of-day plate. Derived scenes keep only
 * the delta, so changing the base scene updates every derived one.
 */
export function buildSceneEffectivePrompt(
  scene: SceneLike,
  baseScene?: SceneBaseLike | null,
): string {
  const own =
    (scene.environmentPrompt || scene.description || "").trim();
  const variant = (scene.variantPrompt || "").trim();
  const variantId = (scene.variantId || "").trim();
  const timeOfDay = (scene.timeOfDay || "").trim();
  const baseSceneId = (scene.baseSceneId || "").trim();

  if (!baseSceneId) return own || (scene.title || "").trim();
  if (own && !variant && !timeOfDay) return own;

  const basePrompt = baseScene
    ? (baseScene.environmentPrompt || baseScene.description || "").trim()
    : "";

  const lines: string[] = [];
  if (basePrompt) lines.push("[基础场景]", basePrompt);
  else lines.push("[基础场景]", baseSceneId);
  if (variantId) lines.push("", `[变体] ${variantId}`);
  if (variant) lines.push("", "[变体增量]", variant);
  if (timeOfDay) {
    lines.push(
      "",
      "[时段]",
      `整体光照为${timeOfDay}时段；未声明改变的结构、陈设和材质继承基础场景。`,
    );
  }
  if (own && own !== basePrompt && !variant) {
    lines.push("", "[场景描述]", own);
  }
  return lines.join("\n").trim();
}

/** Filesystem-safe version of a scene name (the master plate lives in a directory). */
export function safeSceneDirName(name: string): string {
  return (name ?? "")
    .trim()
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 60);
}

/** Canonical relative path of the scene master plate (path-as-id). */
export function canonicalSceneMasterPath(sceneName: string): string {
  return `uploads/scenes/${safeSceneDirName(sceneName)}/master.png`;
}
