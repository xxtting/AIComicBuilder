import { streamText } from "ai";
import type { LanguageModel } from "ai";

type StreamTextParams = Parameters<typeof streamText>[0];
type ProviderOptions = NonNullable<StreamTextParams["providerOptions"]>;

/**
 * Total budget for one long text generation. A thinking model on a long
 * script chunk can run for many minutes; the route-level maxDuration is
 * 1800s, so keep the model call below it.
 */
export const DEFAULT_LONG_TEXT_TIMEOUT_MS = 25 * 60 * 1000;

export interface LongTextParams {
  model: LanguageModel;
  system?: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  providerOptions?: ProviderOptions;
  timeoutMs?: number;
  /** The AI SDK retries twice by default; on a slow model that triples the wait. */
  maxRetries?: number;
}

/**
 * Turn an SDK/network error into something a user can act on.
 */
export function describeModelError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/headers timeout|headerstimeout|UND_ERR_HEADERS_TIMEOUT/i.test(raw)) {
    return `上游模型在 5 分钟内没有返回响应头（连接被超时中断）。长文本任务建议换更快的模型，或把剧本分块处理。原始错误：${raw}`;
  }
  if (/body timeout|UND_ERR_BODY_TIMEOUT/i.test(raw)) {
    return `上游模型响应体传输超时。原始错误：${raw}`;
  }
  if (/Failed after (\d+) attempts/i.test(raw)) {
    return `模型调用重试后仍然失败：${raw}`;
  }
  if (/ECONNRESET|socket hang up|fetch failed/i.test(raw)) {
    return `无法连接上游模型服务：${raw}`;
  }
  return raw;
}

/**
 * Long-running text generation.
 *
 * Uses streaming instead of `generateText`: with SSE the upstream sends the
 * response headers immediately, so the 300s headers timeout can no longer
 * abort a request that is actually making progress. The full text is
 * accumulated here, the caller sees the same result as before.
 */
export async function generateLongText(params: LongTextParams): Promise<{ text: string }> {
  const timeoutMs = params.timeoutMs ?? DEFAULT_LONG_TEXT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const result = streamText({
      model: params.model,
      system: params.system,
      prompt: params.prompt,
      temperature: params.temperature,
      maxOutputTokens: params.maxTokens,
      providerOptions: params.providerOptions,
      abortSignal: controller.signal,
      maxRetries: params.maxRetries ?? 1,
    });

    const text = await result.text;
    return { text };
  } catch (err) {
    throw new Error(describeModelError(err));
  } finally {
    clearTimeout(timer);
  }
}
