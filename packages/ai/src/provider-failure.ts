/**
 * provider-failure.ts — shared, provider-agnostic classification of *terminal*
 * upstream failures.
 *
 * Production incident this module exists for:
 *   - Gemini answered HTTP 400 with `FAILED_PRECONDITION`
 *     ("User location is not supported for the API use").
 *   - DeepSeek answered HTTP 402 with `insufficient_balance_error`.
 * Both were surfaced as generic `TRANSLATE_UNREACHABLE`, the stage kept retrying
 * the same provider until the 60 s job timeout instead of failing over.
 *
 * Those two shapes (plus hard auth failures and 404 model retirement) are
 * *deterministic*: retrying the same provider with the same credentials can
 * never succeed, so the caller must open that provider's circuit breaker
 * immediately and continue with the remaining configured providers.
 */

/** Deterministic, non-retryable failure kinds that must trigger immediate failover. */
export type ProviderFailureKind = "geo_blocked" | "insufficient_balance" | "unauthorized" | "model_unavailable";

const GEO_BLOCK_RE =
  /user location is not supported|location is not supported|not available in your (?:country|region|location)|unsupported (?:country|region|location)|geo[-_ ]?block|region(?:ally)? (?:blocked|restricted)|country (?:is )?not supported|FAILED_PRECONDITION.*(?:location|region|country)/i;

const BALANCE_RE =
  /insufficient[_ ]?(?:balance|funds|credit|quota_?balance)|insufficient_balance_error|insufficient user quota|exceeded your current quota|billing[_ ]?(?:hard[_ ]?limit|required|not[_ ]?active|issue)|payment required|account balance is too low|no credit(?:s)? remaining|credit balance is too low/i;

const AUTH_RE =
  /API_KEY_INVALID|API key not valid|API key expired|invalid api key|PERMISSION_DENIED|UNAUTHENTICATED|incorrect api key|authentication_error|invalid[_ ]api[_ ]key/i;

const MODEL_RE =
  /NOT_FOUND|is not found for API version|not supported for generateContent|does not support the requested|model_not_found|unknown model|invalid model/i;

function readDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (detail === undefined || detail === null) return "";
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

/**
 * Classifies an upstream failure. Returns `null` when the failure is potentially
 * transient (429, 5xx, network, timeout, malformed JSON, …) and therefore worth
 * retrying or handing to the next provider *without* tripping the breaker early.
 */
export function classifyTerminalProviderFailure(input: {
  httpStatus?: number;
  detail?: unknown;
  message?: string;
}): ProviderFailureKind | null {
  const status = input.httpStatus;
  const haystack = `${readDetail(input.detail)}\n${input.message ?? ""}`;

  // 402 Payment Required is unambiguous: the account cannot pay for this call.
  if (status === 402 || BALANCE_RE.test(haystack)) return "insufficient_balance";
  // 451 Unavailable For Legal Reasons / explicit geo wording.
  if (status === 451 || GEO_BLOCK_RE.test(haystack)) return "geo_blocked";
  // A 400 whose body says "location/region/country" is a geo precondition.
  if (status === 400 && /location|region|country/i.test(haystack)) return "geo_blocked";
  if (status === 401 || status === 403 || AUTH_RE.test(haystack)) return "unauthorized";
  if (status === 404 || MODEL_RE.test(haystack)) return "model_unavailable";
  return null;
}

/** True when the failure is deterministic and must not be retried on the same provider. */
export function isTerminalProviderFailure(input: {
  httpStatus?: number;
  detail?: unknown;
  message?: string;
}): boolean {
  return classifyTerminalProviderFailure(input) !== null;
}

/** Short, log-safe token used in the aggregated "all providers failed" summary. */
export function describeProviderFailure(
  kind: ProviderFailureKind,
  httpStatus?: number,
): string {
  switch (kind) {
    case "geo_blocked":
      return httpStatus ? `geo-blocked (${httpStatus})` : "geo-blocked";
    case "insufficient_balance":
      return httpStatus ? `insufficient balance (${httpStatus})` : "insufficient balance";
    case "unauthorized":
      return httpStatus ? `key rejected (${httpStatus})` : "key rejected";
    case "model_unavailable":
      return httpStatus ? `model unavailable (${httpStatus})` : "model unavailable";
  }
}

/**
 * Compact reason token for a provider attempt inside the aggregated failure
 * summary, e.g. `gemini: geo-blocked (400), groq: missing key`.
 */
export type ProviderAttemptFailure = {
  provider: string;
  kind: ProviderFailureKind | "missing_key" | "circuit_open" | "rate_limited" | "error";
  httpStatus?: number;
  note?: string;
};

export function describeAttemptFailure(attempt: ProviderAttemptFailure): string {
  const base =
    attempt.kind === "missing_key"
      ? "missing key"
      : attempt.kind === "circuit_open"
        ? "circuit open"
        : attempt.kind === "rate_limited"
          ? attempt.httpStatus ? `rate limited (${attempt.httpStatus})` : "rate limited"
          : attempt.kind === "error"
            ? attempt.note ?? "provider error"
            : describeProviderFailure(attempt.kind, attempt.httpStatus);
  return `${attempt.provider}: ${base}`;
}

/** `gemini: geo-blocked (400), deepseek: insufficient balance (402)` */
export function summarizeProviderFailures(attempts: readonly ProviderAttemptFailure[]): string {
  return attempts.map(describeAttemptFailure).join(", ");
}
