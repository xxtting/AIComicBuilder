/**
 * 任务事件总线。
 *
 * 队列本身不推送任何东西（它只是写 SQLite），但看板需要知道「任务状态变了」。
 * 这里用一个进程内的订阅表把变化广播出去，SSE 路由收到信号后去查库，
 * 再把属于当前用户的任务推给浏览器。
 *
 * 订阅表放在 globalThis 上：Next.js 开发模式会反复重建路由模块，
 * 用模块级变量会丢掉订阅者，globalThis 能跨热更新存活。
 */

export interface TaskEvent {
  id: string;
  type: string;
  status: string;
  projectId: string | null;
  episodeId: string | null;
  at: number;
}

export interface TaskTiming {
  startedAt: number;
  finishedAt?: number;
}

type TaskEventListener = (event: TaskEvent) => void;

const globalForEvents = globalThis as unknown as {
  __taskEventListeners?: Set<TaskEventListener>;
  __taskTimings?: Map<string, TaskTiming>;
};

const listeners: Set<TaskEventListener> = (globalForEvents.__taskEventListeners ??=
  new Set<TaskEventListener>());

const timings: Map<string, TaskTiming> = (globalForEvents.__taskTimings ??=
  new Map<string, TaskTiming>());

/** 最多保留多少条任务耗时记录，避免长时间运行后无限增长。 */
const MAX_TIMINGS = 2000;

export function subscribeTaskEvents(
  listener: TaskEventListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 广播一次任务状态变化。
 * 顺手记录开始/结束时间，看板用它算「已耗时」。
 */
export function notifyTaskEvent(event: TaskEvent): void {
  if (event.status === "running") {
    timings.set(event.id, { startedAt: event.at });
  } else if (
    event.status === "completed" ||
    event.status === "failed" ||
    event.status === "cancelled"
  ) {
    const previous = timings.get(event.id);
    timings.set(event.id, {
      startedAt: previous?.startedAt ?? event.at,
      finishedAt: event.at,
    });
  }

  if (timings.size > MAX_TIMINGS) {
    const oldest = timings.keys().next();
    if (!oldest.done) timings.delete(oldest.value);
  }

  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch (err) {
      console.warn("[TaskEvents] 订阅者处理事件失败:", err);
    }
  }
}

/** 取任务的开始/结束时间（没有记录时返回 undefined）。 */
export function getTaskTiming(id: string): TaskTiming | undefined {
  return timings.get(id);
}
