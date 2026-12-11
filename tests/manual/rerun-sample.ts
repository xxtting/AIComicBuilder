import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

const APP = "http://127.0.0.1:3100";
const PROJECT = "6sD1qqMmVIlT";
const EPISODE = "e6O7FQ8GDOYV";
const UID = "77f5d503c753465bbb4daa6164620d05";
const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";

async function api(action: string, payload: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${APP}/api/projects/${PROJECT}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-user-id": UID },
    body: JSON.stringify({ action, episodeId: EPISODE, payload }),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 200) }; }
}

function counts(type: string) {
  const db = new DatabaseSync(REPO + "/data/aicomic.db", { readOnly: true });
  const rows = db.prepare(
    "select status, count(*) n from tasks where type=? and created_at > ? group by status",
  ).all(type, Math.floor(Date.now() / 1000) - 26000);
  db.close();
  const out: Record<string, number> = {};
  for (const r of rows as any[]) out[r.status] = r.n;
  return out;
}

async function waitIdle(type: string, label: string, timeoutMin: number) {
  const deadline = Date.now() + timeoutMin * 60 * 1000;
  let last = "";
  while (Date.now() < deadline) {
    const c = counts(type);
    const pending = (c.pending ?? 0) + (c.running ?? 0);
    const line = `${label} 完成${c.completed ?? 0} 等待${pending}`;
    if (line !== last) {
      console.log(new Date().toLocaleTimeString("zh-CN"), line);
      last = line;
    }
    if (pending === 0 && (c.completed ?? 0) > 0) return c;
    await new Promise((r) => setTimeout(r, 30000));
  }
  console.log(label, "超时");
  return {};
}

async function main() {
  const sample = JSON.parse(fs.readFileSync("/tmp/sample_shots.json", "utf8")) as Array<{ id: string }>;
  const shotIds = sample.map((s) => s.id);

  // 1) 等当前这批视频跑完
  await waitIdle("video_generate", "旧视频", 90);
  const first = await api("video_assemble", {});
  console.log("第一版样片(旧帧):", JSON.stringify(first));

  // 2) 用修好的优先级规则重出 30 个镜头的图
  const frameRes = await api("batch_frame_generate", { async: true, overwrite: true, shotIds, ratio: "16:9" });
  console.log("重出图任务:", JSON.stringify(frameRes).slice(0, 200));
  await waitIdle("frame_generate", "重出图", 180);

  // 3) 重出视频
  const videoRes = await api("batch_video_generate", { async: true, overwrite: true, shotIds, ratio: "16:9" });
  console.log("重出视频任务:", JSON.stringify(videoRes).slice(0, 200));
  await waitIdle("video_generate", "重出视频", 240);

  // 4) 再合成
  const second = await api("video_assemble", {});
  console.log("第二版样片(修复后):", JSON.stringify(second));
  console.log("FINAL_SAMPLE_DONE");
}

const keep = setInterval(() => {}, 500);
main().catch((e) => console.error("FAILED", e)).finally(() => clearInterval(keep));
