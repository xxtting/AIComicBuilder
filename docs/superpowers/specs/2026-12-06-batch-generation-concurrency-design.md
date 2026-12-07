# 这是「给 AI 看的」契约。实现必须与本文件逐条对齐。
# ============================================================

meta:
  id: batch-generation-concurrency
  title: 批量生成并发控制 + 断点续跑
  date: 2026-12-06
  owner: dev-backend
  status: done             # draft -> reviewed -> approved -> done
  supersedes: null
  related_plan: docs/superpowers/plans/2026-12-06-batch-generation-concurrency.md

# ------------------------------------------------------------------
context:
  现状: >
    src/app/api/projects/[id]/generate/route.ts 的批量生成分支用裸 Promise.all /
    Promise.allSettled 把一个分集下所有镜头一次性打给上游模型：
    20+ 镜头 → 20+ 并发请求 → 触发供应商 429/限流，且单个慢镜头会拖住整批。
    批量生成也没有断点续跑：中途失败后重跑会重复消耗已经成功的镜头。
  目标: >
    1) 批量生成改为有界并发（默认 3，可配置），语义与现在保持一致（结果按输入顺序、失败不抛）。
    2) 失败可重跑而不重复消耗：已完成的资产默认跳过。
  非目标: >
    - 不改任何 pipeline 的生成语义（提示词、模型调用参数、落库字段一律不动）
    - 不改数据库表结构
    - 不引入新的 npm 依赖（并发核心已用 Node 内置能力实现并被测试覆盖）
    - 不改单镜头生成路径（只改批量路径）
    - 不做全局队列/任务编排系统（那是更大的工程，见 ARCHITECTURE.md §13 🔴3）

# ------------------------------------------------------------------
已落地（本次随 SPEC 一起提交的部分）:
  core:
    file: src/lib/utils/concurrency.ts
    api:
      - "mapWithConcurrency<T, R>(items, limit, fn) -> Promise<PromiseSettledResult<R>[]>"
      - "mapWithConcurrencySettled<T, R>(items, limit, fn) -> Promise<R[]>"
    guarantees:
      - 结果数组与输入 items 同序
      - 单个任务 reject 被转成 rejected settled result，函数本身不抛
      - 任何时刻在途任务数 <= limit
      - items 为空时返回空数组且不调用 fn
      - limit 非法（<1 / NaN / Infinity）抛 RangeError
    tests: tests/unit/concurrency.test.ts（8 条断言全绿）

# ------------------------------------------------------------------
call_sites:                     # 需要从裸 Promise.all 切到有界并发的地方
  - file: src/app/api/projects/[id]/generate/route.ts
    line: 1558
    action: batch_generate_frames
    current: "Promise.allSettled(allShots.map(...))"
    note: 帧生成，单镜头耗时最长，是 429 的主要来源
  - file: src/app/api/projects/[id]/generate/route.ts
    line: 1966
    action: batch_generate_videos
    current: "Promise.all(eligible.map(...))"
    note: 视频生成，单个任务内部已是阻塞轮询（Seedance 最长 10 分钟）
  - file: src/app/api/projects/[id]/generate/route.ts
    line: 2162
    action: batch_generate_video_prompts
    current: "Promise.all(...)"
  - file: src/app/api/projects/[id]/generate/route.ts
    line: 2490
    action: batch_generate_character_images
    current: "Promise.allSettled(...)"
  - file: src/app/api/projects/[id]/generate/route.ts
    line: 2991
    action: batch_generate_shot_texts
    current: "Promise.all(...)"
  - file: src/app/api/projects/[id]/generate/route.ts
    line: 3816
    action: batch_generate_reference_frames
    current: "Promise.allSettled(...)"

# ------------------------------------------------------------------
behavior:
  concurrency_limit:
    default: 3
    source: "环境变量 BATCH_CONCURRENCY_LIMIT（可选，非数字或 <1 时回退为 3）"
    note: >
      不同供应商的限流阈值差别很大（Seedance 5.x 限流 50 IPM，
      本地 new-api 网关可能更低），所以做成可配置而不是写死。
  skip_completed:
    default: true
    rule: >
      已有 active 资产（shot_assets.is_active = 1 且 status = completed）的镜头直接跳过，
      与现有 overwrite 参数的语义保持一致：overwrite = true 时不跳过。
  resume:
    rule: >
      批量请求允许只跑「缺哪步跑哪步」，由现有 status 字段推导；
      重跑时已完成的镜头返回 status = skipped，不重复调用上游。
  result_shape:
    unchanged: true
    note: 返回给前端的每镜头结果对象字段不变，前端不用改。

# ------------------------------------------------------------------
out_of_scope:
  - 跨请求的全局并发闸门（多用户共享一个计数器）
  - 任务优先级 / 抢占
  - 把批量生成挪到任务队列（当前队列只是兜底分支）
  - 改 maxDuration=300 的路由超时设置
  - 视频生成的阻塞轮询改成长轮询 + SSE 推送

# ------------------------------------------------------------------
acceptance:                     # 可执行的验收命令
  - id: A1
    command: "node --import ./tests/register.mjs --test tests/unit/*.test.ts"
    expect: "22 tests, 22 pass, 0 fail"
  - id: A2
    command: "pnpm exec tsc --noEmit"
    expect: "零报错"
  - id: A3
    command: "pnpm lint"
    expect: "零 error（warning 可接受，需在 PR 说明里列出）"
  - id: A4
    command: "pnpm build"
    expect: "构建成功"
  - id: A5
    command: "grep -n 'Promise.all' src/app/api/projects/[id]/generate/route.ts"
    expect: >
      批量路径下不再出现无界 Promise.all；
      单镜头路径（如有）允许保留，需在 PR 说明里逐条说明。
  - id: A6
    command: >
      起服务后 POST /api/projects/{id}/generate {action: batch_generate_frames}
      对一个 10 镜头的分集
    expect: >
      请求成功返回；上游侧同时在途请求数 <= BATCH_CONCURRENCY_LIMIT；
      已完成的镜头返回 skipped 且不产生新的上游调用。
  - id: A7
    command: "pnpm exec drizzle-kit push --dry-run"
    expect: "无 schema 变更（本 SPEC 不动表结构）"

# ------------------------------------------------------------------
rollback:
  method: "git revert 对应 commit（每个 call site 一个 commit）"
  risk: "低——每处替换语义等价，只是并发上限从无界变成有界"
