import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ComfyUIProvider } from "@/lib/ai/providers/comfyui";

const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";
const workflow = fs.readFileSync(path.join(REPO, "templates/comfyui/qwen-image-2.1-turbo-ref.json"), "utf8");
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "acb-refp-"));

const provider = new ComfyUIProvider({
  baseUrl: "http://192.168.0.33:8188",
  uploadDir,
  workflow,
});

const PROMPT =
  "写实国风三维动画电影风格，2.35:1宽银幕：一名衣衫褴褛的年轻男子站在破败茅草屋前的泥地上，" +
  "双臂垂落、神情疲惫，晨光从侧后方照来，低饱和土褐枯黄与暗青色调，电影级光影，浅景深。";

async function run(label: string, refs: string[]) {
  const t0 = Date.now();
  try {
    const out = await provider.generateImage(PROMPT, {
      size: "1152x640",
      aspectRatio: "16:9",
      referenceImages: refs,
    });
    console.log(label, "OK", ((Date.now() - t0) / 1000).toFixed(0) + "s", out);
  } catch (e) {
    console.log(label, "FAILED", ((Date.now() - t0) / 1000).toFixed(0) + "s", e instanceof Error ? e.message.slice(0, 300) : String(e));
  }
}

async function main() {
  const shenyan = REPO + "/uploads/images/LP7WtzNsJDMc.png";
  const zhaobo = REPO + "/uploads/images/7DxZCvsU3MEo.png";
  await run("noref", []);
  await run("ref1", [shenyan]);
  await run("ref2", [shenyan, zhaobo]);
  console.log("PROVIDER_REF_DONE");
}

main();
