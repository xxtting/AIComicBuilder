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
