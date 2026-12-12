"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Zap } from "lucide-react";
import { apiFetch } from "@/lib/api-fetch";

export type PipelineActionKey =
  | "characters"
  | "scenes"
  | "props"
  | "storyboard"
  | "frames"
  | "videos"
  | "voice"
  | "film";

export interface PipelineStage {
  key: string;
  label: string;
  done: number;
  total: number;
  ready: boolean;
  action: string | null;
  actionKey?: PipelineActionKey | null;
}

interface PipelineState {
  projectId: string;
  episodeId: string | null;
  episodeTitle: string | null;
  stages: PipelineStage[];
  nextAction: string | null;
  nextActionKey: PipelineActionKey | null;
}

interface PipelineStatusProps {
  projectId: string;
  episodeId?: string | null;
  /** Called when the user clicks "继续下一步" or a stage that still has work. */
  onAction?: (key: PipelineActionKey) => void;
  /** Poll interval in ms. 0 disables polling. */
  pollMs?: number;
}

/**
 * Pipeline board.
 *
 * Nine stages from script to finished film, each with a count and a
 * "what to do next" hint. The point is that the user never has to guess
 * why a step refused to run — the board always names the next click.
 */
export function PipelineStatus({
  projectId,
  episodeId,
  onAction,
  pollMs = 15000,
}: PipelineStatusProps) {
  const [state, setState] = useState<PipelineState | null>(null);
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = episodeId ? `?episodeId=${encodeURIComponent(episodeId)}` : "";
      const res = await apiFetch(`/api/projects/${projectId}/pipeline-state${qs}`);
      if (!res.ok) return;
      setState((await res.json()) as PipelineState);
    } catch {
      // A failed poll is not worth a toast — the board keeps the last state.
    } finally {
      setLoading(false);
    }
  }, [projectId, episodeId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!pollMs) return;
    const timer = setInterval(() => void load(), pollMs);
    return () => clearInterval(timer);
  }, [load, pollMs]);

  async function handleAction(key: PipelineActionKey) {
    if (!onAction) return;
    setBusy(true);
    try {
      await onAction(key);
      // Give the backend a moment, then pull fresh numbers.
      setTimeout(() => void load(), 1500);
    } finally {
      setBusy(false);
    }
  }

  if (loading && !state) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-[--border-subtle] bg-[--surface] px-4 py-3 text-xs text-[--text-muted]">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        正在读取流水线状态…
      </div>
    );
  }

  if (!state) return null;

  const completed = state.stages.filter(
    (s) => s.total > 0 && s.done >= s.total,
  ).length;
  const ready = state.stages.filter((s) => s.ready).length;

  return (
    <div className="rounded-xl border border-[--border-subtle] bg-[--surface]">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-1.5 text-[12px] font-semibold text-[--text-secondary] hover:text-[--text-primary]"
          >
            {collapsed ? (
              <ChevronRight className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
            流水线状态
          </button>
          <span className="truncate text-[11px] text-[--text-muted]">
            {state.episodeTitle ?? "未选剧集"} · {completed}/{state.stages.length}{" "}
            阶段完成 · {ready} 个可执行
          </span>
        </div>
        <div className="flex items-center gap-2">
          {state.nextAction && state.nextActionKey && onAction && (
            <button
              disabled={busy}
              onClick={() => void handleAction(state.nextActionKey!)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-all hover:opacity-90 disabled:opacity-50"
            >
              {busy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Zap className="h-3 w-3" />
              )}
              继续：{state.nextAction}
            </button>
          )}
          <button
            onClick={() => void load()}
            className="rounded-lg p-1.5 text-[--text-muted] hover:bg-[--surface-hover] hover:text-[--text-secondary]"
            title="刷新"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="flex flex-wrap gap-1.5 border-t border-[--border-subtle] px-4 py-2.5">
          {state.stages.map((stage) => {
            const ratio =
              stage.total > 0
                ? Math.min(1, stage.done / stage.total)
                : stage.ready
                  ? 0
                  : 0;
            const isDone = stage.total > 0 && stage.done >= stage.total;
            const isNext = state.nextActionKey === stage.actionKey;
            return (
              <button
                key={stage.key}
                title={stage.action ?? stage.label}
                onClick={() => {
                  if (stage.actionKey && stage.action && onAction) {
                    void handleAction(stage.actionKey);
                  }
                }}
                className={`group relative flex min-w-[74px] flex-col gap-1 rounded-lg border px-2 py-1.5 text-left transition-all ${
                  isNext
                    ? "border-primary/50 bg-primary/5"
                    : "border-[--border-subtle] bg-[--surface] hover:border-primary/30"
                }`}
              >
                <span className="flex items-center justify-between gap-1 text-[11px] font-semibold text-[--text-secondary]">
                  {stage.label}
                  <span
                    className={`font-mono text-[10px] ${
                      isDone
                        ? "text-emerald-600"
                        : "text-[--text-muted]"
                    }`}
                  >
                    {stage.total > 0 ? `${stage.done}/${stage.total}` : "-"}
                  </span>
                </span>
                <span className="h-1 w-full overflow-hidden rounded-full bg-[--border-subtle]">
                  <span
                    className={`block h-full rounded-full transition-all ${
                      isDone ? "bg-emerald-500" : "bg-primary"
                    }`}
                    style={{ width: `${Math.round(ratio * 100)}%` }}
                  />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
