import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { shots, dialogues, characters } from "@/lib/db/schema";
import { eq, and, inArray, asc } from "drizzle-orm";
import type { Task } from "@/lib/task-queue";
import { loadStoredModelSettings } from "@/lib/ai/server-model-config";
import { extractVoiceSummary } from "@/lib/voice-profile";
import {
  pickVoiceForCharacter,
  synthesizeSpeech,
  emotionToVoiceParams,
  SYSTEM_VOICES,
} from "@/lib/tts/minimax-tts";
import { isNarratorSpeaker } from "@/lib/dialogue-matching";

const uploadDir = process.env.UPLOAD_DIR || "./uploads";

/**
 * Generate the spoken audio for every dialogue line of a project.
 *
 * The mp3 files are written next to the project and stored on the dialogue
 * row (audioUrl), so the assembly step can lay them onto the timeline.
 */
/** Minimum gap between two TTS calls (MiniMax RPM quota). */
const TTS_MIN_INTERVAL_MS = Number(
  process.env.VOICE_MIN_INTERVAL_MS ?? 1200,
);

/** How many times a rate-limited line is retried. */
const TTS_MAX_ATTEMPTS = Number(process.env.VOICE_MAX_ATTEMPTS ?? 4);

function isRateLimited(message: string): boolean {
  return /rate limit|1002|RPM|too many requests/i.test(message);
}

/**
 * Call the TTS endpoint, spacing the calls out and retrying the lines the
 * provider rejected because of its rate limit.
 */
async function synthesizeWithBackoff(
  params: Parameters<typeof synthesizeSpeech>[0],
  minIntervalMs: number,
) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= TTS_MAX_ATTEMPTS; attempt++) {
    try {
      return await synthesizeSpeech(params);
    } catch (err) {
      lastError = err;
      const message = err instanceof Error ? err.message : String(err);
      if (!isRateLimited(message) || attempt === TTS_MAX_ATTEMPTS) {
        throw err;
      }
      // Linear-ish backoff: the quota refills per minute.
      const wait = Math.min(minIntervalMs * attempt * 2, 15000);
      console.warn(
        `[VoiceGenerate] rate limited (attempt ${attempt}/${TTS_MAX_ATTEMPTS}), retrying in ${wait}ms`,
      );
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastError;
}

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
      emotion: dialogues.emotion,
    })
    .from(dialogues)
    .innerJoin(shots, eq(dialogues.shotId, shots.id))
    .innerJoin(characters, eq(dialogues.characterId, characters.id))
    .where(and(...conds))
    .orderBy(asc(shots.sequence), asc(dialogues.sequence));

  const outDir = path.resolve(uploadDir, "audio", payload.projectId);
  fs.mkdirSync(outDir, { recursive: true });

  let generated = 0;
  // Keeps the calls apart in time so the provider's per-minute quota is
  // never hit. Without it a whole episode of dialogue fails at once.
  let lastCallAt = 0;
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
      ageRange: describeAge(row.characterDescription ?? ""),
      timbre: row.characterDescription?.slice(0, 40),
    };
    // Persist the voice choice on the character: the same character must
    // always speak with the same voice, even if the description changes.
    const [characterRow] = await db
      .select()
      .from(characters)
      .where(eq(characters.id, row.characterId));
    // The narrator is nobody on screen - it always gets its own voice so
    // it can never collide with a character.
    const isNarrator = isNarratorSpeaker(row.characterName);
    const voice = isNarrator
      ? { ...pickVoiceForCharacter(profile, row.characterId), voiceId: SYSTEM_VOICES.narrator }
      : characterRow?.voiceId
        ? { ...pickVoiceForCharacter(profile, row.characterId), voiceId: characterRow.voiceId }
        : pickVoiceForCharacter(profile, row.characterId);
    // The emotion tag the shot layer wrote drives speed and pitch.
    const emotionParams = emotionToVoiceParams(row.emotion);
    voice.speed = emotionParams.speed;
    voice.pitch = emotionParams.pitch;
    // The provider can act on the emotion tag itself; the speed/pitch mapping
    // stays as the fallback for endpoints that ignore it.
    voice.emotion = row.emotion || undefined;
    const fileName = `${row.dialogueId}.mp3`;
    try {
      const sinceLast = Date.now() - lastCallAt;
      if (lastCallAt && sinceLast < TTS_MIN_INTERVAL_MS) {
        await new Promise((r) => setTimeout(r, TTS_MIN_INTERVAL_MS - sinceLast));
      }
      lastCallAt = Date.now();
      // MiniMax enforces a per-minute request quota. Firing every line at
      // once made 44 of 44 lines fail with "rate limit exceeded(RPM)",
      // which lost the whole episode's dialogue. Throttle, and retry the
      // lines that hit the quota.
      const result = await synthesizeWithBackoff(
        {
          text: spoken,
          voice,
          apiKey: ttsProvider.apiKey as string,
          baseUrl: ttsProvider.baseUrl,
          outputPath: path.join(outDir, fileName),
        },
        TTS_MIN_INTERVAL_MS,
      );
      await db
        .update(dialogues)
        .set({
          audioUrl: `audio/${payload.projectId}/${fileName}`,
          // The measured length is the truth: the subtitle and the audio
          // placement use it instead of a ratio guess.
          audioDuration: result.durationSeconds,
        })
        .where(eq(dialogues.id, row.dialogueId));
      if (characterRow && characterRow.voiceId !== voice.voiceId) {
        await db
          .update(characters)
          .set({
            voiceId: voice.voiceId,
            voiceStyle: voice.voiceId,
            voiceProvenance: `${voice.voiceId}:${profile.gender ?? ""}:${profile.ageRange ?? ""}`,
          })
          .where(eq(characters.id, row.characterId));
      }
      generated++;
      console.log(
        `[VoiceGenerate] ${row.characterName}: ${result.durationSeconds.toFixed(2)}s ${voice.voiceId}`,
      );
    } catch (err) {
      // Log the real reason: a silently counted failure costs a whole
      // episode of missing dialogue.
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        `[VoiceGenerate] ${row.characterName} failed: ${message}`,
      );
      failures.push({
        id: row.dialogueId,
        error: message,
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
function describeAge(description: string): string | undefined {
  const digits = description.match(/(\d{1,3})\s*岁/);
  if (digits) {
    const age = parseInt(digits[1], 10);
    if (age <= 14) return "儿童";
    if (age <= 25) return "少年";
    if (age <= 45) return "青年";
    return "中老年";
  }
  const cn = description.match(/([一二三四五六七八九十]{1,3})岁/);
  if (cn) {
    const age = parseChineseNumber(cn[1]);
    if (Number.isFinite(age)) {
      if (age <= 14) return "儿童";
      if (age <= 25) return "少年";
      if (age <= 45) return "青年";
      return "中老年";
    }
  }
  if (/少年|少女|孩童/.test(description)) return "少年";
  if (/中老年|老者|老人/.test(description)) return "中老年";
  return undefined;
}

function parseChineseNumber(text: string): number {
  const map: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (text === "十") return 10;
  if (text.includes("十")) {
    const parts = text.split("十");
    const head = parts[0] ? map[parts[0]] : 1;
    const tail = parts[1] ? map[parts[1]] : 0;
    if (head !== undefined && tail !== undefined) return head * 10 + tail;
  }
  let value = 0;
  for (const ch of text) {
    const d = map[ch];
    if (d === undefined) return NaN;
    value = value * 10 + d;
  }
  return value;
}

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
