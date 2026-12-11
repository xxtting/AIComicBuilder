/**
 * Character matching for dialogue speakers.
 *
 * The shot-split model writes speakers in many shapes: the bare name, the name
 * with its visual hint ("沈砚（束发旧纸）"), a role title ("卖粟汉子"), or the
 * name with stray whitespace. Exact equality silently dropped most dialogue
 * lines, which left the subtitles empty and the video prompts without any
 * speech.
 */

export interface MatchableCharacter {
  id: string;
  name: string;
  visualHint?: string | null;
}

/** Strip a trailing visual hint: 沈砚（束发旧纸） -> 沈砚 */
export function stripVisualHint(speaker: string): string {
  return speaker
    .replace(/[（(][^）)]*[）)]\s*$/u, "")
    .replace(/\s+/gu, "")
    .trim();
}

/** Speaker names that mean "nobody on screen is saying this". */
const NARRATOR_HINTS = ["旁白", "画外", "解说", "字幕", "narrator", "voiceover", "v.o", "旁述"];

export function isNarratorSpeaker(speaker: string): boolean {
  const s = speaker.toLowerCase();
  return NARRATOR_HINTS.some((h) => s.includes(h));
}

/**
 * Find the project character a dialogue line belongs to.
 *
 * Returns the character id, or null when the speaker is a narration line with
 * no character in the cast.
 */
export function matchDialogueCharacter(
  speaker: string,
  characters: MatchableCharacter[],
): MatchableCharacter | null {
  const raw = (speaker ?? "").trim();
  if (!raw) return null;
  const bare = stripVisualHint(raw);

  // 1. exact name
  const exact = characters.find((c) => c.name === raw || c.name === bare);
  if (exact) return exact;

  // 2. the speaker carries the character's visual hint
  const withHint = characters.find(
    (c) => c.visualHint && raw.includes(c.visualHint) && raw.includes(c.name),
  );
  if (withHint) return withHint;

  // 3. the speaker contains the character name (longest match wins)
  const contained = characters
    .filter((c) => raw.includes(c.name) || c.name.includes(raw))
    .sort((a, b) => b.name.length - a.name.length);
  if (contained.length > 0) return contained[0];

  // 4. narration lines: attach them to a narrator character when the cast has one
  if (isNarratorSpeaker(raw)) {
    const narrator = characters.find((c) => isNarratorSpeaker(c.name));
    if (narrator) return narrator;
  }

  return null;
}

/**
 * Distribute dialogue lines over a shot in proportion to their length.
 *
 * Returns [startRatio, endRatio] pairs as 0..1 strings. A single line fills the
 * whole shot; several lines are laid out back to back in speaking order.
 */
export function layoutDialogueRatios(
  texts: string[],
): Array<{ startRatio: string; endRatio: string }> {
  const weights = texts.map((t) => Math.max(1, (t ?? "").length));
  const total = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  return weights.map((w) => {
    const start = cursor / total;
    cursor += w;
    const end = cursor / total;
    return {
      startRatio: start.toFixed(4),
      endRatio: end.toFixed(4),
    };
  });
}