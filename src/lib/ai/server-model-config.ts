import path from "node:path";
import { db } from "@/lib/db";
import { userModelSettings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import type { ModelConfigPayload } from "@/lib/ai/provider-factory";

/**
 * Server-side model configuration.
 *
 * The provider configuration (including API keys and ComfyUI workflow
 * templates) is edited in the browser and kept in localStorage. This module
 * mirrors it into SQLite so that:
 *   - the configuration follows the user across devices,
 *   - server-side code can resolve a provider without the client sending it
 *     in every request body.
 */

export interface StoredModelSettings {
  providers: unknown[];
  defaultTextModel: unknown | null;
  defaultImageModel: unknown | null;
  defaultVideoModel: unknown | null;
}

/** Read the stored configuration for a user (null when nothing stored yet). */
export async function loadStoredModelSettings(
  userId: string,
): Promise<StoredModelSettings | null> {
  const row = await db
    .select()
    .from(userModelSettings)
    .where(eq(userModelSettings.userId, userId))
    .limit(1);

  const record = row[0];
  if (!record) return null;

  try {
    const parsed = JSON.parse(record.payload) as StoredModelSettings;
    return {
      providers: Array.isArray(parsed.providers) ? parsed.providers : [],
      defaultTextModel: parsed.defaultTextModel ?? null,
      defaultImageModel: parsed.defaultImageModel ?? null,
      defaultVideoModel: parsed.defaultVideoModel ?? null,
    };
  } catch {
    console.warn("[ModelSettings] stored payload is not valid JSON, ignoring it");
    return null;
  }
}

/** Persist the configuration for a user (upsert). */
export async function saveStoredModelSettings(
  userId: string,
  settings: StoredModelSettings,
): Promise<void> {
  const payload = JSON.stringify(settings);
  const existing = await db
    .select({ id: userModelSettings.userId })
    .from(userModelSettings)
    .where(eq(userModelSettings.userId, userId))
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(userModelSettings)
      .set({ payload, updatedAt: new Date() })
      .where(eq(userModelSettings.userId, userId));
    return;
  }

  await db.insert(userModelSettings).values({ userId, payload, updatedAt: new Date() });
}

function resolveRef(
  state: StoredModelSettings,
  ref: unknown,
): ModelConfigPayload["text"] {
  if (!ref || typeof ref !== "object") return null;
  const modelRef = ref as { providerId?: string; modelId?: string };
  const providers = state.providers as Array<Record<string, unknown>>;
  const provider = providers.find((p) => p.id === modelRef.providerId);
  if (!provider) return null;
  return {
    protocol: String(provider.protocol ?? "openai"),
    baseUrl: String(provider.baseUrl ?? ""),
    apiKey: String(provider.apiKey ?? ""),
    secretKey: provider.secretKey ? String(provider.secretKey) : undefined,
    modelId: String(modelRef.modelId ?? ""),
    workflow: provider.workflow ? String(provider.workflow) : undefined,
    workflowVideo: provider.workflowVideo ? String(provider.workflowVideo) : undefined,
  };
}

/**
 * Build the per-capability model configuration from a stored state.
 *
 * Pure function so it can be unit tested without a database.
 */
export function modelConfigFromState(
  state: StoredModelSettings,
): ModelConfigPayload {
  return {
    text: resolveRef(state, state.defaultTextModel),
    image: resolveRef(state, state.defaultImageModel),
    video: resolveRef(state, state.defaultVideoModel),
  };
}

/**
 * Resolve the model configuration stored on the server.
 *
 * Used as a fallback when a request does not carry a modelConfig (for example
 * an API call from another device or a script).
 */
export async function resolveStoredModelConfig(
  userId: string,
): Promise<ModelConfigPayload | null> {
  const state =
    (await loadStoredModelSettings(userId)) ??
    (await loadStoredModelSettings(""));
  if (!state) return null;
  const config = modelConfigFromState(state);
  await warnOnWorkflowDrift(config);
  return config;
}

/**
 * The stored ComfyUI workflow is a SNAPSHOT of the template file. When the
 * template is improved (8bit model, fewer steps) but the saved copy is not,
 * every render silently keeps using the old settings — which is exactly
 * what happened here: the templates said Q8_0/4 steps while the database
 * still said Q4_K_M/25 steps.
 *
 * This does not change the behaviour (the saved copy is the user's own
 * setting), it only makes the drift visible.
 */
async function warnOnWorkflowDrift(config: ModelConfigPayload): Promise<void> {
  const checks: Array<{ template: string; workflow?: string }> = [
    {
      template: "templates/comfyui/qwen-image-2.1-turbo-ref.json",
      workflow: config.image?.workflow,
    },
  ];
  for (const check of checks) {
    if (!check.workflow) continue;
    try {
      const { readFile } = await import("node:fs/promises");
      const template = await readFile(
        path.join(process.cwd(), check.template),
        "utf8",
      );
      if (template.trim() === check.workflow.trim()) continue;
      const pick = (s: string) =>
        [
          ...new Set(
            s.match(/"unet_name":\s*"[^"]+"|"steps":\s*\d+/g) ?? [],
          ),
        ].join(", ");
      console.warn(
        `[model-config] stored workflow differs from ${check.template} (`,
        `stored: ${pick(check.workflow)} | template: ${pick(template)})`,
      );
    } catch {
      // Template file missing — nothing to compare against.
    }
  }
}

/**
 * Fill in missing ComfyUI workflow templates from the stored configuration.
 *
 * The browser sends its own provider configuration in the request body. If
 * that copy is stale — or a client forgets the workflow field — the server
 * would fail with "ComfyUI: no workflow template configured" even though the
 * server has a perfectly good template stored. The workflow template is a
 * server-side asset, so the stored copy is the fallback.
 */
export async function hydrateMissingWorkflows(
  modelConfig: ModelConfigPayload | undefined,
  userId: string,
): Promise<ModelConfigPayload | undefined> {
  if (!modelConfig) return modelConfig;

  const image = modelConfig.image;
  const video = modelConfig.video;
  const needsImage = image?.protocol === "comfyui" && !image.workflow;
  const needsVideo =
    video?.protocol === "comfyui" && !(video.workflowVideo || video.workflow);

  if (!needsImage && !needsVideo) return modelConfig;

  const stored = await resolveStoredModelConfig(userId);
  if (!stored) return modelConfig;

  const sameEndpoint = (
    a: { baseUrl?: string } | null | undefined,
    b: { baseUrl?: string } | null | undefined,
  ) => Boolean(a && b && a.baseUrl && b.baseUrl && a.baseUrl === b.baseUrl);

  return {
    ...modelConfig,
    image:
      needsImage && stored.image
        ? { ...image, workflow: image.workflow ?? stored.image.workflow }
        : image,
    video:
      needsVideo && stored.video
        ? {
            ...video,
            workflow: video.workflow ?? stored.video.workflow,
            workflowVideo:
              video.workflowVideo ??
              stored.video.workflowVideo ??
              stored.video.workflow,
          }
        : video,
  };
}
