import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { convertUItoAPI, isUIGraph, type ComfyUIGraph, type ComfyUIInputTypes } from "@/lib/ai/providers/comfyui-graph";

const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";

async function main() {
  const db = new DatabaseSync(REPO + "/data/aicomic.db", { readOnly: true });
  const row = db.prepare("select payload from user_model_settings").get() as any;
  const payload = JSON.parse(row.payload);
  const provider = payload.providers.find((p: any) => p.id === "comfy-image");
  const ui = typeof provider.workflow === "string" ? JSON.parse(provider.workflow) : provider.workflow;
  console.log("isUIGraph:", isUIGraph(ui));
  const res = await fetch("http://192.168.0.33:8188/object_info");
  const inputTypes = (await res.json()) as ComfyUIInputTypes;
  const api = convertUItoAPI(ui as ComfyUIGraph, inputTypes) as Record<string, any>;
  fs.writeFileSync("/tmp/runtime_image_graph.json", JSON.stringify(api, null, 2));
  for (const [id, node] of Object.entries(api)) {
    console.log(id, node.class_type, JSON.stringify(node.inputs).slice(0, 160));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
