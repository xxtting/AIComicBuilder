import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  projects,
  episodes,
  characters,
  shots,
  dialogues,
  shotAssets,
  scenes,
  props,
  episodeCharacters,
} from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getUserIdFromRequest } from "@/lib/get-user-id";

/**
 * The pipeline state of an episode.
 *
 * Every stage reports how much of the work is done and what the next click
 * should be, so the user never has to guess why a step refused to run.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: projectId } = await params;
  const userId = getUserIdFromRequest(req);
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  const episodeRows = await db
    .select()
    .from(episodes)
    .where(eq(episodes.projectId, projectId));
  const episodeId = new URL(req.url).searchParams.get("episodeId");
  const episode =
    episodeRows.find((e) => e.id === episodeId) ?? episodeRows[0] ?? null;

  const characterRows = await db
    .select()
    .from(characters)
    .where(eq(characters.projectId, projectId));
  const sceneRows = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, projectId));
  const propRows = await db
    .select()
    .from(props)
    .where(eq(props.projectId, projectId));

  const shotRows = episode
    ? await db.select().from(shots).where(eq(shots.episodeId, episode.id))
    : [];
  const shotIds = shotRows.map((s) => s.id);

  const assetRows = shotIds.length
    ? await db.select().from(shotAssets).where(eq(shotAssets.shotId, shotIds[0]))
    : [];
  const allAssets = shotIds.length
    ? await Promise.all(
        shotIds.map((id) =>
          db
            .select()
            .from(shotAssets)
            .where(eq(shotAssets.shotId, id)),
        ),
      )
    : [];
  void assetRows;

  const countType = (type: string) =>
    allAssets.flat().filter((a) => a.type === type && !!a.fileUrl).length;

  const dialogueRows = shotIds.length
    ? await db
        .select()
        .from(dialogues)
        .where(
          and(
            eq(dialogues.shotId, shotIds[0]),
          ),
        )
    : [];
  void dialogueRows;

  const totalDialogues = await Promise.all(
    shotIds.map(async (id) => {
      const rows = await db.select().from(dialogues).where(eq(dialogues.shotId, id));
      return rows;
    }),
  );
  const allDialogues = totalDialogues.flat();
  const voiced = allDialogues.filter((d) => !!d.audioUrl).length;

  const episodeCharLinks = episode
    ? await db
        .select()
        .from(episodeCharacters)
        .where(eq(episodeCharacters.episodeId, episode.id))
    : [];

  const stages = [
    {
      key: "script",
      label: "剧本",
      done: episodeRows.length > 0,
      total: episodeRows.length,
      ready: episodeRows.length > 0,
      action: null as string | null,
    },
    {
      key: "characters",
      label: "角色",
      done: characterRows.filter((c) => !!c.referenceImage).length,
      total: characterRows.length,
      ready: characterRows.length > 0,
      action: characterRows.some((c) => !c.referenceImage)
        ? "角色 → 生成角色参考图"
        : null,
    },
    {
      key: "scenes",
      label: "场景",
      done: sceneRows.filter((s) => !!s.referenceImage).length,
      total: sceneRows.length,
      ready: sceneRows.length > 0,
      action: sceneRows.some((s) => !s.referenceImage)
        ? "分镜 → 批量生成场景母图"
        : null,
    },
    {
      key: "props",
      label: "道具",
      done: propRows.filter((p) => !!p.referenceImage).length,
      total: propRows.length,
      ready: propRows.length > 0,
      action: propRows.some((p) => !p.referenceImage)
        ? "分镜 → 批量生成道具参考图"
        : null,
    },
    {
      key: "shots",
      label: "分镜",
      done: shotRows.length,
      total: shotRows.length,
      ready: shotRows.length > 0,
      action: shotRows.length === 0 ? "角色 → 生成分镜" : null,
    },
    {
      key: "frames",
      label: "首尾帧",
      done: countType("first_frame"),
      total: shotRows.length,
      ready: shotRows.length > 0,
      action:
        shotRows.length > 0 && countType("first_frame") < shotRows.length
          ? "分镜 → 批量生成首尾帧"
          : null,
    },
    {
      key: "videos",
      label: "视频",
      done: countType("keyframe_video"),
      total: shotRows.length,
      ready: countType("first_frame") > 0,
      action:
        countType("first_frame") > 0 && countType("keyframe_video") < shotRows.length
          ? "分镜 → 批量生成视频"
          : null,
    },
    {
      key: "voice",
      label: "配音",
      done: voiced,
      total: allDialogues.length,
      ready: allDialogues.length > 0,
      action:
        allDialogues.length > 0 && voiced < allDialogues.length
          ? "分镜 → 生成配音"
          : null,
    },
    {
      key: "film",
      label: "成片",
      done: episode?.finalVideoUrl ? 1 : 0,
      total: 1,
      ready: countType("keyframe_video") > 0,
      action:
        countType("keyframe_video") > 0 && !episode?.finalVideoUrl
          ? "预览 → 合成视频"
          : null,
    },
  ];

  const nextAction = stages.find((s) => s.action)?.action ?? null;

  return NextResponse.json({
    projectId,
    episodeId: episode?.id ?? null,
    episodeTitle: episode?.title ?? null,
    stageCount: stages.length,
    stages,
    nextAction,
    characterCount: characterRows.length,
    episodeCharacterCount: episodeCharLinks.length,
    finalVideoUrl: episode?.finalVideoUrl ?? null,
  });
}
