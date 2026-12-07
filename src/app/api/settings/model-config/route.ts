import { NextResponse } from "next/server";
import { getUserIdFromRequest } from "@/lib/get-user-id";
import {
  loadStoredModelSettings,
  saveStoredModelSettings,
} from "@/lib/ai/server-model-config";

/**
 * Shared slot for the server-side model configuration.
 *
 * This app runs as a single-user local install, so every browser shares one
 * configuration. Keeping it in one slot is what makes the setup follow the
 * user across devices (the browser fingerprint differs per device).
 */
const SHARED_USER_ID = "";

export async function GET(request: Request) {
  const userId = getUserIdFromRequest(request);
  const own = await loadStoredModelSettings(userId);
  const settings = own ?? (await loadStoredModelSettings(SHARED_USER_ID));
  return NextResponse.json({ settings });
}

export async function PUT(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "invalid body" }, { status: 400 });
  }

  const providers = Array.isArray(body.providers) ? body.providers : [];
  await saveStoredModelSettings(SHARED_USER_ID, {
    providers,
    defaultTextModel: body.defaultTextModel ?? null,
    defaultImageModel: body.defaultImageModel ?? null,
    defaultVideoModel: body.defaultVideoModel ?? null,
  });

  return NextResponse.json({ ok: true });
}
