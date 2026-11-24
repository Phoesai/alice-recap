/**
 * Sliding-window rate limiter (plan §7.1 / ADR 0002).
 * Uses Upstash Redis REST sliding window when UPSTASH_REDIS_REST_URL + TOKEN are set
 * (works in both Edge middleware and Node routes on free tier), and falls back cleanly
 * to the in-process sliding window when Redis is absent or unreachable.
 */
export type RateLimitRule = { limit: number; windowMs: number };

export const RATE_LIMITS: Record<string, RateLimitRule> = {
  auth: { limit: 10, windowMs: 60_000 },
  job_create: { limit: 24, windowMs: 60_000 },
  poll: { limit: 1200, windowMs: 60_000 },
  upload_chunk: { limit: 600, windowMs: 60_000 },
  default: { limit: 360, windowMs: 60_000 },
};

type Bucket = { hits: number[] };

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

function sweep(now: number, windowMs: number) {
  if (now - lastSweep < windowMs) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    bucket.hits = bucket.hits.filter((t) => now - t < windowMs);
    if (bucket.hits.length === 0) buckets.delete(key);
  }
}

export type RateLimitResult = { ok: boolean; remaining: number; retryAfterSeconds: number };

export function rateLimit(ruleId: keyof typeof RATE_LIMITS | string, identity: string): RateLimitResult {
  const rule = RATE_LIMITS[ruleId] ?? RATE_LIMITS.default!;
  const now = Date.now();
  sweep(now, rule.windowMs);

  const key = `${ruleId}:${identity}`;
  const bucket = buckets.get(key) ?? { hits: [] };
  bucket.hits = bucket.hits.filter((t) => now - t < rule.windowMs);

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

    if (!res.ok) return rateLimit(ruleId, identity);
    const data = (await res.json()) as Array<{ result?: number }>;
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
  } catch {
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
  if (/^\/api\/sources\/[^/]+\/prepare$/.test(pathname) && m === "GET") return "poll";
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

/** Test helper. */
export function __resetRateLimits() {
  buckets.clear();
  lastSweep = 0;
}
