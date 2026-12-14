/**
 * Scene contract + continuity contract for the video prompt.
 *
 * The keyframe video prompt used to describe ONLY motion: the shot script,
 * the camera move and the two frame anchors. Nothing said where the scene is
 * or that the motion has to be one continuous take — so the model happily
 * rebuilt the room, swapped the light and cut to a different place.
 *
 * The scene contract re-states the location (the same 360 spatial contract
 * the master plate was built from) and pins it for the whole clip.
 */

/**
 * Force every shot of a scene onto the same clock. The shot split writes the
 * story time into each shot, so two shots in the same room could show
 * different times — the light shifted and the scene looked like it wobbled.
 */
export function normalizeSceneClock(
  text: string,
  canonicalClock: string | null | undefined,
): string {
  if (!text || !canonicalClock) return text;
  return text.replace(/\d{1,2}:\d{2}/g, canonicalClock);
}

export interface SceneContractInput {
  title?: string | null;
  /** The 360 spatial contract of the scene (environment prompt). */
  environmentPrompt?: string | null;
  timeOfDay?: string | null;
  variantPrompt?: string | null;
  /** The scene of the previous shot — same title means same room. */
  previousSceneTitle?: string | null;
  /** The shot-level scene description (what happens in this space). */
  shotSceneDescription?: string | null;
  /** The clock every shot of this scene shows. */
  canonicalClock?: string | null;
}

/**
 * Strip the master plate's "禁止元素" line — it bans the props the shot
 * actually needs (the scene said "no bowl" while the shot said "the bowl
 * must be in frame").
 */
function withoutMasterPlateBanList(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^禁止元素[:：]/.test(line.trim()))
    .join("\n")
    .trim();
}

export function buildSceneContract(input: SceneContractInput): string {
  if (!input.title && !input.environmentPrompt) return "";
  const lines: string[] = ["", "=== 场景空间合同（SCENE CONTRACT）==="];
  const time = input.timeOfDay ? `（时段：${input.timeOfDay}）` : "";
  lines.push(`地点：${input.title ?? "本镜头场景"}${time}`);
  const env = withoutMasterPlateBanList(input.environmentPrompt ?? "");
  if (env) {
    lines.push("");
    lines.push(env);
  }
  if (input.variantPrompt) {
    lines.push("");
    lines.push(`本镜头变体：${input.variantPrompt}`);
  }
  if (input.shotSceneDescription) {
    lines.push("");
    lines.push(
      `本镜头场景描述：${normalizeSceneClock(input.shotSceneDescription, input.canonicalClock)}`,
    );
  }
  if (input.canonicalClock) {
    lines.push(
      `- 本场景所有镜头的时刻统一为 ${input.canonicalClock}，不要出现其他时间点`,
    );
  }
  lines.push("");
  lines.push("- 这是同一个物理空间：布局、材质、固定陈设、门窗位置、色彩基调必须与上面完全一致，全程不得改变");
  lines.push("- 时段只改变光照强度与色温，不改变结构、陈设和材质；光源方向在整段视频里保持一致");
  lines.push("- 固定陈设的数量与位置不得无故增减：不该出现的门、窗、灯、家具一律不得出现");
  if (input.previousSceneTitle) {
    lines.push(
      input.previousSceneTitle === input.title
        ? `- 上一镜就在同一个场景「${input.previousSceneTitle}」：这是同一空间的连续镜头，空间、人物位置和光线必须与上一镜无缝衔接`
        : `- 上一镜的场景是「${input.previousSceneTitle}」，本镜是「${input.title ?? "本镜头场景"}」：换场只通过一次明确的运动或切镜完成，不要在镜头中途二次换场`
    );
  }
  return lines.join("\n");
}

export const CONTINUITY_CONTRACT = [
  "",
  "=== 动作与连续性合同（CONTINUITY CONTRACT）===",
  "- 起始状态严格等于起始帧，结束状态严格等于结束帧；中间必须是一条连续的运动，禁止跳切、瞬移、闪现、叠化换场",
  "- 人物的空间位置、视线方向和身体朝向只允许随动作自然变化，不能凭空位移或转向",
  "- 服装、发型、手持物、伤口与污渍状态从首帧到尾帧保持一致，中途不得变化",
  "- 画面里的道具数量与位置保持稳定，动作造成的位移必须由主体动作解释",
  "- 同一角色的姿态变化必须在同一个身体上完成：禁止用第二个人、分身、倒影来表现动作的变化",
  "- 画面里有几个人是固定的，全片不得多出或少人",
  "- 全片只用一种运镜，运镜方向与镜头运动指令一致；不要在同一镜里叠加推、摇、环绕",
  "- 物理要对：重力方向、惯性、光源投影、粒子飘落方向都服从同一套现实",
].join("\n");
