import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { tasks, projects } from "@/lib/db/schema";
import { and, eq } from "drizzle-orm";
import { getUserIdFromRequest } from "@/lib/get-user-id";
import { cancelTask, retryTask } from "@/lib/task-queue";
import { redactSecrets } from "@/lib/tasks/overview";

export const dynamic = "force-dynamic";

/** 查一条属于当前用户的任务。查不到就返回 null。 */
async function findOwnedTask(userId: string, id: string) {
  const [row] = await db
    .select({
      id: tasks.id,
      type: tasks.type,
      status: tasks.status,
      projectId: tasks.projectId,
    })
    .from(tasks)
    .innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(and(eq(tasks.id, id), eq(projects.userId, userId)))
    .limit(1);
  return row ?? null;
}

/**
 * 单个任务详情。
 * payload 里带着 modelConfig（含各供应商 apiKey），这里统一脱敏后再返回。
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = getUserIdFromRequest(request);
  if (!userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const [row] = await db
    .select({ task: tasks })
    .from(tasks)
    .innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(and(eq(tasks.id, id), eq(projects.userId, userId)));

  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({
    ...row.task,
    payload: redactSecrets(row.task.payload),
  });
}

/**
 * 任务操作：
 *   POST /api/tasks/:id  { "action": "retry" }
 *   POST /api/tasks/:id  { "action": "cancel" }
 *
 * retry：把失败/已取消的任务重新放回队列（清错误、重置重试计数、立刻可执行）。
 * cancel：取消还在排队中的任务。已经在跑的任务不允许取消。
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = getUserIdFromRequest(request);
  if (!userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let action = "";
  try {
    const body = (await request.json()) as { action?: string };
    action = body.action ?? "";
  } catch {
    action = "";
  }

  const task = await findOwnedTask(userId, id);
  if (!task) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // tasks.status 在 SQLite 里是自由 TEXT，"cancelled" 由取消接口写入
  const status = task.status as string;

  if (action === "retry") {
    if (status !== "failed" && status !== "cancelled") {
      return NextResponse.json(
        { error: "只有失败或已取消的任务可以重试" },
        { status: 400 },
      );
    }
    const updated = await retryTask(id);
    return NextResponse.json({ task: updated });
  }

  if (action === "cancel") {
    if (status !== "pending") {
      return NextResponse.json(
        { error: "只有排队中的任务可以取消" },
        { status: 400 },
      );
    }
    const updated = await cancelTask(id);
    return NextResponse.json({ task: updated });
  }

  return NextResponse.json({ error: "未知操作" }, { status: 400 });
}
