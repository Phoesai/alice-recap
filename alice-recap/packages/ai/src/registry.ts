import { createHash } from "node:crypto";
import { ApiError } from "@alice/core/errors";
import { buildFallbackRecapPlan, type RecapPlan } from "@alice/core/pipeline";
import { CircuitBreaker, providerBreaker } from "./circuit-breaker";
import {
  mockRecapScriptAdapter,
  mockSttAdapter,
  mockTranslateAdapter,
  mockTtsAdapter,
} from "./mock";
import { createGeminiRecapAdapter } from "./recap/script";
import { createAssemblyAiSttAdapter } from "./stt/assemblyai";
import { createGeminiSttAdapter } from "./stt/gemini";
import { createGroqSttAdapter } from "./stt/groq";
import { createOpenAiSttAdapter } from "./stt/openai";
import {
  buildTranslationCacheKey,
  defaultTranslationCache,
  TRANSLATION_TTL_SECONDS,
  type TranslationCacheStore,
} from "./translate-cache";
import { createDeepSeekTranslateAdapter } from "./translate/deepseek";
import { createGeminiTranslateAdapter } from "./translate/gemini";
import { createGroqTranslateAdapter } from "./translate/groq";
import { createOpenAiTranslateAdapter } from "./translate/openai";
import { createOpenRouterTranslateAdapter } from "./translate/openrouter";
import { createEdgeTtsAdapter } from "./tts/edge";
import { createGeminiTtsAdapter } from "./tts/gemini";
import type {
  RecapScriptAdapter,
  Segment,
  SttAdapter,
  TranslateAdapter,
  TtsAdapter,
} from "./types";

export type ProviderRegistryConfig = {
  aiMock?: boolean;
  groqApiKey?: string;
  assemblyAiApiKey?: string;
  openaiApiKey?: string;
  geminiApiKey?: string;
  deepseekApiKey?: string;
  openrouterApiKey?: string;
  fetchImpl?: typeof fetch;
  breaker?: CircuitBreaker;
  cache?: TranslationCacheStore;
  sttAdapters?: SttAdapter[];
  translateAdapters?: TranslateAdapter[];
  ttsAdapters?: TtsAdapter[];
  recapAdapter?: RecapScriptAdapter;
};

export type FallbackNotice = {
  from: string;
  to: string;
  reason: string;
};

export function createAiRegistry(config?: ProviderRegistryConfig) {
  const aiMock = config?.aiMock ?? process.env.AI_MOCK !== "false";
  const groqKey = config?.groqApiKey ?? process.env.GROQ_API_KEY ?? "";
  const assemblyKey = config?.assemblyAiApiKey ?? process.env.ASSEMBLYAI_API_KEY ?? "";
  const openaiKey = config?.openaiApiKey ?? process.env.OPENAI_API_KEY ?? "";
  const geminiKey = config?.geminiApiKey ?? process.env.GEMINI_API_KEY ?? "";
  const deepseekKey = config?.deepseekApiKey ?? process.env.DEEPSEEK_API_KEY ?? "";
  const openrouterKey = config?.openrouterApiKey ?? process.env.OPENROUTER_API_KEY ?? "";
  const breaker = config?.breaker ?? providerBreaker;
  const cache = config?.cache ?? defaultTranslationCache;

  function resolveSttChain(opts?: {
    mode?: string;
    userKeys?: { groq?: string; assemblyai?: string; gemini?: string };
  }): SttAdapter[] {
    if (config?.sttAdapters && config.sttAdapters.length > 0) {
      return config.sttAdapters;
    }
    if (aiMock && !config?.fetchImpl) {
      if (opts?.mode === "MANUAL" && opts.userKeys?.groq) {
        return [{ ...mockSttAdapter, id: "user-groq" }];
      }
      if (opts?.mode === "MANUAL" && opts.userKeys?.assemblyai) {
        return [{ ...mockSttAdapter, id: "user-assemblyai" }];
      }
      if (opts?.mode === "MANUAL" && opts.userKeys?.gemini) {
        return [{ ...mockSttAdapter, id: "user-gemini" }];
      }
      return [mockSttAdapter];
    }
    if (opts?.mode === "MANUAL") {
      const chain: SttAdapter[] = [];
      if (opts.userKeys?.groq) {
        chain.push(
          createGroqSttAdapter({
            apiKey: opts.userKeys.groq,
            id: "user-groq",
            fetchImpl: config?.fetchImpl,
          }),
        );
      }
      if (opts.userKeys?.assemblyai) {
        chain.push(
          createAssemblyAiSttAdapter({
            apiKey: opts.userKeys.assemblyai,
            id: "user-assemblyai",
            fetchImpl: config?.fetchImpl,
          }),
        );
      }
      if (opts.userKeys?.gemini) {
        chain.push(
          createGeminiSttAdapter({
            apiKey: opts.userKeys.gemini,
            id: "user-gemini",
            fetchImpl: config?.fetchImpl,
          }),
        );
      }
      if (chain.length === 0) {
        throw new ApiError("KEY_INVALID_GROQ", "Add your Groq, AssemblyAI, or Gemini key in Settings.");
      }
      return chain;
    }

    const chain: SttAdapter[] = [];
    if (groqKey) {
      chain.push(createGroqSttAdapter({ apiKey: groqKey, fetchImpl: config?.fetchImpl }));
    }
    if (assemblyKey) {
      chain.push(
        createAssemblyAiSttAdapter({ apiKey: assemblyKey, fetchImpl: config?.fetchImpl }),
      );
    }
    if (openaiKey) {
      chain.push(createOpenAiSttAdapter({ apiKey: openaiKey, fetchImpl: config?.fetchImpl }));
    }
    if (geminiKey) {
      chain.push(createGeminiSttAdapter({ apiKey: geminiKey, fetchImpl: config?.fetchImpl }));
    }
    if (chain.length === 0) {
      throw new ApiError("STT_FAILED", "No STT provider key configured.");
    }
    return chain;
  }

  function resolveTranslateChain(opts?: {
    mode?: string;
    userKeys?: { gemini?: string; openrouter?: string };
  }): TranslateAdapter[] {
    if (config?.translateAdapters && config.translateAdapters.length > 0) {
      return config.translateAdapters;
    }
    if (aiMock && !config?.fetchImpl) {
      if (opts?.mode === "MANUAL" && opts.userKeys?.gemini) {
        return [{ ...mockTranslateAdapter, id: "user-gemini" }];
      }
      if (opts?.mode === "MANUAL" && opts.userKeys?.openrouter) {
        return [{ ...mockTranslateAdapter, id: "user-openrouter" }];
      }
      return [mockTranslateAdapter];
    }
    if (opts?.mode === "MANUAL") {
      const chain: TranslateAdapter[] = [];
      if (opts.userKeys?.gemini) {
        chain.push(
          createGeminiTranslateAdapter({
            apiKey: opts.userKeys.gemini,
            id: "user-gemini",
            fetchImpl: config?.fetchImpl,
          }),
        );
      }
      if (opts.userKeys?.openrouter) {
        chain.push(
          createOpenRouterTranslateAdapter({
            apiKey: opts.userKeys.openrouter,
            id: "user-openrouter",
            fetchImpl: config?.fetchImpl,
          }),
        );
      }
      if (chain.length === 0) {
        throw new ApiError("GEMINI_KEY_NEEDED", "Add your Gemini key in Settings.");
      }
      return chain;
    }

    const chain: TranslateAdapter[] = [];
    if (geminiKey) {
      chain.push(createGeminiTranslateAdapter({ apiKey: geminiKey, fetchImpl: config?.fetchImpl }));
    }
    if (groqKey) {
      chain.push(createGroqTranslateAdapter({ apiKey: groqKey, fetchImpl: config?.fetchImpl }));
    }
    if (openaiKey) {
      chain.push(createOpenAiTranslateAdapter({ apiKey: openaiKey, fetchImpl: config?.fetchImpl }));
    }
    if (deepseekKey) {
      chain.push(
        createDeepSeekTranslateAdapter({ apiKey: deepseekKey, fetchImpl: config?.fetchImpl }),
      );
    }
    if (openrouterKey) {
      chain.push(
        createOpenRouterTranslateAdapter({
          apiKey: openrouterKey,
          id: "openrouter",
          fetchImpl: config?.fetchImpl,
        }),
      );
    }
    if (chain.length === 0) {
      throw new ApiError("TRANSLATE_UNREACHABLE", "No translation provider key configured.");
    }
    return chain;
  }

  async function transcribe(
    input: Parameters<SttAdapter["transcribe"]>[0],
    opts?: {
      mode?: string;
      userKeys?: { groq?: string; assemblyai?: string; gemini?: string };
      signal?: AbortSignal;
    },
  ): Promise<{
    segments: Segment[];
    language: string;
    provider: string;
    fallback?: FallbackNotice;
  }> {
    const chain = resolveSttChain(opts);
    let firstFailure: { id: string; err: unknown } | null = null;
    let skippedReason: { id: string; reason: string } | null = null;

    for (const adapter of chain) {
      if (!breaker.canRequest(adapter.id)) {
        if (!skippedReason) skippedReason = { id: adapter.id, reason: "circuit_open" };
        continue;
      }

      try {
        const result = await adapter.transcribe(input, { signal: opts?.signal });
        breaker.recordSuccess(adapter.id);

        const fallback: FallbackNotice | undefined = firstFailure
          ? {
              from: firstFailure.id,
              to: adapter.id,
              reason:
                firstFailure.err instanceof ApiError
                  ? firstFailure.err.code
                  : "provider_error",
            }
          : skippedReason
            ? { from: skippedReason.id, to: adapter.id, reason: skippedReason.reason }
            : undefined;

        return { ...result, provider: adapter.id, fallback };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        // User invalid key or silent audio should fail cleanly without tripping global managed breaker
        if (
          err instanceof ApiError &&
          (err.code === "SOURCE_NO_AUDIO" ||
            err.code === "KEY_INVALID_GROQ" ||
            err.code === "KEY_INVALID_ASSEMBLYAI" ||
            err.code === "GEMINI_KEY_NEEDED")
        ) {
          throw err;
        }
        breaker.recordFailure(adapter.id);
        if (!firstFailure) firstFailure = { id: adapter.id, err };
      }
    }

    if (firstFailure?.err instanceof ApiError) throw firstFailure.err;
    if (skippedReason) {
      throw new ApiError("MAINTENANCE", "All speech providers are temporarily unavailable.");
    }
    throw new ApiError("STT_FAILED", "Speech recognition failed on all providers.");
  }

  async function translate(
    input: {
      segments: Segment[];
      from: string;
      to: string;
      style?: "recap" | "literal";
    },
    opts?: {
      mode?: string;
      userKeys?: { gemini?: string; openrouter?: string };
      signal?: AbortSignal;
    },
  ): Promise<{
    segments: Segment[];
    provider: string;
    cacheHits: number;
    fallback?: FallbackNotice;
  }> {
    const style = input.style ?? "literal";
    if (input.segments.length === 0) {
      return { segments: [], provider: "cache", cacheHits: 0 };
    }

    // Check 30-day translation cache first (plan §11.6)
    const cachedResults = new Array<string | null>(input.segments.length).fill(null);
    const missingIndices: number[] = [];
    let cacheHits = 0;

    for (let i = 0; i < input.segments.length; i += 1) {
      const seg = input.segments[i]!;
      const key = buildTranslationCacheKey({ text: seg.text, from: input.from, to: input.to, style });
      const hit = await cache.get(key);
      if (hit !== null) {
        cachedResults[i] = hit;
        cacheHits += 1;
      } else {
        missingIndices.push(i);
      }
    }

    if (missingIndices.length === 0) {
      return {
        segments: input.segments.map((s, idx) => ({ ...s, translated: cachedResults[idx]! })),
        provider: "cache",
        cacheHits,
      };
    }

    const missingSegments = missingIndices.map((idx) => input.segments[idx]!);
    const chain = resolveTranslateChain(opts);
    let firstFailure: { id: string; err: unknown } | null = null;
    let skippedReason: { id: string; reason: string } | null = null;

    for (const adapter of chain) {
      if (!breaker.canRequest(adapter.id)) {
        if (!skippedReason) skippedReason = { id: adapter.id, reason: "circuit_open" };
        continue;
      }

      try {
        const res = await adapter.translate(
          { segments: missingSegments, from: input.from, to: input.to, style },
          { signal: opts?.signal },
        );
        breaker.recordSuccess(adapter.id);

        for (let k = 0; k < missingIndices.length; k += 1) {
          const origIdx = missingIndices[k]!;
          const translatedText = res.segments[k]?.translated ?? missingSegments[k]!.text;
          cachedResults[origIdx] = translatedText;

          const key = buildTranslationCacheKey({
            text: missingSegments[k]!.text,
            from: input.from,
            to: input.to,
            style,
          });
          await cache.set(key, translatedText, TRANSLATION_TTL_SECONDS);
        }

        const fallback: FallbackNotice | undefined = firstFailure
          ? {
              from: firstFailure.id,
              to: adapter.id,
              reason:
                firstFailure.err instanceof ApiError
                  ? firstFailure.err.code
                  : "provider_error",
            }
          : skippedReason
            ? { from: skippedReason.id, to: adapter.id, reason: skippedReason.reason }
            : undefined;

        return {
          segments: input.segments.map((s, idx) => ({
            ...s,
            translated: cachedResults[idx] ?? s.text,
          })),
          provider: adapter.id,
          cacheHits,
          fallback,
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        if (err instanceof ApiError && err.code === "GEMINI_KEY_NEEDED") throw err;
        breaker.recordFailure(adapter.id);
        if (!firstFailure) firstFailure = { id: adapter.id, err };
      }
    }

    if (firstFailure?.err instanceof ApiError) throw firstFailure.err;
    if (skippedReason) {
      throw new ApiError("MAINTENANCE", "All translation providers are temporarily unavailable.");
    }
    throw new ApiError("TRANSLATE_UNREACHABLE", "Translation failed on all providers.");
  }

  async function planRecap(
    input: Parameters<RecapScriptAdapter["plan"]>[0],
    opts?: { signal?: AbortSignal },
  ): Promise<RecapPlan> {
    if (config?.recapAdapter) {
      return config.recapAdapter.plan(input, opts);
    }
    if (aiMock && !config?.fetchImpl) {
      return mockRecapScriptAdapter.plan(input, opts);
    }
    if (!geminiKey) {
      return buildFallbackRecapPlan(input.durationSeconds, input.titleHint);
    }
    return createGeminiRecapAdapter({
      apiKey: geminiKey,
      fetchImpl: config?.fetchImpl,
    }).plan(input, opts);
  }

  async function synthesizeTts(
    input: { text: string; voiceId: string; rate?: number; pitch?: number },
    opts?: { signal?: AbortSignal },
  ): Promise<{ audio: Buffer; seconds: number; provider: string; cacheHit: boolean; fallback?: FallbackNotice }> {
    const cacheKeyHash = createHash("sha256")
      .update(`${input.voiceId}|${input.rate ?? 1}|${input.pitch ?? 1}|${input.text}`)
      .digest("hex");
    const cacheKey = `alice:tts:${cacheKeyHash}`;
    const cachedB64 = await cache.get(cacheKey);
    if (cachedB64) {
      const audio = Buffer.from(cachedB64, "base64");
      return {
        audio,
        seconds: Math.max(1, Math.ceil(input.text.length / 13)),
        provider: "cache",
        cacheHit: true,
      };
    }

    const chain: TtsAdapter[] = config?.ttsAdapters?.length
      ? config.ttsAdapters
      : aiMock
        ? [mockTtsAdapter]
        : [
            createEdgeTtsAdapter(),
            ...(geminiKey
              ? [createGeminiTtsAdapter({ apiKey: geminiKey, fetchImpl: config?.fetchImpl })]
              : []),
          ];

    let firstFailure: { id: string; err: unknown } | null = null;
    let skippedReason: { id: string; reason: string } | null = null;

    for (const adapter of chain) {
      if (!breaker.canRequest(`tts:${adapter.id}`)) {
        if (!skippedReason) skippedReason = { id: adapter.id, reason: "circuit_open" };
        continue;
      }

      try {
        const res = await adapter.synthesize(input, { signal: opts?.signal });
        breaker.recordSuccess(`tts:${adapter.id}`);
        if (res.audio.byteLength <= 1024 * 1024) {
          await cache.set(cacheKey, res.audio.toString("base64"), TRANSLATION_TTL_SECONDS);
        }

        const fallback: FallbackNotice | undefined = firstFailure
          ? {
              from: firstFailure.id,
              to: adapter.id,
              reason:
                firstFailure.err instanceof ApiError ? firstFailure.err.code : "provider_error",
            }
          : skippedReason
            ? { from: skippedReason.id, to: adapter.id, reason: skippedReason.reason }
            : undefined;

        return { ...res, provider: adapter.id, cacheHit: false, fallback };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        breaker.recordFailure(`tts:${adapter.id}`);
        if (!firstFailure) firstFailure = { id: adapter.id, err };
      }
    }

    if (firstFailure?.err instanceof ApiError) throw firstFailure.err;
    throw new ApiError("TTS_FAILED", "Voice generation failed on all providers.");
  }

  return {
    transcribe,
    translate,
    planRecap,
    synthesizeTts,
    breaker,
    cache,
  };
}

export type AiRegistry = ReturnType<typeof createAiRegistry>;

/** Validates a BYOK provider API key within a 10 s timeout (plan §7.3 & §11.3). */
export async function validateProviderApiKey(opts: {
  provider: "GROQ" | "ASSEMBLYAI" | "GEMINI" | "OPENROUTER";
  apiKey: string;
  aiMock?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; message?: string }> {
  const clean = opts.apiKey.trim();
  if (clean.length < 8) {
    return { ok: false, message: "Key is too short" };
  }

  const aiMock = opts.aiMock ?? process.env.AI_MOCK !== "false";
  if (aiMock) {
    if (clean.toLowerCase().startsWith("invalid")) {
      return { ok: false, message: "Key rejected" };
    }
    return { ok: true, message: "Verified (mock)" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    switch (opts.provider) {
      case "GROQ":
        return await createGroqSttAdapter({
          apiKey: clean,
          id: "user-groq",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
      case "ASSEMBLYAI":
        return await createAssemblyAiSttAdapter({
          apiKey: clean,
          id: "user-assemblyai",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
      case "GEMINI":
        return await createGeminiTranslateAdapter({
          apiKey: clean,
          id: "user-gemini",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
      case "OPENROUTER":
        return await createOpenRouterTranslateAdapter({
          apiKey: clean,
          id: "user-openrouter",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
    }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "Validation timed out" };
  } finally {
    clearTimeout(timer);
  }
}
