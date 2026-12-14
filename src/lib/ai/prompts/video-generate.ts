import { getPromptDefinition } from "./registry";
import {
  buildSceneContract,
  CONTINUITY_CONTRACT,
  type SceneContractInput,
} from "./scene-contract";
import { extractShotFraming } from "@/lib/shot-framing";

type CharacterRef = { name: string; visualHint?: string | null };

function detectLanguage(text: string): "zh" | "en" {
  const chineseChars = text.match(/[\u4e00-\u9fff]/g);
  return chineseChars && chineseChars.length > text.length * 0.1 ? "zh" : "en";
}

function getLabels(lang: "zh" | "en") {
  return lang === "zh"
    ? {
        characterAppearance: "角色形象",
        dialogueLipSync: "对白口型",
        offscreenVoice: "画外音",
        camera: "镜头运动",
        duration: "时长",
        interpolation: "关键帧插值",
        openingFrame: "起始帧",
        closingFrame: "结束帧",
        videoScript: "视频脚本",
        frameAnchors: "帧锚点",
        separator: "，",
        period: "。",
        colon: "：",
        paren: { open: "（", close: "）" },
        language: "中文",
        defaultTone: "中性",
        offscreenTone: "画外叙述",
      }
    : {
        characterAppearance: "Character Appearance",
        dialogueLipSync: "Dialogue Lip Sync",
        offscreenVoice: "Off-screen Voice",
        camera: "Camera Movement",
        duration: "Duration",
        interpolation: "Keyframe Interpolation",
        openingFrame: "Opening Frame",
        closingFrame: "Closing Frame",
        videoScript: "Video Script",
        frameAnchors: "Frame Anchors",
        separator: ", ",
        period: ".",
        colon: ": ",
        paren: { open: "(", close: ")" },
        language: "English",
        defaultTone: "neutral",
        offscreenTone: "voiceover",
      };
}


/**
 * Dialogue dialects.
 *
 * The prompt is sent to a video model, and every platform reads the speech
 * line differently. The dialect is picked through the `dialogue_dialect`
 * slot (see dialogueDialectBlock) — no dialect is hard-wired here.
 *
 * No dialect wraps the line in double quotes: Veo's guide is explicit that
 * quotes make the model render the words into the picture.
 */
export type DialogueDialectId = "seedance-cn" | "veo" | "kling" | "sora" | "h3";

export interface DialogueDialect {
  id: DialogueDialectId;
  /** Prefix of an on-screen line (empty = no tag). */
  onScreenLabel: string;
  /** Prefix of an off-screen line (empty = no tag). */
  offScreenLabel: string;
  /** Whether the line is wrapped in double quotes. Off by default. */
  useQuotes: boolean;
  /** Prefix of the sound-effect line. */
  sfxLabel: string;
  /** Prefix of the ambient line. */
  ambientLabel: string;
}

const DIALECT_TABLE: Record<DialogueDialectId, DialogueDialect> = {
  "seedance-cn": {
    id: "seedance-cn",
    onScreenLabel: "【对白口型】",
    offScreenLabel: "【画外音】",
    useQuotes: false,
    sfxLabel: "音效：",
    ambientLabel: "环境声：",
  },
  veo: {
    id: "veo",
    onScreenLabel: "",
    offScreenLabel: "画外：",
    useQuotes: false,
    sfxLabel: "音效：",
    ambientLabel: "环境声：",
  },
  kling: {
    id: "kling",
    onScreenLabel: "",
    offScreenLabel: "画外：",
    useQuotes: false,
    sfxLabel: "音效：",
    ambientLabel: "环境声：",
  },
  sora: {
    id: "sora",
    onScreenLabel: "",
    offScreenLabel: "画外：",
    useQuotes: false,
    sfxLabel: "音效：",
    ambientLabel: "环境声：",
  },
  h3: {
    id: "h3",
    onScreenLabel: "",
    offScreenLabel: "画外音：",
    useQuotes: false,
    sfxLabel: "音效：",
    ambientLabel: "环境声：",
  },
};

/**
 * Read the active dialect from the `dialogue_dialect` slot. Falls back to the
 * Chinese-platform dialect when the slot is missing or unreadable.
 */
function resolveDialect(
  slotContents: Record<string, string> | undefined,
  promptKey: string,
): DialogueDialect {
  const text = resolveSlot(slotContents, promptKey, "dialogue_dialect", "");
  const idMatch = text.match(/当前方言[：:]\s*([A-Za-z0-9_-]+)/);
  const base =
    DIALECT_TABLE[idMatch?.[1] as DialogueDialectId] ??
    DIALECT_TABLE["seedance-cn"];
  const dialect: DialogueDialect = { ...base };

  const onScreen = text.match(/画内对白标签[：:]\s*(\S+)/);
  if (onScreen) dialect.onScreenLabel = onScreen[1];
  const offScreen = text.match(/画外旁白标签[：:]\s*(\S+)/);
  if (offScreen) dialect.offScreenLabel = offScreen[1];
  const quotes = text.match(/台词引号[：:]\s*(\S+)/);
  if (quotes) dialect.useQuotes = /^(有|是|yes|true)$/i.test(quotes[1]);
  const sfx = text.match(/音效行标签[：:]\s*(\S+)/);
  if (sfx) dialect.sfxLabel = sfx[1];
  const ambient = text.match(/环境声行标签[：:]\s*(\S+)/);
  if (ambient) dialect.ambientLabel = ambient[1];
  return dialect;
}

/**
 * Split the shot's sound design into the ambient bed and the sound effects.
 *
 * The shot layer writes "环境声：…；音效：…"; anything else is treated as a
 * plain ambient description.
 */
function splitSoundDesign(soundDesign?: string | null): {
  ambient: string;
  sfx: string;
} {
  if (!soundDesign) return { ambient: "", sfx: "" };
  const text = soundDesign.trim();
  if (!text) return { ambient: "", sfx: "" };
  const ambientMatch = text.match(/环境声[：:]\s*([^；;]*)/);
  const sfxMatch = text.match(/音效[：:]\s*([^；;]*)/);
  if (ambientMatch || sfxMatch) {
    return {
      ambient: ambientMatch ? ambientMatch[1].trim() : "",
      sfx: sfxMatch ? sfxMatch[1].trim() : "",
    };
  }
  return { ambient: text, sfx: "" };
}

/**
 * Render one speech line in the active dialect.
 */
function formatDialogueLine(
  d: {
    characterName: string;
    text: string;
    offscreen?: boolean;
    visualHint?: string;
    delivery?: string;
  },
  dialect: DialogueDialect,
  lang: "zh" | "en",
): string {
  const L = getLabels(lang);
  const tag = d.offscreen ? dialect.offScreenLabel : dialect.onScreenLabel;
  // The performance direction is the tone the model should act out; the
  // visual hint is only a fallback.
  const tone = d.delivery || d.visualHint || (d.offscreen ? L.offscreenTone : L.defaultTone);
  const body = dialect.useQuotes ? `"${d.text}"` : d.text;
  const head = `${d.characterName}${L.paren.open}${tone}, ${L.language}${L.paren.close}: `;
  return tag ? `${tag}${head}${body}` : `${head}${body}`;
}

function buildCharacterLine(characters?: CharacterRef[], lang: "zh" | "en" = "zh"): string | null {
  const withHints = (characters ?? []).filter((c) => c.visualHint);
  if (!withHints.length) return null;
  const L = getLabels(lang);
  return withHints.map((c) => `${c.name}${L.paren.open}${c.visualHint}${L.paren.close}`).join(L.separator);
}

/**
 * Resolve a single slot value: use slotContents override, then registry default, then hardcoded fallback.
 */
function resolveSlot(
  slotContents: Record<string, string> | undefined,
  promptKey: string,
  slotKey: string,
  hardcodedFallback: string
): string {
  if (slotContents && slotKey in slotContents) return slotContents[slotKey];
  const def = getPromptDefinition(promptKey);
  if (def) {
    const s = def.slots.find((sl) => sl.key === slotKey);
    if (s) return s.defaultContent;
  }
  return hardcodedFallback;
}

/**
 * Prompt for reference-image-based video generation (Toonflow/Kling reference mode).
 * Seedance-style format: Shot description (prose) → Camera → 【对白口型】.
 * No frame interpolation header, no [FRAME ANCHORS] — the reference image provides visual context.
 */
export function buildReferenceVideoPrompt(params: {
  videoScript: string;
  cameraDirection: string;
  duration?: number;
  characters?: CharacterRef[];
  dialogues?: Array<{ characterName: string; text: string; offscreen?: boolean; visualHint?: string; delivery?: string }>;
  soundDesign?: string | null;
  slotContents?: Record<string, string>;
}): string {
  const lang = detectLanguage(params.videoScript);
  const L = getLabels(lang);
  const lines: string[] = [];

  if (params.duration) {
    lines.push(`${L.duration}${L.colon}${params.duration}s${L.period}`);
    lines.push(``);
  }

  const charLine = buildCharacterLine(params.characters, lang);
  if (charLine) {
    lines.push(`${L.characterAppearance}${L.colon}${charLine}${L.period}`);
    lines.push(``);
  }

  lines.push(params.videoScript);

  lines.push(``);
  lines.push(`${L.camera}${L.colon}${params.cameraDirection}${L.period}`);

  const dialect = resolveDialect(params.slotContents, "ref_video_generate");
  const dialogueFormatText = resolveSlot(
    params.slotContents,
    "ref_video_generate",
    "dialogue_format",
    ""
  );
  // A customised dialogue_format may still carry its own tags — keep them.
  const activeDialect: DialogueDialect = {
    ...dialect,
    onScreenLabel: extractLabel(dialogueFormatText, "画内对白", dialect.onScreenLabel),
    offScreenLabel: extractLabel(dialogueFormatText, "画外旁白", dialect.offScreenLabel),
  };

  const onScreenLines = (params.dialogues ?? []).filter((d) => !d.offscreen);
  if (onScreenLines.length) {
    lines.push(``);
    for (const d of onScreenLines) {
      lines.push(formatDialogueLine(d, activeDialect, lang));
    }
  }

  // Sound effects and ambient bed get their own line — never folded into
  // the dialogue line (Veo: sound effects / ambient noise / dialogue are
  // three separate sentences).
  const { ambient, sfx } = splitSoundDesign(params.soundDesign);
  if (sfx) lines.push(`${activeDialect.sfxLabel}${sfx}`);
  if (ambient) lines.push(`${activeDialect.ambientLabel}${ambient}`);

  return lines.join("\n");
}

/**
 * The motion script is written as "0-2秒：… 2-4秒：…". The first and the
 * last beat describe the states the two frames have to match, so they are
 * the right thing to put into the frame anchors.
 *
 * The frame asset's own prompt was used there before, but that is the FULL
 * image prompt (style preamble + scene description + rules + reference map,
 * 800+ characters each). Repeating it twice buried the motion instruction
 * and diluted it.
 */
export function extractMotionBeats(motionScript: string): {
  start?: string;
  end?: string;
} {
  if (!motionScript) return {};
  const beats = motionScript
    .split(/(?=\d{1,2}\s*[-–—~至]\s*\d{1,2}\s*秒)/u)
    .map((b) => b.trim())
    .filter(Boolean);
  if (beats.length < 2) return {};
  return { start: beats[0], end: beats[beats.length - 1] };
}

/**
 * The same character named in the first-frame anchor, the last-frame anchor
 * and the motion script reads as three different people to the video model —
 * and it duly paints him three times. The anchors use the generic
 * designation instead, exactly like the motion rules ask for.
 */
function toGenericRole(text: string, characters: CharacterRef[]): string {
  let out = text || "";
  for (const c of characters) {
    const name = (c.name || "").trim();
    if (!name) continue;
    out = out.split(name).join("该角色");
  }
  // "该角色（黑表烫疤）" → "该角色"
  return out.replace(/该角色[（(][^）)]*[）)]/g, "该角色");
}

export function buildVideoPrompt(params: {
  videoScript: string;
  cameraDirection: string;
  startFrameDesc?: string;
  endFrameDesc?: string;
  sceneDescription?: string;       // the shot's own scene description
  duration?: number;
  characters?: CharacterRef[];
  dialogues?: Array<{ characterName: string; text: string; offscreen?: boolean; visualHint?: string; delivery?: string }>;
  soundDesign?: string | null;
  slotContents?: Record<string, string>;
  /**
   * Where this shot happens. Without it the video model rebuilds the room,
   * swaps the light and breaks the continuity with the neighbouring shots.
   */
  scene?: SceneContractInput | null;
  /** The composition guide of the shot ("景别:特写 | 角度:…"). */
  compositionGuide?: string | null;
}): string {
  const lang = detectLanguage(params.videoScript);
  const L = getLabels(lang);
  const lines: string[] = [];

  if (params.duration) {
    lines.push(`${L.duration}${L.colon}${params.duration}s${L.period}`);
    lines.push(``);
  }

  // No character-appearance line here on purpose: in first/last-frame mode
  // the frames already carry the cast. Re-describing them makes the prompt
  // fight the reference frames (Veo: "prompt for motion only").

  // Interpolation header from slot or registry default
  const defaultInterpolation = lang === "zh"
    ? "从起始帧到结束帧进行平滑插值。"
    : "Smoothly interpolate from the opening frame to the closing frame.";
  const interpolationHeader = resolveSlot(
    params.slotContents,
    "video_generate",
    "interpolation_header",
    defaultInterpolation
  );
  lines.push(interpolationHeader);
  lines.push(``);

  // Motion-only discipline. Kept in its own slot so a customised
  // interpolation_header can never drop it.
  const motionOnlyRules = resolveSlot(
    params.slotContents,
    "video_generate",
    "motion_only_rules",
    ""
  );
  if (motionOnlyRules) {
    lines.push(motionOnlyRules);
    lines.push(``);
  }

  // Where we are, and what must not change while the camera moves.
  const sceneContract = buildSceneContract({
    ...(params.scene ?? {}),
    shotSceneDescription: params.scene?.shotSceneDescription ?? params.sceneDescription ?? undefined,
  });
  if (sceneContract) {
    lines.push(sceneContract);
    lines.push(``);
  }
  // One continuous take, no teleporting, no wardrobe swaps.
  const continuityContract = resolveSlot(
    params.slotContents,
    "video_generate",
    "continuity_contract",
    CONTINUITY_CONTRACT,
  );
  if (continuityContract) {
    lines.push(continuityContract);
    lines.push(``);
  }

  lines.push(params.videoScript);

  lines.push(``);
  lines.push(`${L.camera}${L.colon}${params.cameraDirection}${L.period}`);

  // How many people are in this shot. The image prompt has this rule and
  // the video prompt did not — which is how one character turned into two
  // in the middle of a clip.
  if (params.characters?.length) {
    lines.push(
      `\n\n=== 本镜头人物（严格）===\n` +
        `本镜头只有 ${params.characters.length} 个人在场。画面里只能有这 ${params.characters.length} 个人，每人只出现一次：` +
        `禁止把同一个人画成两份/分身/前后两个，禁止并排复制，禁止凭空多出一个人。` +
        `这个房间只住着主角一个人，出现第二个人就是错的。`,
    );
    lines.push(``);
  }

  const hasStart = !!params.startFrameDesc;
  const hasEnd = !!params.endFrameDesc;
  if (hasStart || hasEnd) {
    // Resolve frame_anchors slot for label text
    const frameAnchorsText = resolveSlot(
      params.slotContents,
      "video_generate",
      "frame_anchors",
      ""
    );

    // Extract anchor header and labels from slot content, or use lang-aware defaults
    const defaultAnchorHeader = lang === "zh" ? "[帧锚点]" : "[FRAME ANCHORS]";
    const defaultOpeningLabel = lang === "zh" ? "起始帧：" : "Opening frame:";
    const defaultClosingLabel = lang === "zh" ? "结束帧：" : "Closing frame:";
    const anchorHeader = extractAnchorHeader(frameAnchorsText, defaultAnchorHeader);
    const openingLabel = extractFrameLabel(frameAnchorsText, "首帧", defaultOpeningLabel);
    const closingLabel = extractFrameLabel(frameAnchorsText, "尾帧", defaultClosingLabel);

    lines.push(``);
    lines.push(anchorHeader);
    if (hasStart)
      lines.push(
        `${openingLabel} ${toGenericRole(params.startFrameDesc ?? "", params.characters ?? [])}`,
      );
    if (hasEnd)
      lines.push(
        `${closingLabel} ${toGenericRole(params.endFrameDesc ?? "", params.characters ?? [])}`,
      );
  }

  const dialect = resolveDialect(params.slotContents, "video_generate");
  const dialogueFormatText = resolveSlot(
    params.slotContents,
    "video_generate",
    "dialogue_format",
    ""
  );
  const activeDialect: DialogueDialect = {
    ...dialect,
    onScreenLabel: extractLabel(dialogueFormatText, "画内对白", dialect.onScreenLabel),
    offScreenLabel: extractLabel(dialogueFormatText, "画外旁白", dialect.offScreenLabel),
  };

  // The clip keeps the shot's framing from the first frame to the last.
  const framing = extractShotFraming(params.compositionGuide);
  if (framing.size) {
    lines.push(
      `\n\n=== 本镜景别（全程一致）===\n` +
        `本镜全程保持【${framing.size}】景别${framing.angle ? `，角度：${framing.angle}` : ""}。` +
        `镜头运动只能是同景别内的小幅运动；禁止中途切到全景/远景或换到另一个角度。`,
    );
    lines.push(``);
  }

  // Only the lines that are SPOKEN ON SCREEN go into the video prompt.
  // An off-screen line (the narrator) is not in the picture — when the model
  // hears it in the prompt it renders a voice for it, and the dubbed
  // narrator then says the same sentence on top of it.
  const onScreenLines = (params.dialogues ?? []).filter((d) => !d.offscreen);
  if (onScreenLines.length) {
    lines.push(``);
    for (const d of onScreenLines) {
      lines.push(formatDialogueLine(d, activeDialect, lang));
    }
  }

  const { ambient, sfx } = splitSoundDesign(params.soundDesign);
  if (sfx) lines.push(`${activeDialect.sfxLabel}${sfx}`);
  if (ambient) lines.push(`${activeDialect.ambientLabel}${ambient}`);

  return lines.join("\n");
}

// ── Helpers for extracting labels from slot content ──────

/**
 * Extract dialogue label (e.g. 【对白口型】or 【画外音】) from the slot format text.
 */
function extractLabel(
  slotText: string,
  _lineHint: string,
  fallback: string
): string {
  if (!slotText) return fallback;
  // Match patterns like 【对白口型】 or 【画外音】 from the slot content
  const lines = slotText.split("\n");
  for (const line of lines) {
    if (line.includes(_lineHint)) {
      const match = line.match(/(【[^】]+】)/);
      if (match) return match[1];
    }
  }
  return fallback;
}

/**
 * Extract the anchor section header (e.g. [FRAME ANCHORS] or [帧锚点]) from slot text.
 */
function extractAnchorHeader(slotText: string, fallback: string): string {
  if (!slotText) return fallback;
  const match = slotText.match(/^\[([^\]]+)\]/m);
  if (match) return `[${match[1]}]`;
  return fallback;
}

/**
 * Extract frame label (e.g. "Opening frame:" or "首帧：") from slot text.
 */
function extractFrameLabel(slotText: string, lineHint: string, fallback: string): string {
  if (!slotText) return fallback;
  const lines = slotText.split("\n");
  for (const line of lines) {
    if (line.includes(lineHint)) {
      // Extract label before the placeholder (e.g. "首帧：" from "首帧：{{START_FRAME_DESC}}")
      const match = line.match(/^([^{]+)/);
      if (match) return match[1].trim();
    }
  }
  return fallback;
}
