import {
  normalizeGeminiModelId,
  sanitizeEnvValue,
  sanitizeGeminiRequestBody,
} from "@alice/core/ai-gateway";
import { DEFAULT_AI_PROVIDER_TIMEOUT_MS, fetchWithProviderTimeout } from "./provider-fetch";
import { isTerminalProviderFailure } from "./provider-failure";

/**
 * Shared Gemini generateContent caller with:
 * - `.env` quote/model sanitization (defaults invalid `GEMINI_MODEL` to tier baseline)
 * - `generationConfig` / `responseSchema` / `systemInstruction` payload sanitization
 * - Automatic HTTP 400 schema/instruction recovery and HTTP 404/400 model fallback
 * - `/v1beta/models` live discovery
 */

export type GeminiModelTier = "flash" | "lite" | "tts";

const TIER_DEFAULT_MODEL: Record<GeminiModelTier, string> = {
  flash: "gemini-2.5-flash",
  lite: "gemini-2.5-flash-lite",
  tts: "gemini-2.5-flash-preview-tts",
};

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

function buildPlainInstructionFallbackBody(
  body: Record<string, unknown>,
): Record<string, unknown> | null {
  const cfg = (body.generationConfig ?? {}) as Record<string, unknown>;
  const hasStructuredConstraint =
    Boolean(cfg.responseMimeType) ||
    Boolean(cfg.responseSchema) ||
    Boolean(body.systemInstruction);
  if (!hasStructuredConstraint) return null;

  const sysParts = ((body.systemInstruction as { parts?: Array<{ text?: string }> } | undefined)?.parts ?? [])
    .map((p) => p.text?.trim() ?? "")
    .filter(Boolean);
  const sysPrefix = sysParts.length > 0 ? `${sysParts.join("\n")}\n\n` : "";

  const nextContents = Array.isArray(body.contents)
    ? body.contents.map((entry, idx) => {
        if (idx !== 0 || !entry || typeof entry !== "object") return entry;
        const obj = entry as { role?: string; parts?: Array<Record<string, unknown>> };
        const parts = Array.isArray(obj.parts) ? [...obj.parts] : [];
        if (sysPrefix) {
          const textIdx = parts.findIndex((p) => typeof p.text === "string");
          if (textIdx >= 0) {
            parts[textIdx] = { ...parts[textIdx], text: `${sysPrefix}${parts[textIdx]!.text}` };
          } else {
            parts.unshift({ text: sysPrefix.trim() });
          }
        }
        return { ...obj, parts };
      })
    : body.contents;

  const nextCfg: Record<string, unknown> = { ...cfg };
  delete nextCfg.responseMimeType;
  delete nextCfg.responseSchema;

  const out: Record<string, unknown> = {
    ...body,
    contents: nextContents,
  };
  delete out.systemInstruction;
  if (Object.keys(nextCfg).length > 0) {
    out.generationConfig = nextCfg;
  } else {
    delete out.generationConfig;
  }
  return out;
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
  timeoutMs?: number;
  ignoreCachedModel?: boolean;
}): Promise<{ res: Response; modelUsed: string }> {
  const cleanKey = sanitizeEnvValue(opts.apiKey) ?? opts.apiKey.trim();
  const timeoutMs = Math.max(250, Math.min(120_000, opts.timeoutMs ?? DEFAULT_AI_PROVIDER_TIMEOUT_MS));
  const timedFetch: typeof fetch = (input, init) =>
    fetchWithProviderTimeout(
      opts.fetchFn,
      input,
      { ...init, signal: init?.signal ?? opts.signal },
      timeoutMs,
    );
  const key = cacheKey(opts.tier, cleanKey);
  const cached = resolvedCache.get(key);
  const activeCached = !opts.ignoreCachedModel && cached && cached.expiresAt > Date.now() ? cached.model : null;

  const rawEnvModel = sanitizeEnvValue(process.env.GEMINI_MODEL);
  const envOverride = rawEnvModel
    ? normalizeGeminiModelId(rawEnvModel, TIER_DEFAULT_MODEL[opts.tier])
    : undefined;
  const preferredClean = opts.preferredModel
    ? normalizeGeminiModelId(opts.preferredModel, TIER_DEFAULT_MODEL[opts.tier])
    : undefined;

  const rawList = [
    activeCached,
    preferredClean,
    envOverride,
    ...STATIC_CANDIDATES[opts.tier],
  ].filter((v): v is string => Boolean(v && v.trim()));
  const candidates = Array.from(new Set(rawList));

  const cleanBodyObj =
    opts.body && typeof opts.body === "object" && !Array.isArray(opts.body)
      ? sanitizeGeminiRequestBody(opts.body as Record<string, unknown>)
      : opts.body;
  const bodyJson = JSON.stringify(cleanBodyObj);
  let lastRes: Response | null = null;
  let lastModel = candidates[0] ?? TIER_DEFAULT_MODEL[opts.tier];

  for (const model of candidates) {
    lastModel = model;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(cleanKey)}`;

    const res = await timedFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyJson,
      signal: opts.signal,
    });
    lastRes = res;

    if (res.status === 400) {
      const errPreview = await res.clone().text().catch(() => "");

      // A deterministic upstream failure (geo-block "User location is not
      // supported", billing/quota exhaustion, rejected key) is identical for
      // every model in the cascade. Retrying the next candidate — and then
      // falling through to `/v1beta/models` discovery — just burns the request
      // budget and hides the real reason. Surface it to the caller untouched so
      // the adapter can classify it and the registry can fail over instantly.
      if (isTerminalProviderFailure({ httpStatus: res.status, detail: errPreview })) {
        return { res, modelUsed: model };
      }

      if (
        cleanBodyObj &&
        typeof cleanBodyObj === "object" &&
        !Array.isArray(cleanBodyObj) &&
        /response_mime_type|response_schema|json mode|system.?instruction|developer instruction|not enabled for this model/i.test(
          errPreview,
        )
      ) {
        const plainBody = buildPlainInstructionFallbackBody(
          cleanBodyObj as Record<string, unknown>,
        );
        if (plainBody) {
          const retryRes = await timedFetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(plainBody),
          });
          if (retryRes.ok) {
            resolvedCache.set(key, { model, expiresAt: Date.now() + CACHE_TTL_MS });
          }
          if (retryRes.status !== 404) {
            return { res: retryRes, modelUsed: model };
          }
        }
      }

      if (
        /unknown model|unexpected model|invalid model|model.*not found|not supported for generateContent/i.test(
          errPreview,
        )
      ) {
        if (activeCached === model) {
          resolvedCache.delete(key);
        }
        continue;
      }

      // Any other 400 is a request-shape problem that no other model will fix.
      return { res, modelUsed: model };
    }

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

  // Every candidate returned 404 or model-invalid 400 -> query `/v1beta/models` dynamically
  const discovered = await discoverLiveGeminiModel({
    fetchFn: timedFetch,
    apiKey: cleanKey,
    tier: opts.tier,
    signal: opts.signal,
  });

  if (discovered && !candidates.includes(discovered)) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      discovered,
    )}:generateContent?key=${encodeURIComponent(cleanKey)}`;
    const res = await timedFetch(url, {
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
