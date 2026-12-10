import { DatabaseSync } from "node:sqlite";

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

async function main() {
  const deadline = Date.now() + 2.5 * 60 * 60 * 1000;
  let last = -1;
  while (Date.now() < deadline) {
    const db = new DatabaseSync(REPO + "/data/aicomic.db", { readOnly: true });
    const rows = db.prepare(
      "select status, count(*) n from tasks where type='video_generate' and created_at > ? group by status",
    ).all(Math.floor(Date.now() / 1000) - 20000);
    db.close();
    const done = rows.find((r: any) => r.status === "completed")?.n ?? 0;
    const pending = rows.reduce((a: number, r: any) => a + (r.status === "pending" || r.status === "running" ? r.n : 0), 0);
    if (done !== last) {
      console.log(new Date().toLocaleTimeString("zh-CN"), "视频", done + "/30", "剩余", pending);
      last = done;
    }
    if (pending === 0 && done > 0) {
      console.log("全部完成，开始合成…");
      const out = await api("video_assemble", {});
      console.log("合成结果:", JSON.stringify(out));
      console.log("SAMPLE_ASSEMBLED");
      return;
    }
    await new Promise((r) => setTimeout(r, 30000));
  }
  console.log("TIMEOUT");
}

const keep = setInterval(() => {}, 500);
main().catch((e) => console.error("FAILED", e)).finally(() => clearInterval(keep));
