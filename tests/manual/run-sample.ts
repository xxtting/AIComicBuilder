import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const APP = "http://127.0.0.1:3100";
const PROJECT = "6sD1qqMmVIlT";
const EPISODE = "e6O7FQ8GDOYV";
const UID = "77f5d503c753465bbb4daa6164620d05";
const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";
const DB = REPO + "/data/aicomic.db";

const sample = JSON.parse(fs.readFileSync("/tmp/sample_shots.json", "utf8")) as Array<{ id: string; sequence: number }>;
const shotIds = sample.map((s) => s.id);

function db(): DatabaseSync {
  return new DatabaseSync(DB, { readOnly: true });
}

async function api(action: string, payload: Record<string, unknown>): Promise<any> {
  const res = await fetch(`${APP}/api/projects/${PROJECT}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-user-id": UID },
    body: JSON.stringify({ action, episodeId: EPISODE, payload }),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 200) };
  }
}

function taskRows(ids: string[]) {
  const d = db();
  const out: any[] = [];
  for (const id of ids) {
    const row = d.prepare("select id, status, error, type from tasks where id = ?").get(id);
    if (row) out.push(row);
  }
  d.close();
  return out;
}

async function waitTasks(ids: string[], label: string, timeoutMin: number) {
  const deadline = Date.now() + timeoutMin * 60 * 1000;
  let done = 0;
  while (Date.now() < deadline) {
    const rows = taskRows(ids);
    const settled = rows.filter((r) => r.status === "completed" || r.status === "failed").length;
    if (settled !== done) {
      done = settled;
      console.log(new Date().toLocaleTimeString("zh-CN"), label, settled + "/" + ids.length);
    }
    if (rows.length > 0 && settled === rows.length) {
      const failed = rows.filter((r) => r.status === "failed");
      console.log(label, "完成。失败", failed.length, failed.slice(0, 3).map((f) => String(f.error).slice(0, 80)));
      return rows;
    }
    await new Promise((r) => setTimeout(r, 20000));
  }
  console.log(label, "超时");
  return [];
}

async function main() {
  console.log("样片镜头:", shotIds.length);

  // 1) 提示词
  const keyframeTask = "TSM3TYP6O1Hc";
  await waitTasks([keyframeTask], "提示词", 40);

  // 2) 出图
  const frameRes = await api("batch_frame_generate", {
    async: true,
    overwrite: true,
    shotIds,
    ratio: "16:9",
  });
  console.log("出图任务:", JSON.stringify(frameRes).slice(0, 200));
  const frameIds: string[] = frameRes.taskIds ?? [];
  await waitTasks(frameIds, "出图", 180);

  // 3) 出视频
  const videoRes = await api("batch_video_generate", {
    async: true,
    overwrite: true,
    shotIds,
    ratio: "16:9",
  });
  console.log("视频任务:", JSON.stringify(videoRes).slice(0, 200));
  const videoIds: string[] = videoRes.taskIds ?? [];
  await waitTasks(videoIds, "出视频", 180);

  // 4) 合成
  const assemble = await api("video_assemble", {});
  console.log("合成结果:", JSON.stringify(assemble));
  console.log("SAMPLE_DONE");
}

const keep = setInterval(() => {}, 500);
main()
  .catch((e) => console.error("FAILED", e))
  .finally(() => clearInterval(keep));
