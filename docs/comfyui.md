# ComfyUI 接入说明

> 协议 `comfyui` 同时支持**图像**与**视频**能力，接在 `provider-factory.ts` 的 switch 里，
> pipeline 调用点零改动。

## 1. 配置（设置页 → 模型设置 → 图像/视频模型 → 添加供应商 → 协议 ComfyUI）

| 字段 | 说明 |
|---|---|
| Base URL | ComfyUI 服务地址，如 `http://192.168.0.33:8188`（有反代或鉴权时带上 token，填在 API Key） |
| API Key | 可选，ComfyUI 反代鉴权时填，会以 `Authorization: Bearer <key>` 发出 |
| 载入内置模板 | 一键把仓库内置的工作流填进下面的文本框 |
| 图片/视频工作流 | ComfyUI 导出的工作流 JSON（UI 格式或 API 格式都行） |

## 2. 工作流占位符

提交前，模板里的占位符会被替换成这次调用的实际值：

| 占位符 | 含义 |
|---|---|
| `{{prompt}}` | 正向提示词 |
| `{{negative_prompt}}` | 负向提示词（默认空） |
| `{{seed}}` | 随机种子 |
| `{{width}}` / `{{height}}` | 像素宽高（按 aspectRatio 推导） |
| `{{resolution}}` | max(width, height)，给只接受单一分辨率的模型（Qwen-Image） |
| `{{length}}` | 视频帧数（duration × 24fps） |
| `{{duration}}` | 视频时长（秒） |
| `{{first_frame}}` / `{{last_frame}}` | 首尾帧模式的首/尾帧 |
| `{{initial_image}}` | 参考图模式的首图 |
| `{{ref_0}}` `{{ref_1}}` … | 角色参考图 |

参考图/首尾帧会先 `POST /upload/image` 传到 ComfyUI，模板里填的是上传后的文件名。
未知占位符保持原样（宁可让 ComfyUI 报错，也不要静默丢值）。

## 3. UI 格式 vs API 格式

ComfyUI「保存」导出的是 **UI 格式**（带连线的节点图），而 `POST /prompt` 只接受 **API 格式**。
provider 会自动识别并转换：

- 拉 `GET /object_info` 拿到每个节点的输入定义（哪些是连线、哪些是 widget、顺序如何）
- 连线映射成 `["节点id", 槽位]`，**节点 id 必须是字符串**（数字会让 ComfyUI 校验抛 KeyError）
- widget 按 INPUT_TYPES 顺序消费 `widgets_values`；seed 的 `control_after_generate` 附加项会被跳过
- 后端没装的前端专属节点（如 `MarkdownNote`）会被剔除，否则整图被 `missing_node_type` 拒绝

## 4. 内置模板（`templates/comfyui/`）

| id | 用途 |
|---|---|
| `qwen-image-2.1-turbo` | Qwen-Image 2.1 Turbo 文生图（GGUF） |
| `hyperflow-t2v` | MiniMax H3 文生视频 |
| `hyperflow-i2v` | 图生视频（对应漫剧参考图模式） |
| `hyperflow-flf2v` | 首尾帧生视频（对应漫剧首尾帧模式） |
| `hyperflow-ref2v` | 角色参考生视频 |

模板里的模型文件名跟具体机器绑定，换机器时改 JSON 里的 `unet_name` / `vae_name` / `clip_name` 即可。

## 5. 已知坑

- **产物 URL 不持久**：ComfyUI 会清理 output 目录，provider 一律先下载到本地 `uploads/` 再入库。
- **视频产物在 `outputs[].gifs`**：截图帧才在 `outputs[].images`。
- **显存是瓶颈**：10GB 显存的卡跑 14B 视频模型会退到系统内存，速度极慢甚至 OOM。
  建议先把 `{{width}}`/`{{height}}`/`{{length}}` 压到 512×288 / 25 帧跑通链路。
- **出图更吃配置**：Qwen-Image 2.1 Turbo 这类小模型才适合批量角色四视图。

## 5.1 Qwen-Image 2.1 Turbo 的三个硬约束（实测踩出来的）

```
CLIPLoader      clip_name = qwen3vl_8b_int8_convrot.safetensors  # 不能用 qwen_0.6b
                type      = qwen_image
TextEncodeQwenImage21  -> KSampler.positive = [4,0] / negative = [4,1] / latent_image = [4,2]
KSampler        cfg = 1.0, sampler = euler, scheduler = simple, steps = 4（turbo）
```

1. **文本编码器必须是 8B 那份**：Qwen-Image 的 DiT 期望 4096 维嵌入，
   用 `qwen_0.6b_ace15`（1024 维）会在 KSampler 里报
   `expected input with shape [*4096], but got input of size[1, N, 1024]`。
2. **latent 来源两种都行**：取 `TextEncodeQwenImage21` 的第三个输出（latent）可以，
   用 `EmptySD3LatentImage` 也可以——真机两种都成功出过图。
   之前那个形状错误完全由第 1 条引起（文本编码器维度不对），不是 latent 的问题。
3. **cfg = 1.0、steps 4**：turbo 模型就是这么训的，cfg 给 4 会糊。

## 6. 调试

```bash
# 看 ComfyUI 侧排队与执行情况
curl -s http://<comfyui-host>:8188/queue | python3 -m json.tool | head -40
curl -s http://<comfyui-host>:8188/history | python3 -m json.tool | head -40

# 本项目侧：跑一次真实调用（模板→提交→轮询→落盘）
node --import ./tests/register.mjs tests/manual/real-comfyui.ts
```

provider 抛错时错误信息里带 ComfyUI 返回的原始内容（节点 id、节点类型、校验异常），
定位很快；UI 格式模板转换失败会明确提示「neither API format nor UI format」。
