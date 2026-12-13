import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { characters } from "@/lib/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { assertProjectOwnership } from "@/lib/assert-project-ownership";
import { pickVoiceForCharacter } from "@/lib/tts/minimax-tts";
import { VOICE_BY_ID } from "@/lib/voice-catalog";
import { extractVoiceSummary, parseVoiceSummary } from "@/lib/voice-profile";

/**
 * Assign a voice to characters by their own voice profile (gender / age /
 * timbre). This is the same rule the TTS worker uses, so what the user sees
 * in the UI is what the audio actually uses.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: projectId } = await params;
  if (!(await assertProjectOwnership(request, projectId))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    characterIds?: string[];
  };
  const only = Array.isArray(body.characterIds) ? body.characterIds : null;

  const rows = only?.length
    ? await db
        .select()
        .from(characters)
        .where(
          and(eq(characters.projectId, projectId), inArray(characters.id, only)),
        )
    : await db.select().from(characters).where(eq(characters.projectId, projectId));

  const assigned = [];
  for (const row of rows) {
    const summary = extractVoiceSummary(row.performanceStyle);
    const profile = parseVoiceSummary(summary) ?? {
      gender: /女/.test(row.description ?? "") ? "女" : "男",
      ageRange: row.description?.match(/(\d{1,3})\s*岁/)?.[0],
      timbre: row.description?.slice(0, 40),
    };
    const picked = pickVoiceForCharacter(profile, row.id);
    const option = VOICE_BY_ID.get(picked.voiceId);
    await db
      .update(characters)
      .set({
        voiceId: picked.voiceId,
        voiceStyle: option?.label ?? null,
        voiceProvenance: `auto:${option?.bucket ?? "unknown"}`,
      })
      .where(eq(characters.id, row.id));
    assigned.push({
      id: row.id,
      name: row.name,
      voiceId: picked.voiceId,
      label: option?.label ?? picked.voiceId,
      bucket: option?.bucket ?? null,
    });
  }

  return NextResponse.json({ assigned });
}