import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { projects, shots, shotAssets } from "@/lib/db/schema";
import { eq, and, inArray } from "drizzle-orm";
import { getUserIdFromRequest } from "@/lib/get-user-id";

/**
 * Generation progress for a project (or one episode).
 *
 * The client polls this while a background generation task runs, so the UI
 * can show "n/total" instead of an endless spinner.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: projectId } = await params;
  const userId = getUserIdFromRequest(request);

  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const episodeId = url.searchParams.get("episodeId");
  const versionId = url.searchParams.get("versionId");

  const conds = [eq(shots.projectId, projectId)];
  if (episodeId) conds.push(eq(shots.episodeId, episodeId));
  if (versionId) conds.push(eq(shots.versionId, versionId));

  const allShots = await db
    .select({ id: shots.id })
    .from(shots)
    .where(and(...conds));

  const total = allShots.length;
  if (total === 0) {
    return NextResponse.json({
      total: 0,
      keyframePrompts: { done: 0, total: 0 },
      frames: { done: 0, total: 0 },
      videos: { done: 0, total: 0 },
    });
  }

  const shotIds = allShots.map((s) => s.id);
  const assets = await db
    .select({
      shotId: shotAssets.shotId,
      type: shotAssets.type,
      prompt: shotAssets.prompt,
      fileUrl: shotAssets.fileUrl,
    })
    .from(shotAssets)
    .where(and(inArray(shotAssets.shotId, shotIds), eq(shotAssets.isActive, 1)));

  const byShot = new Map<string, Set<string>>();
  const promptByShot = new Map<string, Set<string>>();
  const fileByShot = new Map<string, Set<string>>();
  for (const a of assets) {
    if (!byShot.has(a.shotId)) byShot.set(a.shotId, new Set());
    byShot.get(a.shotId)!.add(a.type);
    if (a.prompt) {
      if (!promptByShot.has(a.shotId)) promptByShot.set(a.shotId, new Set());
      promptByShot.get(a.shotId)!.add(a.type);
    }
    // A frame counts as rendered only when the asset has a file — prompt-only
    // assets would otherwise make the frame progress look complete.
    if (a.fileUrl) {
      if (!fileByShot.has(a.shotId)) fileByShot.set(a.shotId, new Set());
      fileByShot.get(a.shotId)!.add(a.type);
    }
  }

  let promptDone = 0;
  let framesDone = 0;
  let videosDone = 0;
  for (const id of shotIds) {
    const prompts = promptByShot.get(id);
    if (prompts?.has("first_frame") && prompts.has("last_frame")) promptDone++;
    const files = fileByShot.get(id);
    if (files?.has("first_frame") && files.has("last_frame")) framesDone++;
    if (files?.has("keyframe_video")) videosDone++;
  }

  return NextResponse.json({
    total,
    keyframePrompts: { done: promptDone, total },
    frames: { done: framesDone, total },
    videos: { done: videosDone, total },
  });
}
