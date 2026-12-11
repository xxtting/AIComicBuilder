import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { assembleVideo } from "@/lib/video/ffmpeg";

const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";

async function main() {
  const clips = [
    REPO + "/uploads/projects/6sD1qqMmVIlT/20261208-V1/videos/Q4hJtHo42wF6.mp4",
    REPO + "/uploads/projects/6sD1qqMmVIlT/20261208-V1/videos/WNOgxrAfmz95.mp4",
    REPO + "/uploads/projects/6sD1qqMmVIlT/20261208-V1/videos/cMw0FMMwsmlG.mp4",
  ].filter((p) => fs.existsSync(p));

  const durations = clips.map(
    (p) => parseFloat(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]).toString().trim()),
  );
  console.log("clips:", clips.length, "durations:", durations.map((d) => d.toFixed(1)));

  const subtitles = [
    { text: "沈砚：（低声）册子上我的名字被划掉了。", shotSequence: 1, dialogueSequence: 0, dialogueCount: 1 },
    { text: "赵樾：（画外）不是我。", shotSequence: 2, dialogueSequence: 0, dialogueCount: 1 },
    { text: "旁白：天亮之前，他们已经排了两个时辰，", shotSequence: 3, dialogueSequence: 0, dialogueCount: 2 },
    { text: "没有人知道今天会有人饿死。", shotSequence: 3, dialogueSequence: 1, dialogueCount: 2 },
  ];

  const result = await assembleVideo({
    videoPaths: clips,
    subtitles,
    projectId: "subtest",
    shotDurations: durations,
  });
  console.log("video:", result.videoPath);
  console.log("srt:", result.srtPath);

  const ass = result.videoPath.replace(/\.mp4$/, ".ass");
  if (fs.existsSync(ass)) {
    console.log("--- ASS ---");
    console.log(fs.readFileSync(ass, "utf8").split("\n").slice(0, 30).join("\n"));
  }
  if (result.srtPath && fs.existsSync(result.srtPath)) {
    console.log("--- SRT ---");
    console.log(fs.readFileSync(result.srtPath, "utf8"));
  }
  console.log("SUBTEST_DONE");
}

main().catch((e) => {
  console.error("FAILED", e);
  process.exit(1);
});
