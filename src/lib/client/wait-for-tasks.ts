import { getUserId } from "@/lib/fingerprint";

export interface WaitForTasksResult {
  failedShotIds: string[];
  /**
   * True when the browser stopped waiting but the server-side tasks keep
   * running. A full episode of renders can take many hours — the work does
   * NOT stop when the tab gives up, so this is a normal state, not an error.
   */
  timedOut: boolean;
}

/**
 * Follow background generation tasks until every one of them finished.
 *
 * Batch frame/video generation and the character turnaround render minutes
 * of GPU work, so it runs as queued tasks instead of one long HTTP request
 * (which every proxy and browser times out on). The task list is polled
 * until nothing is pending/running anymore.
 *
 * Giving up on the wait does NOT cancel the work: the tasks keep running on
 * the server. The caller is told about it via `timedOut` so it can show an
 * informative message instead of a scary red error.
 */
export async function waitForTasks(
  projectId: string,
  taskIds: string[],
  options?: {
    onProgress?: (completed: number, failedShotIds: string[]) => void;
    /** Total budget in ms (default 6 hours). */
    timeoutMs?: number;
    /** Poll interval in ms (default 3s). */
    intervalMs?: number;
  }
): Promise<WaitForTasksResult> {
  const ids = taskIds.join(",");
  const failedShotIds: string[] = [];
  const deadline = Date.now() + (options?.timeoutMs ?? 6 * 60 * 60 * 1000);
  const intervalMs = options?.intervalMs ?? 3000;

  for (;;) {
    await new Promise((r) => setTimeout(r, intervalMs));
    if (Date.now() > deadline) {
      // Not an error: the server keeps rendering. Hand control back to the
      // caller so it can say "still running in the background".
      return { failedShotIds: [...failedShotIds], timedOut: true };
    }
    let tasks: Array<{
      id: string;
      status: string;
      error?: string;
      payload?: { shotId?: string };
    }> = [];
    try {
      const res = await fetch(`/api/projects/${projectId}/tasks?ids=${encodeURIComponent(ids)}`, {
        headers: { "x-user-id": getUserId() ?? "" },
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { tasks?: typeof tasks };
      tasks = data.tasks ?? [];
    } catch {
      continue;
    }
    if (tasks.length === 0) continue;

    const settled = tasks.filter((t) => t.status === "completed" || t.status === "failed");
    const failed = tasks.filter((t) => t.status === "failed");
    failedShotIds.length = 0;
    for (const t of failed) {
      const shotId = t.payload?.shotId;
      if (shotId) failedShotIds.push(shotId);
    }
    options?.onProgress?.(settled.length, failedShotIds);

    if (settled.length === tasks.length) {
      return { failedShotIds: [...failedShotIds], timedOut: false };
    }
  }
}
