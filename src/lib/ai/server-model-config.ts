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
  return modelConfigFromState(state);
}
