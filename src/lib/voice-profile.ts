/**
 * Character voice profile.
 *
 * The character-extract prompt writes a structured voice profile next to the
 * visual spec. It is the voice anchor for the whole project: the shot layer
 * receives it with every character, the video prompt quotes the speaker's
 * tone, and TTS picks a voice from the same description.
 *
 * It travels inside performanceStyle ("… ｜ 声音：…") so no schema change is
 * needed and it reaches the shot-split prompt for free.
 */

export interface CharacterVoiceProfile {
  gender?: string;
  ageRange?: string;
  timbre?: string;
  speed?: string;
  toneHabits?: string;
  catchphrase?: string;
}

const VOICE_MARKER = "声音：";

/**
 * Collapse the structured profile into one human-readable sentence.
 */
export function formatVoiceSummary(voice?: CharacterVoiceProfile | null): string {
  if (!voice) return "";
  const parts: string[] = [];
  if (voice.ageRange) parts.push(voice.ageRange);
  if (voice.gender) parts.push(voice.gender);
  if (voice.timbre) parts.push(voice.timbre);
  if (voice.speed) parts.push(voice.speed);
  if (voice.toneHabits) parts.push(voice.toneHabits);
  if (voice.catchphrase) parts.push(`口头禅：${voice.catchphrase}`);
  return parts.join("，");
}

/**
 * Append the voice summary to the performance style.
 *
 * The performance style is what the shot-split prompt hands to every shot,
 * so the voice reaches the shot layer (and therefore the video prompt) with
 * no extra plumbing.
 */
export function mergeVoiceIntoPerformanceStyle(
  performanceStyle: string | null | undefined,
  voice?: CharacterVoiceProfile | null,
): string {
  const summary = formatVoiceSummary(voice);
  const base = (performanceStyle ?? "").trim();
  if (!summary) return base;
  if (!base) return `${VOICE_MARKER}${summary}`;
  if (base.includes(VOICE_MARKER)) return base;
  return `${base} ｜ ${VOICE_MARKER}${summary}`;
}

/**
 * Read the voice summary back out of a performance style string.
 */
export function extractVoiceSummary(
  performanceStyle: string | null | undefined,
): string {
  if (!performanceStyle) return "";
  const idx = performanceStyle.indexOf(VOICE_MARKER);
  if (idx < 0) return "";
  return performanceStyle.slice(idx + VOICE_MARKER.length).trim();
}


/**
 * Parse the human-readable voice summary back into the fields the voice
 * picker needs. Used by the batch assignment endpoint.
 */
export function parseVoiceSummary(summary: string): {
  gender?: string;
  ageRange?: string;
  timbre?: string;
} | null {
  if (!summary) return null;
  const gender = /男/.test(summary) ? "男" : /女/.test(summary) ? "女" : undefined;
  const ageMatch = summary.match(/(\d{1,3})\s*岁/);
  const ageRange = ageMatch
    ? `${ageMatch[1]}岁`
    : /少年|少女|儿童|青年/.test(summary)
      ? "青年"
      : undefined;
  const timbre = summary
    .split(/[，,]/u)
    .map((p) => p.trim())
    .find((p) => p && !/岁/.test(p) && !/^(男|女)$/u.test(p));
  return { gender, ageRange, timbre };
}
