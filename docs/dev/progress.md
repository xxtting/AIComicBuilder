# 开发日志（progress.md）

## 2026-12-06 22:47

### 做了什么
- 拉取并深读两个仓库（AIComicBuilder + vibe-coding），产出 `acb-research/ARCHITECTURE.md`（1623 行）与
  `acb-research/DEV-WORKFLOW.md`（1007 行）
- 本地部署 AIComicBuilder：源码落地 → 依赖 → 建库 → 起服务 → 验证

### 验证结果
| 项 | 命令 | 结果 |
|----|------|------|
| 类型 | `pnpm exec tsc --noEmit` | ✅ 零报错 |
| 建库 | `pnpm exec drizzle-kit push --force` | ✅ data/aicomic.db，21 张表 |
| 首页 | `GET /zh` | ✅ 200，97KB，标题「漫剧」 |
| 重定向 | `GET /` | ✅ 307 → /zh（i18n middleware） |
| 写库 | `POST /api/projects` | ✅ 201，id=eXq7Gv2gmPKE |
| 启动 | bootstrap 日志 | ✅ migrations baselined / providers init / pipeline handlers / task worker |
| 截图 | playwright chromium 无头 | ✅ 首页 + 设置页 |

### 提交
- 6acd9a1 chore: upstream baseline snapshot + local dev env
- ecea416 chore(deps): pnpm-workspace.yaml → pnpm 11 allowBuilds
- 8954ece docs: AGENTS.md
- ad62a14 chore(scripts): dev.sh / setup.sh
- 312a417 docs(spec): Ark Seedream 图像供应商 SPEC


## 2026-12-06 23:25

### 做了什么
- 引入单元测试底座：**Node 24 内置 test runner**（零新增依赖，lockfile 未动）
  - tests/hooks/alias.mjs — resolve hook，把 @/... 映射到 src/...，并给无扩展名的相对导入补后缀
  - tests/register.mjs — 注册 hook
  - tests/unit/ 4 个用例文件
- 实现 src/lib/utils/concurrency.ts：有界并发核心（结果同序、失败不抛、并发上限、非法 limit 抛错）
- 落盘 SPEC：docs/superpowers/specs/2026-12-06-batch-generation-concurrency-design.md
  （列出 6 处需要替换的裸 Promise.all、并发上限来源、断点续跑规则、7 条可执行验收命令）

### 验证结果
| 项 | 命令 | 结果 |
|----|------|------|
| 单元测试 | pnpm test | ✅ 22 tests / 22 pass / 0 fail |
| 类型 | pnpm exec tsc --noEmit | ✅ 零报错 |
| 锁文件 | git diff pnpm-lock.yaml | ✅ 未改动（无新增依赖） |

### 为什么不用 vitest
本机 npm 源（npmmirror / 华为云 / npmjs 走代理）解析**单个包**的 metadata 都要 40-140 秒，
792 个包的重新解析不可行；且新增测试依赖会改动上游 pnpm-lock.yaml。
Node 24 原生支持运行 TypeScript + 内置 test runner，零依赖即可落地。


## 2026-12-07 09:20

### 做了什么
- **批量生成改有界并发**（SPEC `2026-12-06-batch-generation-concurrency-design.md` 已 status: done）
  - `src/lib/utils/concurrency.ts` 增加 `mapWithConcurrencyValues`（Promise.all 语义等价版）
    与 `getBatchConcurrencyLimit`（读 `BATCH_CONCURRENCY_LIMIT`，默认 3，非法值回退）
  - `generate/route.ts` 里 9 处裸 Promise.all / Promise.allSettled 全部替换：
    角色四视图、剧本分镜、帧生成、视频提示词、视频生成、场景参考帧、参考视频、首尾帧提示词
  - 保留 3 处 `Promise.all`（批量前把 shots 标记为 generating，纯本地 SQLite 更新，微秒级）
- **接入 ComfyUI 供应商**（图像 + 视频共用）
  - `src/lib/ai/providers/comfyui.ts`：占位符替换、尺寸解析、产物收集、参考图上传、
    `/prompt` 提交 → `/history` 轮询 → `/view` 下载落盘
  - `provider-factory.ts` 注册 protocol=comfyui（图像与视频各一个分支）
  - `model-store.ts` 扩展 Provider/ModelConfig，增加 workflow / workflowVideo 字段
  - 设置页新增 ComfyUI 协议选项 + 图片/视频工作流 JSON 输入框
  - **用假 ComfyUI 服务做了端到端集成测试**（本地起 http 服务模拟 /prompt /history /view /upload/image），
    验证模板渲染、提交、轮询、下载落盘全链路

### 验证结果
| 项 | 命令 | 结果 |
|----|------|------|
| 单元+集成测试 | pnpm test | ✅ 40 tests / 40 pass / 0 fail |
| 类型 | pnpm exec tsc --noEmit | ✅ 零报错 |
| 生产构建 | pnpm build | ✅ Compiled successfully in 27.7s |
| 路由冒烟 | POST /api/projects/{id}/generate | ✅ 201 |
| 界面 | 设置页截图 | ✅ ComfyUI 协议 + 工作流输入框渲染正常 |

### 待 BOSS 提供
- ComfyUI 内网地址（默认填 http://127.0.0.1:8188）
- 出图 / 出视频的工作流 JSON（API 格式），贴进设置页即可


## 2026-12-07 09:45

### 做了什么
- **LLM 输出容错**（ARCHITECTURE.md 🔴 项）
  - 新增 `src/lib/ai/json-extract.ts`：
    - `parseJSONLoose(text, context)`：依次尝试 原文 → 第一个 ```json 围栏 → 第一个配平的 {} / [] 块 → 去控制字符后重试
    - `extractJSONBlock(text)`：扫描出第一个**配平**的 JSON 块（正确处理字符串里的花括号与转义引号）
    - `extractFencedBlock(text)` / `stripControlChars(text)`
  - pipeline 5 处裸 `JSON.parse` 改为容错解析：script-parse、shot-split、character-extract（主解析 + 去重）、
    continuity-check、video-quality-check
  - `ai-sdk.ts` 的 `extractJSON` 一并升级 → API 层 10 处 `JSON.parse(extractJSON(...))` 同步受益
    （原来只在路由层用 fence 清洗，模型加一句寒暄就会整段失败）

### 验证结果
| 项 | 命令 | 结果 |
|----|------|------|
| 单元测试 | pnpm test | ✅ 57 tests / 57 pass / 0 fail |
| 类型 | pnpm exec tsc --noEmit | ✅ 零报错 |
| 生产构建 | pnpm build | ✅ Compiled successfully in 25.5s |
| 服务 | 本地 / 内网 | ✅ 均 200 |


## 2026-12-07 10:50

### 做了什么
- **模型配置服务端化**（选项 C 第一项）
  - 新增 `user_model_settings` 表（drizzle push，库表 21 → 23）
  - `src/lib/ai/server-model-config.ts`：存取 + 纯函数 `modelConfigFromState`（可单测）
  - `/api/settings/model-config`：GET（优先本用户，回落共享槽）/ PUT（写共享槽）
  - `ModelConfigSync` 组件挂设置页：服务端优先加载，本地改动 1s 防抖回写
  - generate 路由：请求没带 modelConfig 时回落到服务端配置（不经过浏览器的 API 调用也能用供应商）

### 验证结果
| 项 | 结果 |
|----|------|
| 单元测试 | ✅ 68 tests / 68 pass / 0 fail |
| 类型 | ✅ tsc 零报错 |
| API | ✅ GET→null、PUT→ok、GET→读回 |
| 跨设备 | ✅ 全新浏览器配置（localStorage 为空）打开设置页，ComfyUI 供应商与默认图像模型自动出现 |


## 2026-12-07 11:15

### A 方案完成（出图链路端到端）
- 角色四视图全链路跑通：ACB 角色管理 → 服务端模型配置 → ComfyUI(192.168.0.33:8188)
  → Qwen-Image 2.1 Turbo → 产物落盘 uploads/images → characters.reference_image 落库 → 页面显示
- 耗时：首次 81.9s（模型冷加载），模型缓存后 37s
- 出品方提供的 MiniMax H3 4步 SLA 视频工作流已内置并真机跑通：
  1152x640 @24fps + AAC 音轨，2.33s 视频，75.3s 生成

### 期间修掉的两个真问题
1. **占位符替换破 JSON**：原来在 JSON 文本层替换，四视图提示词是多行的，替换后直接打破字符串字面量
   （Bad control character in string literal）。改为解析后按结构替换，数字占位符还保持数字类型。
2. **分辨率越界**：角色四视图请求 2560x1440，扩散模型有原生甜点区间，10G 显存的卡渲染不动 4K。
   加 {{resolution}} 上限（COMFYUI_MAX_RESOLUTION，默认 1024）。

### 验证
| 项 | 结果 |
|----|------|
| 单元+集成测试 | ✅ 72 tests / 72 pass |
| 类型 | ✅ tsc 零报错 |
| 出图（真机） | ✅ 四视图设定图，81.9s → 37s |
| 视频（真机） | ✅ H3 SLA，75.3s，1152x640 + 音频 |
| 页面 | ✅ 角色管理页显示四视图参考图 |


## 2026-12-07 11:20

### 首尾帧模式接上出品方 H3 工作流
- 在 minimax-h3-4step-sla.json 基础上加两个 LoadImage，接 MiniMaxH3ImageToVideo 的
  first_frame / last_frame 可选输入 → 同一份工作流同时覆盖**文生视频**与**首尾帧模式**
- 真机验证：92.0s 产出 1152x640@24fps + 音频的 2.33s 视频，
  抽帧确认首尾两帧确实驱动了运动（首帧红熊猫背影 → 尾帧街景前进）
- 服务端默认视频供应商已切到这份工作流（图像仍是 Qwen-Image 2.1）
- 设置页模板下拉共 7 个：Qwen-Image 文生图、HyperFlow ×4、MiniMax H3 SLA ×2（文生/首尾帧）


## 2026-12-07 11:30

### 接入出品方 Qwen-Image 2.1 T2I GGUF 工作流
- 转换器支持 `widgets_values_named`（新 UI 导出的命名 widget 值）：
  原先按位置消费 widgets_values 会把 `format.bit_depth` / `format.input_color_space` 张冠李戴，
  ComfyUI 报 "Required input is missing"。
- 出品方工作流需要的两个模型文件**不在 192.168.0.33 这台 ComfyUI**：
  `qwen-image-2.1-Q6_K.gguf` 与 `qwen3vl_8b_bf16.safetensors`（本机只有 turbo-Q8_0 + qwen3vl_8b_int8_convrot）
- 因此额外做了一份**同结构换本机模型**的变体：qwen-image-2.1-t2i-gguf-local.json
- 真机验证：
  - 简单提示词 72.1s 出 1024x1024 正常画面
  - 真实四视图提示词（4315 字）94.8s 出四视图设定图，构图/白底/角色名标签都符合规范
- 服务端默认出图供应商已切到这份出品方结构的工作流
