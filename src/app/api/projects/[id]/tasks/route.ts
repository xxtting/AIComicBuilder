import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { projects } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getUserIdFromRequest } from "@/lib/get-user-id";
import { getTasksByProject } from "@/lib/task-queue";

/**
 * Task status endpoint.
 *
 * Long generations (a batch of frames, a batch of videos) run as background
 * tasks so the HTTP request never has to stay open for minutes. The client
 * polls this endpoint to follow the progress.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = getUserIdFromRequest(request);

  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.userId, userId)));

  if (!project) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const episodeId = url.searchParams.get("episodeId");
  const idsParam = url.searchParams.get("ids");
  const wantedIds = idsParam ? idsParam.split(",").filter(Boolean) : null;

  let tasks = await getTasksByProject(id);
  if (episodeId) tasks = tasks.filter((t) => t.episodeId === episodeId);
  if (wantedIds) tasks = tasks.filter((t) => wantedIds.includes(t.id));

  return NextResponse.json({
    tasks: tasks.map((t) => ({
      id: t.id,
      type: t.type,
      status: t.status,
      error: t.error,
      result: t.result,
      // The payload carries the shot id the task works on (and no secrets —
      // provider configs are resolved from the stored settings at run time).
      payload: t.payload,
      episodeId: t.episodeId,
      createdAt: t.createdAt,
    })),
  });
}
