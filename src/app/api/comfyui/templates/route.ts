import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

/**
 * Bundled starter workflows for the ComfyUI provider.
 *
 * They are plain files under templates/comfyui so users do not have to hunt
 * for a workflow JSON: pick one here and it lands in the provider form.
 * Placeholders ({{prompt}}, {{width}}, ...) are filled in at request time.
 */
const TEMPLATES = [
  {
    id: "qwen-image-2.1-turbo",
    name: "Qwen-Image 2.1 Turbo (文生图)",
    kind: "image",
    file: "qwen-image-2.1-turbo.json",
    description:
      "GGUF 版 Qwen-Image 2.1 Turbo，需要 models/diffusion_models 下的 .gguf、qwen_image 的 VAE 与 CLIP。",
  },
  {
    id: "hyperflow-t2v",
    name: "HyperFlow H3 Flash 文生视频",
    kind: "video",
    file: "hyperflow-text-to-video.json",
    description:
      "MiniMax H3 Flash 文生视频，UI 格式模板（运行时会自动转成 API 格式）。",
  },
  {
    id: "hyperflow-i2v",
    name: "HyperFlow H3 Flash 图生视频",
    kind: "video",
    file: "hyperflow-image-to-video.json",
    description: "单张首帧驱动的图生视频，对应漫剧「参考图模式」。",
  },
  {
    id: "hyperflow-flf2v",
    name: "HyperFlow H3 Flash 首尾帧生视频",
    kind: "video",
    file: "hyperflow-first-last-frame-to-video.json",
    description: "首帧 + 尾帧驱动的视频，对应漫剧「首尾帧模式」。",
  },
  {
    id: "hyperflow-ref2v",
    name: "HyperFlow H3 Flash 角色参考生视频",
    kind: "video",
    file: "hyperflow-reference-to-video.json",
    description: "带角色参考图的一致性视频，最多两张参考图。",
  },
  {
    id: "minimax-h3-4step-sla",
    name: "MiniMax H3 4步 SLA（视频，出品方提供）",
    kind: "video",
    file: "minimax-h3-4step-sla.json",
    description:
      "出品方提供的工作流：H3 SLAAttention 稀疏注意力 + 4 步采样 + 0.7MP，API 格式。",
  },
  {
    id: "minimax-h3-4step-sla-flf2v",
    name: "MiniMax H3 4步 SLA · 首尾帧（视频）",
    kind: "video",
    file: "minimax-h3-4step-sla-flf2v.json",
    description:
      "在出品方工作流上加两个 LoadImage，分别喂给 first_frame / last_frame，对应漫剧「首尾帧模式」。",
  },
  {
    id: "qwen-image-2.1-t2i-gguf",
    name: "Qwen-Image 2.1 T2I GGUF（出品方版，需 Q6_K 模型）",
    kind: "image",
    file: "qwen-image-2.1-t2i-gguf.json",
    description:
      "出品方提供的出图工作流（UI 格式），需要 qwen-image-2.1-Q6_K.gguf 与 qwen3vl_8b_bf16.safetensors。",
  },
  {
    id: "qwen-image-2.1-t2i-gguf-local",
    name: "Qwen-Image 2.1 T2I GGUF（出品方结构 · 本机模型）",
    kind: "image",
    file: "qwen-image-2.1-t2i-gguf-local.json",
    description:
      "与出品方工作流同结构，只把模型换成 192.168.0.33 这台上已有的 turbo-Q8_0 + qwen3vl_8b_int8_convrot。",
  },
  {
    id: "minimax-h3-4step-sla-ref2v",
    name: "MiniMax H3 4步 SLA · 角色参考（视频）",
    kind: "video",
    file: "minimax-h3-4step-sla-ref2v.json",
    description:
      "在出品方工作流上把 MiniMaxH3ImageToVideo 换成 MiniMaxH3ReferenceToVideo，两张 LoadImage 喂 {{ref_0}} / {{ref_1}}，对应漫剧「参考图模式」。",
  },
] as const;

export async function GET() {
  const dir = path.join(process.cwd(), "templates", "comfyui");
  const templates = TEMPLATES.map((t) => {
    try {
      const workflow = fs.readFileSync(path.join(dir, t.file), "utf8");
      return { id: t.id, name: t.name, kind: t.kind, description: t.description, workflow };
    } catch {
      return null;
    }
  }).filter(Boolean);

  return NextResponse.json({ templates });
}
