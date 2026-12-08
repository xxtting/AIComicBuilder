import type { ModelConfigPayload } from "@/lib/ai/provider-factory";
import { resolveStoredModelConfig } from "@/lib/ai/server-model-config";

/**
 * Resolve the model configuration a background task should use.
 *
 * The task payload deliberately does NOT carry the provider config: it holds
 * API keys, and the tasks table would become a second plaintext copy of the
 * user's secrets. Instead the handler resolves the stored configuration at
 * run time.
 */
export async function resolveTaskModelConfig(payload: {
  modelConfig?: ModelConfigPayload;
  userId?: string;
}): Promise<ModelConfigPayload | undefined> {
  if (payload.modelConfig) return payload.modelConfig;
  if (payload.userId) {
    const stored = await resolveStoredModelConfig(payload.userId);
    if (stored) {
      return {
        text: stored.text ?? undefined,
        image: stored.image ?? undefined,
        video: stored.video ?? undefined,
      };
    }
  }
  return undefined;
}
