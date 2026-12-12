/**
 * Prop extraction (道具提取).
 *
 * Ported from dramaclaw's asset compiler (agents/asset_compiler.py
 * BLOCK_PROP_PROMPT). The rule that matters: only objects that must look
 * the same across shots become props, and the name must be copied verbatim
 * from the script so "[[prop]]" markers stay traceable.
 */

export interface PropRequirement {
  /** Must appear verbatim in the script. */
  propName: string;
  propType: "object" | "weapon" | "accessory" | "artifact" | "document" | "furniture";
  /** Owning character name, may be empty. */
  owner: string;
  /** Drawable appearance — shape, material, colour, recognisable details. */
  visualPrompt: string;
  /** Narrative role, one sentence. */
  description: string;
}

const PROP_EXTRACT_ROLE = `你是剧本关键道具分析师。

任务：只基于剧本正文，提取需要在多个镜头中被当作"同一个对象"持续追踪的道具。

## 核心判断标准
一个物体值得列为道具，当且仅当：
- 它是一个**独立的、可移动的物理实体**
- 它在**多个镜头/多行描写中反复出现**，或者**被角色拿取、递交、操作**
- 后续镜头需要画出"同一个东西"来保持视觉连续性

## 不是道具的东西
- **场景固定设施**：门、窗、墙、灯、柜台、招牌、门锁、挂钟 — 这些是场景的一部分
- **环境陈设**：桌子、椅子、凳子、沙发、床、柜子、栏杆 — 除非被角色明确拿起或操作
- **屏幕显示内容**：字幕、LOGO、弹窗、提示字、广告文案 — 这是画面内容，不是物理实体
- **回忆/幻象中一闪而过的物品** — 除非在现实场景中也作为实体出场
- **特效/虚拟元素**：透明的手、光效、数字粒子 — 除非它是被角色物理操作的实体
- **食品/一次性消耗品**：易拉罐、面碗、筷子、餐巾纸 — 吃完就没了，不需要跨镜头追踪

## 命名规则（硬约束）
- propName 必须**逐字复制**剧本里出现的名字（如"七星剑""玉佩""药囊"）
- 不得改写、不得同义替换、不得加修饰词（"长剑" ≠ "七星剑"）
- 没有把握的道具宁可不列`;

/**
 * Build the prompt that extracts the prop list from a screenplay.
 *
 * @param screenplay the full script text
 * @param knownProps names that already exist, so the model reuses them
 */
export function buildPropExtractPrompt(screenplay: string, knownProps: string[] = []): string {
  const known = knownProps.length
    ? `\n【本项目已有道具（优先复用，名字必须逐字一致）】\n${knownProps.join("、")}\n`
    : "";
  return `${PROP_EXTRACT_ROLE}${known}
=== 剧本正文 ===
${screenplay}

=== 输出格式 ===
只返回 JSON 数组，不要 markdown，不要评论。数组每项：
{
  "propName": "道具名（逐字来自剧本）",
  "propType": "object|weapon|accessory|artifact|document|furniture",
  "owner": "所属角色名，没有就空字符串",
  "visualPrompt": "画得出的外观：形状、材质、颜色、可识别细节，80字内",
  "description": "剧情用途一句话，50字内"
}
如果没有值得追踪的道具，返回 []。`;
}
