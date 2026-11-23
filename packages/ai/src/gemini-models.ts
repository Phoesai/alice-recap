/**
 * Shared Gemini generateContent caller with automatic HTTP 404 model fallback
 * and `/v1beta/models` live discovery so deprecated model IDs never break STT,
 * translation, PRO recap planning, or TTS fallback.
 */

export type GeminiModelTier = "flash" | "lite" | "tts";

const STATIC_CANDIDATES: Record<GeminiModelTier, readonly string[]> = {
  flash: [
    "gemini-2.5-flash",
    "gemini-3.5-flash",
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-3-flash",
    "gemini-2.0-flash",
  ],
  lite: [
    "gemini-2.5-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
    "gemini-flash-lite-latest",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
  ],
  tts: [
    "gemini-2.5-flash-preview-tts",
    "gemini-2.5-flash",
    "gemini-3.5-flash",
    "gemini-flash-latest",
  ],
};

type CachedModel = { model: string; expiresAt: number };
const resolvedCache = new Map<string, CachedModel>();
const CACHE_TTL_MS = 60 * 60 * 1000;

function cacheKey(tier: GeminiModelTier, apiKey: string): string {
  return `${tier}:${apiKey.slice(-8)}`;
}

async function discoverLiveGeminiModel(opts: {
  fetchFn: typeof fetch;
  apiKey: string;
  tier: GeminiModelTier;
  signal?: AbortSignal;
}): Promise<string | null> {
  try {
    const res = await opts.fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(opts.apiKey)}`,
      { signal: opts.signal },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const eligible = (data.models ?? [])
      .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
      .map((m) => (m.name ?? "").replace(/^models\//, ""))
      .filter(
        (id) =>
          Boolean(id) &&
          !id.includes("embedding") &&
          !id.includes("imagen") &&
          !id.includes("image") &&
          !id.includes("aqa"),
      );

    if (eligible.length === 0) return null;
    if (opts.tier === "tts") {
      return eligible.find((id) => id.includes("tts")) ?? eligible.find((id) => id.includes("flash")) ?? eligible[0]!;
    }
    if (opts.tier === "lite") {
      return (
        eligible.find((id) => id.includes("flash-lite")) ??
        eligible.find((id) => id.includes("flash")) ??
        eligible[0]!
      );
    }
    return eligible.find((id) => id.includes("flash") && !id.includes("lite")) ??
      eligible.find((id) => id.includes("flash")) ??
      eligible[0]!;
  } catch {
    return null;
  }
}

export async function callGeminiGenerateContent(opts: {
  fetchFn: typeof fetch;
  apiKey: string;
  tier: GeminiModelTier;
  preferredModel?: string;
  body: unknown;
  signal?: AbortSignal;
}): Promise<{ res: Response; modelUsed: string }> {
  const key = cacheKey(opts.tier, opts.apiKey);
  const cached = resolvedCache.get(key);
  const activeCached = cached && cached.expiresAt > Date.now() ? cached.model : null;

  const envOverride = process.env.GEMINI_MODEL?.trim() || undefined;
  const rawList = [
    activeCached,
    opts.preferredModel,
    envOverride,
    ...STATIC_CANDIDATES[opts.tier],
  ].filter((v): v is string => Boolean(v && v.trim()));
  const candidates = Array.from(new Set(rawList));

  const bodyJson = JSON.stringify(opts.body);
  let lastRes: Response | null = null;
  let lastModel = candidates[0] ?? "gemini-2.5-flash";

  for (const model of candidates) {
    lastModel = model;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;

    const res = await opts.fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyJson,
      signal: opts.signal,
    });
    lastRes = res;

    if (res.status !== 404) {
      if (res.ok) {
        resolvedCache.set(key, { model, expiresAt: Date.now() + CACHE_TTL_MS });
      }
      return { res, modelUsed: model };
    }
    if (activeCached === model) {
      resolvedCache.delete(key);
    }
  }

  // Every static candidate returned 404 -> query `/v1beta/models` dynamically
  const discovered = await discoverLiveGeminiModel({
    fetchFn: opts.fetchFn,
    apiKey: opts.apiKey,
    tier: opts.tier,
    signal: opts.signal,
  });

  if (discovered && !candidates.includes(discovered)) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      discovered,
    )}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;
    const res = await opts.fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyJson,
      signal: opts.signal,
    });
    if (res.ok) {
      resolvedCache.set(key, { model: discovered, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return { res, modelUsed: discovered };
  }

  return {
    res: lastRes ?? new Response("Model not found", { status: 404 }),
    modelUsed: lastModel,
  };
}

export function __resetGeminiModelCache() {
  resolvedCache.clear();
}
