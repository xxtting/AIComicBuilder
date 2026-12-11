import { DatabaseSync } from "node:sqlite";

const APP = "http://127.0.0.1:3100";
const UID = "77f5d503c753465bbb4daa6164620d05";
const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";

const SCRIPT = [
  "第一场 内景 破庙 夜",
  "风从破窗灌入。少年沈砚蹲在草席边，手里捏着一枚铜钱，指节发白。",
  "沈砚：（低声）册子上我的名字被划掉了。",
  "沈砚：（抬头）谁划的？",
  "老者赵樾：（画外）不是我。",
  "沈砚：（握紧铜钱）那这钱，是你给的。",
  "第二场 外景 村口 清晨",
  "流民排成长队，盯着粟铺前的木斗。",
  "旁白：天亮之前，他们已经排了两个时辰。",
].join("\n");

async function api(path: string, body: any) {
  const res = await fetch(`${APP}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-user-id": UID },
    body: JSON.stringify(body),
  });
  const txt = await res.text();
  try { return JSON.parse(txt); } catch { return { raw: txt.slice(0, 300) }; }
}

async function waitTasks(projectId: string, timeoutMin: number) {
  const deadline = Date.now() + timeoutMin * 60 * 1000;
  while (Date.now() < deadline) {
    const res = await fetch(`${APP}/api/projects/${projectId}/tasks`, { headers: { "x-user-id": UID } });
    const j = (await res.json()) as any;
    const tasks = j.tasks ?? [];
    if (tasks.length > 0) {
      const pending = tasks.filter((x: any) => x.status === "pending" || x.status === "running");
      if (pending.length === 0) {
        console.log("tasks:", tasks.map((x: any) => x.type + "=" + x.status + (x.error ? " err:" + String(x.error).slice(0, 100) : "")).join(" | "));
        return tasks;
      }
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  console.log("task wait timeout");
  return [];
}

async function main() {
  const proj = await api("/api/projects", { title: "TMP-对白验证-" + Date.now(), script: SCRIPT });
  console.log("created project", proj.id);

  const ce = await api(`/api/projects/${proj.id}/generate`, { action: "character_extract", payload: { script: SCRIPT } });
  console.log("character_extract:", JSON.stringify(ce).slice(0, 160));
  await waitTasks(proj.id, 12);

  const ss = await api(`/api/projects/${proj.id}/generate`, { action: "shot_split", payload: { screenplay: SCRIPT } });
  console.log("shot_split:", JSON.stringify(ss).slice(0, 160));
  await waitTasks(proj.id, 15);

  const db = new DatabaseSync(REPO + "/data/aicomic.db", { readOnly: true });
  const chars = db.prepare("select name from characters where project_id = ?").all(proj.id);
  const dlgs = db.prepare("select s.sequence, c.name, d.text, d.start_ratio, d.end_ratio from dialogues d join shots s on s.id = d.shot_id join characters c on c.id = d.character_id where s.project_id = ? order by s.sequence, d.sequence").all(proj.id);
  console.log("角色:", JSON.stringify(chars));
  console.log("对白条数:", (dlgs as any[]).length);
  for (const d of dlgs as any[]) console.log("  shot", d.sequence, "|", d.name, ":", d.text, "| ratio", d.start_ratio, d.end_ratio);
  console.log("PROJECT_ID=" + proj.id);
}

const keep = setInterval(() => {}, 500);
main().catch((e) => console.error("FAILED", e)).finally(() => clearInterval(keep));
