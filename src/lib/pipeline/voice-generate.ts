import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { shots, dialogues, characters } from "@/lib/db/schema";
import { eq, and, inArray, asc } from "drizzle-orm";
import type { Task } from "@/lib/task-queue";
import { loadStoredModelSettings } from "@/lib/ai/server-model-config";
import { extractVoiceSummary } from "@/lib/voice-profile";
import { pickVoiceForCharacter, synthesizeSpeech } from "@/lib/tts/minimax-tts";

const uploadDir = process.env.UPLOAD_DIR || "./uploads";

/**
 * Generate the spoken audio for every dialogue line of a project.
 *
 * The mp3 files are written next to the project and stored on the dialogue
 * row (audioUrl), so the assembly step can lay them onto the timeline.
 */
export async function handleVoiceGenerate(task: Task) {
  const payload = task.payload as {
    projectId: string;
    episodeId?: string;
    shotIds?: string[];
    userId?: string;
  };

  const userId = payload.userId ?? "";
  // The settings are stored per user, but a workspace can also keep them
  // under an empty user id (single-user local setups). Try both.
  const settings =
    (await loadStoredModelSettings(userId)) ?? (await loadStoredModelSettings(""));
  const providers = (settings?.providers ?? []) as Array<{
    protocol?: string;
    baseUrl?: string;
    apiKey?: string;
  }>;
  const ttsProvider = providers.find(
    (p) => p.apiKey && /minimaxi|minimax/i.test(p.baseUrl ?? ""),
  );
  if (!ttsProvider) {
    throw new Error(
      "No MiniMax API key found for text-to-speech. Add a MiniMax text model in Settings first.",
    );
  }

  const conds = [eq(shots.projectId, payload.projectId)];
  if (payload.episodeId) conds.push(eq(shots.episodeId, payload.episodeId));
  if (payload.shotIds && payload.shotIds.length > 0) {
    conds.push(inArray(shots.id, payload.shotIds));
  }

  const rows = await db
    .select({
      dialogueId: dialogues.id,
      text: dialogues.text,
      audioUrl: dialogues.audioUrl,
      characterId: dialogues.characterId,
      characterName: characters.name,
      characterDescription: characters.description,
      performanceStyle: characters.performanceStyle,
    })
    .from(dialogues)
    .innerJoin(shots, eq(dialogues.shotId, shots.id))
    .innerJoin(characters, eq(dialogues.characterId, characters.id))
    .where(and(...conds))
    .orderBy(asc(shots.sequence), asc(dialogues.sequence));

  const outDir = path.resolve(uploadDir, "audio", payload.projectId);
  fs.mkdirSync(outDir, { recursive: true });

  let generated = 0;
  let skipped = 0;
  const failures: Array<{ id: string; error: string }> = [];

  for (const row of rows) {
    if (row.audioUrl && fs.existsSync(path.resolve(uploadDir, row.audioUrl))) {
      skipped++;
      continue;
    }
    const spoken = stripDirections(row.text);
    if (!spoken) {
      skipped++;
      continue;
    }
    const summary = extractVoiceSummary(row.performanceStyle);
    // Older characters have no voice profile yet: fall back to the gender
    // mentioned in their visual description.
    const profile = parseVoiceSummary(summary) ?? {
      gender: /女/.test(row.characterDescription ?? "") ? "女" : "男",
      ageRange: /十[五六七八九]|少年|少女/.test(row.characterDescription ?? "") ? "少年" : undefined,
      timbre: row.characterDescription?.slice(0, 40),
    };
    const voice = pickVoiceForCharacter(profile, row.characterId);
    const fileName = `${row.dialogueId}.mp3`;
    try {
      const result = await synthesizeSpeech({
        text: spoken,
        voice,
        apiKey: ttsProvider.apiKey as string,
        baseUrl: ttsProvider.baseUrl,
        outputPath: path.join(outDir, fileName),
      });
      await db
        .update(dialogues)
        .set({ audioUrl: `audio/${payload.projectId}/${fileName}` })
        .where(eq(dialogues.id, row.dialogueId));
      generated++;
      console.log(
        `[VoiceGenerate] ${row.characterName}: ${result.durationSeconds.toFixed(2)}s ${voice.voiceId}`,
      );
    } catch (err) {
      failures.push({
        id: row.dialogueId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  console.log(
    `[VoiceGenerate] ${payload.projectId}: ${generated} generated, ${skipped} skipped, ${failures.length} failed`,
  );
  return { generated, skipped, failed: failures.length };
}

/** Remove the performance directions before speaking the line. */
function stripDirections(text: string): string {
  return (text ?? "")
    .replace(/[（(][^）)]*[）)]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Best-effort structured read of the voice summary written by the character
 * extraction step ("15岁男声，沙哑偏低语速").
 */
function parseVoiceSummary(summary: string): {
  gender?: string;
  ageRange?: string;
  timbre?: string;
} | null {
  if (!summary) return null;
  const gender = /男/.test(summary) ? "男" : /女/.test(summary) ? "女" : undefined;
  const ageMatch = summary.match(/(\d{1,3})\s*岁/);
  const ageRange = ageMatch ? `${ageMatch[1]}岁` : /少年|少女|儿童|青年/.test(summary) ? "青年" : undefined;
  const timbre = summary
    .split(/[，,]/u)
    .map((p) => p.trim())
    .find((p) => p && !/岁/.test(p) && !/^(男|女)$/u.test(p));
  return { gender, ageRange, timbre };
}
