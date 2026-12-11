/**
 * User-side prompt builder for the keyframe (first/last frame) image-prompt
 * generation step. Mirrors `buildRefImagePromptsRequest` for the reference
 * mode pipeline. The system prompt lives in the registry under the
 * `shot_split_keyframe_assets` key.
 */

export interface ShotLanguagePlan {
  /** 景别，如「中近景」 */
  size: string;
  /** 角度，如「过肩」 */
  angle: string;
  /** 构图层次：前景 / 中景 / 背景怎么安排 */
  focus: string;
  /** 动态瞬间：这一帧定格在动作的哪一刻 */
  motion: string;
}

/**
 * A fixed rotation of shot language.
 *
 * Left to itself the model picks the same framing for almost every shot —
 * "平视中近景 50mm" over and over, which makes a whole episode look like one
 * long group portrait. Rotating the framing deterministically guarantees the
 * episode has rhythm even if the model only half-follows the instruction.
 *
 * The cycle is 12 long and no two neighbouring entries share a shot size.
 */
export const SHOT_LANGUAGE_PLANS: ShotLanguagePlan[] = [
  {
    size: "远景",
    angle: "平视",
    focus:
      "环境纵深为主，主体压在画面下三分之一，前景有虚化物（篱笆/尘土/肩背）制造层次",
    motion: "环境正在动（尘、雾、旗幡），人物正在进入或走出画面边缘",
  },
  {
    size: "中景",
    angle: "过肩",
    focus: "前景人物肩背虚化占三分之一，中景主体侧脸清晰，背景压缩",
    motion: "主体正在转头或刚要开口的瞬间",
  },
  {
    size: "近景",
    angle: "平视",
    focus: "主体占画面三分之二，面部清晰，背景彻底虚化只留色块",
    motion: "眼神正在转移，嘴唇微动，呼吸带动衣领",
  },
  {
    size: "特写",
    angle: "低角度仰拍",
    focus: "只取手部、道具或半张脸，背景全虚，边缘留出压迫感",
    motion: "手指正在发力、物体正在坠落或即将碰触",
  },
  {
    size: "中景",
    angle: "跟拍背影",
    focus: "主体背影居中偏左，前方留出纵深空间和去处",
    motion: "脚步正在迈出，衣摆甩动，尘土被踩起",
  },
  {
    size: "全景",
    angle: "俯拍",
    focus: "地面占画面下半，人物错落分布有前后高低差，不排成一条横线",
    motion: "人群正在涌动或散开，有人正在迈出队列",
  },
  {
    size: "中近景",
    angle: "侧逆光",
    focus: "主体侧身逆光勾边，前景有遮挡物，背景光斑",
    motion: "正在侧身避让、递出或夺过某物",
  },
  {
    size: "特写",
    angle: "平视",
    focus: "眼睛、伤口或关键物件的细节特写，只有一个视觉焦点",
    motion: "正在眨眼、血滴正在滑落、物件正在被攥紧",
  },
  {
    size: "近景",
    angle: "主观视角",
    focus: "视线所及之物，前景露出主体自己的手或肩",
    motion: "视线正在扫过，主体正在迈近",
  },
  {
    size: "远景",
    angle: "仰拍",
    focus: "主体被压在画面边缘，天空或屋檐占去大半画面",
    motion: "人物正在倒下、抬头或被推搡",
  },
  {
    size: "中景",
    angle: "侧面平视",
    focus: "主体与另一人对峙，两人之间留出张力空间，背景空旷",
    motion: "正在逼近或后退半步，重心正在转移",
  },
  {
    size: "中近景",
    angle: "前景遮挡平视",
    focus: "门框、树干或帘幕遮住三分之一画面，主体在缝隙中",
    motion: "正在绕过遮挡物或从后面探出身子",
  },
];

export function buildShotLanguagePlan(sequence: number): ShotLanguagePlan {
  const idx = (Math.max(1, Math.floor(sequence)) - 1) % SHOT_LANGUAGE_PLANS.length;
  return SHOT_LANGUAGE_PLANS[idx];
}

/**
 * Read the framing the shot-split layer already decided.
 *
 * The shot layer stores its framing inside compositionGuide using the format
 * "rule_of_thirds | 景别:中景 | 角度:过肩 | 层次:…". Rows written before the
 * shot-split layer learned about framing only carry the bare technique, and
 * this returns null for them — the caller then falls back to the rotation
 * table above.
 */
export function parseShotLanguagePlan(
  compositionGuide?: string | null,
): Partial<ShotLanguagePlan> | null {
  if (!compositionGuide) return null;
  const parts = compositionGuide
    .split("|")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;

  const out: Partial<ShotLanguagePlan> = {};
  for (const part of parts) {
    const m = part.match(/^(景别|角度|层次)\s*[:：]\s*(.+)$/);
    if (!m) continue;
    const value = m[2].trim();
    if (!value) continue;
    if (m[1] === "景别") out.size = value;
    else if (m[1] === "角度") out.angle = value;
    else out.focus = value;
  }
  return out.size || out.angle || out.focus ? out : null;
}

export function buildKeyframePromptsRequest(
  shots: Array<{
    sequence: number;
    prompt: string;
    motionScript?: string | null;
    cameraDirection?: string | null;
    compositionGuide?: string | null;
    focalPoint?: string | null;
    depthOfField?: string | null;
  }>,
  characters: Array<{
    name: string;
    description?: string | null;
    visualHint?: string | null;
  }>,
  visualStyle?: string,
  shotLanguage?: ShotLanguagePlan,
  /**
   * "shot"   — the framing comes from the shot-split layer and must be kept
   * "fallback" — no framing was decided upstream, the rotation table applies
   */
  shotLanguageSource: "shot" | "fallback" = "fallback",
): string {
  const charDescriptions = characters
    .map(
      (c) =>
        `${c.name}（${c.visualHint || "无视觉标识"}）: ${c.description || ""}`
    )
    .join("\n");

  const shotDescriptions = shots
    .map(
      (s) =>
        `镜头 ${s.sequence}: ${s.prompt}${
          s.motionScript ? `\n动作: ${s.motionScript}` : ""
        }${s.cameraDirection ? `\n镜头运动: ${s.cameraDirection}` : ""}${
          s.compositionGuide ? `\n镜头语言: ${s.compositionGuide}` : ""
        }${s.focalPoint ? `\n视觉焦点: ${s.focalPoint}` : ""}${
          s.depthOfField ? `\n景深: ${s.depthOfField}` : ""
        }`
    )
    .join("\n\n");

  const languageBlock = shotLanguage
    ? [
        "",
        shotLanguageSource === "shot"
          ? "【本镜镜头语言（来自分镜层已定，必须照办）】"
          : "【本镜镜头语言（分镜层未指定，按轮换表补充）】",
        `- 景别：${shotLanguage.size}`,
        `- 角度：${shotLanguage.angle}`,
        `- 构图层次：${shotLanguage.focus}`,
        `- 动态瞬间：${shotLanguage.motion}`,
        shotLanguageSource === "shot"
          ? "（景别、角度、构图层次都不得更改；若与剧情确实冲突，只能微调角度并说明原因）"
          : "（景别与动态瞬间不得更改；若与剧情确实冲突，只能调整角度并说明原因）",
      ].join("\n")
    : "";

  return `${visualStyle ? `视觉风格: ${visualStyle}\n\n` : ""}角色:\n${charDescriptions}\n\n分镜:\n${shotDescriptions}${languageBlock}`;
}
