# AGENTS.md — AIComicBuilder 二次开发规范

> 本文件是**给 AI 读的上下文注入**（对应 Claude Code 的 CLAUDE.md）。
> 每次在本仓库开工前先读它。人类维护者改动后请一并更新。

## 1. 这是什么项目

AI 驱动的漫剧生成器：剧本 → 分集 → 角色 → 四视图 → 智能分镜 → 首尾帧 → 视频提示词 → 视频生成 → 合成（FFmpeg 烧字幕）。
Web 应用，Next.js App Router + SQLite。

## 2. 技术栈（实测自 package.json，勿凭记忆改）

| 层 | 技术 |
|---|---|
| 框架 | Next.js 16.1.6（App Router，src/app/[locale]/ 走 next-intl） |
| 前端 | React 19.2.3、Tailwind CSS 4、Base UI、Zustand 5（persist）、sonner |
| 数据库 | Drizzle ORM 0.45 + better-sqlite3 12.6（SQLite，23 张表） |
| AI 文本 | AI SDK 6（@ai-sdk/openai / @ai-sdk/google）、openai 6.27、@google/genai |
| AI 图像/视频 | 自研 provider：openai / gemini / kling / dashscope / seedance / ucloud-seedance / veo / wan / comfyui |
| 文档解析 | mammoth(docx)、unpdf + pdfjs-dist(pdf) |
| 视频 | fluent-ffmpeg + 系统 ffmpeg（字幕烧录需 font-noto-cjk） |
| 包管理 | **pnpm**（仓库根有 pnpm-workspace.yaml；better-sqlite3 需本地编译） |

## 3. 本机运行方式

    cd /root/.openclaw/workspace/projects/ai-comic-builder
    pnpm install --frozen-lockfile --registry=https://registry.npmmirror.com
    cp .env.example .env      # DATABASE_URL=file:./data/aicomic.db  UPLOAD_DIR=./uploads
    pnpm exec drizzle-kit push --force   # 建库（改 schema.ts 后也要跑）
    PORT=3100 pnpm dev                   # 3000 被 new-api 容器占用，本项目固定 3100

辅助脚本：bash scripts/dev.sh（起服务）、bash scripts/setup.sh（重建环境）。

## 4. 目录约定

    docs/superpowers/specs/<date>-<slug>-design.md   # 设计 SPEC（YAML，机器可读，人也能看）
    docs/superpowers/plans/<date>-<slug>.md          # 执行计划（阶段/勾选表）
    docs/dev/task_plan.md   # 我们的任务台账（仓库根的 task_plan.md 是上游自带的，勿覆盖）
    docs/dev/findings.md    # 调研发现与事实（代码位置、API 参数、踩坑）
    docs/dev/progress.md    # 会话日志与验证结果

写 SPEC 时**必须**包含两节：out_of_scope（明确不做）和 acceptance（可执行的验收命令）。
SPEC 状态流转：draft → reviewed → approved → done。

## 5. 三文件工作流（planning-with-files 本地驱动版）

OpenClaw 不执行 skill 的 hooks，所以 planning-with-files 的自动注入失效，**由主 agent 手工驱动**：
开工前读 docs/dev/task_plan.md → 过程中把发现写 docs/dev/findings.md → 每次验证结果写 docs/dev/progress.md。

## 6. Commit 规范（反推自本仓库真实 git log）

Conventional Commits，type 用英文：feat: / fix: / docs: / chore: / refactor: / test: 。
**一个 commit = 一个逻辑变更**。上游「接入 Agent」一个功能拆成 8 个 commit（表 → API → store → UI → i18n → pipeline），
这就是「每功能一 commit」的落地形态。回退友好。

## 7. 验证三闸门（每个 phase 完成前必过）

    pnpm exec tsc --noEmit   # 1. 类型
    pnpm lint               # 2. lint（上游本身有 18 个既有 error，要求：不新增）
    pnpm build              # 3. 生产构建
    pnpm test               # 4. 单元测试（Node 内置 runner，零新增依赖）

外加：UI 改动必须**截图**（带图，不只给路径）；功能改动必须跑通再汇报。

测试框架用的是 **Node 内置 test runner**（Node 24 直接跑 TypeScript），
不是 vitest —— 本机 npm 源解析一个包要 40-50 秒，vitest 的依赖树装不动，
而且新增依赖会污染上游 lockfile。测试写法见 tests/unit/*.test.ts，
路径别名靠 tests/hooks/alias.mjs 这个 resolve hook 映射。

## 8. 扩展点速查（新增 AI 供应商不改 pipeline）

- 新增 provider 只需 7 处：新增 src/lib/ai/providers/<name>.ts + provider-factory.ts 的 switch +
  src/lib/ai/types.ts 的 Protocol + src/stores/model-store.ts 的 Protocol +
  src/lib/ai/setup.ts + src/lib/ai/model-limits.ts + 设置页 provider 列表。
- resolveImageProvider() / resolveVideoProvider() 已把协议差异封在 factory 里，**pipeline 调用点零改动**。
- 任何 OpenAI 兼容端点都能接：protocol=openai + baseUrl=<自定义> + apiKey，无需改代码。
- **ComfyUI 走工作流模板**：protocol=comfyui + baseUrl（ComfyUI 地址）+ 设置页粘贴的
  API 格式工作流 JSON。模板里的 `{{prompt}}` `{{seed}}` `{{width}}` `{{height}}`
  `{{first_frame}}` `{{last_frame}}` `{{initial_image}}` `{{ref_0}}` 会被替换后提交到
  `POST /prompt`，产物经 `/history` 轮询、`/view` 下载后落盘到 uploads。
  批量生成的并发上限可用 `BATCH_CONCURRENCY_LIMIT` 调（默认 3）。

## 9. 红线（硬约束）

- 不 push 到任何远端，除非人类明确要求
- 不擅自发消息 / 发邮件 / 调外部 API
- 不删 memory/ 记录
- 不改 data/、uploads/ 里已有的用户数据
- API key 存在浏览器 localStorage（Zustand persist），**不要**把真实 key 提交进仓库或写进日志

## 10. 已知坑

- better-sqlite3 是原生模块，缺 python3/make/g++ 会失败；pnpm-workspace.yaml 已放行 onlyBuiltDependencies
- drizzle-kit push 会直接改库结构，生产环境改用 migrate
- 字幕烧录需要中文字体，缺 font-noto-cjk 会出方块
- 3000 端口被本机 new-api 容器占用，本项目一律用 3100
- GitHub 访问必须走代理 http://127.0.0.1:40905（端口会变，用 /usr/local/bin/github-proxy-refresh.sh 刷新）
