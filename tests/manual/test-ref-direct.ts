import fs from "node:fs";

const BASE = "http://192.168.0.33:8188";
const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";

async function upload(file: string): Promise<string> {
  const buf = fs.readFileSync(file);
  const fd = new FormData();
  fd.append("image", new Blob([new Uint8Array(buf)]), file.split("/").pop()!);
  fd.append("overwrite", "true");
  const res = await fetch(`${BASE}/upload/image`, { method: "POST", body: fd });
  const j = (await res.json()) as any;
  console.log("uploaded:", j.name, j.subfolder);
  return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
}

async function render(label: string, refs: string[], out: string) {
  const g = JSON.parse(fs.readFileSync(REPO + "/templates/comfyui/qwen-image-2.1-turbo-ref.json", "utf8"));
  const names: string[] = [];
  for (const r of refs) names.push(await upload(r));
  const nodeIds = ["4", "5"];
  const links: any[] = [];
  names.forEach((n, i) => {
    g[nodeIds[i]].inputs.image = n;
    links.push([nodeIds[i], 0]);
  });
  // Remove unused LoadImage nodes (no reference for that slot).
  for (let i = names.length; i < nodeIds.length; i++) delete g[nodeIds[i]];
  g["6"].inputs.images = links;
  g["6"].inputs.prompt =
    "写实国风三维动画电影风格，2.35:1宽银幕：一名衣衫褴褛的年轻男子站在破败茅草屋前的泥地上，双臂垂落、神情疲惫，晨光从侧后方照来，低饱和土褐枯黄与暗青色调，电影级光影，浅景深。";
  g["6"].inputs.negative_prompt = "";
  g["6"].inputs.resolution = 1024;
  g["7"].inputs.seed = 123456;
  g["9"].inputs.filename_prefix = "acbtest_" + label;
  const t0 = Date.now();
  const res = await fetch(`${BASE}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: g }),
  });
  const j = (await res.json()) as any;
  if (j.error) {
    console.log(label, "SUBMIT_ERROR", JSON.stringify(j).slice(0, 400));
    return;
  }
  const pid = j.prompt_id;
  console.log(label, "submitted", pid);
  while (Date.now() - t0 < 30 * 60 * 1000) {
    const h = await (await fetch(`${BASE}/history/${pid}`)).json();
    const entry = h[pid];
    if (entry && (entry.status?.status_str === "error" || entry.status?.messages?.some((m: any) => Array.isArray(m) && m[0] === "execution_error"))) {
      console.log(label, "EXEC_ERROR", JSON.stringify(entry.status).slice(0, 600));
      return;
    }
    if (h[pid]) {
      const outs = h[pid].outputs || {};
      const files: any[] = [];
      for (const o of Object.values(outs) as any[]) {
        if (o.images) files.push(...o.images);
      }
      if (files.length) {
        const img = files[0];
        const url = `${BASE}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder || "")}&type=output`;
        const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
        fs.writeFileSync(out, buf);
        console.log(label, "DONE", ((Date.now() - t0) / 1000).toFixed(0) + "s", out, buf.length, "bytes");
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 6000));
  }
  console.log(label, "TIMEOUT");
}

async function main() {
  await render("noref", [], "/tmp/ref_noref.png");
  await render("shenyan", [REPO + "/uploads/images/LP7WtzNsJDMc.png"], "/tmp/ref_shenyan.png");
  await render("zhaobo", [REPO + "/uploads/images/7DxZCvsU3MEo.png"], "/tmp/ref_zhaobo.png");
  console.log("ALL_DONE");
}

main();
