import { NextResponse } from "next/server";
import { getUserIdFromRequest } from "@/lib/get-user-id";
import { getTaskDetail } from "@/lib/tasks/service";

export const dynamic = "force-dynamic";

/**
 * 任务详情（抽屉用）：脱敏后的 payload + 完整错误信息 + 关联的镜头/角色/资产。
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const userId = getUserIdFromRequest(request);
  if (!userId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const detail = await getTaskDetail(userId, id);
  if (!detail) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json(detail);
}
