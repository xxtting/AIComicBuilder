"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import {
  Ban,
  ChevronRight,
  Film,
  ImageIcon,
  Layers,
  Loader2,
  RotateCcw,
  Sparkles,
  UserRound,
  Users,
  Video,
  Wand2,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api-fetch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { BoardTask, BoardTaskStatus } from "@/lib/tasks/overview";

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

type AssetTypeKey =
  | "assetType.first_frame"
  | "assetType.last_frame"
  | "assetType.reference"
  | "assetType.keyframe_video"
  | "assetType.reference_video";

type AssetStatusKey =
  | "assetStatus.pending"
  | "assetStatus.generating"
  | "assetStatus.completed"
  | "assetStatus.failed";

const TYPE_ICONS: Record<string, typeof Sparkles> = {
  script_outline: Wand2,
  script_parse: Sparkles,
  character_extract: Users,
  character_image: UserRound,
  keyframe_prompt_generate: Sparkles,
  shot_split: Layers,
  frame_generate: ImageIcon,
  video_generate: Video,
  video_assemble: Film,
};

const STATUS_VARIANT: Record<
  BoardTaskStatus,
  "default" | "secondary" | "destructive" | "outline" | "success" | "warning"
> = {
  pending: "secondary",
  running: "warning",
  completed: "success",
  failed: "destructive",
  cancelled: "outline",
};

interface RelatedAsset {
  id: string;
  type: string;
  status: string;
  prompt: string | null;
  fileUrl: string | null;
  assetVersion: number;
  isActive: number;
}

interface TaskDetailResponse {
  task: BoardTask;
  related: {
    shot: { id: string; sequence: number; prompt: string | null } | null;
    character: { id: string; name: string } | null;
    episode: { id: string; title: string; sequence: number } | null;
    assets: RelatedAsset[];
  };
}

interface TaskDetailDrawerProps {
  task: BoardTask | null;
  open: boolean;
  onClose: () => void;
  onRetry: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  busy: boolean;
}

export function TaskDetailDrawer({
  task,
  open,
  onClose,
  onRetry,
  onCancel,
  busy,
}: TaskDetailDrawerProps) {
  const t = useTranslations("tasks");
  const locale = useLocale();
  // 详情按 taskId 存：换一条任务时旧详情不会串台，
  // 也不用在 effect 里同步 setState（那会触发级联渲染）。
  const [detail, setDetail] = useState<{
    taskId: string;
    data: TaskDetailResponse;
  } | null>(null);

  // 只认 id：task 对象的身份每次刷新列表都会变，
  // 用它当依赖会导致详情被反复请求。
  const taskId = task?.id ?? null;
  const currentDetail =
    detail && detail.taskId === taskId ? detail.data : null;
  const loading = Boolean(open && taskId && !currentDetail);

  // 打开抽屉时拉一次完整详情（payload 摘要 + 关联镜头/资产）
  useEffect(() => {
    if (!open || !taskId) return;
    let cancelled = false;
    apiFetch("/api/tasks/" + taskId + "/detail")
      .then((res) => res.json())
      .then((data: TaskDetailResponse) => {
        if (!cancelled) setDetail({ taskId, data });
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, taskId]);

  // Esc 关闭
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || !task) return null;

  const Icon = TYPE_ICONS[task.type] ?? Sparkles;
  const shown = currentDetail?.task ?? task;
  const related = currentDetail?.related;

  const formatDuration = (ms: number | null) => {
    if (ms === null || Number.isNaN(ms)) return t("noValue");
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) return t("duration.seconds", { value: seconds });
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return t("duration.minutes", { value: minutes });
    return t("duration.hours", { value: Math.floor(minutes / 60) });
  };

  const formatTime = (value: string | null) => {
    if (!value) return t("noValue");
    return new Date(value).toLocaleString(locale, {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZone: "Asia/Shanghai",
    });
  };

  const fieldValue = (field: { value: string; kind: string }) => {
    if (field.kind === "empty") return t("noValue");
    if (field.kind === "object") return t("payload.object", { count: field.value });
    if (field.kind === "array") return t("payload.array", { count: field.value });
    return field.value;
  };

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/20 backdrop-blur-[1px]"
        onClick={onClose}
      />

      <div className="fixed right-0 top-0 z-50 flex h-full w-[520px] max-w-[92vw] flex-col border-l border-[--border-subtle] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex flex-shrink-0 items-center gap-3 border-b border-[--border-subtle] px-4 py-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-[--text-primary]">
              {t(("types." + task.type) as TaskTypeKey)}
            </p>
            <p className="truncate font-mono text-[11px] text-[--text-muted]">
              {task.id}
            </p>
          </div>
          <Badge variant={STATUS_VARIANT[task.status] ?? "secondary"}>
            {t(("status." + task.status) as StatusKey)}
          </Badge>
          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[--text-muted] transition-colors hover:bg-[--surface] hover:text-[--text-primary]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {/* 基本信息 */}
          <section className="space-y-2">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[--text-muted]">
              {t("detail")}
            </h4>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <InfoRow label={t("columns.project")}>
                {shown.projectTitle ?? t("noValue")}
                {shown.episodeTitle ? " · " + shown.episodeTitle : ""}
              </InfoRow>
              <InfoRow label={t("columns.startedAt")}>
                {formatTime(shown.startedAt)}
              </InfoRow>
              <InfoRow label={t("columns.elapsed")}>
                {formatDuration(shown.durationMs)}
              </InfoRow>
              <InfoRow label={t("columns.progress")}>
                {shown.progress.done}/{shown.progress.total}
                {shown.groupProgress.total > 1 ? (
                  <span className="ml-1 text-[--text-muted]">
                    ({shown.groupProgress.done}/{shown.groupProgress.total})
                  </span>
                ) : null}
              </InfoRow>
            </dl>
            <p className="font-mono text-[11px] text-[--text-muted]">
              {t("filters.status")}: {shown.status} · {shown.retries}/
              {shown.maxRetries}
            </p>
          </section>

          {/* 错误信息 */}
          <section className="space-y-2">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[--text-muted]">
              {t("fullError")}
            </h4>
            {shown.error ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3">
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-destructive">
                  {shown.error}
                </pre>
              </div>
            ) : (
              <p className="text-xs text-[--text-muted]">{t("noError")}</p>
            )}
          </section>

          {/* 参数摘要 */}
          <section className="space-y-2">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[--text-muted]">
              {t("payloadSummary")}
            </h4>
            {shown.payload.length === 0 ? (
              <p className="text-xs text-[--text-muted]">{t("payloadEmpty")}</p>
            ) : (
              <dl className="divide-y divide-[--border-subtle] overflow-hidden rounded-xl border border-[--border-subtle]">
                {shown.payload.map((field) => (
                  <div
                    key={field.key}
                    className="grid grid-cols-[140px_1fr] gap-3 px-3 py-2 text-xs"
                  >
                    <dt className="truncate font-mono text-[--text-muted]">
                      {field.key}
                    </dt>
                    <dd className="break-words text-[--text-secondary]">
                      {fieldValue(field)}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          {/* 关联内容 */}
          <section className="space-y-2">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[--text-muted]">
              {t("related")}
            </h4>

            {loading && (
              <p className="flex items-center gap-2 text-xs text-[--text-muted]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("loading")}
              </p>
            )}

            {related?.shot && (
              <div className="rounded-xl border border-[--border-subtle] p-3 text-xs">
                <p className="mb-1 font-medium text-[--text-primary]">
                  {t("relatedShot")}:{" "}
                  {t("shotSequence", { number: related.shot.sequence })}
                </p>
                <p className="line-clamp-3 text-[--text-secondary]">
                  {related.shot.prompt ?? t("noValue")}
                </p>
              </div>
            )}

            {related?.character && (
              <div className="rounded-xl border border-[--border-subtle] p-3 text-xs">
                <p className="font-medium text-[--text-primary]">
                  {t("relatedCharacter")}: {related.character.name}
                </p>
              </div>
            )}

            {related?.episode && (
              <div className="rounded-xl border border-[--border-subtle] p-3 text-xs">
                <p className="font-medium text-[--text-primary]">
                  {t("relatedEpisode")}: {related.episode.title}
                </p>
              </div>
            )}

            <div className="rounded-xl border border-[--border-subtle] p-3">
              <p className="mb-2 text-xs font-medium text-[--text-primary]">
                {t("relatedAssets")}
              </p>
              {related && related.assets.length > 0 ? (
                <ul className="space-y-1.5">
                  {related.assets.map((asset) => (
                    <li
                      key={asset.id}
                      className="flex items-center gap-2 text-xs text-[--text-secondary]"
                    >
                      <Badge variant="outline" className="shrink-0">
                        {t(("assetType." + asset.type) as AssetTypeKey)}
                      </Badge>
                      <span className="shrink-0 text-[--text-muted]">
                        {t(("assetStatus." + asset.status) as AssetStatusKey)}
                      </span>
                      {asset.prompt ? (
                        <span className="truncate" title={asset.prompt}>
                          {asset.prompt}
                        </span>
                      ) : null}
                      {asset.fileUrl ? (
                        <a
                          href={asset.fileUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="ml-auto shrink-0 text-primary hover:underline"
                        >
                          {t("viewDetail")}
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-[--text-muted]">{t("noAssets")}</p>
              )}
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex flex-shrink-0 items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
          {(shown.status === "failed" || shown.status === "cancelled") && (
            <Button
              variant="default"
              size="sm"
              disabled={busy}
              onClick={() => onRetry(shown.id)}
            >
              {busy ? <Loader2 className="animate-spin" /> : <RotateCcw />}
              {t("retry")}
            </Button>
          )}
          {shown.status === "pending" && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onCancel(shown.id)}
            >
              {busy ? <Loader2 className="animate-spin" /> : <Ban />}
              {t("cancel")}
            </Button>
          )}
          {shown.link && (
            <Link
              href={`/${locale}${shown.link}`}
              className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              {t("openProject")}
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      </div>
    </>
  );
}

function InfoRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-[--text-muted]">{label}</dt>
      <dd className="truncate text-[--text-primary]">{children}</dd>
    </div>
  );
}
