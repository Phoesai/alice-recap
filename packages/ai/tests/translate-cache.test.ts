import { afterEach, describe, expect, it } from "vitest";
import {
  buildTranslationCacheKey,
  CircuitBreaker,
  createAiRegistry,
  createPersistentTranslationCache,
  MemoryTranslationCache,
  RedisTranslationCache,
  resolveDefaultTranslationCache,
  setDefaultTranslationCache,
  TRANSLATION_TTL_SECONDS,
  type RedisCacheClient,
  type TranslateAdapter,
} from "@alice/ai";

function createMockRedisClient(nowFn: () => number): {
  client: RedisCacheClient;
  calls: { get: number; set: number };
  store: Map<string, { value: string; expiresAt: number }>;
  setFailMode: (fail: boolean) => void;
} {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const calls = { get: 0, set: 0 };
  let failMode = false;

  const client: RedisCacheClient = {
    async get(key) {
      calls.get += 1;
      if (failMode) throw new Error("ECONNREFUSED 127.0.0.1:6379");
      const entry = store.get(key);
      if (!entry) return null;
      if (nowFn() > entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async set(key, value, expiryMode, ttlSeconds) {
      calls.set += 1;
      if (failMode) throw new Error("ECONNREFUSED 127.0.0.1:6379");
      if (expiryMode !== "EX") throw new Error(`Unexpected expiryMode ${expiryMode}`);
      store.set(key, { value, expiresAt: nowFn() + ttlSeconds * 1000 });
      return "OK";
    },
    on() {
      return client;
    },
  };

  return {
    client,
    calls,
    store,
    setFailMode: (fail: boolean) => {
      failMode = fail;
    },
  };
}

describe("@alice/ai persistent translation cache", () => {
  afterEach(() => {
    setDefaultTranslationCache(null);
  });

  it("maintains 30-day SHA-256 key contract and isolates style, target language, and mode", () => {
    expect(TRANSLATION_TTL_SECONDS).toBe(30 * 24 * 60 * 60);

    const base = { text: "Hello world", from: "en", to: "my", style: "literal" as const };
    const kLiteral = buildTranslationCacheKey(base);
    const kRecap = buildTranslationCacheKey({ ...base, style: "recap" });
    const kThai = buildTranslationCacheKey({ ...base, to: "th" });
    const kFromJa = buildTranslationCacheKey({ ...base, from: "ja" });
    const kModeAi = buildTranslationCacheKey({ ...base, mode: "AI" });
    const kModeManual = buildTranslationCacheKey({ ...base, mode: "MANUAL" });

    expect(kLiteral).toMatch(/^alice:tr:[0-9a-f]{64}$/);
    expect(new Set([kLiteral, kRecap, kThai, kFromJa, kModeAi, kModeManual]).size).toBe(6);
    expect(buildTranslationCacheKey(base)).toBe(kLiteral);
  });

  it("persists translations across registry instances via Redis with EX TTL and expires properly", async () => {
    let now = 1_700_000_000_000;
    const mockRedis = createMockRedisClient(() => now);
    const cache1 = new RedisTranslationCache({
      client: mockRedis.client,
      now: () => now,
    });
    const cache2 = new RedisTranslationCache({
      client: mockRedis.client,
      now: () => now,
    });

    let providerCalls = 0;
    const makeAdapter = (): TranslateAdapter => ({
      id: "gemini",
      async translate(input) {
        providerCalls += 1;
        return {
          segments: input.segments.map((s) => ({
            ...s,
            translated: `${input.style}:${input.to}:${s.text}`,
          })),
        };
      },
      async healthCheck() {
        return { ok: true };
      },
    });

    const reg1 = createAiRegistry({
      aiMock: false,
      translateAdapters: [makeAdapter()],
      cache: cache1,
      breaker: new CircuitBreaker(),
    });
    const reg2 = createAiRegistry({
      aiMock: false,
      translateAdapters: [makeAdapter()],
      cache: cache2,
      breaker: new CircuitBreaker(),
    });

    const first = await reg1.translate(
      { segments: [{ start: 0, end: 2, text: "Opening scene" }], from: "en", to: "my", style: "literal" },
      { mode: "SUBTITLE" },
    );
    expect(first.provider).toBe("gemini");
    expect(first.cacheHits).toBe(0);
    expect(providerCalls).toBe(1);
    expect(mockRedis.calls.set).toBe(1);

    // Second registry instance (simulating separate worker/web process) hits Redis directly
    const second = await reg2.translate(
      { segments: [{ start: 0, end: 2, text: "Opening scene" }], from: "en", to: "my", style: "literal" },
      { mode: "SUBTITLE" },
    );
    expect(second.provider).toBe("cache");
    expect(second.cacheHits).toBe(1);
    expect(second.segments[0]?.translated).toBe("literal:my:Opening scene");
    expect(providerCalls).toBe(1);

    // Different style ("recap") must NOT collide with cached "literal" entry
    const recap = await reg2.translate(
      { segments: [{ start: 0, end: 2, text: "Opening scene" }], from: "en", to: "my", style: "recap" },
      { mode: "AI" },
    );
    expect(recap.provider).toBe("gemini");
    expect(recap.cacheHits).toBe(0);
    expect(recap.segments[0]?.translated).toBe("recap:my:Opening scene");
    expect(providerCalls).toBe(2);

    // Verify TTL expiration in Redis is honoured rather than masked by stale local copy
    await cache1.set("ttl-probe", "cached-value", 60);
    expect(await cache2.get("ttl-probe")).toBe("cached-value");
    now += 61_000;
    expect(await cache2.get("ttl-probe")).toBeNull();
  });

  it("falls back cleanly to bounded MemoryTranslationCache when Redis is down or unset", async () => {
    let now = 1_700_000_000_000;
    const mockRedis = createMockRedisClient(() => now);
    mockRedis.setFailMode(true);

    const fallback = new MemoryTranslationCache(2, () => now);
    const cache = new RedisTranslationCache({
      client: mockRedis.client,
      fallback,
      cooldownMs: 30_000,
      now: () => now,
    });

    // Writes during Redis outage succeed via MemoryTranslationCache fallback
    await cache.set("k1", "v1", 120);
    await cache.set("k2", "v2", 120);
    expect(await cache.get("k1")).toBe("v1");
    expect(await cache.get("k2")).toBe("v2");

    // During cooldown, Redis is not hammered on every request
    const callsDuringOutage = mockRedis.calls.get + mockRedis.calls.set;
    await cache.set("k3", "v3", 120); // evicts LRU (k1) because maxEntries=2
    expect(mockRedis.calls.get + mockRedis.calls.set).toBe(callsDuringOutage);
    expect(await cache.get("k1")).toBeNull();
    expect(await cache.get("k2")).toBe("v2");
    expect(await cache.get("k3")).toBe("v3");

    // After Redis recovers and cooldown elapses, Redis path resumes cleanly while preserving outage writes
    mockRedis.setFailMode(false);
    now += 31_000;
    await cache.set("k4", "v4", 120);
    expect(await cache.get("k4")).toBe("v4");
    expect(await cache.get("k2")).toBe("v2");
  });

  it("handles failing dynamic clientLoader gracefully without throwing", async () => {
    const cache = createPersistentTranslationCache({
      redisUrl: "redis://127.0.0.1:59999",
      clientLoader: async () => {
        throw new Error("Redis unavailable");
      },
    });
    await cache.set("offline-key", "offline-val", 60);
    expect(await cache.get("offline-key")).toBe("offline-val");
  });

  it("uses MemoryTranslationCache when REDIS_URL is unset, in test mode, or with AI_MOCK=true", () => {
    const c1 = createPersistentTranslationCache({
      redisUrl: "",
      aiMock: false,
      nodeEnv: "production",
    });
    expect(c1).toBeInstanceOf(MemoryTranslationCache);

    const c2 = createPersistentTranslationCache({
      redisUrl: "redis://localhost:6379",
      aiMock: true,
      nodeEnv: "production",
    });
    expect(c2).toBeInstanceOf(MemoryTranslationCache);

    const resolvedMock = resolveDefaultTranslationCache({ aiMock: true });
    expect(resolvedMock).toBeInstanceOf(MemoryTranslationCache);
  });
});
