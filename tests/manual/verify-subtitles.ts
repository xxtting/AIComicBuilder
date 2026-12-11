import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { assembleVideo } from "@/lib/video/ffmpeg";
import { formatSubtitleLine } from "@/lib/video/subtitle-layout";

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

  const lines: Array<[string, string]> = [
    ["沈砚", "（低声）册子上我的名字被划掉了。"],
    ["赵樾", "（画外）不是我。"],
    ["旁白", "天亮之前，他们已经排了两个时辰，"],
    ["旁白", "没有人知道今天会有人饿死。"],
  ];

  const subtitles = lines.map(([who, text], i) => ({
    text: formatSubtitleLine(who, text),
    shotSequence: i < 2 ? i + 1 : 3,
    dialogueSequence: i < 2 ? 0 : i - 2,
    dialogueCount: i < 2 ? 1 : 2,
  }));
  console.log("subtitle texts:", subtitles.map((s) => s.text));

  const result = await assembleVideo({
    videoPaths: clips,
    subtitles,
    projectId: "subtest2",
    shotDurations: durations,
  });
  console.log("video:", result.videoPath);
  console.log("SUBTEST_DONE");
}

main().catch((e) => {
  console.error("FAILED", e);
  process.exit(1);
});
