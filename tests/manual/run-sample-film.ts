/*
 * Sample film runner.
 *
 * Creates a NEW episode (the old one stays untouched) and runs the full
 * chain: split -> keyframe prompts -> frames -> videos -> voice -> assemble.
 *
 * Usage: node --import ./tests/register.mjs tests/manual/run-sample-film.ts [shotLimit]
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const APP = "http://127.0.0.1:3100";
const UID = "77f5d503c753465bbb4daa6164620d05";
const PROJECT = process.env.ACB_PROJECT ?? "6sD1qqMmVIlT";
const LIMIT = Number(process.argv[2] ?? 8);

async function api(path: string, body?: any, method = "POST") {
  const res = await fetch(`${APP}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "x-user-id": UID },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text.slice(0, 400) };
  }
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
    if (fn()) {
      console.log(`[${label}] done`);
      return true;
    }
    await new Promise((r) => setTimeout(r, 15000));
  }
  console.log(`[${label}] TIMEOUT`);
  return false;
}

async function main() {
  // A prepared excerpt (first scenes) keeps the sample short; fall back to the
  // full episode script when there is none.
  const script =
    (() => {
      try {
        return readFileSync("/tmp/sample_script.txt", "utf8");
      } catch {
        return undefined;
      }
    })() ??
    sql(`select script from episodes where project_id='${PROJECT}' order by sequence limit 1`)[0]?.script;
  if (!script) throw new Error("no source script found");
  console.log("script length:", script.length);

  // 1. new episode
  const ep = await api(`/api/projects/${PROJECT}/episodes`, {
    title: `V2 样片 ${new Date().toLocaleString("zh-CN")}`,
    description: "新链路样片",
  });
  console.log("episode:", ep.id);

  // the episode needs the script
  await api(`/api/projects/${PROJECT}/episodes/${ep.id}`, { script }, "PATCH");

  // 2. shot split
  console.log("shot_split...");
  const ss = await api(`/api/projects/${PROJECT}/generate`, {
    action: "shot_split",
    episodeId: ep.id,
    payload: { screenplay: script },
  });
  console.log("shot_split:", JSON.stringify(ss).slice(0, 200));
  await waitFor(
    () => sql(`select count(*) n from shots where episode_id='${ep.id}'`)[0].n > 0,
    "shot_split",
    45,
  );
  const shotRows = sql(`select id, sequence from shots where episode_id='${ep.id}' order by sequence limit ${LIMIT}`);
  const shotIds = shotRows.map((r: any) => r.id);
  console.log("shots:", shotRows.length, shotIds.join(","));

  // 3. keyframe prompts
  console.log("keyframe prompts...");
  await api(`/api/projects/${PROJECT}/generate`, {
    action: "generate_keyframe_prompts",
    episodeId: ep.id,
    payload: { shotIds },
  });
  await waitFor(
    () => {
      const n = sql(`select count(*) n from shot_assets where shot_id in (${shotIds.map((i: string) => `'${i}'`).join(",")})`)[0].n;
      return n >= shotIds.length * 2;
    },
    "keyframe prompts",
    30,
  );

  // 4. frames
  console.log("frames...");
  await api(`/api/projects/${PROJECT}/generate`, {
    action: "batch_frame_generate",
    episodeId: ep.id,
    payload: { async: true, overwrite: true, shotIds },
  });
  await waitFor(
    () => {
      const n = sql(`select count(*) n from shot_assets where shot_id in (${shotIds.map((i: string) => `'${i}'`).join(",")}) and type='first_frame' and file_url is not null`)[0].n;
      return n >= shotIds.length;
    },
    "frames",
    60,
  );

  // 5. videos
  console.log("videos...");
  await api(`/api/projects/${PROJECT}/generate`, {
    action: "batch_video_generate",
    episodeId: ep.id,
    payload: { async: true, overwrite: true, shotIds },
  });
  await waitFor(
    () => {
      const n = sql(`select count(*) n from shot_assets where shot_id in (${shotIds.map((i: string) => `'${i}'`).join(",")}) and type='keyframe_video' and file_url is not null`)[0].n;
      return n >= shotIds.length;
    },
    "videos",
    180,
  );

  // 6. voice
  console.log("voice...");
  const voice = await api(`/api/projects/${PROJECT}/generate`, {
    action: "voice_generate",
    episodeId: ep.id,
    payload: {},
  });
  console.log("voice:", JSON.stringify(voice).slice(0, 200));

  // 7. assemble
  console.log("assemble...");
  const assembled = await api(`/api/projects/${PROJECT}/generate`, {
    action: "video_assemble",
    episodeId: ep.id,
    payload: { shotIds },
  });
  console.log("assembled:", JSON.stringify(assembled).slice(0, 300));
  console.log("SAMPLE_FILM_DONE episode=" + ep.id);
}

main().catch((e) => {
  console.error("FAILED", e);
  process.exit(1);
});
