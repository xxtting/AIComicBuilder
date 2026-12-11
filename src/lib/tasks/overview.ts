/**
 * 任务看板的纯函数工具（客户端 + 服务端共用）。
 *
 * 这个文件不允许引入任何服务端专有依赖（db / drizzle / node:*），
 * 因为浏览器端的看板组件也会 import 它。
 */

/** 看板用的任务状态。cancelled 由取消接口写入（SQLite 里 status 是自由 TEXT，无需改表结构）。 */
export type BoardTaskStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export const BOARD_TASK_STATUSES: BoardTaskStatus[] = [
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
];

/** 队列里所有任务类型（与 db/schema.ts 的 tasks.type 对齐）。 */
export const TASK_TYPES: string[] = [
  "script_outline",
  "script_parse",
  "character_extract",
  "character_image",
  "keyframe_prompt_generate",
  "shot_split",
  "frame_generate",
  "video_generate",
  "video_assemble",
];

/**
 * 流水线阶段（总览进度条）：剧本 → 角色 → 分镜 → 首尾帧提示词 → 出图 → 视频 → 合成。
 * 顺序即展示顺序，当前阶段 = 第一个还有排队/运行任务的阶段。
 */
export const PIPELINE_STAGES: ReadonlyArray<{ key: string; types: string[] }> = [
  { key: "script", types: ["script_outline", "script_parse"] },
  { key: "character", types: ["character_extract", "character_image"] },
  { key: "storyboard", types: ["shot_split"] },
  { key: "keyframePrompt", types: ["keyframe_prompt_generate"] },
  { key: "frame", types: ["frame_generate"] },
  { key: "video", types: ["video_generate"] },
  { key: "assemble", types: ["video_assemble"] },
];

const TYPE_STAGE_MAP: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const stage of PIPELINE_STAGES) {
    for (const type of stage.types) map[type] = stage.key;
  }
  return map;
})();

/** 任务类型 → 流水线阶段。未知类型返回 null。 */
export function stageOfType(type: string): string | null {
  return TYPE_STAGE_MAP[type] ?? null;
}

/* ------------------------------------------------------------------ */
/* 密钥脱敏                                                             */
/* ------------------------------------------------------------------ */

/** 命中即视为密钥的字段名（去掉非字母字符后精确匹配，避免把 maxTokens 误伤）。 */
const SECRET_KEY_NAMES = new Set([
  "apikey",
  "apisecret",
  "apikeyid",
  "secret",
  "secretkey",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "password",
  "passwd",
  "authorization",
  "auth",
  "credential",
  "credentials",
  "privatekey",
  "accesskey",
  "accesskeyid",
  "accesskeysecret",
  "sessionid",
  "cookie",
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isSecretKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (SECRET_KEY_NAMES.has(normalized)) return true;
  // clientApiKey / appSecret 之类的后缀写法
  return normalized.endsWith("apikey") || normalized.endsWith("secret");
}

export const REDACTED_PLACEHOLDER = "***";

const MAX_STRING_LENGTH = 400;
const MAX_ARRAY_ITEMS = 50;
const MAX_DEPTH = 6;

/**
 * 递归去掉 payload 里的密钥字段。
 * 任务 payload 里带着 modelConfig（含各供应商的 apiKey），直接展示会泄露密钥。
 */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return "…";
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH
      ? value.slice(0, MAX_STRING_LENGTH) + "…"
      : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => redactSecrets(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = isSecretKey(key)
        ? REDACTED_PLACEHOLDER
        : redactSecrets(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

export type PayloadFieldKind =
  | "text"
  | "number"
  | "boolean"
  | "object"
  | "array"
  | "empty";

export interface PayloadField {
  key: string;
  value: string;
  kind: PayloadFieldKind;
}

/** 把 payload 压成「字段名 → 摘要值」的扁平列表，方便在抽屉里快速扫一眼。 */
export function summarizePayload(payload: unknown): PayloadField[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const redacted = redactSecrets(payload) as Record<string, unknown>;
  const fields: PayloadField[] = [];
  for (const [key, value] of Object.entries(redacted)) {
    if (value === null || value === undefined) {
      fields.push({ key, value: "", kind: "empty" });
      continue;
    }
    if (typeof value === "string") {
      fields.push({
        key,
        value: value.length > 200 ? value.slice(0, 200) + "…" : value,
        kind: "text",
      });
      continue;
    }
    if (typeof value === "number") {
      fields.push({ key, value: String(value), kind: "number" });
      continue;
    }
    if (typeof value === "boolean") {
      fields.push({ key, value: value ? "true" : "false", kind: "boolean" });
      continue;
    }
    if (Array.isArray(value)) {
      fields.push({ key, value: String(value.length), kind: "array" });
      continue;
    }
    fields.push({
      key,
      value: String(Object.keys(value as Record<string, unknown>).length),
      kind: "object",
    });
  }
  return fields;
}

/** 从 payload 里挑出与业务对象关联的 id（镜头 / 角色 / 分集 / 版本）。 */
export function extractRelatedIds(payload: unknown): {
  shotId: string | null;
  characterId: string | null;
  episodeId: string | null;
  versionId: string | null;
} {
  const result = {
    shotId: null as string | null,
    characterId: null as string | null,
    episodeId: null as string | null,
    versionId: null as string | null,
  };
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return result;
  }
  const record = payload as Record<string, unknown>;
  const pick = (key: string): string | null => {
    const value = record[key];
    return typeof value === "string" && value ? value : null;
  };
  result.shotId = pick("shotId");
  result.characterId = pick("characterId");
  result.episodeId = pick("episodeId");
  result.versionId = pick("versionId");
  return result;
}

/* ------------------------------------------------------------------ */
/* 进度统计                                                             */
/* ------------------------------------------------------------------ */

export interface TaskProgress {
  done: number;
  total: number;
}

/**
 * 单个任务的进度。
 * 批量类任务（首尾帧提示词）能从 result 里拿到真实的 done/total，
 * 其余任务是「一个任务一件事」，用 0/1 或 1/1 表示。
 */
export function computeTaskProgress(
  type: string,
  status: string,
  result: unknown,
): TaskProgress {
  const record =
    result && typeof result === "object" && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : null;

  if (type === "keyframe_prompt_generate" && record) {
    const total = typeof record.totalShots === "number" ? record.totalShots : 0;
    const done =
      typeof record.updatedCount === "number" ? record.updatedCount : 0;
    if (total > 0) return { done, total };
  }

  if (status === "completed") return { done: 1, total: 1 };
  return { done: 0, total: 1 };
}

export interface ProgressScope {
  type: string;
  status: string;
  projectId: string | null;
  episodeId: string | null;
}

/**
 * 同组进度：同一「类型 + 项目 + 剧集」下的任务完成情况。
 * 一批 24 张首尾帧会拆成 24 个 frame_generate 任务，
 * 单看一行只知道「这个镜头好了」，组进度才能告诉用户「这批好了几张」。
 */
export function computeGroupProgress(
  tasks: ProgressScope[],
): Map<string, TaskProgress> {
  const map = new Map<string, TaskProgress>();
  for (const task of tasks) {
    const key = groupKey(task.type, task.projectId, task.episodeId);
    const current = map.get(key) ?? { done: 0, total: 0 };
    current.total += 1;
    if (task.status === "completed") current.done += 1;
    map.set(key, current);
  }
  return map;
}

export function groupKey(
  type: string,
  projectId: string | null,
  episodeId: string | null,
): string {
  return type + "|" + (projectId ?? "") + "|" + (episodeId ?? "");
}

export interface StatusCounts {
  total: number;
  running: number;
  pending: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export function computeStatusCounts(
  tasks: Array<{ status: string }>,
): StatusCounts {
  const counts: StatusCounts = {
    total: tasks.length,
    running: 0,
    pending: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const task of tasks) {
    if (task.status === "running") counts.running += 1;
    else if (task.status === "pending") counts.pending += 1;
    else if (task.status === "completed") counts.completed += 1;
    else if (task.status === "failed") counts.failed += 1;
    else if (task.status === "cancelled") counts.cancelled += 1;
  }
  return counts;
}

export interface StageStat extends StatusCounts {
  key: string;
  /** 是否是「当前阶段」（第一个还有排队/运行任务的阶段）。 */
  active: boolean;
  percent: number;
}

/** 各阶段的任务统计 + 当前阶段高亮。 */
export function computeStageStats(
  tasks: Array<{ type: string; status: string }>,
): StageStat[] {
  const stats: StageStat[] = PIPELINE_STAGES.map((stage) => ({
    key: stage.key,
    total: 0,
    running: 0,
    pending: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    active: false,
    percent: 0,
  }));

  const stageByType = new Map<string, StageStat>();
  for (const stage of stats) {
    for (const type of PIPELINE_STAGES.find((p) => p.key === stage.key)?.types ?? []) {
      stageByType.set(type, stage);
    }
  }

  for (const task of tasks) {
    const stage = stageByType.get(task.type);
    if (!stage) continue;
    stage.total += 1;
    if (task.status === "running") stage.running += 1;
    else if (task.status === "pending") stage.pending += 1;
    else if (task.status === "completed") stage.completed += 1;
    else if (task.status === "failed") stage.failed += 1;
    else if (task.status === "cancelled") stage.cancelled += 1;
  }

  for (const stage of stats) {
    stage.percent =
      stage.total > 0 ? Math.round((stage.completed / stage.total) * 100) : 0;
  }

  const active = stats.find((s) => s.running > 0 || s.pending > 0);
  if (active) active.active = true;
  return stats;
}

/** 流水线是否已经跑完（所有阶段都没有排队/运行中的任务）。 */
export function isPipelineIdle(stages: StageStat[]): boolean {
  return !stages.some((s) => s.running > 0 || s.pending > 0);
}

/* ------------------------------------------------------------------ */
/* 看板 DTO                                                             */
/* ------------------------------------------------------------------ */

export interface BoardTask {
  id: string;
  type: string;
  status: BoardTaskStatus;
  /** 所属流水线阶段（未知类型为 null）。 */
  stage: string | null;
  projectId: string | null;
  projectTitle: string | null;
  episodeId: string | null;
  episodeTitle: string | null;
  episodeSequence: number | null;
  shotId: string | null;
  characterId: string | null;
  /** 入队时间（ISO）。 */
  createdAt: string;
  /** 真正开始执行的时间（ISO），没有记录时为 null。 */
  startedAt: string | null;
  /** 结束时间（ISO），没有记录时为 null。 */
  finishedAt: string | null;
  /** 已耗时（毫秒），没有记录时为 null。 */
  durationMs: number | null;
  retries: number;
  maxRetries: number;
  error: string | null;
  progress: TaskProgress;
  /** 同类型同项目同剧集的整体进度。 */
  groupProgress: TaskProgress;
  /** payload 摘要（已脱敏）。 */
  payload: PayloadField[];
  /** 完整 payload（已脱敏）。 */
  payloadRedacted: unknown;
  /** 站内跳转路径（不含 locale 前缀）。 */
  link: string | null;
}

export interface BoardProject {
  id: string;
  title: string;
}

export type BoardStats = StatusCounts;

/** 一次状态变化（用于 SSE 增量更新统计数字）。 */
export interface StatusChange {
  /** 任务类型，用来定位阶段。 */
  type: string;
  /** 旧状态；新增任务时为 null。 */
  from: string | null;
  /** 新状态；任务消失时为 null。 */
  to: string | null;
}

function bumpStatus(counts: StatusCounts, status: string | null, delta: number) {
  if (!status) return;
  if (status === "running") counts.running += delta;
  else if (status === "pending") counts.pending += delta;
  else if (status === "completed") counts.completed += delta;
  else if (status === "failed") counts.failed += delta;
  else if (status === "cancelled") counts.cancelled += delta;
  else counts.total += delta;
}

/**
 * 把一批状态变化应用到阶段统计和总数上（纯函数，返回新对象）。
 *
 * SSE 推来的是「这条任务从 A 变成 B」，
 * 直接在客户端重新统计需要全量列表，所以这里做增量加减。
 */
export function applyStatusChanges(
  stages: StageStat[],
  stats: StatusCounts,
  changes: StatusChange[],
): { stages: StageStat[]; stats: StatusCounts } {
  const nextStages = stages.map((stage) => ({ ...stage }));
  const nextStats: StatusCounts = { ...stats };

  const stageByType = new Map<string, StageStat>();
  for (const stage of nextStages) {
    for (const type of PIPELINE_STAGES.find((p) => p.key === stage.key)?.types ?? []) {
      stageByType.set(type, stage);
    }
  }

  for (const change of changes) {
    const stage = stageByType.get(change.type);
    const isNew = change.from === null && change.to !== null;
    const isGone = change.to === null && change.from !== null;

    if (stage) {
      if (isNew) stage.total += 1;
      else if (isGone) stage.total -= 1;
      bumpStatus(stage, change.from, -1);
      bumpStatus(stage, change.to, 1);
      stage.percent =
        stage.total > 0 ? Math.round((stage.completed / stage.total) * 100) : 0;
    }

    if (isNew) nextStats.total += 1;
    else if (isGone) nextStats.total -= 1;
    bumpStatus(nextStats, change.from, -1);
    bumpStatus(nextStats, change.to, 1);
  }

  for (const stage of nextStages) stage.active = false;
  const active = nextStages.find((s) => s.running > 0 || s.pending > 0);
  if (active) active.active = true;

  return { stages: nextStages, stats: nextStats };
}
