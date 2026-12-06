# 开发任务计划（AIComicBuilder 二次开发）

> 三文件工作流（planning-with-files 本地驱动版）。仓库根目录的 `task_plan.md` 是**上游作者自带的**
> （分镜页面重设计），不要覆盖；本文件是我们这边的任务台账。

## Goal
在本地把 AIComicBuilder 跑起来并建立可持续的二次开发底座：可复现的环境、可验证的流程、清晰的扩展点。

## Files to Modify
- `AGENTS.md` — AI 上下文注入规范
- `docs/dev/findings.md` / `docs/dev/progress.md` — 三文件工作流
- `docs/superpowers/specs/*` — 设计 SPEC
- `scripts/dev.sh` / `scripts/setup.sh` — 环境脚本

## Phases

### P0 部署底座 [x] done
- [x] 源码落地（upstream main 快照，283 个受版本控制的文件）
- [x] pnpm 依赖装齐（pnpm 11 allowBuilds 修复 + better-sqlite3 原生编译通过）
- [x] drizzle-kit push 建库（21 张表）
- [x] dev server 起在 3100，`GET /zh` 200、标题「漫剧」
- [x] 写库链路验证：`POST /api/projects` → 201
- [x] `tsc --noEmit` 零报错
- [x] 截图留证

### P1 开发规范底座 [x] done
- [x] AGENTS.md（技术栈事实、运行方式、commit 规范、验证三闸门、红线）
- [x] docs/superpowers/specs/2026-12-06-ark-seedream-image-design.md（首个 SPEC 样例）
- [x] scripts/dev.sh + scripts/setup.sh
- [x] 一功能一 commit（本次共 5 个）

### P2 AI 供应商接入 [ ] 待 BOSS 定方向
目标：接一个真实可用的图像/视频供应商，让流水线能真跑出片。
候选（见 ARCHITECTURE.md §13）：
- P2-A 火山方舟 Ark / Seedream 出图 + Seedance 出视频（仓库已有 seedance 视频协议，缺图像侧）
- P2-B 本机 new-api 网关（OpenAI 兼容，零代码改动，只填 baseUrl + key）
- P2-C 阿里 DashScope / 通义万相（已有 dashscope 图像协议，可能只需填 baseUrl）

### P3 工程化加固 [ ] 可选
- [ ] vitest 测试框架（当前零测试）
- [ ] 批量生成并发控制 + 断点续跑（ARCHITECTURE.md 🔴3）
- [ ] LLM 输出容错（裸 JSON.parse，ARCHITECTURE.md 🔴）
- [ ] 服务端保存模型配置（API key 目前只存浏览器 localStorage）

## Errors Encountered
| Error | Attempt | Resolution |
|-------|---------|------------|
| git clone 走代理只有 8KB/s，89MB 要 2 小时 | 1 | 改用 GitHub API 逐文件拉取（src 仅 1.1MB）+ tarball 双通道 |
| pnpm install 中 npmmirror 拉 next tarball 卡死，TimeoutError 中断 | 1 | 换华为云镜像（390KB/s），--fetch-timeout 900000 |
| pnpm 11 忽略 package.json 的 pnpm.onlyBuiltDependencies，better-sqlite3 未编译 | 1 | pnpm-workspace.yaml 改用 allowBuilds 显式放行 |
| chrome CDP 启动失败（root 无 --no-sandbox） | 1 | 绕开 OpenClaw browser，直接用 Playwright chromium 无头截图 |
| pkill -f 'pnpm install' 误杀自身 shell | 2 | 括号断字形 `pnpm instal[l]`，且 kill 与启动分两条命令 |

## Decisions
- 端口固定 3100（3000 被 new-api 容器占用）
- 依赖源用 mirrors.huaweicloud.com（实测 390KB/s），registry.npmmirror.com 作为备选
- 上游 task_plan.md 不动，我们的三文件放 docs/dev/
- 不 push 远端（红线），本地提交为主
