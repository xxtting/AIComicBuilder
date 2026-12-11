import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { assembleVideo } from "@/lib/video/ffmpeg";
import { formatSubtitleLine } from "@/lib/video/subtitle-layout";

const REPO = "/root/.openclaw/workspace/projects/ai-comic-builder";

function rms(file: string, start: number, dur: number): string {
  try {
    const out = execFileSync(
      "ffmpeg",
      ["-v", "error", "-ss", String(start), "-t", String(dur), "-i", file, "-af", "volumedetect", "-f", "null", "-"],
      { stdio: ["ignore", "pipe", "pipe"] },
    ).toString() + execFileSync("bash", ["-c", "true"]).toString();
    return out.trim();
  } catch (e) {
    const err = e as { stderr?: Buffer };
    const m = (err.stderr?.toString() ?? "").match(/mean_volume: ([\-\d.]+)/);
    return m ? m[1] : "?";
  }
}

async function main() {
  const clips = [
    REPO + "/uploads/projects/6sD1qqMmVIlT/20261208-V1/videos/Q4hJtHo42wF6.mp4",
    REPO + "/uploads/projects/6sD1qqMmVIlT/20261208-V1/videos/WNOgxrAfmz95.mp4",
  ].filter((p) => fs.existsSync(p));
  const durations = clips.map(
    (p) => parseFloat(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]).toString().trim()),
  );

  const mp3 = REPO + "/uploads/audio/voicetest_1796986741/dl_voicetest_1796986741.mp3";
  if (!fs.existsSync(mp3)) throw new Error("voice mp3 missing");

  const out = await assembleVideo({
    videoPaths: clips,
    subtitles: [{ text: formatSubtitleLine("沈砚", "（低声）册子上我的名字被划掉了。"), shotSequence: 1, dialogueSequence: 0, dialogueCount: 1, startRatio: 0.1, endRatio: 0.8 }],
    voiceTracks: [{ path: mp3, startSeconds: 0.8 }],
    projectId: "voicemix",
    shotDurations: durations,
  });
  console.log("assembled:", out.videoPath);

  const file = out.videoPath;
  console.log("audio stream:", execFileSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,duration", "-of", "csv=p=0", file]).toString().trim());
  console.log("音量 台词段(1.5-3.5s):", rms(file, 1.5, 2));
  console.log("音量 无人说话段(6-7.5s):", rms(file, 6, 1.5));
  console.log("VOICE_MIX_DONE");
}

main().catch((e) => {
  console.error("FAILED", e);
  process.exit(1);
});
