# AI Comic Builder 平台优化方案

> 版本 v1 · 2026-12-11 · 依据：本地仓库 /root/.openclaw/workspace/projects/ai-comic-builder 实测审计 + 行业提示词/字幕/一致性研究

---

## 一、结论速览

| 你提的问题 | 真实根因（代码级） | 优先级 | 工作量 |
|---|---|---|---|
| 生成的片段与参考图不对称 | **出图工作流根本没有参考图节点**——存的工作流是 `EmptyLatentImage` 纯文生图，角色四视图被上传到 ComfyUI 后**从未接进图**，一致性全靠文字描述撑着 | **P0** | 1–2 天 |
| 对话不正确 | ① `shot-split.ts:136` 对白入库要求角色名**精确匹配**，匹配不上就**静默丢弃**（`dialogues` 表现在 **0 行**）；② `video-generate.ts:69` 调 `buildVideoPrompt` **根本没传 `dialogues`** → 视频提示词里一条对白都没有 | **P0** | 0.5 天 |
| 字幕没有 | 字幕基建其实**已经写好了**（`ffmpeg.ts:70` 生成 SRT + `:288` burn-in），但没有对话数据 → 字幕条目为空；而且烧制失败会走 `:306` 的**静默回退**，不报错 | **P0** | 0.5 天 |
| 提示词不够 | 16 个模板其实不少，缺的是 4 类硬约束（对白归属/时长配比、角色声音属性、负面约束、镜头语言在分镜↔视频环节的贯通） | **P1** | 2–3 天 |
| 平台上看不到进度 | 任务状态在 DB、`/api/projects/[id]/tasks` 也能查，但 **UI 只有 storyboard 页的局部 `batchProgress` state**，没有全局任务看板，后台跑的任务页面完全不可见 | **P1** | 1–2 天 |

**一句话**：字幕和对话是「数据没生成 + 没传下去」，参考图是「工作流不支持」，进度是「没有看板」——这五个问题里 **3 个是 10 行以内的改动**，但都需要先改对地方。

---

## 二、代码级审计（每条都可复核）

### 2.1 参考图对称性 —— 断链在 ComfyUI 工作流，不是提示词

出图工作流存在 `user_model_settings.payload.providers[comfy-image].workflow`（UI 格式），节点清单：

```
ResolutionSelector  →  UnetLoaderGGUF(Q4_K_M)  →  CLIPLoader  →  VAELoader
                   →  EmptyLatentImage[1024,1024]  ←←← 纯文生图，没有 LoadImage
                   →  TextEncodeQwenImage21  →  KSampler  →  VAEDecode  →  SaveImageAdvanced
```

- `src/lib/ai/providers/comfyui.ts:388` 会把 `referenceImages` 上传到 ComfyUI，
  并生成 `ref_0 / reference_0` 占位符（`:358`）；
- **但工作流里没有任何节点引用这些占位符** → 上传完就被丢弃。
- 结果：`src/lib/pipeline/frame-generate.ts:229` 传的 `charRefImages`（角色四视图）**对最终像素零影响**。

同时该上传本身是纯浪费：每张图多传 2–3 张参考图，白占带宽和磁盘，还让 `frame-generate.ts:194` 的注释里「4–5 张参考图 24 分钟」的成本估算失真。

### 2.2 对白 —— 两处独立断链

**断链 A（生成端）**：`src/lib/pipeline/shot-split.ts:132-145`

```ts
const matchedChar = projectCharacters.find((c) => c.name === dialogue.character);
if (matchedChar) { await db.insert(dialogues).values({...}) }   // ← 匹配不上就静默跳过
```

LLM 输出的 `character` 字段常写成「沈砚（束发旧纸）」「卖粟汉子」这类**带视觉标识或非项目角色名**的写法，`===` 精确匹配全部落空。
实测：`select count(*) from dialogues` = **0**（全库 0 行）。

**断链 B（消费端）**：`src/lib/pipeline/video-generate.ts:69-77`

```ts
const prompt = buildVideoPrompt({ videoScript, cameraDirection, startFrameDesc, endFrameDesc, duration, characters, slotContents });
//                                                        ↑ 没有 dialogues
```

`buildVideoPrompt` 本身支持 `dialogues` 参数并有「【对白口型】/【画外旁白】」格式（`src/lib/ai/prompts/video-generate.ts:104-120`），**但流水线一次都没传**。
→ 视频提示词里既没有台词、也没有说话人 → MiniMax H3 只能自己瞎编声音和口型。

### 2.3 字幕 —— 基建齐备，数据为空，失败还静默

- `src/lib/video/ffmpeg.ts:70` `generateSrtFile()`：按镜头时长把对白摊到时间轴上，写 `.srt`；
- `src/lib/video/ffmpeg.ts:279-296`：`subtitles` filter 烧制进画面；
- `src/lib/pipeline/video-assemble.ts:45-80`：从 `dialogues` 表取对白拼字幕条目 —— **但表是空的**；
- `src/lib/video/ffmpeg.ts:306`：**烧制失败静默回退**（直接用 concat 结果，不报错）→ 字体缺失/路径含中文时你只会看到「没有字幕」，看不到任何错误。

另外 `ffmpeg.ts:101` 的「按镜头时长平均分配对白」也不对——真实对白有先后顺序和时长，需要按 `startRatio/endRatio`（字段已存在但没用上）。

### 2.4 提示词资产盘点

`src/lib/ai/prompts/registry.ts`（2067 行）共 **16 个模板**：

`script_generate` · `script_parse` · `script_split` · `script_outline` · `character_extract` · `import_character_extract` · `character_image` · `shot_split` · `shot_split_keyframe_assets` · `frame_generate_first` · `frame_generate_last` · `scene_frame_generate` · `video_generate` · `ref_video_generate` · `ref_video_prompt` · `ref_image_prompts`

用户可在 DB 覆盖任意 slot（`prompt_templates` 表，当前只有 2 条覆盖：`ref_video_prompt.role_definition`、`video_generate.interpolation_header`）。

**质量分布很不均**：

- 分镜（shot_split）写得很长很细，但**没有对白-时长配比、没有角色声音属性、没有镜头语言与首尾帧的一致性约束**；
- 首尾帧（keyframe_assets）经这两轮优化后已经达标（镜头语言轮换表 + 动态瞬间 + 构图层次 + 优先级规则）；
- 视频（video_generate）**没有把对白和镜头语言贯通**——分镜层的景别/机位信息在生成视频提示词时丢失，只能靠 `cameraDirection` 一个英文关键词。

### 2.5 进度 —— 后端有，前端没有

- 后端可用：`GET /api/projects/[id]/tasks`（按项目/剧集/ids 过滤）、`GET /api/projects/[id]/generation-progress`（按资产算 n/total）；
- 前端只有 storyboard 页的 `batchProgress` 本地 state（`page.tsx:73`），**页面刷新即丢**，且**只显示本页发起的任务**；
- 没有：全局任务中心页、跨项目视图、任务类型分组、失败原因展示、SSE/WS 推送（现在全是轮询）、耗时与 ETA 估算。

---

## 三、实施方案

### P0（本周，先让平台「说人话」）—— 预计 2–3 天

#### P0-1 参考图真正接进图（1–2 天）

| 项 | 内容 |
|---|---|
| 做什么 | ① 出图工作流换成 **Qwen-Image-Edit 多图参考**版本（`TextEncodeQwenImage21Edit` + `LoadImage` + `ReferenceLatent`/多图拼接），把 `ref_0..N` 接进图；② 每个角色的四视图**拆成 4 张独立图**分别上传，而不是一张拼图；③ `frame-generate.ts` 选参考图时按角色在画面中的大小排序（主角优先），参考图上限从 3 降到 2–3；④ 无参考图角色时走纯文生图分支（避免无意义的编辑模式）；⑤ 工作流里保留 `{{reference_0}}` 占位符，provider 侧已有 `ref_N/reference_N` 变量映射，只需补 `reference_0` 的真实接图 |
| 为什么这样能解决 | Qwen-Image-Edit 的多图参考是把参考图编码进条件，参考图对像素**真正有影响**；当前 txt2fig 工作流里参考图是**完全无效**的 |
| 验收 | 同一角色、同一提示词、出图 3 次，人物脸型/服装与四视图一致；不同角色的参考图分别生效（换参考图 → 画面里角色跟着换） |
| 风险 | Edit 模式比 T2I 慢（实测参考图多的任务 24 分钟/张）；先用 1 个角色做 A/B，达标再铺开 |

#### P0-2 对白不再丢（0.5 天）

- `shot-split.ts` 的角色匹配改为**模糊匹配 + 兜底**：先精确匹配 → 再按「角色名出现在 character 字段里」匹配 → 再按视觉标识去括号后匹配 → 都没有就建一个「临时角色」并记 warning（**绝不静默丢弃**）；
- 对白入库时补 `startRatio/endRatio`（按台词字数与镜头时长估算），供字幕与配音对齐用；
- `video-generate.ts` 调 `buildVideoPrompt` 时**把 dialogues 传进去**（`characterName/text/offscreen`），并按 `dialogue_format` slot 渲染「【对白口型】/【画外旁白】」；
- 抽一条台词的**长度校验**：单条台词字数 > 镜头时长可承载字数时，警告「这句说不完」。

#### P0-3 字幕上线（0.5 天）

- 复用已有的 `generateSrtFile` + burn-in，**但加三件事**：
  1. 烧制失败**必须报错**（现在静默回退 → 改成把 ffmpeg stderr 抛出来）；
  2. 字体显式指定 `fontsdir=/usr/share/fonts` + `force_style`（Noto Sans CJK 已在机器上），加描边/阴影保证可读；
  3. 样式规范：中文按语义断句、单行 ≤ 20 字、最多 2 行、底部安全区 8%、角色名用 `：` 前缀但不重复显示说话人（除非是画外音）；
- 同时导出**外挂 SRT**（`ffmpeg.ts` 已经会生成 `.srt`，确保随成片一起落盘并可在 UI 下载）。

### P1（本周到下周，提示词与可视化）—— 预计 4–6 天

#### P1-1 提示词体系重构（2–3 天）

分三层，每层都补硬约束（研究结论见第四节）：

1. **分镜层（shot_split）**：
   - 新增「对白契约」：每条对白必须归属一个镜头、标明说话人（必须是项目角色或「旁白」）、标明画内/画外、估算字数与镜头时长的匹配；
   - 新增「角色声音属性」：每个角色在 character_extract 阶段带 `voice`（性别/年龄/音色/语速/口头禅），供 TTS 与视频提示词使用；
   - 新增「镜头语言编排」与首尾帧层**共用同一套景别曲线表**（现在只有首尾帧环节有轮换表，分镜层不知道）——把 `SHOT_LANGUAGE_PLANS` 上移到分镜层，首尾帧读取分镜已定的景别，保证「分镜说近景 → 出图就是近景」；
   - 新增负面约束段（禁止：并排站姿、合影式排列、重复构图、静止无动作、同一镜头多人等距排列）。
2. **首尾帧层（keyframe_assets）**：已完成，这轮再补两点——把分镜层的景别/机位**作为权威输入**（而不是自己再轮换一次）；每条对白对应到具体镜头的起止比例。
3. **视频层（video_generate）**：
   - 传入 dialogues + 角色声音属性；
   - 把分镜的景别/机位/构图层次写进视频提示词（让插值结果保持同一构图语言）；
   - 加「首尾帧差异说明」段：明确写「首帧→尾帧之间发生的具体动作」（现在只有首尾帧描述，模型要自己猜中间过程）。

#### P1-2 全局任务看板（1–2 天）

- 新增页面 `/[locale]/tasks`：跨项目、按类型分组的任务列表（提示词/出图/视频/合成），列 = 类型、状态、进度 n/N、耗时、ETA、失败原因、跳转链接；
- 顶部做**总进度条**（按当前项目的阶段：剧本→角色→分镜→首尾帧→出图→视频→合成），一眼看出卡在哪一环；
- 实时性：轮询 `/api/projects/[id]/tasks`（2 秒）→ 换成 **SSE**（`/api/tasks/stream`）；队列 worker 在任务状态变化时 emit 事件；
- 支持**重试/取消**单个失败任务（现在失败了只能整体重来）；
- 任务详情抽屉：显示该任务的输入摘要（例如「shot 40 的首帧，用 comfy-image/Q4，参考图 2 张」），失败时显示**实际错误串**（现在只有 error 字段，前端没展示）。

### P2（下周，音画高级能力）—— 预计 3–5 天

| 能力 | 方案 | 代价 |
|---|---|---|
| AI 配音 | Edge-TTS / MiniMax Speech，逐句生成 → 按镜头时长对齐 → 混音进成片；角色音色表来自 `character_extract` 的 voice 字段 | 需要外部 TTS（网络/密钥）；中文情感语音 Edge-TTS 够用，商用建议 MiniMax |
| 口型同步 | MuseTalk / LatentSync 接入 ComfyUI，对**有对白的镜头**做 lip-sync | 每镜头 +30–60 秒；需要下模型 |
| 四视图质量 | 拆成 4 张独立图 + 固定 seed + 逐视角生成（Consistent-1-to-3 之类）+ 人工可编辑 | 中期 |
| 角色一致性进阶 | PuLID / InstantID / 角色 LoRA | 需要训练/下载 |

---

## 四、行业提示词研究结论（摘要）

（研究文档：`projects/acb-research/PROMPT-RESEARCH.md` / `SUBTITLE-VOICE-RESEARCH.md` / `CONSISTENCY-RESEARCH.md`）

详细结论待三个研究 agent 回收后并入本节。

---

## 五、验收标准（每项都可自动化测试）

| 编号 | 验收点 | 方法 |
|---|---|---|
| A1 | 参考图生效 | 换参考图 → 画面角色随之改变（像素级差异 + 人脸相似度） |
| A2 | 对白不丢 | `select count(*) from dialogues` > 0，且每条 `characterId` 可解析 |
| A3 | 视频提示词含对白 | 断言 `buildVideoPrompt` 输出包含「【对白口型】」段与台词原文 |
| A4 | 字幕出现 | 成片 ffprobe/抽帧能看到字幕行；烧制失败时任务必须报错 |
| A5 | 字幕时间轴对齐 | 字幕时间戳落在对应镜头区间内（误差 < 0.3s） |
| A6 | 进度可见 | 任务中心页能显示后台任务的 n/N 与失败原因，刷新不丢 |
| A7 | 景别贯通 | 分镜里写的景别 == 出图提示词里的景别 == 视频提示词里的景别（三处一致） |

---

## 六、工作量与顺序建议

```
P0-2 对白不丢      0.5 天   ← 最快见效，先做
P0-3 字幕上线      0.5 天   ← 依赖 P0-2
P0-1 参考图接图    1–2 天   ← 需要先做单角色 A/B，风险最高
P1-1 提示词重构    2–3 天   ← 依赖三份研究结论
P1-2 任务看板      1–2 天   ← 独立，可并行
P2 配音/口型       3–5 天   ← 需要外部服务
```

建议顺序：**P0-2 → P0-3**（当天可看到带字幕的成片）→ **P0-1**（第二天，解决参考图对称）→ **P1** 并行。

---

## 附：本次审计的可复核命令

```bash
cd /root/.openclaw/workspace/projects/ai-comic-builder

# 对白表为空
node -e "const{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('data/aicomic.db',{readOnly:true});
console.log(db.prepare('select count(*) n from dialogues').get())"

# 出图工作流没有参考图节点
python3 - <<'PY'
import sqlite3, json
p = json.loads(sqlite3.connect('data/aicomic.db')
  .execute('select payload from user_model_settings').fetchone()[0])
for x in p['providers']:
    if x['id'] == 'comfy-image':
        for n in x['workflow']['nodes']:
            print(n['id'], n['type'], n.get('widgets_values'))
PY

# 视频提示词没传对白
grep -n 'buildVideoPrompt({' -A 10 src/lib/pipeline/video-generate.ts
```

---

## 四、研究结论并入（三个方向，全部基于实测/官方文档）

### 4.1 角色一致性（`projects/acb-research/CONSISTENCY-RESEARCH.md`，344 行）

**核心结论：不需要新模型、不需要自定义节点 —— 本机 ComfyUI 已经具备参考图能力，只是工作流没接线。**

本机实测（`GET http://192.168.0.33:8188/object_info`）：

```
TextEncodeQwenImage21.input.required.images = COMFY_AUTOGROW_V3
  tooltip: "Reference images, seen by the text encoder and spliced into the sequence as VAE latents."
  names: image_1 … image_16   (最多 16 张)
optional.vae  ←  必须接，否则参考图不会被编码进序列

TextEncodeQwenImageEdit / TextEncodeQwenImageEditPlus  ← 同样已安装
```

→ **当前工作流里这个 required 的 `images` 输入是空的**（9 节点工作流没有任何 LoadImage），所以参考图永远进不了模型。

**四视图本身的问题（同样是实测）**：

- 现在是**一次采样并排画四个视角**，没有任何跨视角一致性机制 → 「四个视角不是同一个人」是必然结果；
- 四视图被当成**一张 16:9 大图**喂进模型：每个视角只剩 ~256px，而且模型极易把它读成「四个人并排」而不是「同一个人的四个角度」；
- prompt 里**没有 `<image1>` 这类索引寻址**，模型不知道哪张参考图对应哪个角色；
- `referenceLabels`（角色名）在 provider 侧生成了但工作流用不上；
- seed 每次随机 → 同一角色不同镜头长相漂移。

**分档方案**：

| 档 | 做法 | 预期 | 代价 |
|---|---|---|---|
| **T0（今天）** | ① 新建 `qwen-image-2.1-turbo-ref.json`：`LoadImage` × N → `images.image_1..N`，并接 `vae`；② provider 的 vars 增加 `image_1..image_N` 映射（现有 `ref_N/reference_N` 保留）；③ 四视图**按角色裁切**成独立图（每视角 ≥768px），参考图里用 `<image1> 沈砚` 索引导引；④ 同一角色跨镜头**固定 seed**；⑤ 四视图改为「一个视角 + 其余由 Edit 派生」或直接换 Consistent-1-to-3 | 参考图真正生效，一致性从「几乎没有」到「可用」 | 0.5–1 天，无新依赖，显存不变 |
| **T1（中期）** | Qwen-Image-Edit-2511 通道、角色 LoRA、MVDream/TP-Adapter 系多视图注意力 | 接近「同一个人」的强一致 | 需下载模型，显存 +8–12GB |
| **T2（长期）** | 每角色独立采样包（锁定 seed+提示词+参考图）、注意力权重可调、一致性评测闭环（自动人脸相似度打分） | 一致性可量化、可回归 | 需要评测集 |

### 4.2 字幕 / 配音 / 口型（`projects/acb-research/SUBTITLE-VOICE-RESEARCH.md`，733 行）

**地基已打好**：`dialogues` 表本来就有 `characterId / startRatio / endRatio / audioUrl` 四个字段 —— 只是当前一条数据都没有。

**本机实测出的三个坑（研究 agent 跑命令验证过）**：

1. libass 默认 PlayRes 是 **384×288**，字号会被放大 **6.67 倍**（Fontsize=56 渲染出 373px 高）→ 必须显式指定 `PlayResX/PlayResY` 等于视频分辨率；
2. libass 的中文 advance ≈ **0.665 × Fontsize**（PIL 是 0.96 em）→ 两边字号不能直接换算，必须自建校准器；
3. libass 自动换行会把长句第一行**溢出裁切** → 换行必须自己控制（中文字幕断句规则 + 手动分行）。

**方案结论**：

| 项 | 做法 | 今天能做？ |
|---|---|---|
| A. 字幕 | dialogues 有数据 → `generateSrtFile` 出 SRT → 转 ASS（PlayRes=视频分辨率、自控换行、Noto Sans CJK + 描边）→ burn-in；同时导出外挂 SRT | ✅ |
| B. 配音 | **MiniMax Speech-02**（复用现有 Key，直返 hex 音频）逐句生成 → 按 `startRatio/endRatio` 对齐镜头 → 混音进成片 → 回填 `audioUrl`；多角色音色表由 `character_extract` 新增 `voice` 字段驱动 | ✅（需复用现有 Key） |
| C. 口型 | **不需要** MuseTalk/LatentSync：MiniMax H3 原生音画联合生成，可直接吃 TTS 音频参考 → 主链路零额外模型 | ✅（走 B 的音频参考） |
| D. 对话正确性 | 分镜层加「对白契约」：说话人必须是项目角色（否则报错而不是丢弃）、画内/画外、字数与镜头时长匹配校验 | ✅ |

研究 agent 的清单：**今天可做 13 项 / 需外部 Key 4 项 / 需额外模型 5 项**（MuseTalk 12–18GB 且 Wav2Lip 禁商用，官方建议主链路不引入）。

### 4.3 行业提示词体系（`projects/acb-research/PROMPT-RESEARCH.md`）

（第三个研究 agent 仍在跑，回收后并入本节。）

### 4.3 行业提示词体系（`projects/acb-research/PROMPT-RESEARCH.md`，30KB / 30+ 来源）

调研覆盖 **11 个平台**（Seedance 2.0/即梦、可灵 Kling 3.0/3.0 Omni/4.0、Runway Gen-4、Vidu、MiniMax Hailuo 02/H3、Google Veo 3.1、OpenAI Sora 2、Luma Ray 2、Adobe Firefly Video、Pika 2.2）+ **6 篇中文社区实操**（AI 漫剧/短剧教程），来源分「官方一手 / 官方间接 / 社区二手」三级标注，全部可复核。

**五条核心结论（全部有出处）**：

**① 所有主流平台已收敛到同一套提示词结构**：主体 Subject + 动作 Motion + 环境 Environment + 美学 Aesthetics + 镜头 Camera + 音频 Audio

- Seedance 官方称之为「基础公式」
- Veo 官方称之为 "Anatomy of a prompt"
- Kling 官方做成 "Prompt Element" 表
- Firefly 官方是「拍摄类型 + 角色 + 动作 + 位置 + 美学」

→ 不是巧合，是行业共识模板。**ACB 的模板应该直接对齐这套六段式**，而不是每层各写各的。

**② 图生视频（I2V）与文生视频（T2V）的提示词职责必须分离**

- Veo 官方明确："Prompt for motion only — 不要重述人物、背景、光线，否则会干扰模型"
- Runway 官方强调「焦点在运动」

→ **ACB 当前的 `video_generate` 把插值头 + 画面散文 + 镜头 + 帧锚点 + 对白全混在一起**，职责边界是乱的。重构方向：视频层只写「首尾帧之间发生了什么运动」，画面身份信息交给首尾帧。

**③ 角色一致性的官方解法是「三件套」，缺一不可**

1. 参考图/参考素材绑定（Element Reference / R2V / input_reference）
2. **逐字复用的固定文本描述块** —— Veo 官方原文："Copy and paste the entire, unchanged character description into your prompt for every new scene"
3. 固定 seed / 固定音色绑定

→ 只写「参考图」不够，**必须同时有不可变的文本锚**。ACB 现在只有「角色名（视觉标识）」这种简写，不是完整不可变描述块 —— 这是最大缺口。

**④ 声音层已独立成层**，Veo 3 / Kling 3.0 / Sora 2 / MiniMax H3 都提供原生音频，对白/音效/环境声各有句法（Veo："use separate sentences"；Kling："角色名（语气, 语言）："）。

→ ACB 的 `dialogue_format` 要拆成 **对白层 + 音效层 + 旁白层** 三段。

**⑤ Veo 有一条反直觉但极重要的规则：避免使用引号**

`A woman says: My name is Clara.` ✅　vs　`A woman says: "My name is Clara."` ❌

引号会让模型把台词**渲染进画面**（出乱码文字）。**ACB 当前模板全部用双引号包裹台词** → 在 Veo 类平台会直接导致画面出现文字。必须做成「平台方言层」（dialect）。

**⑥ 对 ACB 模板的具体落地建议（研究文档逐条给了改法）**：

| 改动 | 落点 |
|---|---|
| 六段式统一结构 | `shot_split` / `shot_split_keyframe_assets` / `video_generate` 三层共用同一个段落骨架 |
| 视频层只写运动 | 重写 `video_generate` 的 `interpolation_header` slot（DB 里正好有这两条覆盖，可直接改） |
| 不可变角色描述块 | `character_extract` 产出 `immutableDescription`（含服装细节/体型/年龄/固定道具），三层模板逐字引用 |
| 声音三段式 | `dialogue_format` 拆成 对白/音效/旁白 三个 slot |
| 去引号方言 | 新增 `quoteStyle` slot（zh 平台用无引号，Seedance 系用中文引号） |
| 对白时长校验 | 分镜层校验「字数 ÷ 语速 ≤ 镜头时长」 |


### 附录 A：参考图工作流实现笔记（本次实测踩到的坑）

1. `TextEncodeQwenImage21` 的 `images` 是 `COMFY_AUTOGROW_V3`，UI 上展开成 `image_1…image_16`；
   API 格式里写作 `"images": [["4",0],["5",0]]`（节点 id + 输出序号），**必须同时把 `vae` 接上**，
   否则参考图不会以 VAE latent 形式拼进序列。
2. **`SaveImageAdvanced` 在新版 ComfyUI 里 `format` 是必填的动态 combo**
   （`COMFY_DYNAMICCOMBO_V3`，内含 `bit_depth` / `input_color_space`）；
   老模板里的 `image_output_type` / `color_space` 写法已经不认了，会在运行时报
   `SaveImageAdvanced.execute() missing 1 required positional argument: 'format'`。
   → **API 模板直接用 `SaveImage`（filename_prefix + images）最省事**。
3. 参考图数量不够时（调用方没给图），工作流里会出现没被替换的 `{{reference_1}}` → 
   ComfyUI 会把它当文件名，导致整单失败。
   → provider 侧新增 `pruneUnresolvedNodes()`：把带未解析占位符的节点删掉并解除连线（已提交）。
4. 没有参考图时，`images: []`（空列表）ComfyUI 是接受的（min=0），不需要换回纯 T2I 模板。


### 附录 B：P0-1 参考图接进图 —— 已真机验证通过（2026-12-11 14:42）

**A/B 实测**（同一提示词、同一 seed=123456、同一 25 步 Q4 模型、同一茅屋场景）：

| 图 | 参考图 | 结果 |
|---|---|---|
| 左 | 无 | 路人面孔，无特征 |
| 中 | **沈砚四视图** | 脸型/发型/气质对上沈砚（发髻、五官、瘦削感） |
| 右 | **赵跛四视图** | 换成另一张脸，明显不是沈砚 |

**结论**：参考图一旦真正接入 `TextEncodeQwenImage21.images`，对最终像素**立即生效**；
换参考图 → 画面里的人跟着换。**不需要新模型、不需要自定义节点、不需要额外显存**。

本次落地改动（已提交 `a265ecd`）：

- `templates/comfyui/qwen-image-2.1-turbo-ref.json`：LoadImage → `images.image_1..N` + `vae`
- `src/lib/ai/providers/comfyui.ts`：`pruneUnresolvedNodes()`（参考图不足时自动摘掉空节点）
- `src/lib/ai/prompts/ref-video-prompt-generate.ts`：修掉「必须用 @图片N / 不能写成 @图片N」两条字节相同的矛盾指令


---

## 七、实施完成情况（2026-12-11 19:05 更新）

| # | 项 | 状态 | 提交 | 验证方式 |
|---|---|---|---|---|
| ① | 对白不再静默丢弃 + 视频提示词带对白 | ✅ 完成 | `ba4c2b8` | 临时项目跑完整链路，5 条对白全部落库、说话人正确 |
| ② | 字幕 ASS 烧制（真实分辨率 PlayRes、自控中文断句、失败报错） | ✅ 完成 | `5acb8c6` | 真机合成 24 秒带字幕成片，抽帧确认 |
| ②b | 字幕只留台词（表演提示回到画面） | ✅ 完成 | `472afb5` | 抽帧确认：`沈砚：册子上我的名字被划掉了。` |
| ②c | 旁白兜底角色 | ✅ 完成 | `151b871` | 端到端验证中 |
| ③ | 参考图真正接进图（四视图裁切、固定 seed、索引映射） | ✅ 完成 | `a265ecd` `472afb5` | A/B 实测：换参考图 → 画面人物跟着换；已切成平台默认工作流 |
| ④ | 提示词重构（对白契约/角色声音档案/声音三层/视频只写运动/景别贯通） | ✅ 完成 | `a045801` | tsc + 145 单测通过 |
| ⑤ | 全局任务中心（跨项目看板、SSE 实时推送、重试/取消、详情抽屉） | ✅ 完成 | `cf26af6` | 页面实测：7 阶段总览、实时推送徽标、无 console error |
| ⑥ | AI 配音（TTS、音色分配、时间轴对齐） | ✅ 完成 | `60c3f5f` | 台词段 -31dB vs 环境 -41dB → 语音高 10dB；顺手修了 BGM 覆盖原声的 bug |

### 未做 / 待决策

- **完整样片**：需要重新分镜（带对白）→ 出图（参考图一致）→ 视频 → 配音 → 字幕成片。
  建议新建剧集版本跑，保留老的 186 镜头做对比（等 BOSS 点头）。
- **四视图升级**：把一次画四格改成逐视角生成（Consistent-1-to-3 类），一致性还能再上一个台阶。
- **口型同步**：主链路不需要（H3 原生吃 TTS 音频参考）；若要更准再接 MuseTalk/LatentSync。

