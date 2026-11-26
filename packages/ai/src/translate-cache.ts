import { createHash } from "node:crypto";
import fsSync from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (plan §11.6)
const MAX_LOCAL_ENTRIES = 5000;
const DEFAULT_REDIS_RETRY_COOLDOWN_MS = 30_000;

export interface TranslationCacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface RedisCacheClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode: "EX", ttlSeconds: number): Promise<unknown>;
  connect?(): Promise<unknown>;
  disconnect?(): unknown;
  quit?(): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export class MemoryTranslationCache implements TranslationCacheStore {
  private readonly map = new Map<string, { value: string; expiresAt: number }>();
  private readonly maxEntries: number;
  private readonly nowFn: () => number;

  constructor(maxEntries = MAX_LOCAL_ENTRIES, nowFn: () => number = Date.now) {
    this.maxEntries = Math.max(1, maxEntries);
    this.nowFn = nowFn;
  }

  get size(): number {
    return this.map.size;
  }

  async get(key: string): Promise<string | null> {
    const item = this.map.get(key);
    if (!item) return null;
    if (this.nowFn() > item.expiresAt) {
      this.map.delete(key);
      return null;
    }
    // Refresh insertion order for bounded LRU eviction.
    this.map.delete(key);
    this.map.set(key, item);
    return item.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.map.delete(key);
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest) this.map.delete(oldest);
    }
    const safeTtlMs = Math.max(1, ttlSeconds) * 1000;
    this.map.set(key, { value, expiresAt: this.nowFn() + safeTtlMs });
  }

  clear(): void {
    this.map.clear();
  }
}

const dynamicImport = new Function("spec", "return import(spec)") as (
  spec: string,
) => Promise<Record<string, unknown>>;

function findRepoRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 8; i += 1) {
    if (fsSync.existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

async function resolveIoRedisCtor(): Promise<
  (new (url: string, opts?: Record<string, unknown>) => RedisCacheClient) | null
> {
  const candidates: string[] = [];
  const root = findRepoRoot(process.cwd());
  if (root) {
    const workerEntry = path.resolve(root, "apps/worker/node_modules/ioredis/built/index.js");
    if (fsSync.existsSync(workerEntry)) candidates.push(pathToFileURL(workerEntry).href);
    const rootEntry = path.resolve(root, "node_modules/ioredis/built/index.js");
    if (fsSync.existsSync(rootEntry)) candidates.push(pathToFileURL(rootEntry).href);
  }
  const cwdEntry = path.resolve(process.cwd(), "node_modules/ioredis/built/index.js");
  if (fsSync.existsSync(cwdEntry)) candidates.push(pathToFileURL(cwdEntry).href);
  candidates.push("ioredis");

  for (const spec of candidates) {
    try {
      const mod = await dynamicImport(spec);
      const ctor = (mod.default ?? mod.Redis ?? mod) as unknown;
      if (typeof ctor === "function") {
        return ctor as new (url: string, opts?: Record<string, unknown>) => RedisCacheClient;
      }
    } catch {
      // try next resolution candidate
    }
  }
  return null;
}

export interface RedisTranslationCacheOptions {
  redisUrl?: string;
  client?: RedisCacheClient;
  fallback?: MemoryTranslationCache;
  cooldownMs?: number;
  now?: () => number;
  clientLoader?: (redisUrl: string) => Promise<RedisCacheClient | null>;
}

/**
 * Persistent Redis translation/TTS cache backed by `REDIS_URL` (`ioredis` loaded
 * dynamically at runtime so Edge/browser bundles never depend on it) with automatic
 * fallback to a bounded in-memory LRU cache whenever Redis is unset or unreachable.
 */
export class RedisTranslationCache implements TranslationCacheStore {
  private readonly redisUrl: string;
  private readonly ownsClient: boolean;
  private readonly fallback: MemoryTranslationCache;
  private readonly cooldownMs: number;
  private readonly nowFn: () => number;
  private readonly clientLoader?: (redisUrl: string) => Promise<RedisCacheClient | null>;
  private readonly fallbackOnlyKeys = new Set<string>();

  private client: RedisCacheClient | null;
  private initPromise: Promise<RedisCacheClient | null> | null = null;
  private unhealthyUntil = 0;

  constructor(opts: RedisTranslationCacheOptions = {}) {
    this.redisUrl = opts.redisUrl?.trim() ?? "";
    this.client = opts.client ?? null;
    this.ownsClient = !opts.client;
    this.fallback = opts.fallback ?? new MemoryTranslationCache();
    this.cooldownMs = Math.max(0, opts.cooldownMs ?? DEFAULT_REDIS_RETRY_COOLDOWN_MS);
    this.nowFn = opts.now ?? Date.now;
    this.clientLoader = opts.clientLoader;

    if (this.client?.on) {
      this.client.on("error", () => {
        this.markUnhealthy();
      });
    }
  }

  private markUnhealthy(): void {
    this.unhealthyUntil = this.nowFn() + this.cooldownMs;
    if (this.ownsClient && this.client) {
      const stale = this.client;
      this.client = null;
      try {
        stale.disconnect?.();
      } catch {
        // ignore cleanup error
      }
    }
  }

  private async ensureClient(): Promise<RedisCacheClient | null> {
    if (this.nowFn() < this.unhealthyUntil) {
      return null;
    }
    if (this.client) {
      return this.client;
    }
    if (!this.redisUrl && !this.clientLoader) {
      return null;
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      try {
        let created: RedisCacheClient | null = null;
        if (this.clientLoader) {
          created = await this.clientLoader(this.redisUrl);
        } else {
          const Ctor = await resolveIoRedisCtor();
          if (!Ctor) return null;
          created = new Ctor(this.redisUrl, {
            maxRetriesPerRequest: 1,
            connectTimeout: 1500,
            commandTimeout: 1500,
            enableOfflineQueue: false,
            lazyConnect: true,
            retryStrategy: () => null,
          });
        }

        if (!created) {
          this.markUnhealthy();
          return null;
        }
        created.on?.("error", () => {
          this.markUnhealthy();
        });
        if (typeof created.connect === "function") {
          await created.connect();
        }
        this.client = created;
        this.unhealthyUntil = 0;
        return created;
      } catch {
        this.markUnhealthy();
        return null;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  async get(key: string): Promise<string | null> {
    const client = await this.ensureClient();
    if (client && this.nowFn() >= this.unhealthyUntil) {
      try {
        const value = await client.get(key);
        if (value !== null) {
          return value;
        }
        if (this.fallbackOnlyKeys.has(key)) {
          const fb = await this.fallback.get(key);
          if (fb === null) {
            this.fallbackOnlyKeys.delete(key);
          }
          return fb;
        }
        return null;
      } catch {
        this.markUnhealthy();
      }
    }
    return this.fallback.get(key);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const safeTtl = Math.max(1, Math.round(ttlSeconds));
    const client = await this.ensureClient();
    if (client && this.nowFn() >= this.unhealthyUntil) {
      try {
        await client.set(key, value, "EX", safeTtl);
        this.fallbackOnlyKeys.delete(key);
        return;
      } catch {
        this.markUnhealthy();
      }
    }
    this.fallbackOnlyKeys.add(key);
    await this.fallback.set(key, value, safeTtl);
  }

  async close(): Promise<void> {
    if (this.ownsClient && this.client) {
      const c = this.client;
      this.client = null;
      await c.quit?.().catch(() => {});
      c.disconnect?.();
    }
  }
}

export function buildTranslationCacheKey(opts: {
  text: string;
  from: string;
  to: string;
  style: "recap" | "literal";
  mode?: string;
}): string {
  const mode = opts.mode?.trim();
  const keyInput = mode
    ? `${opts.from}|${opts.to}|${opts.style}|${mode}|${opts.text}`
    : `${opts.from}|${opts.to}|${opts.style}|${opts.text}`;
  const hash = createHash("sha256").update(keyInput).digest("hex");
  return `alice:tr:${hash}`;
}

export const TRANSLATION_TTL_SECONDS = Math.floor(TTL_MS / 1000);
export const defaultTranslationCache = new MemoryTranslationCache();

let configuredDefaultCache: TranslationCacheStore | null = null;
let autoPersistentCache: TranslationCacheStore | null = null;

export function setDefaultTranslationCache(cache: TranslationCacheStore | null): void {
  configuredDefaultCache = cache;
  if (cache === null) {
    autoPersistentCache = null;
  }
}

export function createPersistentTranslationCache(opts?: {
  redisUrl?: string;
  client?: RedisCacheClient;
  fallback?: MemoryTranslationCache;
  aiMock?: boolean;
  nodeEnv?: string;
  cooldownMs?: number;
  now?: () => number;
  clientLoader?: (redisUrl: string) => Promise<RedisCacheClient | null>;
}): TranslationCacheStore {
  const fallback = opts?.fallback ?? new MemoryTranslationCache();
  if (opts?.client || opts?.clientLoader) {
    return new RedisTranslationCache({
      redisUrl: opts.redisUrl,
      client: opts.client,
      fallback,
      cooldownMs: opts.cooldownMs,
      now: opts.now,
      clientLoader: opts.clientLoader,
    });
  }

  const nodeEnv = opts?.nodeEnv ?? process.env.NODE_ENV;
  const isAiMock = opts?.aiMock ?? process.env.AI_MOCK !== "false";
  const redisUrl = (opts?.redisUrl ?? process.env.REDIS_URL ?? "").trim();

  if (!redisUrl || isAiMock || (nodeEnv === "test" && opts?.redisUrl === undefined)) {
    return fallback;
  }

  return new RedisTranslationCache({
    redisUrl,
    fallback,
    cooldownMs: opts?.cooldownMs,
    now: opts?.now,
  });
}

export function resolveDefaultTranslationCache(opts?: { aiMock?: boolean }): TranslationCacheStore {
  if (configuredDefaultCache) {
    return configuredDefaultCache;
  }
  const aiMock = opts?.aiMock ?? process.env.AI_MOCK !== "false";
  if (aiMock || process.env.NODE_ENV === "test") {
    return defaultTranslationCache;
  }
  if (!autoPersistentCache) {
    autoPersistentCache = createPersistentTranslationCache({
      aiMock: false,
      fallback: defaultTranslationCache,
    });
  }
  return autoPersistentCache;
}
