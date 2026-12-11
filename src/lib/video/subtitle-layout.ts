/**
 * Subtitle layout helpers.
 *
 * libass has two traps that this module avoids on purpose:
 *  - it defaults PlayRes to 384x288, so every font size is scaled up ~6.7x;
 *  - it wraps automatically and the first line of a long CJK sentence gets
 *    clipped, so the line breaks are decided here instead.
 */

export interface SubtitleStyle {
  fontName: string;
  fontSize: number;
  outline: number;
  shadow: number;
  marginV: number;
  primary: string;
  outlineColour: string;
}

/** CJK punctuation that a line may end on. */
const BREAK_AFTER = new Set([
  "。", "！", "？", "；", "，", "、", "…", "—",
  "」", "』", "）", "]",
]);

/** Maximum display width per subtitle line (a CJK glyph counts as 2). */
const MAX_LINE_WEIGHT = 40;

/** Weighted length: CJK is wide, latin is narrow. */
export function displayWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    const wide = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u.test(ch);
    w += wide ? 2 : 1;
  }
  return w;
}

/**
 * Break one subtitle line into at most two display lines.
 *
 * Prefers a break after punctuation, then a hard break at the width limit.
 */
export function wrapSubtitleText(text: string, maxWidth = MAX_LINE_WEIGHT): string[] {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (!clean) return [];
  if (displayWidth(clean) <= maxWidth) return [clean];

  const chars = [...clean];
  let cut = -1;
  let width = 0;
  for (let i = 0; i < chars.length; i++) {
    width += displayWidth(chars[i]);
    if (width > maxWidth) break;
    if (BREAK_AFTER.has(chars[i])) cut = i;
  }
  if (cut <= 0) {
    width = 0;
    cut = chars.length - 1;
    for (let i = 0; i < chars.length; i++) {
      width += displayWidth(chars[i]);
      if (width > maxWidth) {
        cut = i;
        break;
      }
    }
  }
  const first = chars.slice(0, cut + 1).join("").trim();
  const second = chars.slice(cut + 1).join("").trim();
  if (!second) return [first];
  return [first, second];
}

/** Escape text for an ASS dialogue field. */
export function escapeAssText(text: string): string {
  return text
    .replace(/\\/gu, "\\\\")
    .replace(/\{/gu, "\\{")
    .replace(/\}/gu, "\\}")
    .replace(/\r?\n/gu, "\\N");
}

/** Format seconds as an ASS timestamp (h:mm:ss.cc). */
export function formatAssTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${sec.toFixed(2).padStart(5, "0")}`;
}

/**
 * Build a full ASS document.
 *
 * PlayRes is set to the real video size (libass would otherwise scale the
 * font up by the ratio between 384x288 and the actual resolution).
 */
export function buildAssDocument(params: {
  cues: Array<{ start: number; end: number; text: string }>;
  width: number;
  height: number;
  style?: Partial<SubtitleStyle>;
}): string {
  const style: SubtitleStyle = {
    fontName: "Noto Sans CJK SC",
    fontSize: Math.round(params.height / 14),
    outline: Math.max(1, Math.round(params.height / 360)),
    shadow: 0,
    marginV: Math.round(params.height * 0.08),
    primary: "&H00FFFFFF",
    outlineColour: "&H00000000",
    ...(params.style ?? {}),
  };

  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${params.width}`,
    `PlayResY: ${params.height}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${style.fontName},${style.fontSize},${style.primary},${style.primary},${style.outlineColour},&H80000000,0,0,0,0,100,100,0,0,1,${style.outline},${style.shadow},2,80,80,${style.marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = params.cues.map((cue) => {
    const lines = wrapSubtitleText(cue.text);
    if (lines.length === 0) return null;
    const text = escapeAssText(lines.join("\\N"));
    return `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${text}`;
  });

  return [...header, ...events.filter((e): e is string => e !== null)].join("\n") + "\n";
}

/**
 * Remove performance directions from a line so the subtitle shows only what
 * is actually said.
 *
 * The parentheticals ("（低声）", "（画外）", "（握紧铜钱）") are stage
 * directions: they belong in the video prompt where the actor performs them,
 * not on screen where the viewer reads the line.
 */
export function stripStageDirections(text: string): string {
  return text
    .replace(/[（(][^）)]*[）)]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Build the text shown on screen for one dialogue line.
 *
 * Only the spoken words. Performance directions belong in the video, and a
 * narration line has no visible speaker to name.
 */
export function formatSubtitleLine(characterName: string, text: string): string {
  const spoken = stripStageDirections(text);
  const name = stripStageDirections(characterName);
  const isNarration = /旁白|画外|解说|字幕|narrator|voiceover/iu.test(name);
  const speaker = isNarration ? "" : `${name}：`;
  return `${speaker}${spoken}`;
}
