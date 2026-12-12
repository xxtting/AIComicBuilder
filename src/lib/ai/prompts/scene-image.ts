/**
 * Scene master plate prompt (场景母图).
 *
 * One wide establishing shot per scene. Every shot that happens in this
 * scene reuses the same plate as a reference image, which is what makes the
 * location look identical from shot to shot.
 */
export function buildSceneMasterPrompt(params: {
  name: string;
  environmentPrompt: string;
  variantPrompt?: string;
  timeOfDay?: string;
  artStyle?: string;
  avoidText?: string;
}): string {
  const style =
    params.artStyle?.trim() || "写实国漫三维动画电影质感，细腻材质，电影级光影";
  const avoid = params.avoidText?.trim() || "低分辨率, 噪点, 模糊, 文字, 水印, logo, 人物, 人脸";
  const delta = params.variantPrompt?.trim()
    ? `\n=== 变体增量（相对基础场景的变化）===\n${params.variantPrompt}\n`
    : "";
  const tod = params.timeOfDay?.trim()
    ? `\n=== 时段 ===\n整体光照为${params.timeOfDay}时段；未声明改变的结构、陈设和材质继承基础场景。\n`
    : "";
  return `场景参考母图 — 专业的场景设定图。

=== 场景 ===
${params.name}

=== 环境描述 ===
${params.environmentPrompt}
${delta}${tod}
=== 画面要求 ===
- 一张宽幅（16:9）的**建立镜头**，交代这个空间的结构与陈设
- 固定机位、平视，地平线水平，构图对称或三分
- 前景：进入这个空间的入口或遮挡物；中景：空间主体；背景：纵深处的结构
- 建筑结构、材质、固定陈设的位置关系必须清晰可读，后续镜头要照此还原
- 光源方向与色温要明确，画面里有可辨识的体积光或阴影
- 空气感要交代：尘埃、雾气、烟、水汽

=== 画风（必须遵守） ===
${style}

=== 严格禁止 ===
- 🚫 画面里不能出现人物、人脸、人体、剪影
- 🚫 不能出现任何文字、招牌字、书法、logo、字幕
- 不要加入抢戏的前景杂物或强烈的高光
- 三个维度都要清晰：结构可读、材质可辨、光影有层次

=== 负面词 ===
${avoid}`;
}
