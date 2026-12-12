/**
 * Prop reference sheet prompt (道具三视图).
 *
 * Ported from dramaclaw's generators/nanobanana_prop.py. Three panels
 * (front / side / back) instead of the character four-view, product
 * photography framing, and two hard bans that matter: no readable text and
 * nobody holding the prop.
 */
export function buildPropReferencePrompt(params: {
  visualPrompt: string;
  name?: string;
  artStyle?: string;
  avoidText?: string;
}): string {
  const style = params.artStyle?.trim() || "写实国漫三维动画电影质感，细腻材质，电影级光影";
  const avoid = params.avoidText?.trim() || "低分辨率, 噪点, 模糊, 多余手指, 手部畸形, 文字, 水印, logo";
  return `道具三视图参考表 — 专业道具设定文档。

=== 布局（1x3，整体 16:9）===
- 三个等宽无标注面板，从左到右排列
- 左：正面
- 中：侧面轮廓（正好 90 度）
- 右：背面
- 不要画面板标题、角度标签、说明文字、编号、箭头或分隔线
- 三个面板上方和下方都不要写任何标注文字——不要写"正面""侧面""背面"，
  也不要写这些词对应的英文，更不要写字母缩写。只画图，不写字。

=== 道具描述 ===
${params.visualPrompt}

=== 产品摄影质感 ===
- 干净的白色或浅灰色无缝背景
- 柔和棚拍光，无硬阴影
- 道具居中，占每个面板约 70%
- 材质、纹理、表面做旧痕迹要有高细节渲染
- 专业产品图品质

正面：正对镜头，呈现道具正面/主要面
侧面：90度侧视，呈现厚度与轮廓
背面：正对背面，呈现背面细节、接缝、扣件、磨损面

=== 画风（必须遵守）===
${style}

=== 严格禁止 ===
- 画面里不能出现人、手、手指或任何生物
- 只能是孤立道具，干净背景
- 不要展示道具被拿着或穿戴的样子
- 三个面板之间必须保持一致的光照、比例、轮廓和材质
- 细节点要画出来：宝石、缝线、做旧、非文字的表面痕迹
- 🚫 任何地方都不得出现可读文字。即使描述里提到封面标题、招牌、标签、卷轴文字、刻字，也必须画成不可读的抽象笔画或空白纹理
- 不要添加文字、标签、面板标题、说明、编号、箭头、logo、水印、签名、可读字母、汉字或英文单词
- 不要加入杂乱或抢戏的背景

=== 负面词 ===
${avoid}`;
}
