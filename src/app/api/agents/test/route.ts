import { NextResponse } from "next/server";
import { callAgent } from "@/lib/ai/agent-caller";
import { isAgentPlatformId, type AgentPlatformId } from "@/lib/ai/agent-platforms";

export const maxDuration = 120;

/**
 * Connection test for an agent configuration.
 *
 * The settings form calls this before saving so a wrong URL or key is
 * noticed right away instead of at render time.
 */
export async function POST(request: Request) {
  const body = (await request.json()) as {
    platform?: string;
    appId?: string;
    apiKey?: string;
    baseUrl?: string;
    modelId?: string;
    extra?: string;
  };

  const platform = body.platform as AgentPlatformId;
  if (!isAgentPlatformId(platform)) {
    return NextResponse.json(
      { ok: false, error: `不支持的智能体平台: ${body.platform}` },
      { status: 400 },
    );
  }

  try {
    const output = await callAgent(
      {
        platform,
        appId: body.appId ?? "",
        apiKey: body.apiKey ?? "",
        baseUrl: body.baseUrl,
        modelId: body.modelId,
        extra: body.extra,
      },
      "请回复：连接成功",
    );
    return NextResponse.json({ ok: true, output: output.slice(0, 500) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 200 });
  }
}
