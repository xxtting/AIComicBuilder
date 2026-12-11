/*
 * Continue the sample film from an existing episode: keyframe prompts ->
 * frames -> videos -> voice -> assemble.
 *
 * Usage: ACB_EPISODE=<episodeId> node --import ./tests/register.mjs \
 *        tests/manual/run-sample-film2.ts [shotLimit]
 */
import { execFileSync } from "node:child_process";

const APP = "http://127.0.0.1:3100";
const UID = "77f5d503c753465bbb4daa6164620d05";
const PROJECT = process.env.ACB_PROJECT ?? "6sD1qqMmVIlT";
const EPISODE = process.env.ACB_EPISODE ?? "";
const LIMIT = Number(process.argv[2] ?? 8);

async function api(path: string, body?: any, method = "POST") {
  const res = await fetch(`${APP}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "x-user-id": UID },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 400) }; }
}

function sql(query: string): any[] {
  const out = execFileSync(
    "python3",
    ["-c", `import sqlite3,json,sys;con=sqlite3.connect('/root/.openclaw/workspace/projects/ai-comic-builder/data/aicomic.db');print(json.dumps(con.execute(sys.argv[1]).fetchall(),ensure_ascii=False))`, query],
    { encoding: "utf8" },
  );
  return JSON.parse(out);
}

async function waitFor(fn: () => boolean, label: string, timeoutMin: number) {
  const deadline = Date.now() + timeoutMin * 60 * 1000;
  while (Date.now() < deadline) {
    if (fn()) { console.log(`[${label}] done`); return true; }
    await new Promise((r) => setTimeout(r, 15000));
  }
  console.log(`[${label}] TIMEOUT`);
  return false;
}

async function main() {
  if (!EPISODE) throw new Error("set ACB_EPISODE");
  const shotRows = sql(`select id, sequence from shots where episode_id='${EPISODE}' order by sequence limit ${LIMIT}`);
  const shotIds = shotRows.map((r: any) => r.id);
  const inList = shotIds.map((i: string) => `'${i}'`).join(",");
  console.log("shots:", shotRows.length);

  const promptRows = sql(`select count(*) n from shot_assets where shot_id in (${inList})`)[0].n;
  if (promptRows < shotIds.length * 2) {
    console.log("keyframe prompts...");
    await api(`/api/projects/${PROJECT}/generate`, {
      action: "generate_keyframe_prompts",
      episodeId: EPISODE,
      payload: { shotIds },
    });
  }
  await waitFor(
    () => sql(`select count(*) n from shot_assets where shot_id in (${inList})`)[0].n >= shotIds.length * 2,
    "keyframe prompts",
    40,
  );

  console.log("frames...");
  await api(`/api/projects/${PROJECT}/generate`, {
    action: "batch_frame_generate",
    episodeId: EPISODE,
    payload: { async: true, overwrite: true, shotIds },
  });
  await waitFor(
    () => sql(`select count(*) n from shot_assets where shot_id in (${inList}) and type='first_frame' and file_url is not null`)[0].n >= shotIds.length,
    "frames",
    90,
  );

  console.log("videos...");
  await api(`/api/projects/${PROJECT}/generate`, {
    action: "batch_video_generate",
    episodeId: EPISODE,
    payload: { async: true, overwrite: true, shotIds },
  });
  await waitFor(
    () => sql(`select count(*) n from shot_assets where shot_id in (${inList}) and type='keyframe_video' and file_url is not null`)[0].n >= shotIds.length,
    "videos",
    240,
  );

  console.log("voice...");
  const voice = await api(`/api/projects/${PROJECT}/generate`, {
    action: "voice_generate",
    episodeId: EPISODE,
    payload: {},
  });
  console.log("voice:", JSON.stringify(voice).slice(0, 200));

  console.log("assemble...");
  const assembled = await api(`/api/projects/${PROJECT}/generate`, {
    action: "video_assemble",
    episodeId: EPISODE,
    payload: { shotIds },
  });
  console.log("assembled:", JSON.stringify(assembled).slice(0, 300));
  console.log("SAMPLE_FILM2_DONE");
}

main().catch((e) => { console.error("FAILED", e); process.exit(1); });
