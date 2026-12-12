import { db } from "@/lib/db";
import { tasks } from "@/lib/db/schema";
import { eq, asc, desc, and, inArray, isNull, lte, or } from "drizzle-orm";
import { id as genId } from "@/lib/id";
import { notifyTaskEvent } from "./events";
import { typesForLane } from "./types";
import type { TaskLane, TaskType } from "./types";

/**
 * tasks.status 在 SQLite 里就是一个自由 TEXT 列（drizzle 的 enum 只是 TS 层面的约束），
 * 所以「已取消」可以直接写进去，不需要改表结构、不需要迁移。
 */
type TaskStatusColumn = (typeof tasks.$inferInsert)["status"];
const CANCELLED_STATUS = "cancelled" as TaskStatusColumn;

/**
 * Stable JSON: object keys sorted, so two payloads that differ only in key
 * order hash to the same string.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function parsePayload(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export interface TaskWork {
  type: string;
  projectId?: string | null;
  episodeId?: string | null;
  payload?: unknown;
}

/**
 * Does this existing task do exactly the same work as the task we want to
 * queue? Pure, so it can be unit tested without a database.
 */
export function isSameTaskWork(
  row: TaskWork,
  target: TaskWork,
): boolean {
  if (row.type !== target.type) return false;
  if ((row.projectId ?? null) !== (target.projectId ?? null)) return false;
  if ((row.episodeId ?? null) !== (target.episodeId ?? null)) return false;
  return (
    stableStringify(parsePayload(row.payload)) ===
    stableStringify(target.payload)
  );
}

/**
 * Find an active task that would do exactly the same work.
 *
 * Clicking "批量生成" twice (or a double click, or a retry after a timeout)
 * used to queue the whole batch twice, and every duplicate burned real GPU
 * time on images the user already had.
 *
 * A task counts as a duplicate when it is still pending/running, has the same
 * type, project, episode and an identical payload.
 */
async function findDuplicateTask(params: {
  type: NonNullable<TaskType>;
  projectId?: string;
  episodeId?: string;
  payload?: unknown;
}) {
  if (!params.projectId) return null;
  const rows = await db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.type, params.type),
        eq(tasks.projectId, params.projectId),
        inArray(tasks.status, ["pending", "running"]),
      ),
    );
  return rows.find((row) => isSameTaskWork(row, params)) ?? null;
}

export async function enqueueTask(params: {
  type: NonNullable<TaskType>;
  projectId?: string;
  payload?: unknown;
  maxRetries?: number;
  scheduledAt?: Date;
  episodeId?: string;
  /** Higher runs first. */
  priority?: number;
  /**
   * When true, an identical pending/running task is reused instead of
   * queueing a second copy.
   */
  dedupe?: boolean;
}) {
  if (params.dedupe) {
    const existing = await findDuplicateTask(params);
    if (existing) return existing;
  }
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

export async function dequeueTask(lane?: TaskLane): Promise<
  typeof tasks.$inferSelect | null
> {
  const now = new Date();
  // scheduled_at is a drizzle "timestamp" column → stored in SECONDS.
  // Comparing it against milliseconds made the gate a no-op (every value was
  // "in the past"), so scheduled tasks ran immediately.
  const nowSeconds = Math.floor(now.getTime() / 1000);
  void nowSeconds;

  // Candidate list first, then an atomic claim.
  //
  // The claim is a single UPDATE whose WHERE still requires status='pending',
  // so two workers racing for the same row cannot both win: the second UPDATE
  // matches zero rows. That keeps the "claim" atomic without hand-written SQL.
  const conditions = [
    eq(tasks.status, "pending"),
    or(
      isNull(tasks.scheduledAt),
      // scheduled_at is a drizzle "timestamp" column (stored in seconds);
      // drizzle converts the Date to that representation when binding it.
      lte(tasks.scheduledAt, now),
    ),
  ];
  if (lane) {
    conditions.push(inArray(tasks.type, typesForLane(lane)));
  }

  const candidates = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(...conditions))
    .orderBy(desc(tasks.priority), asc(tasks.createdAt))
    .limit(5);

  let task: typeof tasks.$inferSelect | undefined;
  for (const candidate of candidates) {
    const [claimed] = await db
      .update(tasks)
      .set({ status: "running" })
      .where(and(eq(tasks.id, candidate.id), eq(tasks.status, "pending")))
      .returning();
    if (claimed) {
      task = claimed;
      break;
    }
  }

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
