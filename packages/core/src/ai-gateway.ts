export const AI_FAILOVER_PROVIDERS = [
  "gemini",
  "openrouter",
  "groq",
  "openai-compat",
] as const;

export type AiFailoverProviderId = (typeof AI_FAILOVER_PROVIDERS)[number];

export interface AiGatewayKeys {
  geminiKey?: string;
  geminiModel?: string;
  openrouterKey?: string;
  openrouterModel?: string;
  groqKey?: string;
  groqModel?: string;
  openaiCompatKey?: string;
  openaiCompatBaseUrl?: string;
  openaiCompatModel?: string;
}

export type AiFailoverFailureReason =
  | "rate_limit"
  | "service_unavailable"
  | "timeout"
  | "region_blocked"
  | "network_error"
  | "empty_response"
  | "auth_error"
  | "provider_error";

export interface AiGatewayAttempt {
  provider: AiFailoverProviderId;
  model: string;
  ok: boolean;
  status?: number;
  reason?: AiFailoverFailureReason;
  detail?: string;
  durationMs: number;
}

export interface GenerateTextFailoverParams {
  systemPrompt?: string;
  userPrompt: string;
  keys?: AiGatewayKeys;
  envMap?: Record<string, string | undefined>;
  temperature?: number;
  maxTokens?: number;
  responseMimeType?: "application/json" | "text/plain";
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface GenerateTextFailoverResult {
  text: string;
  providerUsed: AiFailoverProviderId;
  modelUsed: string;
  failoverUsed: boolean;
  attempts: AiGatewayAttempt[];
}

export class AiGatewayFailoverError extends Error {
  readonly code: "RATE_LIMITED_PROVIDER" | "TRANSLATE_UNREACHABLE" | "GEMINI_KEY_NEEDED";
  readonly attempts: AiGatewayAttempt[];
  readonly lastStatus?: number;

  constructor(
    code: "RATE_LIMITED_PROVIDER" | "TRANSLATE_UNREACHABLE" | "GEMINI_KEY_NEEDED",
    message: string,
    attempts: AiGatewayAttempt[],
    lastStatus?: number,
  ) {
    super(message);
    this.name = "AiGatewayFailoverError";
    this.code = code;
    this.attempts = attempts;
    this.lastStatus = lastStatus;
  }
}

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-lite";
const DEFAULT_OPENROUTER_MODEL = "google/gemini-2.0-flash-001";
const DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile";
const DEFAULT_OPENAI_COMPAT_MODEL = "gpt-4o-mini";
const DEFAULT_OPENAI_COMPAT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_TIMEOUT_MS = 25_000;

const REGION_BLOCK_RE =
  /region|country|location|geo[-_ ]?block|not available in your|not supported in your|user location is not supported/i;

function firstNonEmpty(...values: Array<string | undefined | null>): string | undefined {
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

export function normalizeOpenAiCompatBaseUrl(raw?: string | null): string {
  const clean = (raw ?? "").trim();
  if (!clean) return DEFAULT_OPENAI_COMPAT_BASE_URL;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return DEFAULT_OPENAI_COMPAT_BASE_URL;
    }
    return parsed
      .toString()
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/i, "");
  } catch {
    return DEFAULT_OPENAI_COMPAT_BASE_URL;
  }
}

export function resolveAiGatewayKeys(
  keys?: AiGatewayKeys,
  envMap: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): AiGatewayKeys {
  const geminiKey = firstNonEmpty(
    keys?.geminiKey,
    envMap.GEMINI_API_KEY,
    envMap.GOOGLE_API_KEY,
    envMap.GEMINI_API_KEYS?.split(",")[0],
    envMap.GEMINI_API_KEY_1,
  );
  const openrouterKey = firstNonEmpty(keys?.openrouterKey, envMap.OPENROUTER_API_KEY);
  const groqKey = firstNonEmpty(
    keys?.groqKey,
    envMap.GROQ_API_KEY,
    envMap.GROQ_API_KEYS?.split(",")[0],
    envMap.GROQ_API_KEY_1,
  );
  const openaiCompatKey = firstNonEmpty(keys?.openaiCompatKey, envMap.OPENAI_API_KEY);
  const rawCompatBaseUrl = firstNonEmpty(keys?.openaiCompatBaseUrl, envMap.OPENAI_BASE_URL);

  return {
    ...(geminiKey ? { geminiKey } : {}),
    geminiModel: firstNonEmpty(keys?.geminiModel, envMap.GEMINI_MODEL) ?? DEFAULT_GEMINI_MODEL,
    ...(openrouterKey ? { openrouterKey } : {}),
    openrouterModel:
      firstNonEmpty(keys?.openrouterModel, envMap.OPENROUTER_MODEL) ?? DEFAULT_OPENROUTER_MODEL,
    ...(groqKey ? { groqKey } : {}),
    groqModel: firstNonEmpty(keys?.groqModel, envMap.GROQ_MODEL) ?? DEFAULT_GROQ_MODEL,
    ...(openaiCompatKey ? { openaiCompatKey } : {}),
    ...(rawCompatBaseUrl
      ? { openaiCompatBaseUrl: normalizeOpenAiCompatBaseUrl(rawCompatBaseUrl) }
      : {}),
    openaiCompatModel:
      firstNonEmpty(keys?.openaiCompatModel, envMap.OPENAI_MODEL) ??
      DEFAULT_OPENAI_COMPAT_MODEL,
  };
}

export function classifyHttpFailoverStatus(
  status: number,
  bodyText = "",
): { retryable: boolean; reason: AiFailoverFailureReason } {
  if (status === 429) {
    return { retryable: true, reason: "rate_limit" };
  }
  if (status === 503 || status === 502 || status === 504 || status === 500) {
    return { retryable: true, reason: "service_unavailable" };
  }
  if (status === 408) {
    return { retryable: true, reason: "timeout" };
  }
  if (status === 451 || REGION_BLOCK_RE.test(bodyText)) {
    return { retryable: true, reason: "region_blocked" };
  }
  if (status === 401 || status === 403) {
    return { retryable: false, reason: "auth_error" };
  }
  return { retryable: status >= 500, reason: "provider_error" };
}

export function isFailoverTriggerError(err: unknown): {
  retryable: boolean;
  reason: AiFailoverFailureReason;
} {
  if (err instanceof DOMException && err.name === "AbortError") {
    return { retryable: true, reason: "timeout" };
  }
  if (err instanceof Error) {
    if (err.name === "AbortError" || /timed?\s*out|timeout/i.test(err.message)) {
      return { retryable: true, reason: "timeout" };
    }
    if (REGION_BLOCK_RE.test(err.message)) {
      return { retryable: true, reason: "region_blocked" };
    }
    if (/429|rate.?limit|quota/i.test(err.message)) {
      return { retryable: true, reason: "rate_limit" };
    }
    if (/503|service unavailable|overloaded/i.test(err.message)) {
      return { retryable: true, reason: "service_unavailable" };
    }
  }
  return { retryable: true, reason: "network_error" };
}

function redactKeysFromText(text: string, keys: AiGatewayKeys): string {
  let clean = text;
  const secrets = [
    keys.geminiKey,
    keys.openrouterKey,
    keys.groqKey,
    keys.openaiCompatKey,
  ];
  for (const s of secrets) {
    if (s && s.length >= 4) {
      clean = clean.split(s).join("[REDACTED]");
    }
  }
  return clean.slice(0, 300);
}

async function fetchWithAttemptTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort(outerSignal.reason);
    else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timeout after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`Request timeout after ${timeoutMs}ms`);
      timeoutErr.name = "AbortError";
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (outerSignal) {
      outerSignal.removeEventListener("abort", onOuterAbort);
    }
  }
}

interface ProviderPlanEntry {
  provider: AiFailoverProviderId;
  model: string;
  call: (signalTimeoutMs: number) => Promise<{ status: number; ok: boolean; text?: string; detail?: string }>;
}

function buildProviderPlan(
  resolved: AiGatewayKeys,
  params: GenerateTextFailoverParams,
  fetchFn: typeof fetch,
): ProviderPlanEntry[] {
  const temperature = params.temperature ?? 0.25;
  const maxTokens = params.maxTokens;
  const plan: ProviderPlanEntry[] = [];

  if (resolved.geminiKey) {
    const model = resolved.geminiModel ?? DEFAULT_GEMINI_MODEL;
    const apiKey = resolved.geminiKey;
    plan.push({
      provider: "gemini",
      model,
      async call(timeoutMs) {
        const res = await fetchWithAttemptTimeout(
          fetchFn,
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(params.systemPrompt
                ? { systemInstruction: { parts: [{ text: params.systemPrompt }] } }
                : {}),
              contents: [{ role: "user", parts: [{ text: params.userPrompt }] }],
              generationConfig: {
                temperature,
                ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
                ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
              },
            }),
          },
          timeoutMs,
          params.signal,
        );
        if (!res.ok) {
          const detail = redactKeysFromText(await res.text().catch(() => ""), resolved);
          return { status: res.status, ok: false, detail };
        }
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        return { status: res.status, ok: true, text };
      },
    });
  }

  const pushOpenAiStyle = (opts: {
    provider: "openrouter" | "groq" | "openai-compat";
    url: string;
    apiKey: string;
    model: string;
    extraHeaders?: Record<string, string>;
  }) => {
    plan.push({
      provider: opts.provider,
      model: opts.model,
      async call(timeoutMs) {
        const messages: Array<{ role: "system" | "user"; content: string }> = [];
        if (params.systemPrompt) {
          messages.push({ role: "system", content: params.systemPrompt });
        }
        messages.push({ role: "user", content: params.userPrompt });

        const res = await fetchWithAttemptTimeout(
          fetchFn,
          opts.url,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${opts.apiKey}`,
              "Content-Type": "application/json",
              ...(opts.extraHeaders ?? {}),
            },
            body: JSON.stringify({
              model: opts.model,
              temperature,
              ...(maxTokens ? { max_tokens: maxTokens } : {}),
              ...(params.responseMimeType === "application/json"
                ? { response_format: { type: "json_object" } }
                : {}),
              messages,
            }),
          },
          timeoutMs,
          params.signal,
        );

        if (!res.ok) {
          const detail = redactKeysFromText(await res.text().catch(() => ""), resolved);
          return { status: res.status, ok: false, detail };
        }
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = json.choices?.[0]?.message?.content ?? "";
        return { status: res.status, ok: true, text };
      },
    });
  };

  if (resolved.openrouterKey) {
    pushOpenAiStyle({
      provider: "openrouter",
      url: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: resolved.openrouterKey,
      model: resolved.openrouterModel ?? DEFAULT_OPENROUTER_MODEL,
      extraHeaders: { "X-Title": "ALICE Recap Studio" },
    });
  }

  if (resolved.groqKey) {
    pushOpenAiStyle({
      provider: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      apiKey: resolved.groqKey,
      model: resolved.groqModel ?? DEFAULT_GROQ_MODEL,
    });
  }

  if (resolved.openaiCompatKey || resolved.openaiCompatBaseUrl) {
    const base = normalizeOpenAiCompatBaseUrl(resolved.openaiCompatBaseUrl);
    pushOpenAiStyle({
      provider: "openai-compat",
      url: `${base}/chat/completions`,
      apiKey: resolved.openaiCompatKey || "local-compat",
      model: resolved.openaiCompatModel ?? DEFAULT_OPENAI_COMPAT_MODEL,
    });
  }

  return plan;
}

/**
 * Generates text across configured AI providers with automatic failover in priority order:
 * Gemini -> OpenRouter -> Groq -> OpenAI-compatible.
 * Automatically fails over on HTTP 429, 503, timeouts, or region-block errors.
 */
export async function generateTextWithFailover(
  params: GenerateTextFailoverParams,
): Promise<GenerateTextFailoverResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const timeoutMs = Math.max(250, Math.min(120_000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const resolved = resolveAiGatewayKeys(params.keys, params.envMap);
  const plan = buildProviderPlan(resolved, params, fetchFn);

  if (plan.length === 0) {
    throw new AiGatewayFailoverError(
      "GEMINI_KEY_NEEDED",
      "No AI provider key configured. Add Gemini, OpenRouter, Groq, or an OpenAI-compatible key.",
      [],
    );
  }

  const attempts: AiGatewayAttempt[] = [];

  for (let idx = 0; idx < plan.length; idx += 1) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const entry = plan[idx]!;
    const started = Date.now();
    try {
      const outcome = await entry.call(timeoutMs);
      const durationMs = Date.now() - started;

      if (outcome.ok && outcome.text && outcome.text.trim()) {
        attempts.push({
          provider: entry.provider,
          model: entry.model,
          ok: true,
          status: outcome.status,
          durationMs,
        });
        return {
          text: outcome.text,
          providerUsed: entry.provider,
          modelUsed: entry.model,
          failoverUsed: idx > 0,
          attempts,
        };
      }

      if (outcome.ok && (!outcome.text || !outcome.text.trim())) {
        attempts.push({
          provider: entry.provider,
          model: entry.model,
          ok: false,
          status: outcome.status,
          reason: "empty_response",
          detail: "Provider returned empty text",
          durationMs,
        });
        continue;
      }

      const classified = classifyHttpFailoverStatus(outcome.status, outcome.detail);
      attempts.push({
        provider: entry.provider,
        model: entry.model,
        ok: false,
        status: outcome.status,
        reason: classified.reason,
        detail: outcome.detail,
        durationMs,
      });

      const hasMore = idx < plan.length - 1;
      if (!hasMore) break;
      // Fail over on 429 / 503 / timeout / region block / 5xx; also allow failover on auth_error if backup providers exist
      if (classified.retryable || hasMore) {
        continue;
      }
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      const durationMs = Date.now() - started;
      const classified = isFailoverTriggerError(err);
      const detail = redactKeysFromText(
        err instanceof Error ? err.message : String(err),
        resolved,
      );
      attempts.push({
        provider: entry.provider,
        model: entry.model,
        ok: false,
        reason: classified.reason,
        detail,
        durationMs,
      });
    }
  }

  const any429 = attempts.some((a) => a.status === 429 || a.reason === "rate_limit");
  const lastStatus = attempts.at(-1)?.status;
  const summary = attempts
    .map((a) => `${a.provider}(${a.status ?? a.reason ?? "err"})`)
    .join(" -> ");

  throw new AiGatewayFailoverError(
    any429 && attempts.every((a) => a.status === 429 || a.reason === "rate_limit")
      ? "RATE_LIMITED_PROVIDER"
      : "TRANSLATE_UNREACHABLE",
    `All configured AI providers failed: ${summary}`,
    attempts,
    lastStatus,
  );
}
