# 这是"给 AI 看的"契约。实现必须与本文件逐条对齐。
# ============================================================

meta:
  id: ark-seedream-image
  title: 新增图像供应商「豆包（火山方舟 Ark / Seedream）」
  date: 2026-12-06
  owner: dev-backend
  status: draft            # draft -> reviewed -> approved -> done
  supersedes: null
  related_plan: docs/superpowers/plans/2026-12-06-ark-seedream-image.md

# ------------------------------------------------------------------
context:
  现状: >
    AIComicBuilder 现有 4 种图像协议（openai / gemini / kling / dashscope），
    均未覆盖火山方舟 Ark 的 Seedream 系列模型。
    Ark 视频侧（Seedance，protocol=seedance）已实现在
    src/lib/ai/providers/seedance.ts，base 为 https://ark.cn-beijing.volces.com/api/v3。
  目标: >
    新增 protocol="ark"，接入 Doubao-Seedream 图像模型，
    使 ACB 的角色四视图 / 首尾帧 / 参考帧生成可选用豆包图像模型。
  非目标: >
    - 不重复实现 Ark 视频（Seedance 已存在，本 SPEC 不改 seedance 协议）
    - 不做 Seedream 图层拆分（layer_decomposition）
    - 不做组图（sequential_image_generation=auto）
    - 不做流式输出（stream=true）
    - 不改任何 pipeline / generate route / 数据库表结构
    - 不引入新的 npm 依赖

# ------------------------------------------------------------------
upstream:                      # 官方 API 事实（来源：docs.volcengine.com/docs/ark/image-generation-api）
  endpoint: https://ark.cn-beijing.volces.com/api/v3/images/generations
  method: POST
  auth:
    header: "Authorization: Bearer ${ARK_API_KEY}"
    note: 长效 API Key，从 ark.volcengine.com/apiKey 获取
  request:
    model:
      required: true
      type: string
      values:
        - doubao-seedream-4-0-250828
        - doubao-seedream-5-0-pro
        - doubao-seedream-5-0-flash
        - doubao-seedream-5-5
      note: 也可用 Endpoint ID 调用；我们只用 model id
    prompt:
      required: true
      type: string
      note: 正向提示词，中英文均可
    image:
      required: false
      type: array<string>
      description: 参考图 URL 或 base64 data URL
      max_count: 14        # Seedream-4.0 上限 14；5.x 上限 10
    size:
      required: false
      type: string
      description: 指定分辨率
    response_format:
      default: url
      values: [url, b64_json]
      note: url 有效期 24 小时，必须立即下载
    sequential_image_generation:
      default: disabled
      values: [auto, disabled]
      note: 本 SPEC 固定 disabled（单图）
    watermark:
      default: true
      note: 本 SPEC 固定 false（去掉"AI生成"角标）
    optimize_prompt_options:
      mode: standard        # standard | fast
    safety_identifier:
      type: string
      note: 终端用户标识，用于合规风控
  response:
    success:
      data:
        - url: string        # response_format=url 时
          # b64_json: string # response_format=b64_json 时
      usage:
        generated_images: integer
        input_images: integer
        output_tokens: integer    # 计算方式 sum(宽*高)/256
        total_tokens: integer
      model: string
      created: integer
    failure:
      error:
        message: string
      note: HTTP 非 2xx，body 为 {"error":{"message":...}}
  rate_limit:
    seedream_5_5: 50 IPM
    note: 超限返回 429

# ------------------------------------------------------------------
interface:                    # "我们这层"的契约 —— 实现必须满足
  protocol_id: ark
  protocol_union_edit:
    file: src/stores/model-store.ts
    line: 5
    before: 'export type Protocol = "openai" | "gemini" | "seedance" | "ucloud-seedance" | "kling" | "wan" | "dashscope";'
    after:  'export type Protocol = "openai" | "gemini" | "seedance" | "ucloud-seedance" | "kling" | "wan" | "dashscope" | "ark";'
  new_file:
    path: src/lib/ai/providers/ark-image.ts
    class: ArkImageProvider
    implements: AIProvider
    methods:
      - name: generateText
        behavior: 'throw new Error("Ark image models do not support text generation")'
        note: 与 dashscope-image.ts 保持一致的写法
      - name: generateImage
        returns: string          # 本地文件绝对路径，不是 URL（与现有 provider 契约一致）
  factory_edit:
    file: src/lib/ai/provider-factory.ts
    change: >
      在 createAIProvider() 的 switch(config.protocol) 中增加：
        case "ark":
          return new ArkImageProvider({
            apiKey: config.apiKey,
            baseUrl: config.baseUrl,
            model: config.modelId,
            ...(uploadDir && { uploadDir }),
          });
  form_edit:
    file: src/components/settings/provider-form.tsx
    changes:
      - 'DEFAULT_BASE_URLS 增加: ark: "https://ark.cn-beijing.volces.com"'
      - 'getProtocolOptions("image") 增加: { value: "ark", label: "豆包 (Ark)" }'
      - 注意：getProtocolOptions("text") 与 ("video") 不变
  models_list_edit:
    file: src/app/api/models/list/route.ts
    change: >
      在 POST 处理器中，参照现有 dashscope 分支增加静态列表：
        if (body.protocol === "ark") {
          return NextResponse.json({ models: [
            { id: "doubao-seedream-5-5",       name: "Seedream 5.5" },
            { id: "doubao-seedream-5-0-pro",   name: "Seedream 5.0 Pro" },
            { id: "doubao-seedream-5-0-flash", name: "Seedream 5.0 Flash" },
            { id: "doubao-seedream-4-0-250828",name: "Seedream 4.0" },
          ]});
        }
      （Ark 无标准 /v1/models 列表接口，必须静态返回 —— 与 kling/wan/dashscope 现状一致）
  env_fallback:
    file: src/lib/ai/setup.ts
    change: >
      可选：process.env.ARK_API_KEY 存在时 setDefaultAIProvider(new ArkImageProvider())
      优先级低于用户在设置页配置的值。

# ------------------------------------------------------------------
data_flow:
  - step: 1
    where: src/lib/pipeline/frame-generate.ts
    what: 调用 resolveImageProvider(modelConfig, uploadDir).generateImage(prompt, { aspectRatio, referenceImages })
  - step: 2
    where: src/lib/ai/provider-factory.ts
    what: createAIProvider({protocol:"ark", apiKey, baseUrl, modelId}) -> new ArkImageProvider
  - step: 3
    where: src/lib/ai/providers/ark-image.ts
    what: >
      1) 把 referenceImages 转成 Ark 接受的 image[]（http(s) 原样传，本地文件转 base64 data URL）
      2) POST 到 {baseUrl}/api/v3/images/generations
      3) 取 data[0].url
      4) 下载该 URL 的二进制
      5) 写入 {uploadDir}/images/{id}.png（与 dashscope-image.ts 一致的落盘方式，用 @/lib/id 的 id()）
      6) 返回该本地路径
  - step: 4
    where: 上层 pipeline
    what: 拿到本地路径后写入 shot_assets / characters.image_url（与其它 provider 完全同路）

# ------------------------------------------------------------------
size_mapping:
  note: >
    我们内部统一传 aspectRatio（如 "16:9"），Ark 侧传 size 像素串。
    下面取 Seedream 5.5 的 2K 档（官方推荐档位）。
  table:
    "1:1":  "2048x2048"
    "4:3":  "2368x1776"
    "3:4":  "1776x2368"
    "16:9": "2816x1584"
    "9:16": "1584x2816"
    "3:2":  "2496x1664"
    "2:3":  "1664x2496"
    "21:9": "3136x1344"
  fallback: "2048x2048"
  override: >
    若调用方显式传 options.size，则原样透传，不再查表（与 dashscope-image.ts 的 resolveSize 行为一致）。

# ------------------------------------------------------------------
error_handling:
  - case: HTTP 401/403
    when: apiKey 错误或未授权该模型
    do: >
      throw new Error(`Ark image auth failed: ${status} ${errText}`)
      错误文案中不得包含 apiKey 明文
  - case: HTTP 429
    when: 超过 IPM 限流（Seedream 5.5 为 50 IPM）
    do: 'throw new Error("Ark image rate limited (429), please retry later")'
  - case: HTTP 400
    when: 参数非法（如 size 非法、image 超过 14 张）
    do: 'throw new Error(`Ark image request failed: 400 ${errText}`)   # errText 需完整保留官方 message'
  - case: HTTP 5xx
    when: 服务端错误
    do: >
      最多重试 2 次，间隔 2s / 5s（指数退避），仍失败则 throw
  - case: 响应中无 data[0].url
    do: 'throw new Error(`Ark image: no image URL in response: ${JSON.stringify(json)}`)'
  - case: 图片下载失败
    do: 'throw new Error(`Ark image: failed to download image (${status})`)'
  - case: url 已过期（>24h）
    note: 我们是同步下载，理论不会遇到；若命中说明实现有误，需排查

# ------------------------------------------------------------------
acceptance:
  - id: A1
    cmd: pnpm tsc --noEmit
    expect: exit 0
  - id: A2
    cmd: pnpm lint
    expect: exit 0
  - id: A3
    cmd: pnpm build
    expect: exit 0
  - id: A4
    cmd: >
      启动 dev 后在设置页新增一个 capability=image 的 provider，
      protocol 选「豆包 (Ark)」，baseUrl 默认应为 https://ark.cn-beijing.volces.com
    expect: 协议按钮出现且默认 baseUrl 正确
  - id: A5
    cmd: >
      curl -s -X POST http://localhost:3000/api/models/list \
        -H 'Content-Type: application/json' \
        -d '{"protocol":"ark","baseUrl":"https://ark.cn-beijing.volces.com","apiKey":"x"}'
    expect: 返回 4 个 doubao-seedream-* 模型
  - id: A6
    cmd: 用真实 ARK_API_KEY 生成一张 16:9 图，断言 {uploadDir}/images/ 下新增 png 且尺寸为 2816x1584
    expect: 文件存在，file 命令确认尺寸
  - id: A7
    cmd: 用 15 张参考图调用，断言错误信息包含官方 message 且提示超限
    expect: 明确报错，不静默丢图

# ------------------------------------------------------------------
tests:
  framework: vitest                    # 仓库当前没有测试框架，需先引入（见 §4.6）
  files:
    - src/lib/ai/providers/ark-image.test.ts
  cases:
    - size 映射表：7 种 aspectRatio 全部命中预期像素串
    - 未传 aspectRatio 时回退 2048x2048
    - 显式传 size 时原样透传
    - 本地参考图 → base64 data URL 转换正确
    - http 参考图 → 原样透传
    - 401 → 抛错且错误信息不含 apiKey
    - 响应无 url → 抛错
  mock: vi.stubGlobal("fetch", ...) 拦截，不打真实 API

# ------------------------------------------------------------------
commit_plan:                # 一个功能拆多个小 commit（对齐本仓库真实 git log 风格）
  - "feat: add ArkImageProvider for Volcengine Seedream image models"
  - "feat: register ark protocol in provider factory"
  - "feat: add ark protocol to settings provider form"
  - "feat: add ark model list to /api/models/list"
  - "feat: add ark provider i18n translations"
  - "docs: 火山方舟 Seedream 图像生成 API 设计文档"

# ------------------------------------------------------------------
risks:
  - risk: Ark 图像 URL 24h 过期
    mitigation: 同步下载立即落盘；禁止把 url 直接存库
  - risk: model id 与实际开通的模型不一致
    mitigation: 设置页提供"手动填写 model_id"，不依赖 /v1/models
  - risk: Seedream 各代 size 像素值不同
    mitigation: size 表集中在 ark-image.ts 顶部常量，后续版本只改这一处
  - risk: 与现有 "seedance"（视频）协议名混淆
    mitigation: 协议名用 ark，注释里写清「图像侧」

out_of_scope:
  - Seedance 视频改造（已存在）
  - 图层拆分 layer_decomposition
  - 组图 sequential_image_generation=auto
  - 流式输出 stream=true
  - 引入 npm 依赖（如 @volcengine/openai SDK）
  - 修改数据库 schema
```

