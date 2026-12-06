# 本地部署手册（AIComicBuilder）

> 实测环境：Ubuntu 24.04 / Node v24.22.3 / pnpm 11.11.0 / ffmpeg 6.1.1
> 部署时间：2026-12-06　　目录：`/root/.openclaw/workspace/projects/ai-comic-builder`

## 1. 端口

- 本项目：**3100**
- 原因：3000 已被本机 `dramaclaw-newapi-1`（new-api 网关）占用

## 2. 一键重建

    bash scripts/setup.sh      # 依赖 + .env + 建库
    bash scripts/dev.sh        # 起服务（http://localhost:3100）

## 3. 手动步骤（排障用）

    cd /root/.openclaw/workspace/projects/ai-comic-builder
    pnpm install --frozen-lockfile --registry=https://mirrors.huaweicloud.com/repository/npm/ \
      --fetch-timeout 900000 --network-concurrency 8
    cp .env.example .env       # DATABASE_URL=file:./data/aicomic.db  UPLOAD_DIR=./uploads
    pnpm exec drizzle-kit push --force
    PORT=3100 HOSTNAME=0.0.0.0 pnpm dev

## 4. 必须知道的三件事（踩过的坑）

1. **pnpm 11 白名单换位置了**：`package.json` 里的 `pnpm.onlyBuiltDependencies` 不再被读取，
   原生构建脚本会被全部跳过 → better-sqlite3 编译不出来 → 运行时报错。
   已在 `pnpm-workspace.yaml` 用 `allowBuilds:` 显式放行（better-sqlite3 / esbuild / @swc/core /
   @parcel/watcher / protobufjs / msw = true；sharp / unrs-resolver = false）。
2. **npm 镜像**：npmmirror 在本机经常 0 字节卡死（拉 next 的 tarball 直接 TimeoutError 中断安装）。
   实测速度：huaweicloud 390KB/s ✅、tencent 327KB/s ✅、npmmirror ❌。
3. **GitHub 必须走代理**：`http://127.0.0.1:40905`（端口每次 v2rayN 重启会变，
   跑 `/usr/local/bin/github-proxy-refresh.sh` 刷新）。git clone 走代理只有 ~8KB/s，
   89MB 要 2 小时——改用 GitHub API 拉文件（src 实际只有 1.1MB）或 codeload tarball。

## 4.1 跑测试

    pnpm test      # node --import ./tests/register.mjs --test tests/unit/*.test.ts

零新增依赖：用 Node 24 内置 test runner 直接跑 TypeScript，
路径别名（@/...）由 tests/hooks/alias.mjs 的 resolve hook 映射。
没选 vitest 的原因：本机 npm 源解析单个包要 40-50 秒，vitest 依赖树装不动，
且会污染上游 lockfile。

## 5. 数据位置

- SQLite：`data/aicomic.db`（21 张表，由 `drizzle-kit push` 从 `src/lib/db/schema.ts` 生成）
- 上传与生成资源：`uploads/`
- 两者都已在 `.gitignore` 里，不会进版本库

## 6. AI 模型配置在哪配

**浏览器设置页**（`/zh/settings`）：默认模型 → 文本 / 图像 / 视频三个下拉，
「语言模型」「图像模型」「视频模型」分区各有一个「添加供应商」。

配置存在**浏览器 localStorage**（Zustand persist，`src/stores/model-store.ts`），**不入数据库**。
每次调用把 `{protocol, baseUrl, apiKey, secretKey, modelId}` 塞进请求 body 的 `modelConfig`。

支持的协议：`openai | gemini | seedance | ucloud-seedance | kling | wan | dashscope`。

**任何 OpenAI 兼容端点都能零代码接入**：协议选 openai，baseUrl 填自己的地址，填 key 即可。
本机可用的：`http://127.0.0.1:3000/v1`（new-api 网关，需要 token）、
`https://ark.cn-beijing.volces.com/api/v3`（火山方舟 Ark，OpenClaw 里已挂 volcengine provider）。

## 7. 截图（root 环境）

OpenClaw 的 browser 工具在 root 下起不来（`Running as root without --no-sandbox is not supported`），
直接用 Playwright 自带的 chromium：

    /root/.cache/ms-playwright/chromium-1223/chrome-linux64/chrome \
      --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
      --window-size=1440,900 --virtual-time-budget=12000 \
      --screenshot=/tmp/shot.png http://127.0.0.1:3100/zh
