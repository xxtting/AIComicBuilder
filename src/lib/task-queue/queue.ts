import { db } from "@/lib/db";
import { tasks } from "@/lib/db/schema";
import { eq, asc, sql } from "drizzle-orm";
import { id as genId } from "@/lib/id";
import { notifyTaskEvent } from "./events";
import type { TaskType } from "./types";

/**
 * tasks.status 在 SQLite 里就是一个自由 TEXT 列（drizzle 的 enum 只是 TS 层面的约束），
 * 所以「已取消」可以直接写进去，不需要改表结构、不需要迁移。
 */
type TaskStatusColumn = (typeof tasks.$inferInsert)["status"];
const CANCELLED_STATUS = "cancelled" as TaskStatusColumn;

export async function enqueueTask(params: {
  type: NonNullable<TaskType>;
  projectId?: string;
  payload?: unknown;
  maxRetries?: number;
  scheduledAt?: Date;
  episodeId?: string;
  /** Higher runs first. */
  priority?: number;
}) {
  const id = genId();
  const [task] = await db
    .insert(tasks)
    .values({
      id,
      type: params.type,
      projectId: params.projectId,
      payload: params.payload,
      maxRetries: params.maxRetries ?? 3,
      scheduledAt: params.scheduledAt,
      episodeId: params.episodeId ?? null,
      priority: params.priority ?? 0,
    })
    .returning();
  notifyTaskEvent({
    id: task.id,
    type: task.type,
    status: task.status,
    projectId: task.projectId ?? null,
    episodeId: task.episodeId ?? null,
    at: Date.now(),
  });
  return task;
}

export async function dequeueTask(): Promise<
  typeof tasks.$inferSelect | null
> {
  const now = new Date();
  // scheduled_at is a drizzle "timestamp" column → stored in SECONDS.
  // Comparing it against milliseconds made the gate a no-op (every value was
  // "in the past"), so scheduled tasks ran immediately.
  const nowSeconds = Math.floor(now.getTime() / 1000);

  // Atomic claim: UPDATE ... WHERE in a single statement to avoid race conditions.
  // Finds the first pending task that is either unscheduled or due, and atomically sets it to "running".
  const [task] = await db
    .update(tasks)
    .set({ status: "running" })
    .where(
      eq(
        tasks.id,
        sql`(SELECT id FROM ${tasks} WHERE ${tasks.status} = 'pending' AND (${tasks.scheduledAt} IS NULL OR ${tasks.scheduledAt} <= ${nowSeconds}) ORDER BY ${tasks.priority} DESC, ${tasks.createdAt} ASC LIMIT 1)`
      )
    )
    .returning();

  if (task) {
    notifyTaskEvent({
      id: task.id,
      type: task.type,
      status: task.status,
      projectId: task.projectId ?? null,
      episodeId: task.episodeId ?? null,
      at: Date.now(),
    });
  }

  return task || null;
}

export async function completeTask(id: string, result: unknown) {
  const [row] = await db
    .update(tasks)
    .set({
      status: "completed",
      result: result as Record<string, unknown>,
    })
    .where(eq(tasks.id, id))
    .returning();

  if (row) {
    notifyTaskEvent({
      id: row.id,
      type: row.type,
      status: row.status,
      projectId: row.projectId ?? null,
      episodeId: row.episodeId ?? null,
      at: Date.now(),
    });
  }
}

export async function failTask(id: string, error: string) {
  const [task] = await db
    .select()
    .from(tasks)
    .where(eq(tasks.id, id));

  if (!task) return;

  const newRetries = (task.retries ?? 0) + 1;
  const maxRetries = task.maxRetries ?? 3;

  if (newRetries < maxRetries) {
    // Back off before the retry. Without it an unreachable upstream turns
    // into a hot loop that burns through the whole queue in seconds.
    const backoffMs = Math.min(60_000 * newRetries, 10 * 60_000);
    const [row] = await db
      .update(tasks)
      .set({
        status: "pending",
        retries: newRetries,
        error,
        scheduledAt: new Date(Date.now() + backoffMs),
      })
      .where(eq(tasks.id, id))
      .returning();

    if (row) {
      notifyTaskEvent({
        id: row.id,
        type: row.type,
        status: row.status,
        projectId: row.projectId ?? null,
        episodeId: row.episodeId ?? null,
        at: Date.now(),
      });
    }
  } else {
    const [row] = await db
      .update(tasks)
      .set({
        status: "failed",
        retries: newRetries,
        error,
      })
      .where(eq(tasks.id, id))
      .returning();

    if (row) {
      notifyTaskEvent({
        id: row.id,
        type: row.type,
        status: row.status,
        projectId: row.projectId ?? null,
        episodeId: row.episodeId ?? null,
        at: Date.now(),
      });
    }
  }
}

/**
 * 重新排队一个失败/已取消的任务。
 * 清空错误、重置重试计数、立刻可执行（scheduledAt = now）。
 */
export async function retryTask(id: string) {
  const [row] = await db
    .update(tasks)
    .set({
      status: "pending",
      error: null,
      retries: 0,
      scheduledAt: new Date(),
    })
    .where(eq(tasks.id, id))
    .returning();

  if (row) {
    notifyTaskEvent({
      id: row.id,
      type: row.type,
      status: row.status,
      projectId: row.projectId ?? null,
      episodeId: row.episodeId ?? null,
      at: Date.now(),
    });
  }
  return row ?? null;
}

/**
 * 取消一个还在排队（pending）的任务。
 * 已经在跑的任务不能取消 —— 渲染到一半的 GPU 任务强杀会留下半成品文件。
 */
export async function cancelTask(id: string, reason = "任务已取消") {
  const [row] = await db
    .update(tasks)
    .set({ status: CANCELLED_STATUS, error: reason })
    .where(eq(tasks.id, id))
    .returning();

  if (row) {
    notifyTaskEvent({
      id: row.id,
      type: row.type,
      status: "cancelled",
      projectId: row.projectId ?? null,
      episodeId: row.episodeId ?? null,
      at: Date.now(),
    });
  }
  return row ?? null;
}

export async function getTasksByProject(projectId: string) {
  return db
    .select()
    .from(tasks)
    .where(eq(tasks.projectId, projectId))
    .orderBy(asc(tasks.createdAt));
}
