import { createHash } from "node:crypto";

const TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (plan §11.6)
const MAX_LOCAL_ENTRIES = 5000;

export interface TranslationCacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export class MemoryTranslationCache implements TranslationCacheStore {
  private readonly map = new Map<string, { value: string; expiresAt: number }>();

  async get(key: string): Promise<string | null> {
    const item = this.map.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
      this.map.delete(key);
      return null;
    }
    return item.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (this.map.size >= MAX_LOCAL_ENTRIES) {
      const oldest = this.map.keys().next().value;
      if (oldest) this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  clear(): void {
    this.map.clear();
  }
}

export function buildTranslationCacheKey(opts: {
  text: string;
  from: string;
  to: string;
  style: "recap" | "literal";
}): string {
  const hash = createHash("sha256")
    .update(`${opts.from}|${opts.to}|${opts.style}|${opts.text}`)
    .digest("hex");
  return `alice:tr:${hash}`;
}

export const TRANSLATION_TTL_SECONDS = Math.floor(TTL_MS / 1000);
export const defaultTranslationCache = new MemoryTranslationCache();
