import { NextResponse } from "next/server";
import { getUserIdFromRequest } from "@/lib/get-user-id";
import { listBoardTasks } from "@/lib/tasks/service";

/** 任务看板数据每次都要实时查库，不能被缓存。 */
export const dynamic = "force-dynamic";

/**
 * 解析时间范围参数：支持毫秒时间戳和 ISO 字符串。
 */
function parseTimeParam(value: string | null): number | null {
  if (!value) return null;
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 全局任务列表（跨项目）。
 *
 * 鉴权：沿用 getUserIdFromRequest 的 x-user-id，
 * 查询时强制 join projects 并过滤 projects.user_id —— 别人的任务一条也拿不到。
 *
 * 查询参数：
 *   status    all | pending | running | completed | failed | cancelled（默认 all）
 *   projectId 只看某个项目
 *   episodeId 只看某一集
 *   type      只看某种任务类型
 *   from/to   时间范围（毫秒时间戳或 ISO 字符串）
 *   limit     最多返回多少条（默认 2000，上限 2000）
 */
export async function GET(request: Request) {
  const userId = getUserIdFromRequest(request);
  if (!userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const status = url.searchParams.get("status") ?? "all";
  const projectId = url.searchParams.get("projectId") ?? "";
  const episodeId = url.searchParams.get("episodeId") ?? "";
  const type = url.searchParams.get("type") ?? "";
  const from = parseTimeParam(url.searchParams.get("from"));
  const to = parseTimeParam(url.searchParams.get("to"));
  const limitParam = Number(url.searchParams.get("limit") ?? "");
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : undefined;

  const snapshot = await listBoardTasks(userId, {
    status,
    projectId: projectId || undefined,
    episodeId: episodeId || undefined,
    type: type || undefined,
    from,
    to,
    limit,
  });

  return NextResponse.json(snapshot);
}
