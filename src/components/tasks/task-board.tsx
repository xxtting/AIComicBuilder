"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { toast } from "sonner";
import {
  Activity,
  AlertCircle,
  ArrowUpRight,
  Ban,
  FileText,
  Film,
  ImageIcon,
  ListChecks,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  UserRound,
  Users,
  Video,
  Wand2,
  Layers,
} from "lucide-react";
import { getUserId } from "@/lib/fingerprint";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  applyStatusChanges,
  TASK_TYPES,
  type BoardProject,
  type BoardStats,
  type BoardTask,
  type BoardTaskStatus,
  type StageStat,
  type StatusChange,
} from "@/lib/tasks/overview";
import { TaskDetailDrawer } from "./task-detail-drawer";

/* ------------------------------------------------------------------ */
/* 类型                                                                */
/* ------------------------------------------------------------------ */

type TaskTypeKey =
  | "types.script_outline"
  | "types.script_parse"
  | "types.character_extract"
  | "types.character_image"
  | "types.keyframe_prompt_generate"
  | "types.shot_split"
  | "types.frame_generate"
  | "types.video_generate"
  | "types.video_assemble";

type StatusKey =
  | "status.pending"
  | "status.running"
  | "status.completed"
  | "status.failed"
  | "status.cancelled";

type StageKey =
  | "stages.script"
  | "stages.character"
  | "stages.storyboard"
  | "stages.keyframePrompt"
  | "stages.frame"
  | "stages.video"
  | "stages.assemble";

type FilterKey =
  | "filters.all"
  | "filters.allProjects"
  | "filters.allTypes";

type TimeRangeKey =
  | "timeRanges.all"
  | "timeRanges.h1"
  | "timeRanges.h24"
  | "timeRanges.d7"
  | "timeRanges.d30";

type ConnectionKey =
  | "connection.live"
  | "connection.polling"
  | "connection.connecting"
  | "connection.offline";

const KNOWN_TYPES = new Set(TASK_TYPES);

const TYPE_ICONS: Record<string, typeof Sparkles> = {
  script_outline: Wand2,
  script_parse: FileText,
  character_extract: Users,
  character_image: UserRound,
  keyframe_prompt_generate: Sparkles,
  shot_split: Layers,
  frame_generate: ImageIcon,
  video_generate: Video,
  video_assemble: Film,
};

const STATUS_STYLE: Record<
  BoardTaskStatus,
  { badge: "default" | "secondary" | "destructive" | "outline" | "success" | "warning"; dot: string }
> = {
  pending: { badge: "secondary", dot: "bg-[--text-muted]" },
  running: { badge: "warning", dot: "bg-[--warning] animate-status-pulse" },
  completed: { badge: "success", dot: "bg-[--success]" },
  failed: { badge: "destructive", dot: "bg-destructive" },
  cancelled: { badge: "outline", dot: "bg-[--text-muted]" },
};

/** 时间范围 → 毫秒。 */
const TIME_RANGES: Record<string, number | null> = {
  all: null,
  h1: 60 * 60 * 1000,
  h24: 24 * 60 * 60 * 1000,
  d7: 7 * 24 * 60 * 60 * 1000,
  d30: 30 * 24 * 60 * 60 * 1000,
};

const POLL_INTERVAL_MS = 2000;

interface Snapshot {
  tasks: BoardTask[];
  stages: StageStat[];
  stats: BoardStats;
  projects: BoardProject[];
  serverTime: number;
}

interface StreamChange {
  kind: "added" | "updated" | "removed";
  id: string;
  task?: {
    id: string;
    type: string;
    status: string;
    error: string | null;
    retries: number;
  };
  previousStatus?: string | null;
}

export function TaskBoard({ userId }: { userId: string }) {
  const t = useTranslations("tasks");
  const tc = useTranslations("common");
  const locale = useLocale();

  // next-intl 的翻译函数每次渲染都是新引用。
  // 如果把它放进 useCallback 依赖里，load 的身份就会跟着变，
  // useEffect(() => load(), [load]) 就会变成无限刷新（每次请求都打一次 /api/tasks）。
  // 所以翻译函数走 ref，取数逻辑只依赖真正影响请求的筛选条件。
  const tcRef = useRef(tc);
  tcRef.current = tc;

  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState("all");
  const [projectId, setProjectId] = useState("");
  const [type, setType] = useState("all");
  const [timeRange, setTimeRange] = useState("all");
  const [connection, setConnection] = useState<"connecting" | "live" | "polling">(
    "connecting",
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /**
   * 拿当前用户 id。
   * localStorage 由 FingerprintProvider 异步写入，它的 effect 比子组件晚一拍，
   * 所以这里再加一层 cookie 兜底，避免首屏第一次请求没有 x-user-id。
   */
  const resolveUserId = useCallback(() => {
    // localStorage first: it is what every other request in the app uses
    // (apiFetch → getUserId). Preferring the cookie here made the board ask
    // for a different user's tasks and show an empty list.
    const stored = getUserId();
    if (stored) return stored;
    if (typeof document !== "undefined") {
      const fromCookie = document.cookie
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith("ai_comic_uid="))
        ?.slice("ai_comic_uid=".length);
      if (fromCookie) return fromCookie;
    }
    return userId || "";
  }, [userId]);

  /** 带用户 id 的 fetch（看板专用，避免首屏竞态）。 */
  const boardFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const uid = resolveUserId();
      if (uid) headers.set("x-user-id", uid);
      const res = await fetch(url, { ...init, headers });
      if (!res.ok) {
        let message = "HTTP " + res.status;
        try {
          const body = (await res.clone().json()) as { error?: string } | null;
          if (body?.error) message = body.error;
        } catch {
          // 忽略解析失败
        }
        throw new Error(message);
      }
      return res;
    },
    [resolveUserId],
  );

  /* ---------------------------------------------------------------- */
  /* 取数                                                              */
  /* ---------------------------------------------------------------- */

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams();
    if (status !== "all") params.set("status", status);
    if (projectId) params.set("projectId", projectId);
    if (type !== "all") params.set("type", type);
    const range = TIME_RANGES[timeRange];
    if (range) params.set("from", String(Date.now() - range));
    return params.toString();
  }, [status, projectId, type, timeRange]);

  const load = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) setLoading(true);
      try {
        const res = await boardFetch("/api/tasks?" + buildQuery());
        const data = (await res.json()) as Snapshot;
        setSnapshot(data);
        setLoadError(null);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : tcRef.current("loading"));
      } finally {
        setLoading(false);
      }
    },
    [buildQuery, boardFetch],
  );

  // 筛选条件变化 → 重新拉一次
  useEffect(() => {
    void load();
  }, [load]);

  // 已耗时是活的，每秒刷新一次显示
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  /* ---------------------------------------------------------------- */
  /* 实时推送：优先 SSE，断线回退轮询                                  */
  /* ---------------------------------------------------------------- */

  const startPolling = useCallback(() => {
    if (pollTimerRef.current) return;
    pollTimerRef.current = setInterval(() => {
      void load({ silent: true });
    }, POLL_INTERVAL_MS);
  }, [load]);

  const stopPolling = useCallback(() => {
    if (!pollTimerRef.current) return;
    clearInterval(pollTimerRef.current);
    pollTimerRef.current = null;
  }, []);

  const applyChanges = useCallback((changes: StreamChange[]) => {
    // 新增/删除任务会改变列表本身，直接整表刷新；
    // 只是状态变化时做增量更新，避免频繁全量请求。
    const needFullReload = changes.some(
      (change) => change.kind === "added" || change.kind === "removed",
    );

    setSnapshot((prev) => {
      if (!prev) return prev;

      const statusChanges: StatusChange[] = [];
      let tasks = prev.tasks;

      for (const change of changes) {
        if (change.kind === "added" || change.kind === "removed") {
          continue;
        }
        const snapshotTask = change.task;
        if (!snapshotTask) continue;

        statusChanges.push({
          type: snapshotTask.type,
          from: change.previousStatus ?? null,
          to: snapshotTask.status,
        });

        tasks = tasks.map((task) =>
          task.id === snapshotTask.id
            ? {
                ...task,
                status: snapshotTask.status as BoardTaskStatus,
                error: snapshotTask.error,
                retries: snapshotTask.retries,
              }
            : task,
        );
      }

      const { stages, stats } = applyStatusChanges(
        prev.stages,
        prev.stats,
        statusChanges,
      );

      return { ...prev, tasks, stages, stats };
    });

    if (needFullReload) void load({ silent: true });
  }, [load]);

  useEffect(() => {
    const uid = resolveUserId();
    if (!uid) {
      setConnection("polling");
      startPolling();
      return;
    }

    let source: EventSource | null = null;
    try {
      source = new EventSource(
        "/api/tasks/stream?userId=" + encodeURIComponent(uid),
      );
    } catch {
      setConnection("polling");
      startPolling();
      return;
    }

    source.addEventListener("ready", () => {
      setConnection("live");
      stopPolling();
    });

    source.addEventListener("change", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          changes?: StreamChange[];
        };
        if (payload.changes?.length) applyChanges(payload.changes);
      } catch {
        // 忽略坏包
      }
    });

    source.onerror = () => {
      // EventSource 会自己重连；重连期间先用轮询兜底
      setConnection("polling");
      startPolling();
    };

    return () => {
      source?.close();
      stopPolling();
    };
  }, [applyChanges, startPolling, stopPolling, resolveUserId]);

  /* ---------------------------------------------------------------- */
  /* 操作                                                              */
  /* ---------------------------------------------------------------- */

  const runAction = useCallback(
    async (taskId: string, action: "retry" | "cancel") => {
      setBusyTaskId(taskId);
      try {
        const res = await boardFetch("/api/tasks/" + taskId, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? tcRef.current("loading"));
        }
        toast.success(action === "retry" ? t("retrySuccess") : t("cancelSuccess"));
        await load({ silent: true });
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : action === "retry"
              ? t("retryFailed")
              : t("cancelFailed"),
        );
      } finally {
        setBusyTaskId(null);
      }
    },
    [load, boardFetch, t],
  );

  const closeDrawer = useCallback(() => setSelectedTaskId(null), []);
  const retryTask = useCallback(
    (id: string) => void runAction(id, "retry"),
    [runAction],
  );
  const cancelTask = useCallback(
    (id: string) => void runAction(id, "cancel"),
    [runAction],
  );

  /* ---------------------------------------------------------------- */
  /* 展示用的派生数据                                                  */
  /* ---------------------------------------------------------------- */

  const tasks = useMemo(() => snapshot?.tasks ?? [], [snapshot]);
  const stages = snapshot?.stages ?? [];
  const stats = snapshot?.stats;
  const projects = snapshot?.projects ?? [];

  const groups = useMemo(() => {
    const map = new Map<string, BoardTask[]>();
    for (const task of tasks) {
      const list = map.get(task.type) ?? [];
      list.push(task);
      map.set(task.type, list);
    }
    return Array.from(map.entries())
      .map(([key, list]) => ({
        key,
        tasks: list,
        done: list.filter((task) => task.status === "completed").length,
        running: list.filter((task) => task.status === "running").length,
        failed: list.filter((task) => task.status === "failed").length,
        total: list.length,
      }))
      .sort((a, b) => b.total - a.total);
  }, [tasks]);

  const typeLabel = useCallback(
    (value: string) => {
      if (!KNOWN_TYPES.has(value)) return value;
      return t(("types." + value) as TaskTypeKey);
    },
    [t],
  );

  const statusLabel = useCallback(
    (value: string) => t(("status." + value) as StatusKey),
    [t],
  );

  const stageLabel = useCallback(
    (value: string) => t(("stages." + value) as StageKey),
    [t],
  );

  const formatDuration = useCallback(
    (ms: number | null) => {
      if (ms === null || Number.isNaN(ms)) return t("noValue");
      const seconds = Math.floor(ms / 1000);
      if (seconds < 60) return t("duration.seconds", { value: seconds });
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return t("duration.minutes", { value: minutes });
      return t("duration.hours", { value: Math.floor(minutes / 60) });
    },
    [t],
  );

  const formatTime = useCallback(
    (value: string | null) => {
      if (!value) return t("noValue");
      return new Date(value).toLocaleString(locale, {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        timeZone: "Asia/Shanghai",
      });
    },
    [locale, t],
  );

  const connectionLabel =
    connection === "live"
      ? t("connection.live" as ConnectionKey)
      : connection === "polling"
        ? t("connection.polling" as ConnectionKey)
        : t("connection.connecting" as ConnectionKey);

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null;

  /* ---------------------------------------------------------------- */
  /* 渲染                                                              */
  /* ---------------------------------------------------------------- */

  const filterClass =
    "rounded-lg border border-border bg-transparent px-2.5 py-1.5 text-[13px] text-[--text-secondary] outline-none transition-colors cursor-pointer hover:bg-[--surface-hover] hover:text-[--text-primary] hover:border-[--border-hover] focus-visible:ring-2 focus-visible:ring-primary/40";

  return (
    <div className="animate-page-in space-y-6">
      {/* 页头 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10">
            <ListChecks className="h-4 w-4 text-primary" />
          </div>
          <div>
            <h2 className="font-display text-xl font-bold tracking-tight text-[--text-primary]">
              {t("title")}
            </h2>
            <p className="text-xs text-[--text-muted]">{t("subtitle")}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium " +
              (connection === "live"
                ? "bg-[--success]/15 text-[--success]"
                : connection === "polling"
                  ? "bg-[--warning]/15 text-[--warning]"
                  : "bg-[--surface] text-[--text-muted]")
            }
            title={connectionLabel}
          >
            <span
              className={
                "h-1.5 w-1.5 rounded-full " +
                (connection === "live"
                  ? "bg-[--success]"
                  : connection === "polling"
                    ? "bg-[--warning] animate-status-pulse"
                    : "bg-[--text-muted]")
              }
            />
            {connectionLabel}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={loading ? "animate-spin" : ""} />
            {tc("loading")}
          </Button>
        </div>
      </div>

      {/* 筛选 */}
      <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-[--border-subtle] bg-white p-3">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[--text-muted]">
            {t("filters.status")}
          </span>
          <select
            className={filterClass}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="all">{t("filters.all" as FilterKey)}</option>
            <option value="running">{t("status.running" as StatusKey)}</option>
            <option value="pending">{t("status.pending" as StatusKey)}</option>
            <option value="completed">
              {t("status.completed" as StatusKey)}
            </option>
            <option value="failed">{t("status.failed" as StatusKey)}</option>
            <option value="cancelled">
              {t("status.cancelled" as StatusKey)}
            </option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[--text-muted]">
            {t("filters.project")}
          </span>
          <select
            className={filterClass + " max-w-[220px]"}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">
              {t("filters.allProjects" as FilterKey)}
            </option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.title}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[--text-muted]">
            {t("filters.type")}
          </span>
          <select
            className={filterClass + " max-w-[220px]"}
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="">{t("filters.allTypes" as FilterKey)}</option>
            {TASK_TYPES.map((item) => (
              <option key={item} value={item}>
                {typeLabel(item)}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-[--text-muted]">
            {t("filters.timeRange")}
          </span>
          <select
            className={filterClass}
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value)}
          >
            <option value="all">{t("timeRanges.all" as TimeRangeKey)}</option>
            <option value="h1">{t("timeRanges.h1" as TimeRangeKey)}</option>
            <option value="h24">{t("timeRanges.h24" as TimeRangeKey)}</option>
            <option value="d7">{t("timeRanges.d7" as TimeRangeKey)}</option>
            <option value="d30">{t("timeRanges.d30" as TimeRangeKey)}</option>
          </select>
        </label>

        {stats && (
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <StatChip label={t("stats.total")} value={stats.total} />
            <StatChip
              label={t("stats.running")}
              value={stats.running}
              tone="warning"
            />
            <StatChip label={t("stats.pending")} value={stats.pending} />
            <StatChip
              label={t("stats.completed")}
              value={stats.completed}
              tone="success"
            />
            <StatChip
              label={t("stats.failed")}
              value={stats.failed}
              tone="destructive"
            />
          </div>
        )}
      </div>

      {/* 流水线总览 */}
      <div className="rounded-2xl border border-[--border-subtle] bg-white">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[--border-subtle] px-5 py-4">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            <h3 className="font-display text-base font-semibold tracking-tight text-[--text-primary]">
              {t("overview")}
            </h3>
          </div>
          <p className="text-xs text-[--text-muted]">{t("overviewHint")}</p>
        </div>
        <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          {stages.map((stage) => (
            <div
              key={stage.key}
              className={
                "rounded-xl border p-3 transition-colors " +
                (stage.active
                  ? "border-primary/40 bg-primary/5"
                  : "border-[--border-subtle] bg-white")
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={
                    "text-xs font-medium " +
                    (stage.active
                      ? "text-primary"
                      : "text-[--text-secondary]")
                  }
                >
                  {stageLabel(stage.key)}
                </span>
                {stage.active && (
                  <span className="h-1.5 w-1.5 rounded-full bg-primary animate-status-pulse" />
                )}
              </div>
              <div className="mt-1 font-display text-lg font-bold text-[--text-primary]">
                {stage.completed}
                <span className="text-sm font-normal text-[--text-muted]">
                  /{stage.total}
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[--surface]">
                <div
                  className={
                    "h-full rounded-full transition-all duration-500 " +
                    (stage.failed > 0 ? "bg-destructive" : "bg-primary")
                  }
                  style={{ width: `${Math.min(100, stage.percent)}%` }}
                />
              </div>
              {stage.failed > 0 && (
                <p className="mt-1 text-[11px] text-destructive">
                  {stage.failed} {t("stats.failed")}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 任务列表 */}
      {loading && tasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-[--border-subtle] bg-[--surface]/50 py-24">
          <Loader2 className="mb-4 h-7 w-7 animate-spin text-primary" />
          <p className="text-sm text-[--text-secondary]">{t("loading")}</p>
        </div>
      ) : loadError && tasks.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-destructive/40 bg-destructive/5 py-24">
          <AlertCircle className="mb-4 h-7 w-7 text-destructive" />
          <p className="text-sm text-destructive">{loadError}</p>
        </div>
      ) : groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-[--border-subtle] bg-[--surface]/50 py-24">
          <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/15 to-accent/10">
            <ListChecks className="h-7 w-7 text-primary" />
          </div>
          <h3 className="font-display text-lg font-semibold text-[--text-primary]">
            {t("noTasks")}
          </h3>
          <p className="mt-2 max-w-sm text-center text-sm text-[--text-secondary]">
            {t("noTasksHint")}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {groups.map((group) => (
            <div key={group.key}>
              <div className="mb-2 flex flex-wrap items-center gap-3 px-1">
                <h3 className="font-display text-sm font-semibold text-[--text-primary]">
                  {typeLabel(group.key)}
                </h3>
                <span className="text-xs text-[--text-muted]">
                  {t("groupCount", { count: group.total })}
                </span>
                <span className="text-xs text-[--text-muted]">
                  {t("groupProgress", {
                    done: group.done,
                    total: group.total,
                  })}
                </span>
                {group.running > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[--warning]/15 px-2 py-0.5 text-[11px] font-medium text-[--warning]">
                    {group.running} {t("stats.running")}
                  </span>
                )}
                {group.failed > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-destructive/15 px-2 py-0.5 text-[11px] font-medium text-destructive">
                    {group.failed} {t("stats.failed")}
                  </span>
                )}
              </div>

              <div className="overflow-x-auto rounded-2xl border border-[--border-subtle] bg-white">
                <div className="min-w-[1000px]">
                  <div className="flex items-center gap-3 border-b border-[--border-subtle] px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-[--text-muted]">
                    <span className="w-44 shrink-0">{t("columns.type")}</span>
                    <span className="w-40 shrink-0">{t("columns.project")}</span>
                    <span className="w-24 shrink-0">{t("columns.status")}</span>
                    <span className="w-24 shrink-0">{t("columns.progress")}</span>
                    <span className="w-24 shrink-0">{t("columns.elapsed")}</span>
                    <span className="w-40 shrink-0">{t("columns.startedAt")}</span>
                    <span className="flex-1">{t("columns.error")}</span>
                    <span className="w-28 shrink-0 text-right">
                      {t("columns.actions")}
                    </span>
                  </div>

                  {group.tasks.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      now={now}
                      typeLabel={typeLabel}
                      statusLabel={statusLabel}
                      formatDuration={formatDuration}
                      formatTime={formatTime}
                      busy={busyTaskId === task.id}
                      locale={locale}
                      onOpen={() => setSelectedTaskId(task.id)}
                      onRetry={() => void runAction(task.id, "retry")}
                      onCancel={() => void runAction(task.id, "cancel")}
                    />
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <TaskDetailDrawer
        task={selectedTask}
        open={selectedTask !== null}
        onClose={closeDrawer}
        onRetry={retryTask}
        onCancel={cancelTask}
        busy={busyTaskId !== null}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 小部件                                                              */
/* ------------------------------------------------------------------ */

function StatChip({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "warning" | "success" | "destructive";
}) {
  const toneClass =
    tone === "warning"
      ? "text-[--warning]"
      : tone === "success"
        ? "text-[--success]"
        : tone === "destructive"
          ? "text-destructive"
          : "text-[--text-primary]";
  return (
    <span className="inline-flex items-center gap-1 rounded-lg bg-[--surface] px-2 py-1">
      <span className={"font-display text-sm font-bold " + toneClass}>{value}</span>
      <span className="text-[--text-muted]">{label}</span>
    </span>
  );
}

interface TaskRowProps {
  task: BoardTask;
  now: number;
  locale: string;
  typeLabel: (value: string) => string;
  statusLabel: (value: string) => string;
  formatDuration: (ms: number | null) => string;
  formatTime: (value: string | null) => string;
  busy: boolean;
  onOpen: () => void;
  onRetry: () => void;
  onCancel: () => void;
}

function TaskRow({
  task,
  now,
  locale,
  typeLabel,
  statusLabel,
  formatDuration,
  formatTime,
  busy,
  onOpen,
  onRetry,
  onCancel,
}: TaskRowProps) {
  const Icon = TYPE_ICONS[task.type] ?? Sparkles;
  const style = STATUS_STYLE[task.status] ?? STATUS_STYLE.pending;

  // 运行中/排队中的任务耗时是活的：直接用「现在 - 开始时间」算，
  // 不能在服务端给的 durationMs 上再加（那是服务端算的，会重复计时）。
  const duration =
    (task.status === "running" || task.status === "pending") &&
    task.startedAt
      ? Math.max(0, now - Date.parse(task.startedAt))
      : task.durationMs;

  const progress =
    task.progress.total > 1 ? task.progress : task.groupProgress;
  const progressPercent =
    progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;

  return (
    <div
      className="flex cursor-pointer items-center gap-3 border-b border-[--border-subtle] px-4 py-3 text-sm transition-colors last:border-b-0 hover:bg-[--surface]"
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="flex w-44 shrink-0 items-center gap-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="h-3.5 w-3.5" />
        </div>
        <span className="truncate font-medium text-[--text-primary]">
          {typeLabel(task.type)}
        </span>
      </div>

      <div className="w-40 shrink-0 truncate text-[--text-secondary]">
        {task.projectTitle ?? "-"}
        {task.episodeTitle ? (
          <span className="text-[--text-muted]"> · {task.episodeTitle}</span>
        ) : null}
      </div>

      <div className="w-24 shrink-0">
        <Badge variant={style.badge} className="gap-1">
          <span className={"h-1.5 w-1.5 rounded-full " + style.dot} />
          {statusLabel(task.status)}
        </Badge>
      </div>

      <div className="w-24 shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="h-1.5 w-12 overflow-hidden rounded-full bg-[--surface]">
            <div
              className="h-full rounded-full bg-primary transition-all duration-500"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <span className="font-mono text-[11px] text-[--text-muted]">
            {progress.done}/{progress.total}
          </span>
        </div>
      </div>

      <div className="w-24 shrink-0 font-mono text-[11px] text-[--text-secondary]">
        {formatDuration(duration)}
      </div>

      <div className="w-40 shrink-0 font-mono text-[11px] text-[--text-muted]">
        {formatTime(task.startedAt)}
      </div>

      <div className="min-w-0 flex-1">
        {task.error ? (
          <span
            className="block truncate text-[11px] text-destructive"
            title={task.error}
          >
            {task.error}
          </span>
        ) : (
          <span className="text-[11px] text-[--text-muted]">-</span>
        )}
      </div>

      <div
        className="flex w-28 shrink-0 items-center justify-end gap-1"
        onClick={(e) => e.stopPropagation()}
      >
        {(task.status === "failed" || task.status === "cancelled") && (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={onRetry}
            title="重试"
          >
            {busy ? (
              <Loader2 className="animate-spin" />
            ) : (
              <RotateCcw />
            )}
          </Button>
        )}
        {task.status === "pending" && (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={onCancel}
            title="取消"
          >
            {busy ? <Loader2 className="animate-spin" /> : <Ban />}
          </Button>
        )}
        {task.link && (
          <Link
            href={"/" + locale + task.link}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[--text-muted] transition-colors hover:bg-[--surface-hover] hover:text-primary"
            title="前往项目"
            onClick={(e) => e.stopPropagation()}
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
    </div>
  );
}
