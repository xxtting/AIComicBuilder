import { cookies } from "next/headers";
import { TaskBoard } from "@/components/tasks/task-board";

/**
 * 全局任务看板：/[locale]/tasks
 *
 * 放在 (dashboard) 路由组里，跟首页共用同一套顶栏布局。
 * 用户 id 从 cookie 取（中间件保证 cookie 一定存在），
 * 传给客户端后首屏第一次请求就能带上 x-user-id，不用等 localStorage 同步。
 */
export default async function TasksPage() {
  const cookieStore = await cookies();
  const userId = cookieStore.get("ai_comic_uid")?.value ?? "";

  return <TaskBoard userId={userId} />;
}
