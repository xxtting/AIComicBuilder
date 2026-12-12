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
=== 画面要求（空间覆盖约定）===
- 必须是这个场景的**正面建立镜头**：相机正对场景的主入口/主墙/主背景
- 平视地平线，平的机位，不要俯拍、不要背面、不要鱼眼、不要 VR/全景
- 宽幅 16:9，覆盖约 160-180 度水平视角：正面中心 + 可见的左半边 + 可见的右半边
- 正面/左/右的画面边缘要能互相对接（这是背面图拼接的基础）
- 前景：进入这个空间的入口或遮挡物；中景：空间主体；背景：纵深处的结构
- 建筑结构、材质、固定陈设的位置关系必须清晰可读，后续镜头要照此还原
- 光源方向要明确，画面里有可辨识的体积光或阴影

=== 时段与氛围处理（重要）===
- 母图用**中性曝光**：剧本里"深夜/昏暗/暖黄灯光/雪/雾"这类词不要照抄进母图
- 时段由「时段母图」单独承载，母图只负责固定结构、材质、陈设与色彩关系
- 如果场景描述里明确写了这个地点本身就是室外（例如"山道"、"河岸"），那保留环境本身，不要强行变成室内

=== 正面锚定（从文本里读）===
- 文本里"正面/主面/主入口/正前方"描述的那个面，就是相机要拍的那一面
- 文本里"背面/后面"描述的是相机背后的东西，**绝对不能出现在这张图里**
- 文本里"左侧/右侧"描述的是侧面区域，在画面左右边缘可见

=== 画风（必须遵守） ===
${style}

=== 严格禁止 ===
- 🚫 画面里不能出现人物、人脸、人体、剪影
- 🚫 不能出现任何文字、招牌字、书法、logo、字幕
- 🚫 不要做拼贴图、平面图、蓝图、鱼眼图或 VR 全景图
- 🚫 不要输出背面视角、俯拍、航拍
- 不要加入抢戏的前景杂物或强烈的高光
- 三个维度都要清晰：结构可读、材质可辨、光影有层次
- 只输出这一张成品场景参考图

=== 负面词 ===
${avoid}`;
}
