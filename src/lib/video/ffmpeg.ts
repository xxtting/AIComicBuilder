import ffmpeg from "fluent-ffmpeg";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { buildAssDocument } from "@/lib/video/subtitle-layout";
import { id as genId } from "@/lib/id";

const uploadDir = process.env.UPLOAD_DIR || "./uploads";

type TransitionType = "cut" | "dissolve" | "fade_in" | "fade_out" | "wipeleft" | "slideright" | "circleopen";

const DEFAULT_XFADE_DURATION = 0.5;

export interface ShotTimelineEntry {
  /** Sequence number of the shot (as stored on the shot row). */
  sequence: number;
  /** Absolute start time on the finished timeline, in seconds. */
  start: number;
  /** Duration of that shot on the timeline, in seconds. */
  duration: number;
}

interface SubtitleEntry {
  text: string;
  shotSequence: number;
  dialogueSequence: number;  // 0-based index within the shot
  dialogueCount: number;     // total dialogues in this shot
  startRatio?: number;       // 0-1, when dialogue starts relative to shot duration
  endRatio?: number;         // 0-1, when dialogue ends relative to shot duration
  /** Measured length of the voice clip in seconds - the true subtitle span. */
  audioDuration?: number;
}

interface AssembleParams {
  videoPaths: string[];
  /** Explicit shot timeline (needed when shots are missing from the cut). */
  shotTimeline?: ShotTimelineEntry[];
  subtitles: SubtitleEntry[];
  /** Spoken lines to lay onto the timeline. */
  voiceTracks?: VoiceTrack[];
  projectId: string;
  shotDurations: number[];
  transitions?: TransitionType[]; // transition between shot[i] and shot[i+1], length = videoPaths.length - 1
  titleCard?: { text: string; duration: number };
  creditsCard?: { text: string; duration: number };
  bgmPath?: string;
  bgmVolume?: number; // 0.0-1.0, default 0.3
}

interface AssembleResult {
  videoPath: string;
  srtPath?: string;
}

export async function generateTitleCard(
  text: string,
  duration: number,
  outputDir: string,
  options?: { fontSize?: number; bgColor?: string; textColor?: string }
): Promise<string> {
  const { fontSize = 48, bgColor = "black", textColor = "white" } = options || {};
  const cardPath = path.resolve(outputDir, `title-${genId()}.mp4`);

  await new Promise<void>((resolve, reject) => {
    ffmpeg()
      .input(`color=c=${bgColor}:s=1920x1080:d=${duration}`)
      .inputOptions(["-f", "lavfi"])
      .outputOptions([
        "-vf",
        `drawtext=text='${text.replace(/'/g, "'\\''")}':fontsize=${fontSize}:fontcolor=${textColor}:x=(w-text_w)/2:y=(h-text_h)/2`,
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "23",
        "-t", String(duration),
        "-pix_fmt", "yuv420p",
      ])
      .output(cardPath)
      .on("end", () => resolve())
      .on("error", (err) => reject(new Error(`Title card generation failed: ${err.message}`)))
      .run();
  });

  return cardPath;
}

interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

/**
 * Turn the per-shot dialogue entries into absolute time cues.
 *
 * Explicit start/end ratios win; otherwise the shot duration is split
 * evenly between its lines.
 */
function computeSubtitleCues(
  subtitles: SubtitleEntry[],
  shotDurations: number[],
  timeline?: ShotTimelineEntry[],
): SubtitleCue[] {
  const shotStartTimes: number[] = [];
  let cumulative = 0;
  for (const duration of shotDurations) {
    shotStartTimes.push(cumulative);
    cumulative += duration;
  }

  // When a shot is missing from the cut the sequence numbers no longer match
  // the positions, so the explicit timeline wins.
  const timelineBySeq = new Map<number, ShotTimelineEntry>();
  if (timeline) {
    for (const entry of timeline) timelineBySeq.set(entry.sequence, entry);
  }

  const cues: SubtitleCue[] = [];
  for (const sub of subtitles) {
    const shotIdx = sub.shotSequence - 1;
    if (shotIdx < 0 || shotIdx >= shotDurations.length) continue;

    const shotStart = shotStartTimes[shotIdx];
    const shotDur = shotDurations[shotIdx];

    let startTime: number;
    let endTime: number;

    if (sub.startRatio !== undefined && sub.endRatio !== undefined) {
      startTime = shotStart + shotDur * sub.startRatio;
      endTime = shotStart + shotDur * sub.endRatio;
    } else {
      const segmentDur = shotDur / Math.max(1, sub.dialogueCount);
      startTime = shotStart + segmentDur * sub.dialogueSequence;
      endTime = startTime + segmentDur;
    }
    // The measured audio length is the truth: keep the subtitle on screen
    // exactly as long as the line is spoken.
    if (sub.audioDuration !== undefined && sub.audioDuration > 0) {
      endTime = startTime + sub.audioDuration;
    }

    cues.push({ start: startTime, end: endTime, text: sub.text });
  }
  return cues;
}

/** Probe the real pixel size of a video (libass needs it for PlayRes). */
async function probeVideoSize(filePath: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=s=x:p=0",
        filePath,
      ],
      (err, stdout) => {
        if (err) {
          resolve({ width: 1920, height: 1080 });
          return;
        }
        const [w, h] = stdout.trim().split("x").map((n) => parseInt(n, 10));
        resolve({
          width: Number.isFinite(w) && w > 0 ? w : 1920,
          height: Number.isFinite(h) && h > 0 ? h : 1080,
        });
      },
    );
  });
}

function generateSrtFile(
  subtitles: SubtitleEntry[],
  shotDurations: number[],
  outputPath: string
): string {
  const srtPath = outputPath.replace(/\.mp4$/, ".srt");

  const shotStartTimes: number[] = [];
  let cumulative = 0;
  for (const duration of shotDurations) {
    shotStartTimes.push(cumulative);
    cumulative += duration;
  }

  const srtEntries: string[] = [];
  let index = 1;

  for (const sub of subtitles) {
    const shotIdx = sub.shotSequence - 1;
    if (shotIdx < 0 || shotIdx >= shotDurations.length) continue;

    const shotStart = shotStartTimes[shotIdx];
    const shotDur = shotDurations[shotIdx];

    let startTime: number;
    let endTime: number;

    if (sub.startRatio !== undefined && sub.endRatio !== undefined) {
      // Use explicit timing ratios from DB
      startTime = shotStart + shotDur * sub.startRatio;
      endTime = shotStart + shotDur * sub.endRatio;
      if (sub.audioDuration !== undefined && sub.audioDuration > 0) {
        endTime = startTime + sub.audioDuration;
      }
    } else {
      // Auto-distribute: divide shot duration equally among dialogues
      const segmentDur = shotDur / sub.dialogueCount;
      startTime = shotStart + segmentDur * sub.dialogueSequence;
      endTime = startTime + segmentDur;
    }

    srtEntries.push(
      `${index}\n${formatSrtTime(startTime)} --> ${formatSrtTime(endTime)}\n${sub.text}\n`
    );
    index++;
  }

  fs.writeFileSync(srtPath, srtEntries.join("\n"));
  return srtPath;
}

function formatSrtTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

// Escape path for ffmpeg subtitles filter (colon, backslash, single quote)
function escapeSubtitlePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "'\\''");
}

/** Map our transition type to ffmpeg xfade transition name */
function mapTransitionName(t: TransitionType): string {
  if (t === "fade_in" || t === "fade_out") return "fade";
  return t;
}

/**
 * Concatenate videos with optional xfade transitions.
 * Returns the path to the concatenated output file.
 */
async function concatWithTransitions(
  videoPaths: string[],
  transitions: TransitionType[],
  shotDurations: number[],
  outputPath: string,
  projectId: string,
  outputDir: string,
): Promise<void> {
  // Single video: just copy
  if (videoPaths.length === 1) {
    fs.copyFileSync(path.resolve(videoPaths[0]), outputPath);
    return;
  }

  // All cuts: use fast concat demuxer
  const allCuts = transitions.every((t) => t === "cut");
  if (allCuts) {
    const concatListPath = path.resolve(outputDir, `${projectId}-concat.txt`);
    const concatContent = videoPaths
      .map((p) => `file '${path.resolve(p)}'`)
      .join("\n");
    fs.writeFileSync(concatListPath, concatContent);

    await new Promise<void>((resolve, reject) => {
      ffmpeg()
        .input(concatListPath)
        .inputOptions(["-f", "concat", "-safe", "0"])
        .outputOptions(["-c", "copy"])
        .output(outputPath)
        .on("end", () => {
          fs.unlinkSync(concatListPath);
          resolve();
        })
        .on("error", (err) => {
          reject(new Error(`FFmpeg concat failed: ${err.message}`));
        })
        .run();
    });
    return;
  }

  // Mixed transitions: use xfade filter chain
  const cmd = ffmpeg();
  for (const vp of videoPaths) {
    cmd.input(path.resolve(vp));
  }

  // Build xfade filter chain
  const filterParts: string[] = [];
  let prevLabel = "0:v";
  let cumulativeOffset = 0;

  for (let i = 0; i < transitions.length; i++) {
    const t = transitions[i];
    const duration = shotDurations[i];
    const outLabel = i < transitions.length - 1 ? `v${i}` : "vout";

    if (t === "cut") {
      // For cut: use xfade with duration=0 to simulate hard cut
      const offset = cumulativeOffset + duration;
      filterParts.push(
        `[${prevLabel}][${i + 1}:v]xfade=transition=fade:duration=0:offset=${offset.toFixed(3)}[${outLabel}]`
      );
      cumulativeOffset = offset;
    } else {
      const xfadeDur = DEFAULT_XFADE_DURATION;
      const offset = cumulativeOffset + duration - xfadeDur;
      const xfadeName = mapTransitionName(t);
      filterParts.push(
        `[${prevLabel}][${i + 1}:v]xfade=transition=${xfadeName}:duration=${xfadeDur}:offset=${offset.toFixed(3)}[${outLabel}]`
      );
      cumulativeOffset = offset;
    }

    prevLabel = outLabel;
  }

  const complexFilter = filterParts.join(";");

  await new Promise<void>((resolve, reject) => {
    cmd
      .complexFilter(complexFilter, "vout")
      .outputOptions([
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "23",
        "-an",
      ])
      .output(outputPath)
      .on("end", () => resolve())
      .on("error", (err) => {
        reject(new Error(`FFmpeg xfade concat failed: ${err.message}`));
      })
      .run();
  });
}

export async function assembleVideo(params: AssembleParams): Promise<AssembleResult> {
  const { subtitles, projectId } = params;
  const allPaths = [...params.videoPaths];
  const allDurations = [...params.shotDurations];

  const outputDir = path.resolve(uploadDir, "videos");
  fs.mkdirSync(outputDir, { recursive: true });

  // Prepend title card if specified
  if (params.titleCard) {
    const titlePath = await generateTitleCard(
      params.titleCard.text,
      params.titleCard.duration,
      outputDir
    );
    allPaths.unshift(titlePath);
    allDurations.unshift(params.titleCard.duration);
  }

  // Append credits card if specified
  if (params.creditsCard) {
    const creditsPath = await generateTitleCard(
      params.creditsCard.text,
      params.creditsCard.duration,
      outputDir
    );
    allPaths.push(creditsPath);
    allDurations.push(params.creditsCard.duration);
  }

  const transitions: TransitionType[] = params.transitions
    ?? new Array(Math.max(allPaths.length - 1, 0)).fill("cut");

  const concatOutputPath = path.resolve(outputDir, `${projectId}-concat-${genId()}.mp4`);
  const outputPath = path.resolve(outputDir, `${projectId}-final-${genId()}.mp4`);

  // Step 1: Concatenate video clips (with transitions)
  await concatWithTransitions(allPaths, transitions, allDurations, concatOutputPath, projectId, outputDir);

  // Step 2: Burn in subtitles if any
  let srtPath: string | undefined;
  if (subtitles.length > 0) {
    srtPath = generateSrtFile(subtitles, allDurations, outputPath);
    // External SRT next to the movie, plus an ASS for the burn-in: libass
    // scales fonts against a 384x288 default PlayRes, so the ASS carries the
    // real video resolution and does its own line breaking.
    srtPath = generateSrtFile(subtitles, allDurations, outputPath);
    const cues = computeSubtitleCues(subtitles, allDurations);
    const { width, height } = await probeVideoSize(concatOutputPath);
    const assPath = outputPath.replace(/\.mp4$/, ".ass");
    fs.writeFileSync(
      assPath,
      buildAssDocument({ cues, width, height }),
      "utf8",
    );
    const escapedAssPath = escapeSubtitlePath(path.resolve(assPath));

    try {
      await new Promise<void>((resolve, reject) => {
        ffmpeg()
          .input(concatOutputPath)
          .outputOptions([
            "-y",
            "-vf", `subtitles='${escapedAssPath}'`,
            "-c:v", "libx264",
            "-preset", "fast",
            "-crf", "23",
            "-c:a", "aac",
          ])
          .output(outputPath)
          .on("end", () => {
            fs.unlinkSync(concatOutputPath);
            resolve();
          })
          .on("error", (err) => {
            reject(err);
          })
          .run();
      });
    } catch (err) {
      // Do not silently drop the subtitles: a missing CJK font or a bad
      // PlayRes used to produce a movie with no subtitles and no error.
      try {
        fs.unlinkSync(concatOutputPath);
      } catch {
        // best effort cleanup
      }
      throw new Error(
        `FFmpeg subtitle burn-in failed: ${err instanceof Error ? err.message : String(err)}. ` +
          `Check that a CJK font is installed (fc-list :lang=zh) and that ${path.basename(assPath)} is readable.`,
      );
    }
  } else {
    // No subtitles, just rename
    fs.renameSync(concatOutputPath, outputPath);
  }

  // Step 2b: Lay the spoken lines onto the timeline.
  // The title card is prepended above, so every shot (and every voice
  // clip laid on the shot timeline) starts that much later. Without the
  // offset the speech lands before its own subtitle.
  const titleOffset = params.titleCard ? params.titleCard.duration : 0;
  const voiceTracks = (params.voiceTracks ?? []).map((t) => ({
    ...t,
    startSeconds: t.startSeconds + titleOffset,
  }));
  if (voiceTracks.length > 0) {
    try {
      const voiced = await mixVoiceTracks(outputPath, voiceTracks);
      if (voiced !== outputPath) {
        fs.renameSync(voiced, outputPath);
      }
    } catch (err) {
      console.warn(`[FFmpeg] voice mix failed, keeping the silent track: ${err}`);
    }
  }

  // Step 3: Mix background music if provided
  if (params.bgmPath && fs.existsSync(path.resolve(params.bgmPath))) {
    const bgmOutputPath = outputPath.replace(/\.mp4$/, `-bgm.mp4`);
    const vol = params.bgmVolume ?? 0.3;

    try {
      // Mix the music under the existing sound instead of replacing it, so
      // the dialogue and the generated ambience survive.
      await new Promise<void>((resolve, reject) => {
        const args = [
          "-y",
          "-i", outputPath,
          "-i", path.resolve(params.bgmPath!),
          "-filter_complex",
          `[0:a]volume=1.0[base];[1:a]volume=${vol}[bgm];[base][bgm]amix=inputs=2:duration=first:dropout_transition=0[mixed]`,
          "-map", "0:v",
          "-map", "[mixed]",
          "-c:v", "copy",
          "-c:a", "aac",
          "-shortest",
          bgmOutputPath,
        ];
        execFile("ffmpeg", args, (err) => (err ? reject(err) : resolve()));
      });
      fs.unlinkSync(outputPath);
      fs.renameSync(bgmOutputPath, outputPath);
    } catch (err) {
      console.warn(`[FFmpeg] BGM mix failed, skipping: ${err}`);
    }
  }

  // Return relative paths for uploadUrl compatibility
  return {
    videoPath: path.relative(process.cwd(), outputPath),
    srtPath: srtPath ? path.relative(process.cwd(), srtPath) : undefined,
  };
}

export interface VoiceTrack {
  /** Local path of the spoken line. */
  path: string;
  /** Absolute start time on the finished timeline, in seconds. */
  startSeconds: number;
}

/**
 * Lay the spoken lines onto the movie's audio track.
 *
 * The video keeps its own audio (the generated ambience) at a lower level and
 * the voice lines are mixed on top, so the dialogue is always audible.
 */
export async function mixVoiceTracks(
  videoPath: string,
  tracks: VoiceTrack[],
): Promise<string> {
  const usable = tracks.filter((t) => fs.existsSync(t.path));
  if (usable.length === 0) return videoPath;

  const outPath = videoPath.replace(/\.mp4$/, "-voiced.mp4");
  const hasAudio = await hasAudioStream(videoPath);

  const args: string[] = ["-y", "-i", videoPath];
  for (const track of usable) args.push("-i", track.path);

  const filters: string[] = [];
  const labels: string[] = [];
  if (hasAudio) {
    // The video model renders its own voice for the dialogue lines, and the
    // TTS renders the same lines again. Keeping the clip's audio at 65%
    // meant the viewer heard every line twice (the narrator's line first,
    // then the character saying it again). The clip's audio stays as the
    // ambience bed, well under the dubbed voice.
    filters.push("[0:a]volume=0.18[base]");
    labels.push("[base]");
  }
  usable.forEach((track, i) => {
    const delay = Math.max(0, Math.round(track.startSeconds * 1000));
    filters.push(`[${i + 1}:a]adelay=${delay}|${delay},volume=1.6[v${i}]`);
    labels.push(`[v${i}]`);
  });
  filters.push(
    `${labels.join("")}amix=inputs=${labels.length}:duration=first:dropout_transition=0[mixed]`,
  );

  args.push(
    "-filter_complex",
    filters.join(";"),
    "-map",
    "0:v",
    "-map",
    "[mixed]",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    outPath,
  );

  await new Promise<void>((resolve, reject) => {
    execFile("ffmpeg", args, (err) => (err ? reject(err) : resolve()));
  });

  return outPath;
}

function hasAudioStream(filePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      "ffprobe",
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", filePath],
      (err, stdout) => resolve(!err && stdout.toString().trim().length > 0),
    );
  });
}
