import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";
import { projects, characters, shots, dialogues } from "@/lib/db/schema";
import { id as genId } from "@/lib/id";
import { eq } from "drizzle-orm";
import { handleVoiceGenerate } from "@/lib/pipeline/voice-generate";
import { assembleVideo } from "@/lib/video/ffmpeg";
import { formatSubtitleLine } from "@/lib/video/subtitle-layout";

const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";
const UID = "77f5d503c753465bbb4daa6164620d05";

async function main() {
  const projectId = "voice-e2e-" + Date.now();
  await db.insert(projects).values({ id: projectId, userId: UID, title: "配音验证", script: "测试" });

  const shenyanId = genId();
  await db.insert(characters).values({
    id: shenyanId,
    projectId,
    userId: UID,
    name: "沈砚",
    description: "少年",
    performanceStyle: "克制的少年表演 ｜ 声音：15岁男声，沙哑偏低语速",
  });

  const shotId = genId();
  await db.insert(shots).values({
    id: shotId,
    projectId,
    userId: UID,
    sequence: 1,
    prompt: "破庙内景",
    duration: 8,
  });

  const lineId = genId();
  await db.insert(dialogues).values({
    id: lineId,
    shotId,
    characterId: shenyanId,
    text: "（低声）册子上我的名字被划掉了。",
    sequence: 0,
    startRatio: "0.1",
    endRatio: "0.8",
  });

  const result = await handleVoiceGenerate({
    id: "t1",
    type: "voice_generate",
    status: "pending",
    payload: { projectId, userId: UID },
  } as never);
  console.log("voice_generate:", JSON.stringify(result));

  const [dlg] = await db.select().from(dialogues).where(eq(dialogues.id, lineId));
  console.log("audioUrl:", dlg?.audioUrl);
  const audioPath = path.resolve(REPO, dlg?.audioUrl ?? "");
  console.log("audio exists:", fs.existsSync(audioPath));

  const clips = [
    REPO + "/uploads/projects/6sD1qqMmVIlT/20261208-V1/videos/Q4hJtHo42wF6.mp4",
    REPO + "/uploads/projects/6sD1qqMmVIlT/20261208-V1/videos/WNOgxrAfmz95.mp4",
  ].filter((p) => fs.existsSync(p));

  const out = await assembleVideo({
    videoPaths: clips,
    subtitles: [{ text: formatSubtitleLine("沈砚", "（低声）册子上我的名字被划掉了。"), shotSequence: 1, dialogueSequence: 0, dialogueCount: 1, startRatio: 0.1, endRatio: 0.8 }],
    voiceTracks: [{ path: audioPath, startSeconds: 0.8 }],
    projectId: "voicee2e",
    shotDurations: [8, 8],
  });
  console.log("assembled:", out.videoPath);
  console.log("VOICE_E2E_DONE");
}

main().catch((e) => {
  console.error("FAILED", e);
  process.exit(1);
});
