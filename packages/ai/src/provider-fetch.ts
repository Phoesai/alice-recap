/** Shared per-provider request timeout. A timeout is a provider failure, not a job abort. */
export const DEFAULT_AI_PROVIDER_TIMEOUT_MS = 60_000;

export async function fetchWithProviderTimeout(
  fetchFn: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1] = {},
  timeoutMs = DEFAULT_AI_PROVIDER_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const outerSignal = init?.signal ?? undefined;
  let timedOut = false;
  const onOuterAbort = () => controller.abort(outerSignal?.reason);

  if (outerSignal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  outerSignal?.addEventListener("abort", onOuterAbort, { once: true });
  const requestedTimeout = Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_AI_PROVIDER_TIMEOUT_MS;
  const safeTimeout = Math.max(250, Math.min(120_000, requestedTimeout));
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`AI provider timed out after ${safeTimeout}ms`));
  }, safeTimeout);

  try {
    return await fetchFn(input, { ...init, signal: controller.signal });
  } catch (err) {
    if (outerSignal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (timedOut) {
      const timeoutError = new Error(`AI provider request timed out after ${safeTimeout}ms`);
      timeoutError.name = "ProviderTimeoutError";
      throw timeoutError;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

/** Wraps injected or global fetch so all registry-owned adapters get identical timeout behavior. */
export function withProviderTimeout(
  fetchFn: typeof fetch,
  timeoutMs = DEFAULT_AI_PROVIDER_TIMEOUT_MS,
): typeof fetch {
  return (input, init) => fetchWithProviderTimeout(fetchFn, input, init, timeoutMs);
}
