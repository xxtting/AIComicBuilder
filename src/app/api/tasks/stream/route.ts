import { getUserIdFromRequest } from "@/lib/get-user-id";
import { subscribeTaskEvents } from "@/lib/task-queue/events";
import { listTaskSnapshots, type TaskSnapshot } from "@/lib/tasks/service";

/** SSE 长连接：必须每次都重新执行，不能缓存。 */
export const dynamic = "force-dynamic";
/** SSE 需要长连接 + 定时器，用 node 运行时。 */
export const runtime = "nodejs";

/** 心跳间隔：15 秒，避免中间代理把静默的连接掐掉。 */
const HEARTBEAT_MS = 15_000;
/** 兜底轮询间隔：即使事件总线漏了信号，也能在这个时间内发现状态变化。 */
const POLL_MS = 2_500;
/** 单次轮询最多看多少条任务。 */
const SNAPSHOT_LIMIT = 500;

type ChangeKind = "added" | "updated" | "removed";

interface TaskChange {
  kind: ChangeKind;
  id: string;
  task?: TaskSnapshot;
  /** 变化前的状态，客户端用来增量更新统计数字。 */
  previousStatus?: string | null;
}

/**
 * 全局任务实时推送（SSE）。
 *
 * - 任务状态一变，事件总线立刻唤醒这里，去查一次库，把变化推给浏览器；
 * - 另外有一个 2.5 秒的兜底轮询，防止事件丢失（比如任务被别的进程改的）；
 * - 15 秒一次心跳注释行，防止连接被中间层当成空闲连接掐断。
 *
 * 鉴权：EventSource 不能自定义请求头，所以除了 x-user-id 头，也接受 ?userId= 查询参数。
 * 推给每个连接的内容都按 userId 过滤，不会串号。
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const userId =
    getUserIdFromRequest(request) || url.searchParams.get("userId") || "";
  if (!userId) {
    return new Response("Not found", { status: 404 });
  }

  const encoder = new TextEncoder();
  let dispose = () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let polling = false;
      let previous = new Map<string, { status: string; signature: string }>();
      // 第一次轮询只用来「记下当前状态」，不推事件：
      // 客户端刚拉过全量列表，再推一遍几百条 added 只会让它白刷新一次。
      let primed = false;
      let unsubscribe = () => {};

      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const send = (event: string, data: unknown) => {
        write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      const poll = async () => {
        if (closed || polling) return;
        polling = true;
        try {
          const snapshots = await listTaskSnapshots(userId, SNAPSHOT_LIMIT);
          const next = new Map<string, { status: string; signature: string }>();
          const changes: TaskChange[] = [];

          for (const snapshot of snapshots) {
            const signature = `${snapshot.status}|${snapshot.error ?? ""}|${snapshot.retries}`;
            next.set(snapshot.id, { status: snapshot.status, signature });
            if (!primed) continue;
            const before = previous.get(snapshot.id);
            if (before === undefined) {
              changes.push({ kind: "added", id: snapshot.id, task: snapshot });
            } else if (before.signature !== signature) {
              changes.push({
                kind: "updated",
                id: snapshot.id,
                task: snapshot,
                previousStatus: before.status,
              });
            }
          }

          if (primed) {
            for (const [id, before] of previous.entries()) {
              if (!next.has(id)) {
                changes.push({
                  kind: "removed",
                  id,
                  previousStatus: before.status,
                });
              }
            }
          }

          previous = next;
          primed = true;
          if (changes.length > 0) send("change", { changes });
        } catch (err) {
          console.warn("[TaskStream] 轮询任务状态失败:", err);
        } finally {
          polling = false;
        }
      };

      const heartbeat = setInterval(() => {
        // SSE 注释行：客户端忽略，但能证明连接还活着
        write(": ping\n\n");
      }, HEARTBEAT_MS);

      const poller = setInterval(() => {
        void poll();
      }, POLL_MS);

      unsubscribe = subscribeTaskEvents(() => {
        void poll();
      });

      const onAbort = () => {
        closed = true;
        clearInterval(heartbeat);
        clearInterval(poller);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // 已经关了就算了
        }
      };

      request.signal.addEventListener("abort", onAbort, { once: true });

      dispose = () => {
        closed = true;
        clearInterval(heartbeat);
        clearInterval(poller);
        unsubscribe();
        request.signal.removeEventListener("abort", onAbort);
      };

      send("ready", { at: Date.now() });
      await poll();
    },
    cancel() {
      dispose();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // 关掉 nginx 之类的缓冲，否则事件会被攒着一起发
      "X-Accel-Buffering": "no",
    },
  });
}
