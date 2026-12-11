/**
 * 任务看板的数据服务（仅服务端使用）。
 *
 * 只做「查库 → 组装 DTO」，不碰队列逻辑；队列那边只负责把状态写进 SQLite。
 */

import { db } from "@/lib/db";
import { characters, episodes, projects, shotAssets, shots, tasks } from "@/lib/db/schema";
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { getTaskTiming } from "@/lib/task-queue/events";
import {
  computeGroupProgress,
  computeStageStats,
  computeStatusCounts,
  computeTaskProgress,
  extractRelatedIds,
  groupKey,
  redactSecrets,
  stageOfType,
  summarizePayload,
  type BoardProject,
  type BoardStats,
  type BoardTask,
  type BoardTaskStatus,
  type StageStat,
} from "./overview";

const MAX_TASKS = 2000;

/** tasks.type 的列类型（drizzle 里是 enum，外部传进来的是普通 string）。 */
type TaskTypeColumn = (typeof tasks.$inferInsert)["type"];

export interface ListBoardOptions {
  /** all / pending / running / completed / failed / cancelled */
  status?: string;
  projectId?: string;
  episodeId?: string;
  type?: string;
  /** 时间范围下界（毫秒时间戳） */
  from?: number | null;
  /** 时间范围上界（毫秒时间戳） */
  to?: number | null;
  limit?: number;
}

interface JoinedTaskRow {
  task: typeof tasks.$inferSelect;
  projectTitle: string | null;
  episodeTitle: string | null;
  episodeSequence: number | null;
}

async function queryRows(
  userId: string,
  options: ListBoardOptions,
): Promise<JoinedTaskRow[]> {
  const conds = [eq(projects.userId, userId)];

  if (options.projectId) conds.push(eq(tasks.projectId, options.projectId));
  if (options.episodeId) conds.push(eq(tasks.episodeId, options.episodeId));
  if (options.type) {
    conds.push(eq(tasks.type, options.type as TaskTypeColumn));
  }
  if (typeof options.from === "number") {
    conds.push(gte(tasks.createdAt, new Date(options.from)));
  }
  if (typeof options.to === "number") {
    conds.push(lte(tasks.createdAt, new Date(options.to)));
  }

  const limit = Math.min(Math.max(options.limit ?? MAX_TASKS, 1), MAX_TASKS);

  return db
    .select({
      task: tasks,
      projectTitle: projects.title,
      episodeTitle: episodes.title,
      episodeSequence: episodes.sequence,
    })
    .from(tasks)
    .innerJoin(projects, eq(tasks.projectId, projects.id))
    .leftJoin(episodes, eq(tasks.episodeId, episodes.id))
    .where(and(...conds))
    .orderBy(desc(tasks.createdAt))
    .limit(limit);
}

function buildLink(
  projectId: string | null,
  episodeId: string | null,
): string | null {
  if (!projectId) return null;
  if (episodeId) {
    return `/project/${projectId}/episodes/${episodeId}/storyboard`;
  }
  return `/project/${projectId}/episodes`;
}

function toBoardTask(row: JoinedTaskRow): BoardTask {
  const task = row.task;
  const payload = task.payload as unknown;
  const related = extractRelatedIds(payload);
  const timing = getTaskTiming(task.id);

  const createdAtMs = task.createdAt.getTime();
  const startedAtMs = timing?.startedAt ?? createdAtMs;
  const finishedAtMs = timing?.finishedAt;
  const durationMs =
    typeof finishedAtMs === "number"
      ? Math.max(0, finishedAtMs - startedAtMs)
      : task.status === "running" || task.status === "pending"
        ? Math.max(0, Date.now() - startedAtMs)
        : null;

  const status = (task.status as BoardTaskStatus) ?? "pending";

  return {
    id: task.id,
    type: task.type,
    status,
    stage: stageOfType(task.type),
    projectId: task.projectId ?? null,
    projectTitle: row.projectTitle ?? null,
    episodeId: task.episodeId ?? null,
    episodeTitle: row.episodeTitle ?? null,
    episodeSequence: row.episodeSequence ?? null,
    shotId: related.shotId,
    characterId: related.characterId,
    createdAt: task.createdAt.toISOString(),
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt:
      typeof finishedAtMs === "number"
        ? new Date(finishedAtMs).toISOString()
        : null,
    durationMs,
    retries: task.retries ?? 0,
    maxRetries: task.maxRetries ?? 3,
    error: task.error ?? null,
    progress: computeTaskProgress(task.type, status, task.result),
    groupProgress: { done: 0, total: 0 },
    payload: summarizePayload(payload),
    payloadRedacted: redactSecrets(payload),
    link: buildLink(task.projectId ?? null, task.episodeId ?? null),
  };
}

export interface BoardSnapshot {
  /** 当前筛选条件下的任务列表。 */
  tasks: BoardTask[];
  /** 流水线阶段统计（不受状态筛选影响，只受项目/时间/类型筛选影响）。 */
  stages: StageStat[];
  /** 全量统计（同上）。 */
  stats: BoardStats;
  /** 用户名下的项目列表（给筛选下拉框用）。 */
  projects: BoardProject[];
  /** 服务端时间戳，客户端用来对齐耗时。 */
  serverTime: number;
}

/**
 * 列出当前用户的全部任务（跨项目）。
 *
 * 状态筛选在 JS 里做：这样顶部的阶段总览始终反映「这个范围内一共有多少活」，
 * 而不是「筛出失败任务之后总览就空了」。
 */
export async function listBoardTasks(
  userId: string,
  options: ListBoardOptions = {},
): Promise<BoardSnapshot> {
  const rows = await queryRows(userId, options);

  const groupProgress = computeGroupProgress(
    rows.map((row) => ({
      type: row.task.type,
      status: row.task.status,
      projectId: row.task.projectId ?? null,
      episodeId: row.task.episodeId ?? null,
    })),
  );

  const boardTasks = rows.map((row) => {
    const boardTask = toBoardTask(row);
    boardTask.groupProgress =
      groupProgress.get(
        groupKey(
          boardTask.type,
          boardTask.projectId,
          boardTask.episodeId,
        ),
      ) ?? { done: 0, total: 0 };
    return boardTask;
  });

  const statusFilter = options.status && options.status !== "all"
    ? options.status
    : null;
  const visible = statusFilter
    ? boardTasks.filter((task) => task.status === statusFilter)
    : boardTasks;

  const stages = computeStageStats(
    rows.map((row) => ({ type: row.task.type, status: row.task.status })),
  );
  const counts = computeStatusCounts(
    rows.map((row) => ({ status: row.task.status })),
  );

  const projectRows = await db
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(eq(projects.userId, userId))
    .orderBy(desc(projects.updatedAt));

  return {
    tasks: visible,
    stages,
    stats: counts,
    projects: projectRows,
    serverTime: Date.now(),
  };
}

export interface TaskRelated {
  shot: { id: string; sequence: number; prompt: string | null } | null;
  character: { id: string; name: string } | null;
  episode: { id: string; title: string; sequence: number } | null;
  assets: Array<{
    id: string;
    type: string;
    status: string;
    prompt: string | null;
    fileUrl: string | null;
    assetVersion: number;
    isActive: number;
  }>;
}

export interface TaskDetail {
  task: BoardTask;
  related: TaskRelated;
}

/** 单个任务的详情（含脱敏 payload + 关联镜头/资产）。 */
export async function getTaskDetail(
  userId: string,
  taskId: string,
): Promise<TaskDetail | null> {
  const rows = await db
    .select({
      task: tasks,
      projectTitle: projects.title,
      episodeTitle: episodes.title,
      episodeSequence: episodes.sequence,
    })
    .from(tasks)
    .innerJoin(projects, eq(tasks.projectId, projects.id))
    .leftJoin(episodes, eq(tasks.episodeId, episodes.id))
    .where(and(eq(tasks.id, taskId), eq(projects.userId, userId)))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  const boardTask = toBoardTask(row);
  boardTask.groupProgress = await groupProgressFor(
    userId,
    boardTask.type,
    boardTask.projectId,
    boardTask.episodeId,
  );

  const related = await loadRelated(boardTask, row);

  return { task: boardTask, related };
}

/** 同类型 + 同项目 + 同剧集的任务完成情况。 */
async function groupProgressFor(
  userId: string,
  type: string,
  projectId: string | null,
  episodeId: string | null,
): Promise<{ done: number; total: number }> {
  const conds = [
    eq(projects.userId, userId),
    eq(tasks.type, type as TaskTypeColumn),
  ];
  if (projectId) conds.push(eq(tasks.projectId, projectId));
  if (episodeId) conds.push(eq(tasks.episodeId, episodeId));

  const rows = await db
    .select({ status: tasks.status })
    .from(tasks)
    .innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(and(...conds));

  return {
    done: rows.filter((row) => row.status === "completed").length,
    total: rows.length,
  };
}

async function loadRelated(
  boardTask: BoardTask,
  row: JoinedTaskRow,
): Promise<TaskRelated> {
  let shot: TaskRelated["shot"] = null;
  let character: TaskRelated["character"] = null;
  let assets: TaskRelated["assets"] = [];

  if (boardTask.shotId) {
    const [shotRow] = await db
      .select({
        id: shots.id,
        sequence: shots.sequence,
        prompt: shots.prompt,
      })
      .from(shots)
      .where(eq(shots.id, boardTask.shotId));
    if (shotRow) {
      shot = {
        id: shotRow.id,
        sequence: shotRow.sequence,
        prompt: shotRow.prompt,
      };
    }

    assets = await db
      .select({
        id: shotAssets.id,
        type: shotAssets.type,
        status: shotAssets.status,
        prompt: shotAssets.prompt,
        fileUrl: shotAssets.fileUrl,
        assetVersion: shotAssets.assetVersion,
        isActive: shotAssets.isActive,
      })
      .from(shotAssets)
      .where(eq(shotAssets.shotId, boardTask.shotId))
      .orderBy(desc(shotAssets.isActive), desc(shotAssets.assetVersion));
  }

  if (boardTask.characterId) {
    const [characterRow] = await db
      .select({ id: characters.id, name: characters.name })
      .from(characters)
      .where(eq(characters.id, boardTask.characterId));
    if (characterRow) {
      character = { id: characterRow.id, name: characterRow.name };
    }
  }

  const episode =
    row.task.episodeId && row.episodeTitle
      ? {
          id: row.task.episodeId,
          title: row.episodeTitle,
          sequence: row.episodeSequence ?? 0,
        }
      : null;

  return { shot, character, episode, assets };
}

/** 极简任务快照（SSE 增量推送用，只带状态相关的字段）。 */
export interface TaskSnapshot {
  id: string;
  type: string;
  status: string;
  error: string | null;
  retries: number;
}

/** 轻量查询：只要状态字段，SSE 每次轮询用。 */
export async function listTaskSnapshots(
  userId: string,
  limit = 500,
): Promise<TaskSnapshot[]> {
  const rows = await db
    .select({
      id: tasks.id,
      type: tasks.type,
      status: tasks.status,
      error: tasks.error,
      retries: tasks.retries,
    })
    .from(tasks)
    .innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(eq(projects.userId, userId))
    .orderBy(desc(tasks.createdAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    status: row.status,
    error: row.error ?? null,
    retries: row.retries ?? 0,
  }));
}
