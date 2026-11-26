/**
 * Sliding-window rate limiter (plan §7.1 / ADR 0002).
 * Uses Upstash Redis REST sliding window when UPSTASH_REDIS_REST_URL + TOKEN are set
 * (compatible with both Edge middleware and Node routes — never import Node-only clients like ioredis here),
 * and falls back to a bounded, TTL-pruned in-process sliding window when Redis is absent or unreachable.
 */
export type RateLimitRule = { limit: number; windowMs: number };

export const RATE_LIMITS: Record<string, RateLimitRule> = {
  auth: { limit: 10, windowMs: 60_000 },
  job_create: { limit: 24, windowMs: 60_000 },
  source_prepare: { limit: 20, windowMs: 60_000 },
  poll: { limit: 1200, windowMs: 60_000 },
  upload_chunk: { limit: 600, windowMs: 60_000 },
  default: { limit: 360, windowMs: 60_000 },
};

export const DEFAULT_MAX_IN_MEMORY_BUCKETS = 10_000;
const DEFAULT_SWEEP_INTERVAL_MS = 60_000;
const DEFAULT_FALLBACK_LOG_THROTTLE_MS = 60_000;

type Bucket = { hits: number[]; windowMs: number; expiresAt: number };
type FallbackReason =
  | "upstash_unconfigured"
  | "upstash_http_error"
  | "upstash_pipeline_error"
  | "upstash_request_failed";

const buckets = new Map<string, Bucket>();
let lastSweep = 0;
let maxBucketsLimit = DEFAULT_MAX_IN_MEMORY_BUCKETS;
let fallbackLogThrottleMs = DEFAULT_FALLBACK_LOG_THROTTLE_MS;
const lastFallbackLogAt = new Map<string, number>();

function pruneExpiredBuckets(now: number, force = false) {
  if (!force && now - lastSweep < DEFAULT_SWEEP_INTERVAL_MS) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    bucket.hits = bucket.hits.filter((t) => now - t < bucket.windowMs);
    if (bucket.hits.length === 0 || now >= bucket.expiresAt) {
      buckets.delete(key);
    }
  }
}

function logProductionFallback(
  reason: FallbackReason,
  meta: Record<string, unknown>,
  now = Date.now(),
) {
  if (process.env.NODE_ENV !== "production") return;
  const throttleKey = reason === "upstash_unconfigured" ? "unconfigured" : "upstash_error";
  const lastAt = lastFallbackLogAt.get(throttleKey);
  if (lastAt !== undefined && now - lastAt < fallbackLogThrottleMs) return;
  lastFallbackLogAt.set(throttleKey, now);

  const payload = {
    event: "rate_limit_fallback",
    reason,
    fallback: "bounded_in_memory",
    inMemoryBuckets: buckets.size,
    maxBuckets: maxBucketsLimit,
    ...meta,
  };

  if (reason === "upstash_unconfigured") {
    console.warn(
      "[rate-limit:fallback] Upstash Redis REST env vars missing in production; falling back to per-process bounded in-memory limiter.",
      payload,
    );
  } else {
    console.error(
      "[rate-limit:fallback] Upstash Redis request failed in production; falling back to per-process bounded in-memory limiter.",
      payload,
    );
  }
}

export type RateLimitResult = { ok: boolean; remaining: number; retryAfterSeconds: number };

export function rateLimit(ruleId: keyof typeof RATE_LIMITS | string, identity: string): RateLimitResult {
  const rule = RATE_LIMITS[ruleId] ?? RATE_LIMITS.default!;
  const now = Date.now();
  pruneExpiredBuckets(now);

  const key = `${ruleId}:${identity}`;
  const existing = buckets.get(key);
  const bucket: Bucket = existing
    ? {
        hits: existing.hits.filter((t) => now - t < rule.windowMs),
        windowMs: rule.windowMs,
        expiresAt: now + rule.windowMs,
      }
    : {
        hits: [],
        windowMs: rule.windowMs,
        expiresAt: now + rule.windowMs,
      };

  // Refresh insertion order for active keys; prune + evict oldest when at capacity for new keys
  if (existing) {
    buckets.delete(key);
  } else if (buckets.size >= maxBucketsLimit) {
    pruneExpiredBuckets(now, true);
    while (buckets.size >= maxBucketsLimit) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  if (bucket.hits.length >= rule.limit) {
    const oldest = bucket.hits[0] ?? now;
    buckets.set(key, bucket);
    return {
      ok: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((rule.windowMs - (now - oldest)) / 1000)),
    };
  }

  bucket.hits.push(now);
  buckets.set(key, bucket);
  return { ok: true, remaining: rule.limit - bucket.hits.length, retryAfterSeconds: 0 };
}

/** Async sliding-window limiter backed by Upstash Redis REST when configured. */
export async function rateLimitAsync(
  ruleId: keyof typeof RATE_LIMITS | string,
  identity: string,
): Promise<RateLimitResult> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) {
    logProductionFallback("upstash_unconfigured", {
      ruleId,
      hasUrl: Boolean(url),
      hasToken: Boolean(token),
    });
    return rateLimit(ruleId, identity);
  }

  const rule = RATE_LIMITS[ruleId] ?? RATE_LIMITS.default!;
  const now = Date.now();
  const windowStart = now - rule.windowMs;
  const key = `alice:rl:${ruleId}:${identity}`;
  const member = `${now}-${Math.random().toString(36).slice(2, 10)}`;

  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["ZREMRANGEBYSCORE", key, 0, windowStart],
        ["ZCARD", key],
        ["ZADD", key, now, member],
        ["PEXPIRE", key, rule.windowMs],
      ]),
      signal: AbortSignal.timeout(1500),
    });

    if (!res.ok) {
      logProductionFallback("upstash_http_error", { ruleId, status: res.status }, now);
      return rateLimit(ruleId, identity);
    }

    const data = (await res.json()) as Array<{ result?: number; error?: string }>;
    if (!Array.isArray(data) || data.some((item) => item && typeof item.error === "string" && item.error)) {
      logProductionFallback("upstash_pipeline_error", { ruleId }, now);
      return rateLimit(ruleId, identity);
    }

    const countBefore = Number(data?.[1]?.result ?? 0);
    if (countBefore >= rule.limit) {
      // Remove the speculatively added entry so repeated blocked calls don't inflate cardinality
      fetch(`${url.replace(/\/$/, "")}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([["ZREM", key, member]]),
      }).catch(() => {});
      return {
        ok: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(rule.windowMs / 1000)),
      };
    }

    return {
      ok: true,
      remaining: Math.max(0, rule.limit - countBefore - 1),
      retryAfterSeconds: 0,
    };
  } catch (err) {
    logProductionFallback(
      "upstash_request_failed",
      { ruleId, error: err instanceof Error ? err.message : String(err) },
      now,
    );
    return rateLimit(ruleId, identity);
  }
}

/** Pick the rule from a pathname + HTTP method. */
export function ruleIdForPath(pathname: string, method = "GET"): string {
  const m = method.toUpperCase();
  if (pathname.startsWith("/api/auth")) return "auth";
  if (pathname === "/api/jobs" && m === "POST") return "job_create";
  if (/^\/api\/jobs(\/[^/]+(\/events)?)?$/.test(pathname) && m === "GET") return "poll";
  if (/^\/api\/sources\/(link|upload)(\/[^/]+)?$/.test(pathname) && m === "GET") return "poll";
  if (/^\/api\/sources\/[^/]+\/prepare$/.test(pathname)) {
    return m === "GET" ? "poll" : "source_prepare";
  }
  if (/^\/api\/jobs\/[^/]+\/source/.test(pathname)) return "upload_chunk";
  if (/^\/api\/sources\/upload\/[^/]+$/.test(pathname) && m === "PUT") return "upload_chunk";
  return "default";
}

export function clientIpFromHeaders(headers: Headers): string {
  return (
    headers.get("cf-connecting-ip")?.trim() ??
    headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    headers.get("x-real-ip")?.trim() ??
    "127.0.0.1"
  );
}

export function getInMemoryRateLimitBucketCount(): number {
  return buckets.size;
}

/** Test helpers. */
export function __configureRateLimitForTests(opts: {
  maxBuckets?: number;
  fallbackLogThrottleMs?: number;
}) {
  if (typeof opts.maxBuckets === "number") {
    maxBucketsLimit = Math.max(1, Math.floor(opts.maxBuckets));
  }
  if (typeof opts.fallbackLogThrottleMs === "number") {
    fallbackLogThrottleMs = Math.max(0, Math.floor(opts.fallbackLogThrottleMs));
  }
}

export function __resetRateLimits() {
  buckets.clear();
  lastSweep = 0;
  lastFallbackLogAt.clear();
  maxBucketsLimit = DEFAULT_MAX_IN_MEMORY_BUCKETS;
  fallbackLogThrottleMs = DEFAULT_FALLBACK_LOG_THROTTLE_MS;
}
