import fs from "node:fs";
import path from "node:path";
import { db } from "@/lib/db";

const uploadDir = process.env.UPLOAD_DIR || "./uploads";
import { shots, projects, episodes, dialogues, characters } from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { assembleVideo } from "@/lib/video/ffmpeg";
import { formatSubtitleLine } from "@/lib/video/subtitle-layout";
import { loadShotLegacyViewsBatch } from "@/lib/shot-asset-utils";
import type { Task } from "@/lib/task-queue";

type TransitionType = "cut" | "dissolve" | "fade_in" | "fade_out" | "wipeleft" | "slideright" | "circleopen";

export async function handleVideoAssemble(task: Task) {
  const payload = task.payload as { projectId: string };

  const projectShots = await db
    .select()
    .from(shots)
    .where(eq(shots.projectId, payload.projectId))
    .orderBy(asc(shots.sequence));

  // Load active video assets (keyframe_video / reference_video) for all shots
  // and surface them via the legacy view shape.
  const legacy = await loadShotLegacyViewsBatch(projectShots.map((s) => s.id));
  const shotsWithVideo = projectShots
    .map((s) => ({
      shot: s,
      videoUrl: legacy.get(s.id)?.videoUrl ?? legacy.get(s.id)?.referenceVideoUrl ?? null,
    }))
    .filter((x): x is { shot: typeof projectShots[number]; videoUrl: string } => !!x.videoUrl);

  const completedShots = shotsWithVideo.map((x) => x.shot);
  const videoPaths = shotsWithVideo.map((x) => x.videoUrl);

  if (videoPaths.length === 0) {
    throw new Error("No video clips to assemble");
  }

  // Build transitions array from shot transitionOut / transitionIn fields
  const transitions: TransitionType[] = completedShots.slice(0, -1).map((shot, i) => {
    const nextShot = completedShots[i + 1];
    // Prefer current shot's transitionOut, fall back to next shot's transitionIn
    return ((shot.transitionOut && shot.transitionOut !== "cut")
      ? shot.transitionOut
      : (nextShot?.transitionIn || "cut")) as TransitionType;
  });

  // Get dialogues for subtitles
  const subtitles: {
    text: string;
    shotSequence: number;
    dialogueSequence: number;
    dialogueCount: number;
    /** Measured length of the voice clip in seconds. */
    audioDuration?: number;
    startRatio?: number;
    endRatio?: number;
  }[] = [];

  // Spoken lines, laid onto the same timeline as the subtitles.
  const voiceTracks: { path: string; startSeconds: number }[] = [];
  const voiceStartTimes: number[] = [];
  // Position of each shot inside the assembled timeline.
  const shotIndexBySeq = new Map(
    completedShots.map((shot, index) => [shot.sequence, index]),
  );
  {
    let acc = 0;
    for (const shot of completedShots) {
      voiceStartTimes.push(acc);
      acc += shot.duration ?? 10;
    }
  }

  // The shot split repeats a narration line across consecutive shots (the
  // same "神经连接中。" in three shots in a row). Played out, the viewer
  // hears the narrator say the same sentence over and over and sees the
  // same subtitle three times. One occurrence is enough.
  const spokenAlready = new Set<string>();
  let previousLineKey: string | null = null;

  for (const shot of completedShots) {
    const shotDialogues = await db
      .select({
        text: dialogues.text,
        characterName: characters.name,
        sequence: dialogues.sequence,
        shotSequence: shots.sequence,
        startRatio: dialogues.startRatio,
        endRatio: dialogues.endRatio,
        audioUrl: dialogues.audioUrl,
        audioDuration: dialogues.audioDuration,
      })
      .from(dialogues)
      .innerJoin(characters, eq(dialogues.characterId, characters.id))
      .innerJoin(shots, eq(dialogues.shotId, shots.id))
      .where(eq(dialogues.shotId, shot.id))
      .orderBy(asc(dialogues.sequence));

    const count = shotDialogues.length;
    shotDialogues.forEach((d, idx) => {
      const sr = d.startRatio ? parseFloat(String(d.startRatio)) : undefined;
      const er = d.endRatio ? parseFloat(String(d.endRatio)) : undefined;
      const lineKey = `${d.characterName}|${(d.text || "").trim()}`;
      if (lineKey === previousLineKey) {
        // Same speaker, same sentence as the line just before it.
        return;
      }
      previousLineKey = lineKey;
      spokenAlready.add(lineKey);
      // The subtitle shows only the spoken line. Performance directions
      // ("（低声）", "（握紧铜钱）") stay in the video prompt, where they are
      // acted out, and must not be read by the viewer.
      subtitles.push({
        text: formatSubtitleLine(d.characterName, d.text),
        shotSequence: d.shotSequence,
        dialogueSequence: idx,
        dialogueCount: count,
        startRatio: sr,
        endRatio: er,
        audioDuration: d.audioDuration ?? undefined,
      });
      if (d.audioUrl) {
        const audioPath = path.resolve(uploadDir, d.audioUrl);
        if (fs.existsSync(audioPath)) {
          // Index by position in the assembled list, not by the database
          // sequence: if one shot has no video, a sequence-based index shifts
          // every later line.
          const shotIndex = shotIndexBySeq.get(d.shotSequence);
          if (shotIndex !== undefined) {
            const shotDuration = completedShots[shotIndex].duration ?? 10;
            voiceTracks.push({
              path: audioPath,
              startSeconds: voiceStartTimes[shotIndex] + (sr ?? 0) * shotDuration,
            });
          }
        }
      }
    });
  }

  // Load project for title card and BGM
  const [project] = await db
    .select({ title: projects.title, bgmUrl: projects.bgmUrl })
    .from(projects)
    .where(eq(projects.id, payload.projectId));

  // Resolve BGM path: episode-level overrides project-level
  let bgmPath: string | undefined;
  if (project?.bgmUrl) {
    bgmPath = project.bgmUrl;
  }
  // Check if shots belong to an episode and if it has its own BGM
  const episodeId = completedShots[0]?.episodeId;
  if (episodeId) {
    const [ep] = await db
      .select({ bgmUrl: episodes.bgmUrl })
      .from(episodes)
      .where(eq(episodes.id, episodeId));
    if (ep?.bgmUrl) bgmPath = ep.bgmUrl;
  }

  // Title and credits cards
  const titleCard = project?.title
    ? { text: project.title, duration: 3 }
    : undefined;
  const creditsCard = { text: "Made with AIComicBuilder", duration: 2 };

  const result = await assembleVideo({
    videoPaths,
    subtitles,
    voiceTracks,
    projectId: payload.projectId,
    shotDurations: completedShots.map((s) => s.duration ?? 10),
    transitions,
    bgmPath,
    titleCard,
    creditsCard,
  });

  await db
    .update(projects)
    .set({ status: "completed", updatedAt: new Date() })
    .where(eq(projects.id, payload.projectId));

  return { outputPath: result.videoPath, srtPath: result.srtPath };
}
