/**
 * key-pool.ts — dependency-free multi-key rotation pool with provider error
 * classification, retry-delay parsing, quota cooldowns and secret redaction.
 *
 * Extracted and decoupled from:
 *   - `server/gemini/keyPool.ts`        (key loading, rotation, cooldown state,
 *                                        Pacific daily reset, classification,
 *                                        maskApiKey / redactSecrets)
 *   - `server/gemini/resilientClient.ts`(how each classified category is acted
 *                                        upon: rotate key / blacklist model /
 *                                        network backoff / daily-reset wait, and
 *                                        the 5s-15s-30s-60s backoff schedule)
 *   - `server/utils/retry.ts`           (secret redaction + friendly error
 *                                        description, re-expressed as
 *                                        structured English error codes)
 *
 * Compatibility: TypeScript ^5.7, Node.js >= 20. SERVER-ONLY (imports
 * `node:crypto` and handles raw API keys — never bundle into client code).
 *
 * DECOUPLING PERFORMED (all removed, none re-introduced):
 *   - No `getConfig()` singleton, no `config.json` reads/writes.
 *   - No `DATA_DIR` / `process.cwd()` path assumptions.
 *   - No `key_usage.json` filesystem persistence. State lives in memory and can
 *     optionally be persisted through an INJECTED `KeyUsageStore` adapter
 *     (`createMemoryKeyUsageStore()` is the default; write your own with
 *     `node:fs/promises`, Redis, KV, etc.).
 *   - No `jobQueue.ts` JSON queue logic, no job status transitions.
 *   - No module-level mutable globals: everything is instance state on `KeyPool`,
 *     so several independent pools can coexist in one process.
 *   - No Burmese strings. All messages are English and every classification
 *     carries a stable machine-readable `code`.
 *   - `process.env` is only read by the OPTIONAL `resolveKeysFromEnv(env)`
 *     helper, which takes the env object as a parameter (defaults to
 *     `process.env`) and is never called implicitly.
 *   - Injectable clock (`config.now`) makes cooldown/reset logic deterministic
 *     under test without fake timers.
 */

import { createHash } from 'node:crypto';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LoadedApiKey {
  /** Stable pool-local id, e.g. `key_1`. */
  id: string;
  /** 1-based position in the pool (1..maxKeys). */
  index: number;
  /** Where the key came from, e.g. `GEMINI_API_KEYS[2]` or `config`. */
  source: string;
  /** The real secret. Never log or serialize this. */
  rawKey: string;
  /** Display-safe form, e.g. `****c3d4`. */
  masked: string;
  /** Truncated SHA-256; the stable identity used to key usage records. */
  fingerprint: string;
}

export interface KeyModelUsageMetrics {
  requests_today: number;
  last_throttled_at?: string;
  cooldown_until?: string;
  exhausted_until?: string;
}

export interface KeyUsageRecord {
  invalid: boolean;
  invalid_reason?: string;
  models: Record<string, KeyModelUsageMetrics>;
}

/** Serializable pool state handed to a `KeyUsageStore`. */
export interface KeyUsageState {
  version: number;
  /** Calendar date (in `timeZone`) the `requests_today` counters belong to. */
  quotaDate: string;
  keys: Record<string, KeyUsageRecord>;
}

export type KeyPoolEntryState = 'ok' | 'cooldown' | 'exhausted' | 'invalid';

export interface KeyModelUsageSummary {
  model: string;
  requests_today: number;
  last_throttled_at?: string;
  cooldown_until?: string;
  exhausted_until?: string;
  state: 'ok' | 'cooldown' | 'exhausted';
}

export interface ApiKeySummary {
  id: string;
  index: number;
  source: string;
  masked: string;
  state: KeyPoolEntryState;
  invalid: boolean;
  invalid_reason?: string;
  models: Record<string, KeyModelUsageSummary>;
  total_requests_today: number;
}

export interface KeyPoolSnapshot {
  keys: ApiKeySummary[];
  quotaDate: string;
  /** ISO timestamp of the next quota-counter reset (midnight in `timeZone`). */
  nextResetAt: string;
  allKeysInvalid: boolean;
}

export type MaybePromise<T> = T | Promise<T>;

/**
 * Injected persistence adapter. Replaces the source module's hardcoded
 * `DATA_DIR/key_usage.json` writes.
 */
export interface KeyUsageStore {
  load(): MaybePromise<KeyUsageState | null | undefined>;
  save(state: KeyUsageState): MaybePromise<void>;
}

export interface KeyPoolLogger {
  warn(message: string): void;
  info?(message: string): void;
}

export type ProviderErrorCategory =
  | 'invalid_key'
  | 'rate_limit_minute'
  | 'rate_limit_daily'
  | 'model_error'
  | 'timeout'
  | 'network'
  | 'fatal';

/** Stable, English, machine-readable error codes (replaces inline messages). */
export type ProviderErrorCode =
  | 'ERR_KEY_INVALID'
  | 'ERR_ALL_KEYS_INVALID'
  | 'ERR_RATE_LIMIT_MINUTE'
  | 'ERR_RATE_LIMIT_DAILY'
  | 'ERR_MODEL_NOT_FOUND'
  | 'ERR_REQUEST_TIMEOUT'
  | 'ERR_NETWORK'
  | 'ERR_PROVIDER_FATAL';

export interface ClassifiedProviderError {
  category: ProviderErrorCategory;
  code: ProviderErrorCode;
  httpStatus?: number;
  /** Seconds the provider told us to wait, when it said so. */
  retryDelaySec?: number;
  /** Redacted, English-only message safe to log and to surface in a UI. */
  message: string;
}

export type RetryAction =
  /** This key is unusable for this model right now; try the next key/model. */
  | 'rotate_key'
  /** The model itself is unavailable; skip it without retrying. */
  | 'blacklist_model'
  /** Transport-level failure; wait using the backoff schedule, then retry. */
  | 'backoff_network'
  /** Nothing is usable until the quota counters reset. */
  | 'wait_for_quota_reset'
  /** Application-level failure; do not retry. */
  | 'abort_fatal';

export interface RetryDecision {
  action: RetryAction;
  code: ProviderErrorCode;
  /** Cooldown applied to the key/model, when one was applied. */
  cooldownMs?: number;
  /** Suggested wait before the next attempt, in ms. */
  retryAfterMs?: number;
  /** Earliest ms epoch at which some key/model in the pool becomes usable. */
  wakeAtMs?: number;
  /** ISO form of `retryAfterMs`-from-now, for logging/UI. */
  retryAt?: string;
  message: string;
}

export interface KeyPoolConfig {
  /** Raw API keys. Duplicates are dropped; extra keys beyond `maxKeys` ignored. */
  keys?: string[];
  /** Pre-built entries (advanced; skips fingerprinting/masking). */
  entries?: LoadedApiKey[];
  /** Maximum pool size. Default 5 (same cap as the source module). */
  maxKeys?: number;
  /** Floor applied to any cooldown. Default 5_000 ms. */
  minCooldownMs?: number;
  /** Cooldown applied after a request timeout. Default 20_000 ms. */
  timeoutCooldownMs?: number;
  /** Used when a 429 carries no `retryDelay`. Default 60 s. */
  defaultRateLimitCooldownSec?: number;
  /** Lower clamp for a parsed `retryDelay`. Default 60 s. */
  minRateLimitCooldownSec?: number;
  /** Upper clamp for a parsed `retryDelay`. Default 600 s. */
  maxRateLimitCooldownSec?: number;
  /** IANA zone whose midnight resets the daily counters. Default PT. */
  timeZone?: string;
  /** Persistence adapter. Default: in-memory (no disk, no DATA_DIR). */
  store?: KeyUsageStore;
  /** Injectable clock (ms epoch). Default `Date.now`. */
  now?: () => number;
  /** Called after any state mutation. Replaces `setKeyPoolChangeListener`. */
  onChange?: () => void;
  /** Optional logger. Default: silent (a library should not print by itself). */
  logger?: KeyPoolLogger;
  /** Extra regexes whose matches are redacted from messages. */
  extraSecretPatterns?: RegExp[];
}

export interface DecideContext {
  keyId: string;
  modelId: string;
  /** 0-based count of network backoff cycles already spent. */
  networkAttempt?: number;
  /** Models the caller is willing to try, used to compute `wakeAtMs`. */
  modelsToTry?: string[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DEFAULT_MAX_POOL_KEYS = 5;
export const DEFAULT_MIN_COOLDOWN_MS = 5_000;
export const DEFAULT_TIMEOUT_COOLDOWN_MS = 20_000;
export const DEFAULT_RATE_LIMIT_COOLDOWN_SEC = 60;
export const MIN_RATE_LIMIT_COOLDOWN_SEC = 60;
export const MAX_RATE_LIMIT_COOLDOWN_SEC = 600;
export const DEFAULT_QUOTA_TIME_ZONE = 'America/Los_Angeles';

/** Network backoff schedule preserved from `resilientClient.ts`. */
export const NETWORK_BACKOFF_SCHEDULE_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000];

const NETWORK_CODE_REGEX =
  /^(ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_.*)$/i;

const NETWORK_MESSAGE_REGEX =
  /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|DNS|socket hang up|network|timed out|timeout|INTERNAL|BAD GATEWAY/i;

const TIMEOUT_MESSAGE_REGEX = /timed out|timeout|ETIMEDOUT/i;

const INVALID_KEY_REGEX =
  /API_KEY_INVALID|API key not valid|API key expired|invalid api key|PERMISSION_DENIED|UNAUTHENTICATED|SERVICE_DISABLED|API has not been used/i;

const MODEL_ERROR_REGEX =
  /NOT_FOUND|is not found for API version|not supported for generateContent|does not support the requested/i;

const RATE_LIMIT_REGEX = /RESOURCE_EXHAUSTED|quota exceeded|rate.?limit|too many requests/i;

const DAILY_QUOTA_REGEX = /PerDay|RequestsPerDay|GenerateRequestsPerDay|DayPerProject|\bdaily\b/i;

const UNAVAILABLE_REGEX = /SERVICE UNAVAILABLE|\bUNAVAILABLE\b|high demand|overloaded/i;

const HTTP_STATUS_REGEX = /\b(400|401|403|404|429|500|502|503|504)\b/;

const RETRY_DELAY_JSON_REGEX = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i;
const RETRY_DELAY_TEXT_REGEX = /retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)\s*s/i;

const GOOGLE_KEY_REGEX =
  /(?:AIza[0-9A-Za-z_-]{15,}|AQ\.[0-9A-Za-z_-]{12,}(?:\.[0-9A-Za-z_-]+)*)/g;
const OPENAI_STYLE_KEY_REGEX = /\bsk-[A-Za-z0-9_-]{16,}/g;
const GROQ_KEY_REGEX = /\bgsk_[A-Za-z0-9]{16,}/g;

// ---------------------------------------------------------------------------
// Pure helpers (no pool instance required)
// ---------------------------------------------------------------------------

export function sanitizeApiKeyValue(rawKey?: string | null): string {
  if (typeof rawKey !== 'string') return '';
  let cleaned = rawKey.replace(/\r/g, '').trim();
  const stripWrappingQuotes = (val: string): string => {
    let cur = val.trim();
    while (
      cur.length >= 2 &&
      ((cur.startsWith('"') && cur.endsWith('"')) ||
        (cur.startsWith("'") && cur.endsWith("'")))
    ) {
      cur = cur.slice(1, -1).trim();
    }
    return cur;
  };
  cleaned = stripWrappingQuotes(cleaned);
  cleaned = cleaned.replace(/^Bearer\s+/i, '');
  cleaned = stripWrappingQuotes(cleaned);
  return cleaned;
}

export function isGoogleApiKeyFormat(rawKey?: string | null): boolean {
  const cleaned = sanitizeApiKeyValue(rawKey);
  return (
    /^AIza[0-9A-Za-z_-]{15,}$/.test(cleaned) ||
    /^AQ\.[0-9A-Za-z_-]{12,}(?:\.[0-9A-Za-z_-]+)*$/.test(cleaned)
  );
}

export function maskApiKey(rawKey: string): string {
  const trimmed = sanitizeApiKeyValue(rawKey);
  if (trimmed.length <= 4) return '****';
  return `****${trimmed.slice(-4)}`;
}

export function hashKeyFingerprint(rawKey: string): string {
  return createHash('sha256').update(rawKey).digest('hex').slice(0, 16);
}

/**
 * Replace every known secret (and common provider key shapes) with a mask.
 * Standalone version: pass the raw keys you want covered. A `KeyPool` instance
 * supplies its own automatically via `pool.redact()`.
 */
export function redactSecrets(
  input: string,
  knownRawKeys: string[] = [],
  extraPatterns: RegExp[] = [],
): string {
  if (!input) return input;
  let out = input;

  for (const raw of knownRawKeys) {
    if (!raw) continue;
    const masked = maskApiKey(raw);
    out = out.split(raw).join(masked);
    const encoded = encodeURIComponent(raw);
    if (encoded && encoded !== raw) {
      out = out.split(encoded).join(masked);
    }
  }

  out = out
    .replace(GOOGLE_KEY_REGEX, '****[REDACTED]')
    .replace(OPENAI_STYLE_KEY_REGEX, '****[REDACTED]')
    .replace(GROQ_KEY_REGEX, '****[REDACTED]')
    // Error messages sometimes include Authorization headers verbatim.
    .replace(/\bBearer\s+[A-Za-z0-9._~+/%=-]{8,}/gi, 'Bearer ****[REDACTED]')
    // Scrub URL/query and form-encoded credential fields, including encoded key shapes.
    .replace(/([?&;](?:key|api[_-]?key|token|access[_-]?token)=)([^&#;\s]+)/gi, (_match, prefix: string, value: string) => {
      let decoded = value;
      try { decoded = decodeURIComponent(value.replace(/\+/g, "%20")); } catch { /* keep encoded */ }
      const redacted = decoded
        .replace(GOOGLE_KEY_REGEX, '****[REDACTED]')
        .replace(OPENAI_STYLE_KEY_REGEX, '****[REDACTED]')
        .replace(GROQ_KEY_REGEX, '****[REDACTED]');
      return `${prefix}${redacted === decoded ? "****[REDACTED]" : encodeURIComponent(redacted)}`;
    });

  for (const pattern of extraPatterns) {
    out = out.replace(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`), '****[REDACTED]');
  }

  return out;
}

interface QuotaZoneParts {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
  second: number;
}

const ZONE_FORMAT_OPTIONS = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
} as const;

/** Zones that could not be constructed on this runtime (e.g. small-ICU builds). */
const unusableZones = new Set<string>();

function getZoneParts(date: Date, timeZone: string): QuotaZoneParts {
  // Official Node 20 builds ship full ICU, but slim/distro builds can be
  // small-ICU, where any non-UTC `timeZone` throws. Degrade to UTC instead of
  // taking the whole pool down.
  const zone = unusableZones.has(timeZone) ? 'UTC' : timeZone;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { ...ZONE_FORMAT_OPTIONS, timeZone: zone }).formatToParts(date);
  } catch {
    unusableZones.add(timeZone);
    parts = new Intl.DateTimeFormat('en-US', { ...ZONE_FORMAT_OPTIONS, timeZone: 'UTC' }).formatToParts(date);
  }

  const get = (type: string): string => {
    for (const p of parts) {
      if (p.type === type) return p.value;
    }
    return '0';
  };

  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
    second: Number(get('second')),
  };
}

/**
 * Calendar date string (`YYYY-MM-DD`) in `timeZone`. Provider free-tier quotas
 * reset on a provider-local day, which for Google is US Pacific.
 */
export function getQuotaDateStr(
  date: Date = new Date(),
  timeZone: string = DEFAULT_QUOTA_TIME_ZONE,
): string {
  const p = getZoneParts(date, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * Next midnight in `timeZone`, converging correctly across DST transitions
 * (loop preserved verbatim from the source module).
 */
export function getNextQuotaResetDate(
  now: Date = new Date(),
  timeZone: string = DEFAULT_QUOTA_TIME_ZONE,
): Date {
  const cur = getZoneParts(now, timeZone);
  const elapsedSec = cur.hour * 3600 + cur.minute * 60 + cur.second;
  let candidateMs =
    Math.floor(now.getTime() / 1000) * 1000 + Math.max(1, 86400 - elapsedSec) * 1000;

  for (let i = 0; i < 3; i++) {
    const p = getZoneParts(new Date(candidateMs), timeZone);
    if (p.hour === 0 && p.minute === 0 && p.second === 0) {
      break;
    }
    const diffHours = p.hour >= 12 ? 24 - p.hour : -p.hour;
    candidateMs += diffHours * 3600_000 - p.minute * 60_000 - p.second * 1000;
  }

  if (candidateMs <= now.getTime()) {
    candidateMs += 86400 * 1000;
  }
  return new Date(candidateMs);
}

/** Source-compatible aliases (the source module named these after Pacific). */
export const getPacificDateStr = getQuotaDateStr;
export const getNextMidnightPacificDate = getNextQuotaResetDate;

/** Backoff delay for a 0-based network attempt index. */
export function getNetworkBackoffMs(attempt: number): number {
  const last =
    NETWORK_BACKOFF_SCHEDULE_MS[NETWORK_BACKOFF_SCHEDULE_MS.length - 1] ?? 60_000;
  const idx = Math.max(0, Math.min(Math.floor(attempt), NETWORK_BACKOFF_SCHEDULE_MS.length - 1));
  return NETWORK_BACKOFF_SCHEDULE_MS[idx] ?? last;
}

/**
 * OPTIONAL convenience loader. Reads nothing implicitly: pass the env record
 * you want used. Mirrors the source module's precedence:
 *   `GEMINI_API_KEYS` (comma list) > `GEMINI_API_KEY_1..maxKeys` > `GEMINI_API_KEY`
 */
export function resolveKeysFromEnv(
  env: Record<string, string | undefined> = (typeof process !== 'undefined' ? process.env : {}),
  maxKeys: number = DEFAULT_MAX_POOL_KEYS,
): LoadedApiKey[] {
  const rawList: Array<{ raw: string; source: string }> = [];
  const cap = Math.max(1, Math.floor(maxKeys));

  const commaKeys = sanitizeApiKeyValue(env.GEMINI_API_KEYS);
  if (commaKeys) {
    const parts = commaKeys
      .split(',')
      .map((s) => sanitizeApiKeyValue(s))
      .filter(Boolean);
    parts.forEach((raw, idx) => {
      rawList.push({ raw, source: `GEMINI_API_KEYS[${idx + 1}]` });
    });
  } else {
    for (let i = 1; i <= cap; i++) {
      const val = sanitizeApiKeyValue(env[`GEMINI_API_KEY_${i}`]);
      if (val) {
        rawList.push({ raw: val, source: `GEMINI_API_KEY_${i}` });
      }
    }
    if (rawList.length === 0) {
      const single = sanitizeApiKeyValue(env.GEMINI_API_KEY) || sanitizeApiKeyValue(env.GOOGLE_API_KEY);
      if (single) {
        rawList.push({
          raw: single,
          source: sanitizeApiKeyValue(env.GEMINI_API_KEY) ? 'GEMINI_API_KEY' : 'GOOGLE_API_KEY',
        });
      }
    }
  }

  return buildKeyEntries(rawList, cap);
}

function buildKeyEntries(
  rawList: Array<{ raw: string; source: string }>,
  maxKeys: number,
): LoadedApiKey[] {
  const seen = new Set<string>();
  const resolved: LoadedApiKey[] = [];
  for (const item of rawList) {
    const raw = sanitizeApiKeyValue(item.raw);
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    const index = resolved.length + 1;
    resolved.push({
      id: `key_${index}`,
      index,
      source: item.source,
      rawKey: raw,
      masked: maskApiKey(raw),
      fingerprint: hashKeyFingerprint(raw),
    });
    if (resolved.length >= maxKeys) break;
  }
  return resolved;
}

/** Default store: keeps state in this process only. No disk, no DATA_DIR. */
export function createMemoryKeyUsageStore(initial?: KeyUsageState | null): KeyUsageStore {
  let state: KeyUsageState | null = initial ? cloneState(initial) : null;
  return {
    load: () => (state ? cloneState(state) : null),
    save: (next: KeyUsageState) => {
      state = cloneState(next);
    },
  };
}

function cloneState(state: KeyUsageState): KeyUsageState {
  const keys: Record<string, KeyUsageRecord> = {};
  for (const [fp, rec] of Object.entries(state.keys ?? {})) {
    const models: Record<string, KeyModelUsageMetrics> = {};
    for (const [modelId, m] of Object.entries(rec?.models ?? {})) {
      models[modelId] = { ...m };
    }
    keys[fp] = { invalid: Boolean(rec?.invalid), invalid_reason: rec?.invalid_reason, models };
  }
  return { version: state.version ?? 1, quotaDate: state.quotaDate, keys };
}

/**
 * Classify a provider/network error into a category + structured code,
 * extracting any `retryDelay` the provider reported.
 *
 * `redact` lets a `KeyPool` inject its own secret list; standalone callers get
 * pattern-based redaction only.
 */
export function classifyProviderError(
  err: unknown,
  redact: (input: string) => string = (s) => redactSecrets(s),
): ClassifiedProviderError {
  const rawObj = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const rawMsg = err instanceof Error ? err.message : String(err ?? '');
  const message = redact(rawMsg);

  const codeProp = rawObj?.code ? String(rawObj.code) : '';
  const statusProp =
    typeof rawObj?.status === 'number'
      ? rawObj.status
      : typeof rawObj?.statusCode === 'number'
        ? rawObj.statusCode
        : undefined;

  let detectedStatus = statusProp;
  if (!detectedStatus) {
    const codeMatch = HTTP_STATUS_REGEX.exec(message);
    if (codeMatch?.[1]) {
      detectedStatus = Number(codeMatch[1]);
    }
  }

  // 1. Invalid key / auth failures (401 / 403 / API_KEY_INVALID)
  if (detectedStatus === 401 || detectedStatus === 403 || INVALID_KEY_REGEX.test(message)) {
    return {
      category: 'invalid_key',
      code: 'ERR_KEY_INVALID',
      httpStatus: detectedStatus ?? 403,
      message: 'API key rejected by the provider (authentication failed).',
    };
  }

  // 2. Rate limits / quota exhaustion / 503 high-demand
  const is503 = detectedStatus === 503 || UNAVAILABLE_REGEX.test(message);

  if (detectedStatus === 429 || is503 || RATE_LIMIT_REGEX.test(message)) {
    const isDaily = !is503 && DAILY_QUOTA_REGEX.test(message);
    if (isDaily) {
      return {
        category: 'rate_limit_daily',
        code: 'ERR_RATE_LIMIT_DAILY',
        httpStatus: 429,
        message: 'Daily provider quota exhausted for this key and model.',
      };
    }

    const delayJsonMatch = RETRY_DELAY_JSON_REGEX.exec(message);
    const delayTextMatch = RETRY_DELAY_TEXT_REGEX.exec(message);
    const matchedNum = delayJsonMatch?.[1] ?? delayTextMatch?.[1];
    let retryDelaySec: number | undefined;
    if (matchedNum) {
      const parsed = Math.ceil(Number.parseFloat(matchedNum));
      if (Number.isFinite(parsed) && parsed > 0) {
        retryDelaySec = Math.min(MAX_RATE_LIMIT_COOLDOWN_SEC, Math.max(MIN_RATE_LIMIT_COOLDOWN_SEC, parsed));
      }
    }

    return {
      category: 'rate_limit_minute',
      code: 'ERR_RATE_LIMIT_MINUTE',
      httpStatus: detectedStatus ?? (is503 ? 503 : 429),
      retryDelaySec: retryDelaySec ?? DEFAULT_RATE_LIMIT_COOLDOWN_SEC,
      message: retryDelaySec
        ? `Provider rate limit reached; retry requested after ${retryDelaySec}s.`
        : 'Provider rate limit reached.',
    };
  }

  // 3. Model not found / unsupported (404)
  if (detectedStatus === 404 || MODEL_ERROR_REGEX.test(message)) {
    return {
      category: 'model_error',
      code: 'ERR_MODEL_NOT_FOUND',
      httpStatus: detectedStatus ?? 404,
      message: 'Requested model is not available for this API key or version.',
    };
  }

  // 4/5. Transport-level failures. The source module folded timeouts into the
  // `network` category and re-detected them by message in the caller; here they
  // are split into two explicit categories so callers do not need regexes.
  const looksLikeNetwork =
    NETWORK_CODE_REGEX.test(codeProp) ||
    detectedStatus === 500 ||
    detectedStatus === 502 ||
    detectedStatus === 504 ||
    NETWORK_MESSAGE_REGEX.test(message);

  const errName = err instanceof Error ? err.name : '';
  const explicitTimeout =
    codeProp.toUpperCase() === 'ETIMEDOUT' ||
    errName === 'TimeoutError' ||
    errName === 'AbortError' ||
    /^ABORT_ERR$/i.test(codeProp) ||
    /^AbortError$/i.test(codeProp) ||
    /request timeout after \d+\s*s/i.test(message);

  // Message-level refinement, folded in from the source caller: resilientClient
  // re-tested a `network` classification with /timed out|timeout|ETIMEDOUT/i and
  // treated a hit as an attempt timeout (20 s per-key cooldown, then rotate).
  // Exposing it as a category means callers no longer need that regex.
  const messageTimeout = looksLikeNetwork && TIMEOUT_MESSAGE_REGEX.test(message);

  if (explicitTimeout || messageTimeout) {
    return {
      category: 'timeout',
      code: 'ERR_REQUEST_TIMEOUT',
      httpStatus: detectedStatus,
      message: 'Provider request timed out.',
    };
  }

  if (looksLikeNetwork) {
    return {
      category: 'network',
      code: 'ERR_NETWORK',
      httpStatus: detectedStatus,
      message: 'Network or transient transport error while contacting the provider.',
    };
  }

  // 6. Application-level failure (bad request/schema). Do not retry.
  return {
    category: 'fatal',
    code: 'ERR_PROVIDER_FATAL',
    httpStatus: detectedStatus,
    message: message || 'Provider request failed.',
  };
}

// ---------------------------------------------------------------------------
// KeyPool
// ---------------------------------------------------------------------------

export class KeyPool {
  private readonly entries: LoadedApiKey[];
  private readonly maxKeys: number;
  private readonly minCooldownMs: number;
  private readonly timeoutCooldownMs: number;
  private readonly defaultRateLimitCooldownSec: number;
  private readonly minRateLimitCooldownSec: number;
  private readonly maxRateLimitCooldownSec: number;
  private readonly timeZone: string;
  private readonly store: KeyUsageStore;
  private readonly clock: () => number;
  private readonly logger: KeyPoolLogger | null;
  private readonly extraSecretPatterns: RegExp[];
  private readonly sessionBlacklistedModels = new Set<string>();

  private state: KeyUsageState;
  private roundRobinCursor = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private changeListener: (() => void) | null;

  constructor(config: KeyPoolConfig = {}) {
    this.maxKeys = Math.max(1, Math.floor(config.maxKeys ?? DEFAULT_MAX_POOL_KEYS));
    this.minCooldownMs = Math.max(0, config.minCooldownMs ?? DEFAULT_MIN_COOLDOWN_MS);
    this.timeoutCooldownMs = Math.max(0, config.timeoutCooldownMs ?? DEFAULT_TIMEOUT_COOLDOWN_MS);
    this.defaultRateLimitCooldownSec = Math.max(
      1,
      config.defaultRateLimitCooldownSec ?? DEFAULT_RATE_LIMIT_COOLDOWN_SEC,
    );
    this.minRateLimitCooldownSec = Math.max(
      1,
      config.minRateLimitCooldownSec ?? MIN_RATE_LIMIT_COOLDOWN_SEC,
    );
    this.maxRateLimitCooldownSec = Math.max(
      this.minRateLimitCooldownSec,
      config.maxRateLimitCooldownSec ?? MAX_RATE_LIMIT_COOLDOWN_SEC,
    );
    this.timeZone = config.timeZone?.trim() || DEFAULT_QUOTA_TIME_ZONE;
    this.store = config.store ?? createMemoryKeyUsageStore();
    this.clock = config.now ?? (() => Date.now());
    this.logger = config.logger ?? null;
    this.changeListener = config.onChange ?? null;
    this.extraSecretPatterns = config.extraSecretPatterns ?? [];

    if (config.entries && config.entries.length > 0) {
      this.entries = config.entries.slice(0, this.maxKeys).map((e, i) => ({
        ...e,
        index: e.index || i + 1,
        id: e.id || `key_${i + 1}`,
        masked: e.masked || maskApiKey(e.rawKey),
        fingerprint: e.fingerprint || hashKeyFingerprint(e.rawKey),
      }));
    } else {
      this.entries = buildKeyEntries(
        (config.keys ?? []).map((raw, idx) => ({ raw, source: `config.keys[${idx + 1}]` })),
        this.maxKeys,
      );
    }

    this.state = {
      version: 1,
      quotaDate: getQuotaDateStr(new Date(this.clock()), this.timeZone),
      keys: {},
    };
  }

  // -- lifecycle -----------------------------------------------------------

  /**
   * Load persisted state (if the injected store has any) and normalize it.
   * Replaces `initKeyPoolAtStartup(dataDir)`. Safe to call more than once.
   */
  async hydrate(): Promise<LoadedApiKey[]> {
    try {
      const loaded = await this.store.load();
      if (loaded && typeof loaded === 'object' && loaded.keys) {
        this.state = {
          version: 1,
          // Accept the legacy `ptDate` field name for wire compatibility.
          quotaDate:
            loaded.quotaDate ??
            (loaded as unknown as { ptDate?: string }).ptDate ??
            getQuotaDateStr(new Date(this.clock()), this.timeZone),
          keys: loaded.keys,
        };
      }
    } catch {
      // Corrupt or unavailable store: start from a clean in-memory state.
    }

    // Clear prior invalid flags on a fresh start so replaced/re-enabled keys
    // are re-tested cleanly (behaviour preserved from the source module).
    for (const k of this.entries) {
      const rec = this.ensureKeyRecord(k.fingerprint);
      rec.invalid = false;
      delete rec.invalid_reason;
    }

    this.sessionBlacklistedModels.clear();
    this.roundRobinCursor = 0;
    this.normalizeExpirations(this.clock());
    await this.flush();
    return this.getKeys();
  }

  /** Force the pending state write to settle. Useful in tests and on shutdown. */
  async flush(): Promise<void> {
    await this.writeChain;
  }

  setChangeListener(cb: (() => void) | null): void {
    this.changeListener = cb;
  }

  // -- read-only accessors -------------------------------------------------

  getKeys(): LoadedApiKey[] {
    return this.entries.map((k) => ({ ...k }));
  }

  getKeyById(keyId: string): LoadedApiKey | undefined {
    return this.entries.find((k) => k.id === keyId);
  }

  get size(): number {
    return this.entries.length;
  }

  get configuredTimeZone(): string {
    return this.timeZone;
  }

  isModelBlacklistedForSession(modelId: string): boolean {
    return this.sessionBlacklistedModels.has(modelId);
  }

  blacklistModelForSession(modelId: string): void {
    this.sessionBlacklistedModels.add(modelId);
  }

  /** Redact this pool's keys (plus common provider key shapes) from a string. */
  redact(input: string): string {
    return redactSecrets(
      input,
      this.entries.map((k) => k.rawKey),
      this.extraSecretPatterns,
    );
  }

  // -- selection -----------------------------------------------------------

  /**
   * Round-robin pick of a key that is valid and not cooling down / exhausted
   * for `modelId`. Returns null when nothing is usable right now.
   */
  pickKeyForModel(modelId: string, nowMs: number = this.clock()): LoadedApiKey | null {
    if (this.normalizeExpirations(nowMs)) {
      this.persist();
    }
    if (this.sessionBlacklistedModels.has(modelId)) return null;

    const total = this.entries.length;
    if (total === 0) return null;

    const start = this.roundRobinCursor % total;
    for (let offset = 0; offset < total; offset += 1) {
      const idx = (start + offset) % total;
      const key = this.entries[idx];
      if (!key) continue;
      const rec = this.ensureKeyRecord(key.fingerprint);
      if (rec.invalid) continue;
      const m = rec.models[modelId];
      if (m) {
        const coolUntil = m.cooldown_until ? Date.parse(m.cooldown_until) : 0;
        const exUntil = m.exhausted_until ? Date.parse(m.exhausted_until) : 0;
        if (coolUntil > nowMs || exUntil > nowMs) {
          continue;
        }
      }
      this.roundRobinCursor = (idx + 1) % total;
      return { ...key };
    }
    return null;
  }

  pickFirstValidKey(): LoadedApiKey | null {
    for (const key of this.entries) {
      const rec = this.ensureKeyRecord(key.fingerprint);
      if (!rec.invalid) return { ...key };
    }
    return null;
  }

  areAllKeysInvalid(): boolean {
    if (this.entries.length === 0) return false;
    return this.entries.every((k) => Boolean(this.ensureKeyRecord(k.fingerprint).invalid));
  }

  // -- mutations -----------------------------------------------------------

  recordKeyModelRequest(keyId: string, modelId: string): void {
    const key = this.getKeyById(keyId);
    if (!key) return;
    this.normalizeExpirations(this.clock());
    const m = this.ensureModelRecord(key.fingerprint, modelId);
    m.requests_today += 1;
    this.persist();
    this.notify();
  }

  /** Apply a short cooldown (429 minute quota, timeout, ...). Returns ISO until. */
  markKeyCooldown(keyId: string, modelId: string, durationMs: number): string {
    const untilIso = new Date(this.clock() + Math.max(this.minCooldownMs, durationMs)).toISOString();
    const key = this.getKeyById(keyId);
    if (!key) return untilIso;
    this.normalizeExpirations(this.clock());
    const m = this.ensureModelRecord(key.fingerprint, modelId);
    m.last_throttled_at = new Date(this.clock()).toISOString();
    m.cooldown_until = untilIso;
    this.persist();
    this.notify();
    return untilIso;
  }

  /** Block key+model until the next quota reset in `timeZone`. Returns ISO. */
  markKeyExhaustedDaily(keyId: string, modelId: string): string {
    const resetIso = getNextQuotaResetDate(new Date(this.clock()), this.timeZone).toISOString();
    const key = this.getKeyById(keyId);
    if (!key) return resetIso;
    this.normalizeExpirations(this.clock());
    const m = this.ensureModelRecord(key.fingerprint, modelId);
    m.last_throttled_at = new Date(this.clock()).toISOString();
    m.exhausted_until = resetIso;
    delete m.cooldown_until;
    this.persist();
    this.notify();
    return resetIso;
  }

  markKeyInvalid(keyId: string, reason: string): void {
    const key = this.getKeyById(keyId);
    if (!key) return;
    const rec = this.ensureKeyRecord(key.fingerprint);
    rec.invalid = true;
    rec.invalid_reason = this.redact(reason);
    this.persist();
    this.notify();
  }

  /** "Retry now" button semantics: drop short cooldowns, keep daily exhaustion. */
  clearCooldownsForRetryNow(): void {
    const nowMs = this.clock();
    let changed = this.normalizeExpirations(nowMs);
    for (const key of this.entries) {
      const rec = this.ensureKeyRecord(key.fingerprint);
      for (const m of Object.values(rec.models)) {
        if (m.cooldown_until) {
          delete m.cooldown_until;
          changed = true;
        }
      }
    }
    if (changed) {
      this.persist();
      this.notify();
    }
  }

  /** Reset all usage/cooldown/invalid state (handy in tests and admin flows). */
  resetState(): void {
    this.state = {
      version: 1,
      quotaDate: getQuotaDateStr(new Date(this.clock()), this.timeZone),
      keys: {},
    };
    this.sessionBlacklistedModels.clear();
    this.roundRobinCursor = 0;
    this.persist();
    this.notify();
  }

  /**
   * Earliest ms epoch at which some key is usable for one of `modelsToTry`.
   * Returns `nowMs` when something is immediately available, otherwise the next
   * quota reset when every key is blocked indefinitely.
   */
  getEarliestWakeTimeMs(modelsToTry: string[], nowMs: number = this.clock()): number {
    this.normalizeExpirations(nowMs);
    const fallbackResetMs = getNextQuotaResetDate(new Date(nowMs), this.timeZone).getTime();
    let earliest = Infinity;

    for (const key of this.entries) {
      const rec = this.ensureKeyRecord(key.fingerprint);
      if (rec.invalid) continue;
      for (const modelId of modelsToTry) {
        if (this.sessionBlacklistedModels.has(modelId)) continue;
        const m = rec.models[modelId];
        if (!m) {
          return nowMs;
        }
        const cool = m.cooldown_until ? Date.parse(m.cooldown_until) : 0;
        const ex = m.exhausted_until ? Date.parse(m.exhausted_until) : 0;
        const blockedUntil = Math.max(cool, ex);
        if (blockedUntil <= nowMs) {
          return nowMs;
        }
        if (blockedUntil < earliest) {
          earliest = blockedUntil;
        }
      }
    }

    return Number.isFinite(earliest) ? earliest : fallbackResetMs;
  }

  getSnapshot(nowMs: number = this.clock()): KeyPoolSnapshot {
    if (this.normalizeExpirations(nowMs)) {
      this.persist();
    }

    const nextResetAt = getNextQuotaResetDate(new Date(nowMs), this.timeZone).toISOString();
    const keys: ApiKeySummary[] = this.entries.map((k) => {
      const rec = this.ensureKeyRecord(k.fingerprint);
      const modelsOut: Record<string, KeyModelUsageSummary> = {};
      let totalReq = 0;
      let hasOkModel = false;
      let hasCooldownModel = false;
      let hasExhaustedModel = false;

      for (const [modelId, m] of Object.entries(rec.models)) {
        totalReq += m.requests_today || 0;
        const cool = m.cooldown_until ? Date.parse(m.cooldown_until) : 0;
        const ex = m.exhausted_until ? Date.parse(m.exhausted_until) : 0;
        const mState: 'ok' | 'cooldown' | 'exhausted' =
          ex > nowMs ? 'exhausted' : cool > nowMs ? 'cooldown' : 'ok';

        if (mState === 'ok') hasOkModel = true;
        else if (mState === 'cooldown') hasCooldownModel = true;
        else hasExhaustedModel = true;

        modelsOut[modelId] = {
          model: modelId,
          requests_today: m.requests_today || 0,
          last_throttled_at: m.last_throttled_at,
          cooldown_until: m.cooldown_until,
          exhausted_until: m.exhausted_until,
          state: mState,
        };
      }

      let summaryState: KeyPoolEntryState = 'ok';
      if (rec.invalid) {
        summaryState = 'invalid';
      } else if (Object.keys(modelsOut).length > 0 && !hasOkModel) {
        summaryState = hasCooldownModel ? 'cooldown' : hasExhaustedModel ? 'exhausted' : 'ok';
      }

      return {
        id: k.id,
        index: k.index,
        source: k.source,
        masked: k.masked,
        state: summaryState,
        invalid: rec.invalid,
        invalid_reason: rec.invalid_reason,
        models: modelsOut,
        total_requests_today: totalReq,
      };
    });

    return {
      keys,
      quotaDate: this.state.quotaDate,
      nextResetAt,
      allKeysInvalid: this.areAllKeysInvalid(),
    };
  }

  // -- classification + retry policy ---------------------------------------

  classify(err: unknown): ClassifiedProviderError {
    return classifyProviderError(err, (s) => this.redact(s));
  }

  /**
   * Classify an error AND apply the pool side effects, returning what the caller
   * should do next. This is the retry policy that lived inline in
   * `resilientClient.ts`, expressed as a pure-ish decision (plus state updates).
   */
  decide(err: unknown, ctx: DecideContext): RetryDecision {
    const classified: ClassifiedProviderError =
      err && typeof err === 'object' && 'category' in (err as Record<string, unknown>)
        ? (err as ClassifiedProviderError)
        : this.classify(err);

    const nowMs = this.clock();
    const models = ctx.modelsToTry ?? [ctx.modelId];

    switch (classified.category) {
      case 'invalid_key': {
        this.markKeyInvalid(ctx.keyId, classified.message);
        this.logger?.warn(
          `[KeyPool] Rotating key: ${this.maskedFor(ctx.keyId)} rejected (${classified.httpStatus ?? 403}); marked invalid.`,
        );
        return {
          action: this.pickKeyForModel(ctx.modelId, nowMs) ? 'rotate_key' : 'wait_for_quota_reset',
          code: classified.code,
          message: classified.message,
        };
      }

      case 'rate_limit_minute': {
        const delaySec = Math.min(
          this.maxRateLimitCooldownSec,
          Math.max(
            this.minRateLimitCooldownSec,
            Math.round(classified.retryDelaySec ?? this.defaultRateLimitCooldownSec),
          ),
        );
        const cooldownMs = delaySec * 1000;
        this.markKeyCooldown(ctx.keyId, ctx.modelId, cooldownMs);
        this.logger?.warn(
          `[KeyPool] Rotating key: ${classified.httpStatus ?? 429} on ${this.maskedFor(ctx.keyId)} model=${ctx.modelId}; cooldown=${delaySec}s.`,
        );
        const retryAfterMs = Math.max(0, this.getEarliestWakeTimeMs(models, nowMs) - nowMs);
        const nextKey = this.pickKeyForModel(ctx.modelId, nowMs);
        return {
          // Another key/model is usable immediately -> rotate. Otherwise the
          // caller should wait out the cooldown rather than spin.
          action: nextKey ? 'rotate_key' : 'wait_for_quota_reset',
          code: classified.code,
          cooldownMs,
          retryAfterMs,
          wakeAtMs: nowMs + retryAfterMs,
          retryAt: new Date(nowMs + retryAfterMs).toISOString(),
          message: classified.message,
        };
      }

      case 'rate_limit_daily': {
        const resetIso = this.markKeyExhaustedDaily(ctx.keyId, ctx.modelId);
        this.logger?.warn(
          `[KeyPool] Rotating key: daily quota exhausted for ${this.maskedFor(ctx.keyId)} on ${ctx.modelId} until ${resetIso}.`,
        );
        const resetMs = Date.parse(resetIso);
        const wakeAtMs = this.getEarliestWakeTimeMs(models, nowMs);
        const retryAfterMs = Math.max(0, wakeAtMs - nowMs);
        return {
          action: retryAfterMs === 0 ? 'rotate_key' : 'wait_for_quota_reset',
          code: classified.code,
          retryAfterMs,
          wakeAtMs,
          retryAt: new Date(nowMs + retryAfterMs).toISOString(),
          message: `${classified.message} Resets at ${resetIso}.`,
        };
      }

      case 'model_error': {
        this.blacklistModelForSession(ctx.modelId);
        this.logger?.warn(
          `[KeyPool] Model ${ctx.modelId} unavailable (${classified.httpStatus ?? 404}); blacklisted for this session.`,
        );
        return {
          action: 'blacklist_model',
          code: classified.code,
          message: classified.message,
        };
      }

      case 'timeout': {
        const cooldownMs = Math.max(this.minCooldownMs, this.timeoutCooldownMs);
        this.markKeyCooldown(ctx.keyId, ctx.modelId, cooldownMs);
        this.logger?.warn(
          `[KeyPool] Rotating key: request timed out on ${this.maskedFor(ctx.keyId)} model=${ctx.modelId}; cooldown=${Math.round(cooldownMs / 1000)}s.`,
        );
        return {
          action: 'rotate_key',
          code: classified.code,
          cooldownMs,
          message: classified.message,
        };
      }

      case 'network': {
        const attempt = Math.max(0, Math.floor(ctx.networkAttempt ?? 0));
        const retryAfterMs = getNetworkBackoffMs(attempt);
        this.logger?.warn(
          `[KeyPool] Network error on ${this.maskedFor(ctx.keyId)}; backing off ${retryAfterMs / 1000}s (attempt ${attempt + 1}).`,
        );
        return {
          action: 'backoff_network',
          code: classified.code,
          retryAfterMs,
          retryAt: new Date(nowMs + retryAfterMs).toISOString(),
          message: classified.message,
        };
      }

      case 'fatal':
      default: {
        return {
          action: 'abort_fatal',
          code: classified.code,
          message: classified.message,
        };
      }
    }
  }

  /**
   * Convenience guard for the "every key is unusable" case that the source
   * module expressed with a hardcoded Burmese message.
   */
  describeAllKeysInvalid(): { code: ProviderErrorCode; message: string } {
    return {
      code: 'ERR_ALL_KEYS_INVALID',
      message:
        'All configured API keys were rejected (401/403). Check the API key settings.',
    };
  }

  // -- internals -----------------------------------------------------------

  private maskedFor(keyId: string): string {
    return this.getKeyById(keyId)?.masked ?? keyId;
  }

  private notify(): void {
    if (!this.changeListener) return;
    try {
      this.changeListener();
    } catch {
      // A failing listener must never break pool bookkeeping.
    }
  }

  private ensureKeyRecord(fingerprint: string): KeyUsageRecord {
    const existing = this.state.keys[fingerprint];
    if (existing) return existing;
    const created: KeyUsageRecord = { invalid: false, models: {} };
    this.state.keys[fingerprint] = created;
    return created;
  }

  private ensureModelRecord(fingerprint: string, modelId: string): KeyModelUsageMetrics {
    const keyRec = this.ensureKeyRecord(fingerprint);
    const existing = keyRec.models[modelId];
    if (existing) return existing;
    const created: KeyModelUsageMetrics = { requests_today: 0 };
    keyRec.models[modelId] = created;
    return created;
  }

  /**
   * Roll the daily counters over when the quota date changes in `timeZone`, and
   * drop expired cooldown/exhaustion markers. Returns true when anything changed.
   */
  private normalizeExpirations(nowMs: number): boolean {
    let changed = false;
    const todayInZone = getQuotaDateStr(new Date(nowMs), this.timeZone);

    if (this.state.quotaDate !== todayInZone) {
      this.state.quotaDate = todayInZone;
      for (const rec of Object.values(this.state.keys)) {
        for (const m of Object.values(rec.models)) {
          m.requests_today = 0;
          delete m.last_throttled_at;
          delete m.cooldown_until;
          delete m.exhausted_until;
        }
      }
      changed = true;
    }

    for (const rec of Object.values(this.state.keys)) {
      for (const m of Object.values(rec.models)) {
        if (m.cooldown_until) {
          const ts = Date.parse(m.cooldown_until);
          if (!Number.isFinite(ts) || ts <= nowMs) {
            delete m.cooldown_until;
            changed = true;
          }
        }
        if (m.exhausted_until) {
          const ts = Date.parse(m.exhausted_until);
          if (!Number.isFinite(ts) || ts <= nowMs) {
            delete m.exhausted_until;
            changed = true;
          }
        }
      }
    }

    return changed;
  }

  /** Serialized async write to the injected store (replaces the fs write lock). */
  private persist(): void {
    const snapshot = cloneState(this.state);
    const prev = this.writeChain;
    let release: () => void = () => {};
    this.writeChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    void prev
      .then(async () => {
        await this.store.save(snapshot);
      })
      .catch((err: unknown) => {
        this.logger?.warn(
          `[KeyPool] Failed to persist usage state: ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        release();
      });
  }
}

/** Small factory for callers that prefer a function over `new`. */
export function createKeyPool(config: KeyPoolConfig = {}): KeyPool {
  return new KeyPool(config);
}

/**
 * Structured, English-only replacement for the source `describeFriendlyApiError`.
 * Returns a stable code plus a short human message; no locale-specific patterns.
 */
export function describeApiError(err: unknown): {
  code: ProviderErrorCode;
  message: string;
} {
  const classified = classifyProviderError(err);
  return { code: classified.code, message: classified.message };
}

/**
 * True for errors that should never be retried (bad credentials or a model that
 * does not exist). Structured replacement for the source
 * `isNonRetryableAuthOrConfigError`, whose regex included Burmese literals.
 */
export function isNonRetryableError(err: unknown): boolean {
  const { category } = classifyProviderError(err);
  return category === 'invalid_key' || category === 'model_error';
}
