/**
 * The voices the platform offers for a character.
 *
 * Only IDs that the MiniMax endpoint actually accepted are listed — the
 * endpoint rejects unknown IDs with "voice id not exist", and a rejected
 * voice means 20 silent lines.
 */
export interface VoiceOption {
  /** Stable key used in the UI and stored as the provenance bucket. */
  key: string;
  /** The voice id the TTS endpoint expects. */
  voiceId: string;
  /** Chinese label shown in the dropdown. */
  label: string;
  /** Which characters this voice fits. */
  bucket: "young_male" | "warm_male" | "presenter_male" | "young_female" | "sweet_female" | "mature_female" | "warm_female" | "narrator";
  gender: "male" | "female" | "none";
  /** A one-line description so the user can pick without previewing. */
  hint: string;
}

export const VOICE_CATALOG: VoiceOption[] = [
  {
    key: "young_male",
    voiceId: "Chinese (Mandarin)_Reliable_Executive",
    label: "青年男声（清亮克制）",
    bucket: "young_male",
    gender: "male",
    hint: "19 岁少年、青年男性，声音清亮、语速偏快",
  },
  {
    key: "warm_male",
    voiceId: "audiobook_male_1",
    label: "温厚男声（低沉亲和）",
    bucket: "warm_male",
    gender: "male",
    hint: "中年男性、父亲、掌柜，声音厚实温和",
  },
  {
    key: "presenter_male",
    voiceId: "presenter_male",
    label: "播音男声（沉稳有力）",
    bucket: "presenter_male",
    gender: "male",
    hint: "旁白、成年男性，标准播音腔",
  },
  {
    key: "young_female",
    voiceId: "female-shaonv",
    label: "少女音（清亮）",
    bucket: "young_female",
    gender: "female",
    hint: "少女、年轻女性",
  },
  {
    key: "sweet_female",
    voiceId: "female-tianmei",
    label: "甜美女声（柔和）",
    bucket: "sweet_female",
    gender: "female",
    hint: "年轻女性、邻家女孩",
  },
  {
    key: "mature_female",
    voiceId: "female-chengshu",
    label: "成熟女声（沉稳）",
    bucket: "mature_female",
    gender: "female",
    hint: "中年及以上女性、母亲",
  },
  {
    key: "warm_female",
    voiceId: "Chinese (Mandarin)_Warm_Bestie",
    label: "温婉女声（亲近）",
    bucket: "warm_female",
    gender: "female",
    hint: "温柔、亲和的女性",
  },
  {
    key: "narrator",
    voiceId: "presenter_male",
    label: "旁白（不与角色共用）",
    bucket: "narrator",
    gender: "none",
    hint: "第三人称叙述",
  },
];

export const VOICE_BY_KEY = new Map(VOICE_CATALOG.map((v) => [v.key, v]));
// The narrator shares its voice id with the presenter male voice, so the
// narrator must not win the reverse lookup — characters get the character
// voice, the narrator is handled by the TTS worker itself.
export const VOICE_BY_ID = new Map(
  VOICE_CATALOG.filter((v) => v.bucket !== "narrator").map((v) => [v.voiceId, v]),
);

/** The line used when the user clicks "试听". */
export const VOICE_PREVIEW_TEXT = "这声音可还合用？若要改，换一个便是。";