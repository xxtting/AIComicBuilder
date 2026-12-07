# 调研发现（AIComicBuilder）

> 记录「代码位置 / 官方 API 参数 / 踩坑」等事实，供后续开发直接引用，避免重复调研。

## 代码现状

- **AI 配置不入库**：`src/stores/model-store.ts:144-163` + `src/lib/api-fetch.ts:10-24`，
  每次请求把 `{protocol, baseUrl, apiKey, secretKey, modelId}` 塞进 body 的 `modelConfig`。
  唯一入库的 key 是 `agents.api_key`（**明文**，`src/lib/db/schema.ts:404`）。
- **provider 协议差异已收敛**：`src/lib/ai/provider-factory.ts:27-125` 的 switch 把协议分支封死，
  `resolveImageProvider()` / `resolveVideoProvider()` 统一出口 → **新增供应商不动 pipeline**。
- **协议白名单**（`src/lib/ai/types.ts` + `src/stores/model-store.ts`）：
  `openai | gemini | seedance | ucloud-seedance | kling | wan | dashscope`
- **生成是同步的**：`POST /api/projects/[id]/generate` 的 26 个 action 同步执行（`route.ts:198-306`），
  只有兜底分支才 `enqueueTask`；队列 worker 一次只处理 1 个任务（`src/lib/task-queue/worker.ts:4,29-44`）。
- **批量生成零并发控制**：6 处裸 `Promise.all` / `Promise.allSettled`
  （`route.ts:1558,1966,2162,2490,2991,3816`）→ 20+ 镜头一次性打爆上游 QPS。
- **LLM 输出裸 JSON.parse**：`src/lib/pipeline/script-parse.ts:32`、`shot-split.ts:94`、
  `character-extract.ts:47` → 模型一抖整条流水线挂。
- **素材统一在 `shot_assets`**：`type` 判别 5 种角色 + `is_active` / `asset_version` 做版本；
  老列 `shots.start_frame_url` 已在 `drizzle/0051_drop_legacy_shot_columns.sql` 删除。
  ⚠️ 同一套 asset helper 在服务端 `src/lib/shot-asset-utils.ts` 和前端 `src/stores/project-store.ts:88-186`
  各写一份，**改语义必须两边同步**。
- **迁移 baseline 陷阱**：`src/lib/db/index.ts:115-133`——无迁移历史但表齐全时会跳过全部 54 个迁移，
  运行时可能 `no such column`。
- **合成硬伤 3 处**：`src/lib/video/ffmpeg.ts:199-211` 转场吃掉 0.5 秒但字幕时间轴没扣；
  `ffmpeg.ts:49` 标题卡固定 1920×1080（竖屏被拉伸）；中文字幕需 `font-noto-cjk`。

## 本机环境事实

- Node v24.22.3 / npm 11.16.0 / pnpm 11.11.0 / ffmpeg 6.1.1 / Docker 29.1.3
- 3000 端口被 `dramaclaw-newapi-1`（new-api，OpenAI 兼容网关）占用 → 本项目用 3100
- 火山方舟 Ark 端点：`https://ark.cn-beijing.volces.com/api/v3`（OpenClaw 里已挂 volcengine provider）
- GitHub 需走代理 `http://127.0.0.1:40905`（端口会变，跑 `/usr/local/bin/github-proxy-refresh.sh` 刷新）
- npm 镜像实测：huaweicloud 390KB/s ✅、tencent 327KB/s ✅、npmmirror 经常 0 字节卡死 ⚠️
- Playwright chromium 在 `/root/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome`，
  root 下必须加 `--no-sandbox`；OpenClaw 的 browser 工具在 root 环境起不来，用它做截图。

## 踩坑

- pnpm 11 不再读 package.json 的 `pnpm.onlyBuiltDependencies`，白名单要放 `pnpm-workspace.yaml` 的 `allowBuilds`。
- `drizzle-kit push` 直接改库结构，本地开发用，生产用 `migrate`。
- `pkill -f` 的模式串会匹配到自己的 shell wrapper → 用 `pnpm instal[l]` 断字形，且 kill 与启动分开两条命令。

## 官方 API 事实（火山方舟 Ark 图像）

- 端点：`POST /api/v3/images/generations`，鉴权 `Authorization: Bearer $ARK_API_KEY`
- 返回 URL **24 小时过期**，必须落盘到本地再入库
- Seedream-4.0 参考图上限 14 张 / 5.x 10 张
- Seedream 5.5 限流 50 IPM
- 2K 档 8 种比例，16:9 = 2816×1584


## 测试与并发（2026-12-06 追加）

- **Node 24 可直接跑 TypeScript**：node file.ts 原生类型剥离（无需 tsx/ts-node），
  node --test tests/unit/*.test.ts 直接跑 .ts 用例。
- **Node ESM 不认无扩展名导入**：Next.js 源码里 import ... from "./blocks" 这种写法
  在 Node 下会报错，需要 resolve hook 补 .ts / /index.ts 等候选后缀（见 tests/hooks/alias.mjs）。
- **Node 类型剥离不支持某些 TS 语法**：参数列表尾逗号 + 可选参数会触发
  ERR_INVALID_TYPESCRIPT_SYNTAX；写新代码时避开这类写法。
- **npm 源实测**：npmmirror 卡死、华为云 metadata 慢（139s/包）、npmjs 走代理 267KB/s 但 metadata 仍 40-50s/包
  → **本机不适合新增依赖**，优先零依赖方案。
- **批量生成 6 处裸 Promise.all**（generate/route.ts:1558,1966,2162,2490,2991,3816），
  并发上限应可配置（BATCH_CONCURRENCY_LIMIT，默认 3），因为不同供应商限流阈值差别很大。


## ComfyUI 接入要点（2026-12-07 追加）

- **ComfyUI 没有"模型 API"，只有工作流**：提交 API 格式的 workflow graph 到 `POST /prompt`，
  拿 prompt_id，再轮询 `GET /history/{prompt_id}`，产物通过 `GET /view?filename=&subfolder=&type=` 取。
- **产物 URL 不持久**：ComfyUI 会清理 output 目录，必须下载到本地 uploads 再入库（否则引用图会失效）。
- **视频产物在 `gifs` 字段**：VideoHelperSuite 类的节点把 mp4/webm 写在 outputs[].gifs，
  不是 outputs[].images；截图帧才在 images。
- **参考图要先上传**：`POST /upload/image`（multipart，type=input），
  拿到 name 后在工作流里用 `"name [input]"` 引用。
- **模板注入用占位符**：`{{prompt}}` `{{negative_prompt}}` `{{seed}}` `{{width}}` `{{height}}`
  `{{first_frame}}` `{{last_frame}}` `{{initial_image}}` `{{ref_0}}`…，
  未知占位符保持原样（宁可让 ComfyUI 报错，也不要静默丢值）。
- **可以用假服务做端到端测试**：起一个本地 http 服务模拟 /prompt /history /view /upload/image，
  就能在不依赖 BOSS 的 ComfyUI 机器的情况下验证整条链路。
