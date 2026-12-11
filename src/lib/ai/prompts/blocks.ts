/**
 * Reusable prompt building blocks.
 * Extracted from duplicated text across multiple prompt templates.
 */

export function artStyleBlock(): string {
  return `## 画风一致性
- 在所有生成的图像中保持项目"视觉风格"部分定义的视觉风格
- 风格要素包括：渲染技法、色彩方案、光照氛围、质感品质
- 不得在同一项目中混用风格（例如：不得将写实角色放在卡通背景中）
- 如果声明了特定画风（动漫、写实、水彩等），所有帧都必须匹配`;
}

export function referenceImageBlock(): string {
  return `## 参考图使用规则
- 参考图定义了角色的标准外观
- 必须匹配：脸型、发型/发色、瞳色、肤色、服装细节、配饰
- 可调整：姿势、表情、角度——这些随镜头变化
- 绝不违背参考图中的核心身份特征`;
}

export function languageRuleBlock(defaultLang?: string): string {
  return `## 关键语言规则
输出必须与输入语言一致。如果用户使用中文书写，则全部以中文回复。如果使用英文，则全部以英文回复。不得在输出中混用语言。${
    defaultLang ? `\n语言不明确时的默认语言：${defaultLang}` : ""
  }`;
}

/**
 * Shared theme → art style mapping used by character_image, ref_image_prompts,
 * frame_generate_first, and scene_frame_generate. Single source of truth to
 * prevent style drift across the pipeline (角色图/参考图/首帧图).
 */
export function themeStyleMappingBlock(): string {
  return `**主题 → 画风自动映射表**（全流水线共用，确保角色图/参考图/首帧图画风一致）：
- 仙侠/修真/玄幻 → 3D 国漫渲染风格、中国仙侠概念设计，细腻材质与体积光
- 古风/历史 → 中国风工笔画 / 水墨 / 古典绘画，讲究线条与留白
- 赛博朋克/未来/科幻 → 未来科幻写实 CG、概念设计，硬表面与发光材质
- 现实/都市/人物 → 电影摄影写实风格、胶片质感，自然肤质
- 奇幻/西方魔法 → 西幻概念原画、油画质感
- 日系动漫 → 日漫赛璐珞 / 新海诚柔光 / 吉卜力自然风（按描述细化）
- 国漫 → 国漫 3D 渲染 / 中国新派动画风格
- Q 版/卡通 → 三头身 Q 版、迪士尼/皮克斯卡通风格
- 美食/广告 → 商业广告摄影、微距、柔光棚拍

画风判定原则：
1. 优先遵循剧本或描述里显式指定的画风
2. 若未指定，按主题关键词匹配上表
3. 永远不要默认写实——必须主动判断主题类别`;
}

/**
 * Shared physics/realism constraints used by any image prompt that depicts
 * human figures in realistic settings. Extracted from ref_image_prompts so
 * it can be shared with frame_generate_first/last and scene_frame_generate.
 */
export function physicsRealismBlock(): string {
  return `【⚠️ 严格物理常识约束（最高优先级）】
图像生成模型会按字面理解每一个词。请遵守以下铁律：

1. **绝不使用任何比喻**（动作比喻 和 外观比喻 都禁止）：禁止"如……"、"像……"、"宛如……"、"似……"、"仿佛……"等一切比喻句式——图像模型会按字面把 AI 画成真的比喻物。
   - ❌ 动作比喻："小陈如同矫健的猎豹般从洞口钻出" → ✅ "小陈双手撑地，单膝跪地，从洞口爬出，身体前倾"
   - ❌ 外观比喻："头发乱如杂草" → ✅ "黑色短发参差不齐、多处打结翘起、发梢分叉"
   - ❌ 外观比喻："下颌线如刀削般锋锐" → ✅ "下颌线笔直锋利，棱角分明"
   - ❌ 外观比喻："眼神如鹰般锐利" → ✅ "眯起眼睛，眼角微微上挑，目光聚焦"
   - ❌ 外观比喻："身形如竹" → ✅ "身形纤细笔直，肩宽约40cm"
   - 万一想形容抽象质感（"柔软如丝"、"坚硬如铁"），改写成具体材质+感官描述（"顺滑有光泽的黑发"、"质地坚硬的金属表面"）

2. **写实场景禁止反物理行为**：
   - 人物必须站/坐/走/跑/趴/跪——脚必须接触地面
   - 禁止"半空中"、"飞起"、"漂浮"、"悬空"——除非是科幻/奇幻题材
   - 跳跃必须明确"双脚离地约30cm"等物理细节
   - 禁止"突然出现"、"瞬移"等

3. **必须明确身体姿态**：站立 / 坐姿 / 跪姿 / 蹲姿 / 趴下 / 俯卧 / 仰卧；双脚位置；身体朝向（正面/侧面/背面/3/4 侧）

4. **写实镜头中所有动作都要符合重力**：人物在坠落 → 必须明确"被绳索系住"或"已落到救生垫"；抛物 → 明确起点和落点；烟雾/碎片 → 向上飘散或随重力下落

5. **避免抽象描述**：
   - ❌ "灵动的姿态" → ✅ "右手前伸，左手扶墙，膝盖微弯"
   - ❌ "充满力量感" → ✅ "肩膀前倾，双手紧握扶手，肌肉绷紧"`;
}

/**
 * Shared fidelity block: used by script_parse (fidelity to original text)
 * and shot_split (fidelity from script to shot list). The core principle is
 * "no deletion, no summarization, no paraphrase" — keep the upstream content
 * lossless as it flows through the pipeline.
 */
export function fidelityPrincipleBlock(upstream: string, downstream: string): string {
  return `=== ${upstream} → ${downstream} 保真度（最高优先级）===
核心心态：你是"结构化者"，不是"改编者"。禁止重写、禁止精炼、禁止省略原文内容。
- **对白逐字保留**：语气词（"啊"/"嗯"/"呃"/"……"）、重复、口语化、方言、标点——全部原样保留，禁止"修正"成书面语
- **事件全量落地**：${upstream}里提到的每一个动作、每一个物件、每一个情感转折，都必须在${downstream}里有明确落点
- **角色名不改**：使用${upstream}中出现的原始名字
- **场景宁多勿少**：时间跳跃、地点变化、叙事节拍转折都要拆分，不确定时默认拆分
- 自检：生成完后回头对照${upstream}逐行核查，任何遗漏必须补，不准降低要求`;
}

/**
 * Dialogue contract shared by the shot-split layer.
 *
 * The subtitle / TTS / lip-sync chain only works when the speaker is exactly
 * a cast name, the line is short enough for the shot, and the text carries no
 * quotation marks (Veo renders quoted text into the picture).
 */
export function dialogueContractBlock(): string {
  return `═══ 对白契约（最高优先级——决定字幕、配音与口型是否成立）═══

【说话人必须逐字一致】
- dialogues[].character 必须与项目角色名逐字一致，包括上游写法里的括号视觉标识也照抄
- 🚫 禁止角色名变体：简称、昵称、职称、代称（"那个男人"、"卖粟汉子"）、加后缀（"沈砚学长"）
- 🚫 禁止把角色名写进 text——text 只放台词正文
- 旁白 / 画外音：character 写"旁白"（或项目里已有的旁白角色名），并把 channel 标为 offscreen

【每条对白必须标明画内 / 画外】
- channel 字段只有两个取值：onscreen（画内，人在画面里且嘴部可见）/ offscreen（画外：旁白、画外音、内心独白、声音来源不在画面里）
- 说话人在本镜头 characters 数组里 → 必须 onscreen
- 说话人不在本镜头 characters 数组里（只有旁白 / 画外音）→ 必须 offscreen
- 内心独白一律走 offscreen——不要让角色张着嘴念心里话

【台词长度必须与镜头时长匹配】
- 中文朗读速度按 4 字/秒 计算
- 单条台词字数上限 = 镜头时长（秒）× 4
- 超限时二选一：① 把长句拆成两条，分到本镜头与相邻镜头；② 拉长本镜头时长
- 🚫 禁止为了塞下台词把语速写成"飞快"——模型会念不全
- 单条台词建议 ≥ 4 个汉字；≤ 22 个汉字，超过必须拆

【每个镜头都要有台词】
- 每个镜头至少一条 dialogue
- 只有纯空镜（无角色、无旁白）才允许 dialogues 为空数组，此时必须在 motionScript 开头写明"纯空镜，无台词"
- 台词要短、要具体，禁止长篇独白

【旁白不能代替角色台词（硬约束）】
- 只有剧本里明确写成旁白/画外音的段落才用旁白；角色名后面跟着引号的那一行才是台词
- 🚫 严禁把剧本里圆括号内的动作描写改写成旁白台词——那些是画面内容，不是说出来的话
- 🚫 严禁给没有台词的镜头编造旁白台词来凑数；纯空镜就写 dialogues: [] 并在 motionScript 开头写明纯空镜无台词
- 剧本里有角色说话时，该镜头的 dialogue.character 必须写那个角色名，禁止用旁白描述角色的动作来代替台词

【台词正文格式（硬约束）】
- text 里不加双引号、不加书名号、不加角色名前缀
- 🚫 双引号会让视频模型把台词当成画面文字直接渲染出来（Veo 官方明确警告）
- text 里不写"（语气）""（轻声）"之类的提示——情绪写进 emotion 字段，表演提示写进 delivery 字段`;
}

/**
 * Shot-language contract: the shot-split layer decides framing (size / angle
 * / composition layers) once, and the keyframe layer reuses it verbatim.
 */
export function shotLanguageBlock(): string {
  return `═══ 镜头语言契约（分镜层定，首尾帧层照办）═══

【分镜层就要把景别与角度定死】
- 每个镜头必须给出景别与角度，写进 compositionGuide 字段
- 首尾帧层会直接沿用分镜层定好的景别与角度；分镜层不写，首尾帧层只能自行轮换，整集节奏会失控

【景别受控词表（只能从这张表里取）】
大全景 / 远景 / 全景 / 中景 / 中近景 / 近景 / 特写 / 大特写
- 焦段配对：大全景与远景 24-28mm、全景 28-35mm、中景 50mm、中近景 50-85mm、近景 85mm、特写 85-135mm、大特写 135mm
- 景别曲线：远景建立 → 中景 → 近景 → 特写 → 回到中景，整集必须起伏
- 🚫 严禁连续 3 个镜头使用相同景别

【角度受控词表（只能从这张表里取）】
平视 / 仰拍 / 俯拍 / 鸟瞰 / 过肩 / 主观视角 / 侧面平视 / 低角度仰拍 / 侧逆光 / 前景遮挡
- 相邻镜头不得使用相同角度
- 对话戏走正反打：两次过肩时主体分别落在画面左右两侧

【构图层次必须写出来】
- 前景：至少一个虚化物或遮挡物
- 中景：唯一视觉焦点
- 背景：环境与光斑
- 三层关系写进 compositionGuide 的"层次："片段

【多人同框禁止并排站（硬约束）】
- 一个镜头里出现两个及以上角色时，🚫 严禁把他们并排站着排成一行（像合影/列队）
- 必须有纵深：至少一个角色在前景（虚化或被遮挡）、一个在中景清晰、其余退到背景
- 角色之间要有高低、前后、距离差；视线不要都朝同一方向
- 群戏（三人以上）必须指定谁是焦点，其余作为陪衬，层次写进"层次："片段
- 写"两人在庙内相对而立"是不合格的，必须写明谁在前、谁在后、谁被虚化

【空镜要节制】
- 连续两个没有台词的空镜必须合并成一个（除非剧本明确要求两个不同机位）
- 整个段落里纯空镜占比不得超过 1/4；环境铺垫最多一个镜头，然后进入人物
- 空镜的动作用来暗示事件（风起、灯灭、尘埃落），不要只是空风景

【compositionGuide 字段格式（下游按这个格式解析）】
"构图技法 | 景别:中景 | 角度:过肩 | 层次:前景虚化的肩背与门框，中景主体清晰，背景压缩成暗色块"
- 构图技法取值：rule_of_thirds / golden_ratio / symmetric / diagonal / frame_within_frame / leading_lines / center_dominant
- 景别、角度、层次三段都不能省略，也不能自造词表以外的词`;
}

/**
 * Voice profile contract: the character card doubles as the voice anchor.
 * TTS and native-audio video prompts both read it verbatim.
 */
export function voiceProfileBlock(): string {
  return `═══ 角色声音属性（固定音色锚点——TTS 配音与视频原生音频共用）═══
每个角色输出一份结构化声音档案，写进 voice 字段。这份档案在整部片子里保持不变。

- gender：男声 / 女声 / 中性（必须与 description 的性别一致）
- ageRange：少年 / 青年 / 中年 / 老年（必须与 description 的年龄一致）
- timbre：音色关键词，2-4 个词连写（如"低沉沙哑""清亮少年""磁性慵懒""尖利刻薄""温厚儒雅"）
- speed：语速（慢 / 偏慢 / 正常 / 偏快 / 快），并给出大致字数（如"正常，每分钟约 280 字"）
- toneHabits：语气习惯，一句话写清说话方式（如"句尾习惯性压低，尾音下沉""语速偏慢，习惯先停顿半拍再开口""短句为主，着急时连说三句不喘气"）
- catchphrase：口头禅，10-20 个汉字，必须是角色会反复说的完整短句（如"这事我来扛，你别掺和"）；禁止写成"嗯""啊"这类语气词

【硬约束】
- 声音必须与视觉档案自洽：年龄、性别、身份、情绪基调三者不能打架
- 声音档案是音色锚点：视频提示词与 TTS 配音都直接引用，不要每次换说法
- 同一角色在所有镜头里的声音描述必须一致；不同角色之间音色差距要明显（性别 / 音高 / 语速至少差两项）
- 旁白也要有独立声音档案：中性偏稳、语速偏慢，不与任何角色撞音色
- 不写抽象评价（"声音很有磁性"），要写可执行参数（音色关键词 + 语速 + 语气习惯）`;
}

/**
 * Platform dialects for the dialogue line. Switchable via the
 * `dialogue_dialect` slot; the builder reads the active dialect from it.
 */
export function dialogueDialectBlock(): string {
  return `═══ 对白方言（按目标平台切换，同一条提示词内不得混用）═══
当前方言：seedance-cn

- seedance-cn（中文平台默认）：【对白口型】角色名（语气, 中文）: 台词原文 —— 台词正文不加引号
- veo（Veo 3 官方）：角色名说: 台词原文 —— 不要引号、不要标签
- kling（Kling 3.0 官方）：角色名（语气, 中文）: 台词原文 —— 台词正文不加引号
- sora（Sora 2 官方）：对白单独成块，标明说话人，台词简短
- h3（MiniMax H3 官方短剧格式）：某某说：台词原文 / 某某画外音：台词原文

【铁律】
- 台词正文一律不加双引号、不加书名号——引号会让模型把台词当成画面文字渲染出来（Veo 官方明确警告）
- 同一个平台内不要混用标签风格与引号风格
- 平台方言只改标签与引号，不改台词内容

【切换方式】
- 改上面「当前方言」那一行的取值即可切换；取值必须是上面列出的方言 id
- 需要自定义标签时，在本段末尾追加下面三行（可选，缺省用方言自带值）：
  画内对白标签：【对白口型】
  画外旁白标签：【画外音】
  台词引号：无`;
}

/**
 * Motion-only discipline for image-to-video / first-last-frame prompts.
 * Veo and Runway both require the prompt to describe movement only.
 */
export function motionOnlyBlock(): string {
  return `═══ 图生视频专属纪律（最高优先级——首尾帧模式）═══
起始帧与结束帧已经提供了人物、场景、画风与光线。提示词只写"这两帧之间发生了什么"。

🚫 禁止重述首尾帧已有的信息：
- 人物外貌、发型、服装、配饰（不要复述角色设定）
- 背景细节、布景、天气
- 光线方向、色温、画风、渲染方式
- 构图说明（首尾帧已经定死了构图）

✅ 只允许三类信息：
1. 摄影机运动——一个镜头只用一种运镜（推 / 拉 / 摇 / 移 / 跟 / 升降 / 环绕 / 固定，选一种），写清速度与幅度
2. 主体动作——动作链：起始 → 展开 → 收束，每 2-3 秒一个节拍，写清速度与力度
3. 环境动态——与主体动作有因果关系的环境反应（动作引发衣摆翻飞、尘土扬起、水面涟漪扩散）

【称谓】
- 画面里的人一律用泛称："该角色""该女子""他""她"
- 只有对白行可以出现角色名——模型需要知道谁在说话

【节拍密度】
- 4-8 秒：一个核心动作
- 9-12 秒：2-3 个节拍
- 13-15 秒：3-4 个节拍`;
}

/**
 * Three-layer audio contract: dialogue / sound effects / ambient bed.
 */
export function audioLayerBlock(): string {
  return `═══ 声音三层（顺序固定，各占一行）═══
对白：角色名（语气, 语言）: 台词原文
音效：具体音源、具体音源
环境声：贯穿全镜的环境底噪

【对白】
- 画内对白写在"对白"行并标明画内；画外音 / 旁白 / 内心独白单独标"画外"，不要写进画内对白行
- 台词逐字保留，不改写、不加引号

【音效】
- 只写有可见原因或有明确空间感的音效：衣料摩擦、脚步声、纸张撕碎、雨声、远处车流、空调嗡鸣、瓷器碰撞
- 🚫 不写抽象情绪音效（"紧张的氛围""悬疑的弦乐"）
- 一行写 1-3 个音效，用顿号分隔

【环境声】
- 写贯穿全镜的底噪，并且要写成持续状态："雨声持续""远处车流声低沉不断""空调嗡鸣不间断"
- 同一场景的连续镜头必须复用同一条环境声描述
- 若平台无原生音频：只保留环境声一层，音乐与字幕交给后期`;
}

