import { Agent, setGlobalDispatcher } from "undici";

/**
 * Wall-clock budget for a single outbound model API call.
 *
 * Node ships undici with a 300s headers timeout: if the upstream does not
 * send response headers within 5 minutes the fetch aborts with
 * "Headers Timeout Error" — even though the model is happily generating.
 * A thinking model (MiniMax-M4, DeepSeek-R1 …) on a long script easily
 * needs longer, so the dispatcher gets a generous budget.
 */
export const DEFAULT_MODEL_TIMEOUT_MS = 30 * 60 * 1000;

export function installLongTimeoutDispatcher(
  timeoutMs: number = DEFAULT_MODEL_TIMEOUT_MS,
): void {
  try {
    const dispatcher = new Agent({
      connect: { timeout: 30_000 },
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
    setGlobalDispatcher(dispatcher);
    console.log(
      `[HTTP] undici dispatcher installed (headers/body timeout ${Math.round(timeoutMs / 1000)}s)`,
    );
  } catch (err) {
    console.warn("[HTTP] could not install long-timeout dispatcher:", err);
  }
}
