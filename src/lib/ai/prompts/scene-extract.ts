/**
 * Scene extraction (场景提取).
 *
 * Ported from dramaclaw's scene model (models.NovelScene + the asset
 * compiler). A scene is a location that must look the same in every shot it
 * appears in; the master plate is rendered once and reused.
 */

export interface SceneRequirement {
  /** Scene name, e.g. "破庙·大殿". */
  name: string;
  aliases: string[];
  /** interior / exterior / nature */
  sceneType: "interior" | "exterior" | "nature";
  /** When the scene has a distinct state (e.g. the same temple after a fire). */
  variantId: string;
  /** Time of day that is baked into the plate (清晨 / 正午 / 黄昏 / 夜晚). */
  timeOfDay: string;
  /** Environment prompt - what the place looks like. */
  environmentPrompt: string;
  /** Delta against the base scene for a derived scene. */
  variantPrompt: string;
  /** Narrative description. */
  description: string;
}

const SCENE_EXTRACT_ROLE = `你是剧本场景分析师。

任务：只基于剧本正文，提取故事发生的**地点**，并为每个地点写一份可以生成参考图的场景描述。

## 什么算一个场景
- 一个**物理地点**（破庙大殿、山道、客栈房间、城门）
- 同一个地点在不同时间/状态出现，算作**同一个场景的不同变体**（变体名如"雪后""战后"）
- 同一地点的**室内/室外**要分开（"破庙大殿"和"破庙院子"是两个场景）

## 什么不算场景
- 只有氛围没有具体地点（"某个阴森的地方"）
- 纯回忆/幻象（除非它在现实中也是场景）
- 同一个地点的不同机位（机位是分镜的事，不是场景的事）

## 命名规则（硬约束）
- 名字必须逐字来自剧本里出现的地名
- 用「地点·子空间」的形式区分同一地点的不同空间（"破庙·大殿"）
- 优先复用已经给定的场景名，不要同义改写

## 场景描述怎么写（environmentPrompt）—— 必须是「360 空间合同」
environmentPrompt 必须输出以下 7 个固定标题，一行都不能少、不能改名、不能合并：

正面：
左侧：
右侧：
背面：
光源：
材质/风格：
禁止元素：

规则：
- 正面/左侧/右侧/背面 分别说明该方向的固定空间、墙体边界、门窗入口、固定陈设或外部延展
- 正面是母图要看的主方向；背面是背面图的方向；左右侧是两者边缘要能接上的空间
- 剧本没写某个方向，就根据场景类型和原文证据合理补全，不能留空、不能写"未提及"
- 描述中性默认状态：不要把临时剧情动作、天气、人物情绪当成固定环境
- 不含人物、不含临时剧情道具、不含镜头调度
- 总长约 220-320 字

## 派生场景（变体）
如果某个地点在剧情中明显变了（被烧毁、被雪覆盖、战后狼藉），单独列一条：
- name 用原名，variantId 写变体名（"战后"）
- variantPrompt 只写**相对于基础场景的变化**（"屋顶塌了一半，东墙熏黑"）
- 不要重复基础场景的描述`;

export function buildSceneExtractPrompt(
  screenplay: string,
  knownScenes: string[] = [],
): string {
  const known = knownScenes.length
    ? `\n\n【本项目已有场景（优先复用，名字必须逐字一致）】\n${knownScenes.join("、")}\n`
    : "";
  return `${SCENE_EXTRACT_ROLE}${known}

=== 剧本正文 ===
${screenplay}

=== 输出格式 ===
只返回 JSON 数组，不要 markdown，不要评论。数组每项：
{
  "name": "场景名（逐字来自剧本）",
  "aliases": ["剧本里对它的其他称呼"],
  "sceneType": "interior|exterior|nature",
  "variantId": "变体名，没有就空字符串",
  "timeOfDay": "清晨|上午|正午|午后|黄昏|夜晚，没有就空字符串",
  "environmentPrompt": "场景外观描述，80-150字",
  "variantPrompt": "变体相对基础场景的变化，没有就空字符串",
  "description": "剧情用途一句话"
}`;
}
