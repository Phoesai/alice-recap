import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __configureRateLimitForTests,
  __resetRateLimits,
  DEFAULT_MAX_IN_MEMORY_BUCKETS,
  getInMemoryRateLimitBucketCount,
  rateLimit,
  rateLimitAsync,
  ruleIdForPath,
} from "../lib/rate-limit";

const envMap = process.env as Record<string, string | undefined>;

describe("rate-limit hardening (bounded fallback & production observability)", () => {
  const savedNodeEnv = envMap.NODE_ENV;
  const savedUrl = envMap.UPSTASH_REDIS_REST_URL;
  const savedToken = envMap.UPSTASH_REDIS_REST_TOKEN;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-16T00:00:00.000Z"));
    __resetRateLimits();
    delete envMap.UPSTASH_REDIS_REST_URL;
    delete envMap.UPSTASH_REDIS_REST_TOKEN;
    envMap.NODE_ENV = "test";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.fetch = origFetch;
    __resetRateLimits();
    if (savedNodeEnv === undefined) delete envMap.NODE_ENV;
    else envMap.NODE_ENV = savedNodeEnv;
    if (savedUrl === undefined) delete envMap.UPSTASH_REDIS_REST_URL;
    else envMap.UPSTASH_REDIS_REST_URL = savedUrl;
    if (savedToken === undefined) delete envMap.UPSTASH_REDIS_REST_TOKEN;
    else envMap.UPSTASH_REDIS_REST_TOKEN = savedToken;
  });

  it("bounds in-memory buckets via LRU eviction and prunes expired TTL buckets", () => {
    expect(DEFAULT_MAX_IN_MEMORY_BUCKETS).toBe(10_000);
    __configureRateLimitForTests({ maxBuckets: 3 });

    expect(rateLimit("auth", "ip1").remaining).toBe(9);
    expect(rateLimit("auth", "ip2").remaining).toBe(9);
    expect(rateLimit("auth", "ip3").remaining).toBe(9);
    expect(getInMemoryRateLimitBucketCount()).toBe(3);

    // Touch ip1 so ip2 becomes least-recently-used
    expect(rateLimit("auth", "ip1").remaining).toBe(8);

    // Inserting ip4 at capacity evicts LRU (ip2), keeping size bounded at 3
    expect(rateLimit("auth", "ip4").remaining).toBe(9);
    expect(getInMemoryRateLimitBucketCount()).toBe(3);

    // ip1 retained its active hit count (remaining drops 8 -> 7) while ip2 starts fresh (remaining=9)
    expect(rateLimit("auth", "ip1").remaining).toBe(7);
    // Note: checking ip2 evicts ip3 since ip4, ip1 are fresher
    expect(rateLimit("auth", "ip2").remaining).toBe(9);
    expect(getInMemoryRateLimitBucketCount()).toBe(3);

    // Advance past 60s window -> sweep prunes all expired buckets instead of leaking memory
    vi.advanceTimersByTime(61_000);
    expect(rateLimit("auth", "fresh-ip").remaining).toBe(9);
    expect(getInMemoryRateLimitBucketCount()).toBe(1);
  });

  it("stays quiet in dev/test and emits throttled structured warnings in production when Upstash config is missing", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Non-production stays silent
    await rateLimitAsync("auth", "dev-ip");
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();

    // Production without Upstash config emits once, then throttles for 60s
    envMap.NODE_ENV = "production";
    const r1 = await rateLimitAsync("auth", "prod-ip-1");
    const r2 = await rateLimitAsync("auth", "prod-ip-2");
    const r3 = await rateLimitAsync("auth", "prod-ip-3");
    expect(r1.ok && r2.ok && r3.ok).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]?.[0]).toContain("[rate-limit:fallback]");
    expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({
      event: "rate_limit_fallback",
      reason: "upstash_unconfigured",
      fallback: "bounded_in_memory",
    });

    // Advancing past throttle window allows logging again
    vi.advanceTimersByTime(60_500);
    await rateLimitAsync("auth", "prod-ip-4");
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it("emits throttled structured errors in production when Upstash fails or returns HTTP errors while still enforcing limits", async () => {
    envMap.NODE_ENV = "production";
    envMap.UPSTASH_REDIS_REST_URL = "https://example-upstash.upstash.io";
    envMap.UPSTASH_REDIS_REST_TOKEN = "upstash-test-token";

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    globalThis.fetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    // 10 auth calls still hit the in-memory limit on the 11th call even though Upstash threw
    for (let i = 0; i < 10; i += 1) {
      const res = await rateLimitAsync("auth", "victim-ip");
      expect(res.ok).toBe(true);
    }
    const blocked = await rateLimitAsync("auth", "victim-ip");
    expect(blocked.ok).toBe(false);

    // 11 failing Upstash calls within 60s produce only 1 throttled error log
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls[0]?.[0]).toContain("[rate-limit:fallback]");
    expect(errSpy.mock.calls[0]?.[1]).toMatchObject({
      event: "rate_limit_fallback",
      reason: "upstash_request_failed",
      error: "ECONNREFUSED",
    });

    // Advance past throttle window and simulate HTTP 503 from Upstash
    vi.advanceTimersByTime(61_000);
    globalThis.fetch = vi.fn(async () => new Response("Service Unavailable", { status: 503 })) as unknown as typeof fetch;

    const afterReset = await rateLimitAsync("auth", "victim-ip");
    expect(afterReset.ok).toBe(true);
    expect(errSpy).toHaveBeenCalledTimes(2);
    expect(errSpy.mock.calls[1]?.[1]).toMatchObject({
      reason: "upstash_http_error",
      status: 503,
    });
  });

  it("preserves existing path classification rules including source_prepare and poll", () => {
    expect(ruleIdForPath("/api/sources/src_123/prepare", "POST")).toBe("source_prepare");
    expect(ruleIdForPath("/api/sources/src_123/prepare", "GET")).toBe("poll");
    expect(ruleIdForPath("/api/sources/link", "GET")).toBe("poll");
    expect(ruleIdForPath("/api/sources/upload/src_123", "PUT")).toBe("upload_chunk");
    expect(ruleIdForPath("/api/auth/login", "POST")).toBe("auth");
  });
});
