import type { NarrativePov } from "@alice/core/studio";
import { createHash } from "node:crypto";
import {
  normalizeOpenAiCompatBaseUrl,
  resolveAiProviderOrder,
  sanitizeEnvValue,
} from "@alice/core/ai-gateway";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { ApiError, type ErrorCode } from "@alice/core/errors";
import {
  sanitizeKeepNamesList,
  validateGlossaryCues,
  type GlossaryValidationResult,
} from "@alice/core/glossary";
import type { VoiceGenre } from "@alice/core/look";
import {
  buildFallbackRecapPlan,
  sanitizeMovieTitle,
  type MovieContext,
  type RecapPlan,
} from "@alice/core/pipeline";
import { CircuitBreaker, providerBreaker } from "./circuit-breaker";
import { withProviderTimeout } from "./provider-fetch";
import {
  classifyTerminalProviderFailure,
  describeProviderFailure,
  summarizeProviderFailures,
  type ProviderAttemptFailure,
} from "./provider-failure";
import { KeyPool, redactSecrets, resolveKeysFromEnv } from "./key-pool";
import {
  mockRecapScriptAdapter,
  mockSttAdapter,
  mockTranslateAdapter,
  mockTtsAdapter,
} from "./mock";
import { condenseRecapScript, type CondenseScriptInput } from "./recap/condense";
import {
  generateAiPosterCover as runAiPosterCover,
  type GenerateAiPosterCoverParams,
} from "./recap/cover";
import {
  generatePosterHooks as runPosterHooks,
  type GeneratePosterHooksParams,
} from "./recap/hooks";
import { lookupMovieContext as runMovieContextLookup } from "./recap/movie-context";
import {
  createGeminiRecapAdapter,
  createOpenAiCompatibleRecapAdapter,
} from "./recap/script";
import { createAssemblyAiSttAdapter } from "./stt/assemblyai";
import { createGeminiSttAdapter } from "./stt/gemini";
import { createGroqSttAdapter } from "./stt/groq";
import { createOpenAiSttAdapter } from "./stt/openai";
import {
  buildTranslationCacheKey,
  resolveDefaultTranslationCache,
  TRANSLATION_TTL_SECONDS,
  type TranslationCacheStore,
} from "./translate-cache";
import { createDeepSeekTranslateAdapter } from "./translate/deepseek";
import { createGeminiTranslateAdapter } from "./translate/gemini";
import { createGroqTranslateAdapter } from "./translate/groq";
import { createOpenAiTranslateAdapter } from "./translate/openai";
import { createOpenRouterTranslateAdapter } from "./translate/openrouter";
import { createEdgeTtsAdapter, createGoogleTranslateTtsAdapter, createOpenAiTtsAdapter } from "./tts/edge";
import { createGeminiTtsAdapter } from "./tts/gemini";
import {
  createTtsProviderRegistry,
  resolveVoiceProfileTarget,
  type TtsProviderId,
  type TtsSynthesisProvider,
  type UserVoiceProfileRef,
} from "./tts/provider";
import { generateDubbingScript as runGenerateDubbingScript } from "./dubbing/script";
import type {
  AiProviderDiagnosticEvent,
  RecapScriptAdapter,
  Segment,
  SttAdapter,
  TranslateAdapter,
  TtsAdapter,
} from "./types";

export async function withUserKeyFailover<T>(keys: string[], run: (key: string, index: number) => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let index = 0; index < keys.length; index += 1) {
    try { return await run(keys[index]!, index); }
    catch (error) {
      lastError = error;
      const detail = error instanceof Error ? error.message : String(error);
      if (!/(429|quota|temporar|503|502|timeout|network|unavailable)/i.test(detail)) throw error;
    }
  }
  throw lastError ?? new Error("No user API key available");
}

export type ProviderRegistryConfig = {
  aiMock?: boolean;
  groqApiKey?: string;
  groqApiKeys?: readonly string[];
  groqKeyPool?: KeyPool;
  assemblyAiApiKey?: string;
  openaiApiKey?: string;
  openaiBaseUrl?: string;
  geminiApiKey?: string;
  geminiApiKeys?: readonly string[];
  geminiKeyPool?: KeyPool;
  deepseekApiKey?: string;
  openrouterApiKey?: string;
  providerOrder?: readonly string[] | string;
  onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
  keyPoolNow?: () => number;
  fetchImpl?: typeof fetch;
  /** Per-provider fetch timeout in milliseconds (default 60 seconds). */
  providerTimeoutMs?: number;
  breaker?: CircuitBreaker;
  cache?: TranslationCacheStore;
  sttAdapters?: SttAdapter[];
  translateAdapters?: TranslateAdapter[];
  ttsAdapters?: TtsAdapter[];
  ttsProviders?: TtsSynthesisProvider[];
  recapAdapter?: RecapScriptAdapter;
};

export type FallbackNotice = {
  from: string;
  to: string;
  reason: string;
};

function parseKeyList(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((entry) => sanitizeEnvValue(entry) ?? "")
    .filter((entry) => entry.length > 0);
}

function resolveGroqKeysFromEnv(env: Record<string, string | undefined>): string[] {
  const collected: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined) => {
    const trimmed = sanitizeEnvValue(raw) ?? "";
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    collected.push(trimmed);
  };

  const listVal = sanitizeEnvValue(env.GROQ_API_KEYS);
  if (listVal) {
    for (const part of parseKeyList(listVal)) {
      add(part);
    }
    return collected;
  }

  add(env.GROQ_API_KEY);
  for (let idx = 1; idx <= 5; idx += 1) {
    add(env[`GROQ_API_KEY_${idx}`]);
  }
  return collected;
}

function sanitizePoolError(err: unknown, pool: KeyPool): Error {
  if (err instanceof ApiError) {
    const cleanMessage = pool.redact(err.message);
    const cleanDetails = err.details
      ? Object.fromEntries(
          Object.entries(err.details).map(([k, v]) => [
            k,
            typeof v === "string" ? pool.redact(v) : v,
          ]),
        )
      : undefined;
    return new ApiError(err.code, cleanMessage, cleanDetails);
  }
  if (err instanceof Error) {
    const copy = new Error(pool.redact(err.message));
    copy.name = err.name;
    return copy;
  }
  return new Error(pool.redact(String(err)));
}

function buildPoolErrorInput(err: unknown, pool: KeyPool): unknown {
  if (err instanceof ApiError) {
    const details = err.details ?? {};
    const httpStatus = typeof details.httpStatus === "number" ? details.httpStatus : undefined;
    const retryAfterHeaderSec =
      typeof details.retryAfterHeaderSec === "number" ? details.retryAfterHeaderSec : undefined;
    const detail = typeof details.detail === "string" ? pool.redact(details.detail) : "";
    const parts = [pool.redact(err.message)];
    if (detail) parts.push(detail);
    if (
      retryAfterHeaderSec !== undefined &&
      !detail.includes("retryDelay") &&
      !/retry\s+after/i.test(detail)
    ) {
      parts.push(`retry after ${retryAfterHeaderSec}s`);
    }
    if (err.code === "RATE_LIMITED_PROVIDER" && httpStatus === undefined) {
      parts.push("429");
    }
    return Object.assign(new Error(parts.join(" | ")), {
      status: httpStatus ?? (err.code === "RATE_LIMITED_PROVIDER" ? 429 : undefined),
      code: err.code,
    });
  }
  if (err instanceof Error) {
    return Object.assign(new Error(pool.redact(err.message)), {
      name: err.name,
      status: (err as { status?: unknown }).status,
      code: (err as { code?: unknown }).code,
    });
  }
  return pool.redact(String(err));
}

export function createAiRegistry(config?: ProviderRegistryConfig) {
  const aiMock = config?.aiMock ?? process.env.AI_MOCK !== "false";
  const nowFn = config?.keyPoolNow ?? Date.now;
  const registryFetch = withProviderTimeout(
    config?.fetchImpl ?? fetchWithPublicDnsPinning,
    config?.providerTimeoutMs,
  );

  const groqRawKeys =
    config?.groqApiKeys !== undefined
      ? config.groqApiKeys.map((k) => sanitizeEnvValue(k) ?? "").filter(Boolean)
      : config?.groqApiKey !== undefined
        ? parseKeyList(config.groqApiKey)
        : resolveGroqKeysFromEnv(process.env);
  const groqPool =
    config?.groqKeyPool ??
    new KeyPool({
      keys: groqRawKeys,
      now: nowFn,
    });

  const assemblyKey = sanitizeEnvValue(config?.assemblyAiApiKey ?? process.env.ASSEMBLYAI_API_KEY) ?? "";
  const openaiKey = sanitizeEnvValue(config?.openaiApiKey ?? process.env.OPENAI_API_KEY) ?? "";
  const openaiBaseUrl = sanitizeEnvValue(config?.openaiBaseUrl ?? process.env.OPENAI_BASE_URL);

  const geminiRawKeys =
    config?.geminiApiKeys !== undefined
      ? config.geminiApiKeys.map((k) => sanitizeEnvValue(k) ?? "").filter(Boolean)
      : config?.geminiApiKey !== undefined
        ? parseKeyList(config.geminiApiKey)
        : resolveKeysFromEnv(process.env).map((k) => k.rawKey);
  const geminiPool =
    config?.geminiKeyPool ??
    new KeyPool({
      keys: geminiRawKeys,
      now: nowFn,
    });

  const deepseekKey = sanitizeEnvValue(config?.deepseekApiKey ?? process.env.DEEPSEEK_API_KEY) ?? "";
  const openrouterKey = sanitizeEnvValue(config?.openrouterApiKey ?? process.env.OPENROUTER_API_KEY) ?? "";
  const breaker = config?.breaker ?? providerBreaker;
  const cache = config?.cache ?? resolveDefaultTranslationCache({ aiMock });

  function emitDiagnostic(
    cb: ((ev: AiProviderDiagnosticEvent) => void) | undefined,
    ev: AiProviderDiagnosticEvent,
  ) {
    const fn = cb ?? config?.onProviderEvent;
    if (!fn) return;
    try {
      fn({
        ...ev,
        message: redactSecrets(ev.message),
      });
    } catch {
      // never fail pipeline on diagnostic log sink
    }
  }

  async function executeWithKeyPool<T>(params: {
    pool: KeyPool;
    modelId: string;
    providerLabel: string;
    providerId: string;
    exhaustedCode: ErrorCode;
    fn: (apiKey: string) => Promise<T>;
  }): Promise<T> {
    const { pool, modelId, providerLabel, providerId, exhaustedCode, fn } = params;
    const maxAttempts = Math.max(1, pool.size);
    let lastErr: unknown = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const picked = pool.pickKeyForModel(modelId);
      if (!picked) break;

      pool.recordKeyModelRequest(picked.id, modelId);
      try {
        return await fn(picked.rawKey);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        if (err instanceof ApiError && err.code === "SOURCE_NO_AUDIO") throw err;

        const decision = pool.decide(buildPoolErrorInput(err, pool), {
          keyId: picked.id,
          modelId,
        });
        lastErr = sanitizePoolError(err, pool);

        if (decision.action === "rotate_key") {
          continue;
        }
        throw lastErr;
      }
    }

    if (lastErr) {
      throw lastErr;
    }

    if (pool.areAllKeysInvalid()) {
      throw new ApiError(exhaustedCode, pool.redact(pool.describeAllKeysInvalid().message));
    }

    const wakeMs = pool.getEarliestWakeTimeMs([modelId]);
    const retryAfterSec = Math.max(1, Math.ceil(Math.max(0, wakeMs - nowFn()) / 1000));
    throw new ApiError(
      "RATE_LIMITED_PROVIDER",
      `${providerLabel} key pool cooling down or exhausted`,
      { provider: providerId, retryAfterSec },
    );
  }

  function createPoolBackedGroqSttAdapter(): SttAdapter {
    return {
      id: "groq",
      transcribe(input, callOpts) {
        return executeWithKeyPool({
          pool: groqPool,
          modelId: "whisper-large-v3-turbo",
          providerLabel: "Groq",
          providerId: "groq",
          exhaustedCode: "STT_FAILED",
          fn: (apiKey) =>
            createGroqSttAdapter({
              apiKey,
              fetchImpl: registryFetch,
            }).transcribe(input, callOpts),
        });
      },
      healthCheck(keyOverride?: string) {
        const key = keyOverride ?? groqPool.pickFirstValidKey()?.rawKey ?? "";
        return createGroqSttAdapter({
          apiKey: key,
          fetchImpl: registryFetch,
        }).healthCheck(keyOverride);
      },
    };
  }

  function createPoolBackedGeminiSttAdapter(): SttAdapter {
    return {
      id: "gemini",
      transcribe(input, callOpts) {
        return executeWithKeyPool({
          pool: geminiPool,
          modelId: "gemini-2.5-flash",
          providerLabel: "Gemini",
          providerId: "gemini",
          exhaustedCode: "STT_FAILED",
          fn: (apiKey) =>
            createGeminiSttAdapter({
              apiKey,
              fetchImpl: registryFetch,
            }).transcribe(input, callOpts),
        });
      },
      healthCheck(keyOverride?: string) {
        const key = keyOverride ?? geminiPool.pickFirstValidKey()?.rawKey ?? "";
        return createGeminiSttAdapter({
          apiKey: key,
          fetchImpl: registryFetch,
        }).healthCheck(keyOverride);
      },
    };
  }

  function createPoolBackedGeminiTranslateAdapter(): TranslateAdapter {
    return {
      id: "gemini",
      translate(input, callOpts) {
        return executeWithKeyPool({
          pool: geminiPool,
          modelId: "gemini-2.5-flash-lite",
          providerLabel: "Gemini",
          providerId: "gemini",
          exhaustedCode: "TRANSLATE_UNREACHABLE",
          fn: (apiKey) =>
            createGeminiTranslateAdapter({
              apiKey,
              fetchImpl: registryFetch,
            }).translate(input, callOpts),
        });
      },
      healthCheck(keyOverride?: string) {
        const key = keyOverride ?? geminiPool.pickFirstValidKey()?.rawKey ?? "";
        return createGeminiTranslateAdapter({
          apiKey: key,
          fetchImpl: registryFetch,
        }).healthCheck(keyOverride);
      },
    };
  }

  function createPoolBackedGroqTranslateAdapter(): TranslateAdapter {
    return {
      id: "groq",
      translate(input, callOpts) {
        return executeWithKeyPool({
          pool: groqPool,
          modelId: "llama-3.3-70b-versatile",
          providerLabel: "Groq",
          providerId: "groq",
          exhaustedCode: "TRANSLATE_UNREACHABLE",
          fn: (apiKey) =>
            createGroqTranslateAdapter({
              apiKey,
              fetchImpl: registryFetch,
            }).translate(input, callOpts),
        });
      },
      healthCheck(keyOverride?: string) {
        const key = keyOverride ?? groqPool.pickFirstValidKey()?.rawKey ?? "";
        return createGroqTranslateAdapter({
          apiKey: key,
          fetchImpl: registryFetch,
        }).healthCheck(keyOverride);
      },
    };
  }

  function createPoolBackedGeminiTtsAdapter(): TtsAdapter {
    return {
      id: "gemini",
      synthesize(input, callOpts) {
        return executeWithKeyPool({
          pool: geminiPool,
          modelId: "gemini-2.5-flash-preview-tts",
          providerLabel: "Gemini",
          providerId: "gemini",
          exhaustedCode: "TTS_FAILED",
          fn: (apiKey) =>
            createGeminiTtsAdapter({
              apiKey,
              fetchImpl: registryFetch,
            }).synthesize(input, callOpts),
        });
      },
    };
  }

  function resolveSttChain(opts?: {
    mode?: string;
    userKeys?: { groq?: string; groqKeys?: string[]; assemblyai?: string; assemblyaiKeys?: string[]; gemini?: string; geminiKeys?: string[] };
    providerPreference?: string | null;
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
    if (opts?.mode === "MANUAL" || opts?.userKeys?.groq || opts?.userKeys?.assemblyai || opts?.userKeys?.gemini) {
      const chain: SttAdapter[] = [];
      if (opts.userKeys?.groq) {
        const keys = [...new Set([opts.userKeys.groq, ...(opts.userKeys.groqKeys ?? [])].filter(Boolean))];
        keys.forEach((apiKey, index) => chain.push(createGroqSttAdapter({ apiKey, id: index ? `user-groq-backup-${index}` : "user-groq", fetchImpl: registryFetch })));
      }
      if (opts.userKeys?.assemblyai) {
        const keys = [...new Set([opts.userKeys.assemblyai, ...(opts.userKeys.assemblyaiKeys ?? [])].filter(Boolean))];
        keys.forEach((apiKey, index) => chain.push(createAssemblyAiSttAdapter({ apiKey, id: index ? `user-assemblyai-backup-${index}` : "user-assemblyai", fetchImpl: registryFetch })));
      }
      if (opts.userKeys?.gemini) {
        chain.push(
          createGeminiSttAdapter({
            apiKey: opts.userKeys.gemini,
            id: "user-gemini",
            fetchImpl: registryFetch,
          }),
        );
      }
      if (chain.length === 0) {
        throw new ApiError("KEY_INVALID_GROQ", "Add your Groq, AssemblyAI, or Gemini key in Settings.");
      }
      return chain;
    }

    const entries: Array<{ key: string; adapter: SttAdapter }> = [];
    if (groqPool.size > 0) {
      entries.push({ key: "groq", adapter: createPoolBackedGroqSttAdapter() });
    }
    if (assemblyKey) {
      entries.push({
        key: "assemblyai",
        adapter: createAssemblyAiSttAdapter({ apiKey: assemblyKey, fetchImpl: registryFetch }),
      });
    }
    if (openaiKey) {
      entries.push({
        key: "openai",
        adapter: createOpenAiSttAdapter({ apiKey: openaiKey, fetchImpl: registryFetch }),
      });
    }
    if (geminiPool.size > 0) {
      entries.push({ key: "gemini", adapter: createPoolBackedGeminiSttAdapter() });
    }
    if (entries.length === 0) {
      throw new ApiError("STT_FAILED", "No STT provider key configured.");
    }
    const pref = sanitizeEnvValue(opts?.providerPreference)?.toLowerCase();
    if (pref === "gemini" || pref === "openai") {
      entries.sort((a, b) => (a.key === pref ? -1 : b.key === pref ? 1 : 0));
    }
    return entries.map((e) => e.adapter);
  }

  function resolveTranslateChain(opts?: {
    mode?: string;
    userKeys?: {
      gemini?: string;
      geminiKeys?: string[];
      groqKeys?: string[];
      openrouter?: string;
      groq?: string;
      openai?: string;
      openaiBaseUrl?: string;
    };
    providerPreference?: string | null;
  }): TranslateAdapter[] {
    const requestOpenAiBaseUrl = sanitizeEnvValue(opts?.userKeys?.openaiBaseUrl);
    const requestOpenAiKey = sanitizeEnvValue(opts?.userKeys?.openai);
    if (requestOpenAiBaseUrl && !requestOpenAiKey) {
      throw new ApiError(
        "BYOK_INVALID",
        "A personal OpenAI-compatible API key is required when using a custom base URL.",
      );
    }
    if (config?.translateAdapters && config.translateAdapters.length > 0) {
      return config.translateAdapters;
    }
    const ordered = resolveAiProviderOrder({
      providerPreference: opts?.providerPreference,
      providerOrder: config?.providerOrder,
    }).map((p) => (p === "openai-compat" ? "openai" : p));

    if (aiMock && !config?.fetchImpl) {
      if (opts?.mode === "MANUAL") {
        for (const p of ordered) {
          if (p === "gemini" && opts.userKeys?.gemini) {
            return [{ ...mockTranslateAdapter, id: "user-gemini" }];
          }
          if (p === "groq" && opts.userKeys?.groq) {
            return [{ ...mockTranslateAdapter, id: "user-groq" }];
          }
          if (p === "openrouter" && opts.userKeys?.openrouter) {
            return [{ ...mockTranslateAdapter, id: "user-openrouter" }];
          }
          if (p === "openai" && (opts.userKeys?.openai || opts.userKeys?.openaiBaseUrl)) {
            return [{ ...mockTranslateAdapter, id: "user-openai" }];
          }
        }
      }
      return [mockTranslateAdapter];
    }

    if (opts?.mode === "MANUAL") {
      const chain: TranslateAdapter[] = [];
      for (const p of ordered) {
        if (p === "gemini" && opts.userKeys?.gemini) {
          const keys = [...new Set([opts.userKeys.gemini, ...(opts.userKeys.geminiKeys ?? [])].filter(Boolean))];
          keys.forEach((apiKey, index) => chain.push(createGeminiTranslateAdapter({ apiKey, id: index ? `user-gemini-backup-${index}` : "user-gemini", fetchImpl: registryFetch })));
        } else if (p === "groq" && opts.userKeys?.groq) {
          chain.push(
            createGroqTranslateAdapter({
              apiKey: opts.userKeys.groq,
              id: "user-groq",
              fetchImpl: registryFetch,
            }),
          );
        } else if (p === "openrouter" && opts.userKeys?.openrouter) {
          chain.push(
            createOpenRouterTranslateAdapter({
              apiKey: opts.userKeys.openrouter,
              id: "user-openrouter",
              fetchImpl: registryFetch,
            }),
          );
        } else if (p === "openai" && (opts.userKeys?.openai || opts.userKeys?.openaiBaseUrl)) {
          chain.push(
            createOpenAiTranslateAdapter({
              apiKey: opts.userKeys.openai ?? "",
              baseUrl: opts.userKeys.openaiBaseUrl,
              id: "user-openai",
              fetchImpl: registryFetch,
            }),
          );
        }
      }
      if (chain.length === 0) {
        throw new ApiError("GEMINI_KEY_NEEDED", "Add your Gemini key in Settings.");
      }
      return chain;
    }

    const chain: TranslateAdapter[] = [];
    for (const p of ordered) {
      if (p === "gemini" && opts?.userKeys?.gemini) {
        const keys = [...new Set([opts.userKeys.gemini, ...(opts.userKeys.geminiKeys ?? [])].filter(Boolean))];
        keys.forEach((apiKey, index) => chain.push(createGeminiTranslateAdapter({ apiKey, id: index ? `user-gemini-backup-${index}` : "user-gemini", fetchImpl: registryFetch })));
      }
      if (p === "gemini" && geminiPool.size > 0) chain.push(createPoolBackedGeminiTranslateAdapter());
      if (p === "groq" && opts?.userKeys?.groq) chain.push(createGroqTranslateAdapter({ apiKey: opts.userKeys.groq, id: "user-groq", fetchImpl: registryFetch }));
      if (p === "groq" && groqPool.size > 0) chain.push(createPoolBackedGroqTranslateAdapter());
      if (p === "openrouter" && opts?.userKeys?.openrouter) chain.push(createOpenRouterTranslateAdapter({ apiKey: opts.userKeys.openrouter, id: "user-openrouter", fetchImpl: registryFetch }));
      if (p === "openrouter" && openrouterKey) {
        chain.push(
          createOpenRouterTranslateAdapter({
            apiKey: openrouterKey,
            id: "openrouter",
            fetchImpl: registryFetch,
          }),
        );
      }
      if (p === "openai" && (opts?.userKeys?.openai || opts?.userKeys?.openaiBaseUrl)) {
        chain.push(createOpenAiTranslateAdapter({ apiKey: opts.userKeys.openai ?? "", baseUrl: opts.userKeys.openaiBaseUrl, id: "user-openai", fetchImpl: registryFetch }));
      }
      if (p === "openai" && (openaiKey || openaiBaseUrl)) {
        chain.push(createOpenAiTranslateAdapter({ apiKey: openaiKey, baseUrl: openaiBaseUrl, fetchImpl: registryFetch }));
      }
      if (p === "deepseek" && deepseekKey) {
        // DeepSeek is a first-class link in the chain: it must honour
        // `providerOrder` like every other provider. Previously it was appended
        // after the loop, which meant it could never be the second provider in a
        // failover (the production 400-geo -> 402-balance sequence never
        // reached it) and it was used even when explicitly deprioritised.
        chain.push(
          createDeepSeekTranslateAdapter({ apiKey: deepseekKey, fetchImpl: registryFetch }),
        );
      }
    }
    // Safety net: a configured DeepSeek key that `providerOrder` does not list
    // would otherwise be silently dropped. Append it as the last resort.
    if (deepseekKey && !chain.some((a) => a.id === "deepseek")) {
      chain.push(
        createDeepSeekTranslateAdapter({ apiKey: deepseekKey, fetchImpl: registryFetch }),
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
      userKeys?: { groq?: string; groqKeys?: string[]; assemblyai?: string; assemblyaiKeys?: string[]; gemini?: string; geminiKeys?: string[] };
      providerPreference?: string | null;
      onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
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

    for (let adapterIdx = 0; adapterIdx < chain.length; adapterIdx += 1) {
      const adapter = chain[adapterIdx]!;
      const hasRemainingBackup = adapterIdx < chain.length - 1;
      const nextAdapter = chain[adapterIdx + 1];
      if (!breaker.canRequest(adapter.id)) {
        if (!skippedReason) skippedReason = { id: adapter.id, reason: "circuit_open" };
        if (nextAdapter) {
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "stt",
            provider: adapter.id,
            nextProvider: nextAdapter.id,
            status: "failover",
            reason: "circuit_open",
            message: `STT provider ${adapter.id} skipped (circuit open) — switching to ${nextAdapter.id}`,
          });
        }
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
        if (
          err instanceof ApiError &&
          (err.code === "SOURCE_NO_AUDIO" ||
            (!hasRemainingBackup &&
              (err.code === "KEY_INVALID_GROQ" ||
                err.code === "KEY_INVALID_ASSEMBLYAI" ||
                err.code === "GEMINI_KEY_NEEDED")))
        ) {
          throw err;
        }
        breaker.recordFailure(adapter.id);
        if (!firstFailure) firstFailure = { id: adapter.id, err };
        const httpStatus =
          err instanceof ApiError && typeof err.details?.httpStatus === "number"
            ? err.details.httpStatus
            : undefined;
        const reason = err instanceof ApiError ? err.code : "provider_error";
        if (nextAdapter) {
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "stt",
            provider: adapter.id,
            nextProvider: nextAdapter.id,
            status: "failover",
            httpStatus,
            reason,
            message: `STT provider ${adapter.id} failed (${httpStatus ? `HTTP ${httpStatus}` : reason}) — switching to ${nextAdapter.id}`,
          });
        }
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
      movieContext?: MovieContext;
      keepNames?: readonly string[];
      narrativePov?: NarrativePov;
    },
    opts?: {
      mode?: string;
      userKeys?: {
        gemini?: string;
        geminiKeys?: string[];
        groqKeys?: string[];
        openrouter?: string;
        groq?: string;
        openai?: string;
        openaiBaseUrl?: string;
      };
      providerPreference?: string | null;
      onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
      signal?: AbortSignal;
    },
  ): Promise<{
    segments: Segment[];
    provider: string;
    cacheHits: number;
    fallback?: FallbackNotice;
    glossaryValidation?: GlossaryValidationResult<Segment>;
  }> {
    const style = input.style ?? "literal";
    const cleanKeepNames = sanitizeKeepNamesList(input.keepNames);
    const cacheModeParts = [opts?.mode ?? ""];
    if (input.movieContext) {
      cacheModeParts.push(`ctx:${input.movieContext.title.toLowerCase()}`);
    }
    if (cleanKeepNames.length > 0) {
      cacheModeParts.push(`glossary:${cleanKeepNames.join("|").toLowerCase()}`);
    }
    const cacheMode = cacheModeParts.length > 1 ? cacheModeParts.join(":") : opts?.mode;
    if (input.segments.length === 0) {
      return { segments: [], provider: "cache", cacheHits: 0 };
    }

    // Check 30-day translation cache first (plan §11.6)
    const cachedResults = new Array<string | null>(input.segments.length).fill(null);
    const missingIndices: number[] = [];
    let cacheHits = 0;

    for (let i = 0; i < input.segments.length; i += 1) {
      const seg = input.segments[i]!;
      const key = buildTranslationCacheKey({
        text: seg.text,
        from: input.from,
        to: input.to,
        style,
        mode: cacheMode,
      });
      const hit = await cache.get(key);
      if (hit !== null) {
        cachedResults[i] = hit;
        cacheHits += 1;
      } else {
        missingIndices.push(i);
      }
    }

    if (missingIndices.length === 0) {
      const cachedSegments = input.segments.map((s, idx) => ({
        ...s,
        translated: cachedResults[idx]!,
      }));
      const glossaryValidation =
        cleanKeepNames.length > 0
          ? validateGlossaryCues(cachedSegments, cleanKeepNames)
          : undefined;
      return {
        segments: glossaryValidation ? glossaryValidation.normalizedSegments : cachedSegments,
        provider: "cache",
        cacheHits,
        ...(glossaryValidation ? { glossaryValidation } : {}),
      };
    }

    const missingSegments = missingIndices.map((idx) => input.segments[idx]!);
    const chain = resolveTranslateChain(opts);
    let firstFailure: { id: string; err: unknown } | null = null;
    let skippedReason: { id: string; reason: string } | null = null;
    const attempts: ProviderAttemptFailure[] = [];

    for (let adapterIdx = 0; adapterIdx < chain.length; adapterIdx += 1) {
      const adapter = chain[adapterIdx]!;
      const hasRemainingBackup = adapterIdx < chain.length - 1;
      const nextAdapter = chain[adapterIdx + 1];
      if (!breaker.canRequest(adapter.id)) {
        if (!skippedReason) skippedReason = { id: adapter.id, reason: "circuit_open" };
        attempts.push({ provider: adapter.id, kind: "circuit_open" });
        if (nextAdapter) {
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "translate",
            provider: adapter.id,
            nextProvider: nextAdapter.id,
            status: "failover",
            reason: "circuit_open",
            message: `Translate provider ${adapter.id} skipped (circuit open) — switching to ${nextAdapter.id}`,
          });
        }
        continue;
      }

      try {
        const res = await adapter.translate(
          {
            segments: missingSegments,
            from: input.from,
            to: input.to,
            style,
            movieContext: input.movieContext,
            keepNames: cleanKeepNames,
          },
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
            mode: cacheMode,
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

        const mergedSegments = input.segments.map((s, idx) => ({
          ...s,
          translated: cachedResults[idx] ?? s.text,
        }));
        const glossaryValidation =
          cleanKeepNames.length > 0
            ? validateGlossaryCues(mergedSegments, cleanKeepNames)
            : undefined;

        return {
          segments: glossaryValidation ? glossaryValidation.normalizedSegments : mergedSegments,
          provider: adapter.id,
          cacheHits,
          fallback,
          ...(glossaryValidation ? { glossaryValidation } : {}),
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        if (err instanceof ApiError && err.code === "GEMINI_KEY_NEEDED" && !hasRemainingBackup) {
          throw err;
        }

        const httpStatus =
          err instanceof ApiError && typeof err.details?.httpStatus === "number"
            ? err.details.httpStatus
            : undefined;
        const terminalKind = classifyTerminalProviderFailure({
          httpStatus,
          detail: err instanceof ApiError ? err.details?.detail : undefined,
          message: err instanceof Error ? err.message : String(err),
        });

        if (terminalKind) {
          // Deterministic failure (geo-block 400 / insufficient balance 402 /
          // rejected key): retrying the same provider can never succeed, so open
          // its breaker right now and fail over within this same request.
          breaker.trip(adapter.id);
          attempts.push({ provider: adapter.id, kind: terminalKind, httpStatus });
          if (!firstFailure) firstFailure = { id: adapter.id, err };
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "translate",
            provider: adapter.id,
            ...(nextAdapter ? { nextProvider: nextAdapter.id } : {}),
            status: nextAdapter ? "failover" : "failed",
            httpStatus,
            reason: describeProviderFailure(terminalKind, httpStatus),
            message: `Translate provider ${adapter.id} is non-retryable (${describeProviderFailure(terminalKind, httpStatus)}) — ${
              nextAdapter ? `switching to ${nextAdapter.id}` : "no backup provider left"
            }`,
          });
          continue;
        }

        breaker.recordFailure(adapter.id);
        if (!firstFailure) firstFailure = { id: adapter.id, err };
        const reason = err instanceof ApiError ? err.code : "provider_error";
        const detail = redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 180);
        attempts.push({
          provider: adapter.id,
          kind: httpStatus === 429 ? "rate_limited" : "error",
          httpStatus,
          note: `${reason}: ${detail}`,
        });
        if (nextAdapter) {
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "translate",
            provider: adapter.id,
            nextProvider: nextAdapter.id,
            status: "failover",
            httpStatus,
            reason,
            message: `Translate provider ${adapter.id} failed (${httpStatus ? `HTTP ${httpStatus}` : reason}: ${detail}) — switching to ${nextAdapter.id}`,
          });
        }
      }
    }

    // Every configured provider is exhausted. Throw one concise summary that
    // names each provider's short reason instead of surfacing a bare timeout.
    const summary = summarizeProviderFailures(attempts);
    if (firstFailure?.err instanceof ApiError) {
      throw new ApiError(firstFailure.err.code, `All translation providers failed: ${summary}`, {
        ...(firstFailure.err.details ?? {}),
        attempts: summary,
      });
    }
    if (skippedReason) {
      throw new ApiError(
        "MAINTENANCE",
        `All translation providers are temporarily unavailable: ${summary}`,
      );
    }
    throw new ApiError(
      "TRANSLATE_UNREACHABLE",
      `Translation failed on all providers: ${summary || "no provider configured"}`,
    );
  }

  async function planRecap(
    input: Parameters<RecapScriptAdapter["plan"]>[0],
    opts?: {
      mode?: string;
      userKeys?: { gemini?: string; geminiKeys?: string[]; groq?: string; groqKeys?: string[]; openrouter?: string; openai?: string; openaiBaseUrl?: string };
      providerPreference?: string | null;
      onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
      signal?: AbortSignal;
    },
  ): Promise<RecapPlan> {
    if (config?.recapAdapter) {
      return config.recapAdapter.plan(input, opts);
    }
    if (aiMock && !config?.fetchImpl) {
      return mockRecapScriptAdapter.plan(input, opts);
    }
    const requestOpenAiBaseUrl = sanitizeEnvValue(opts?.userKeys?.openaiBaseUrl);
    const requestOpenAiKey = sanitizeEnvValue(opts?.userKeys?.openai);
    if (requestOpenAiBaseUrl && !requestOpenAiKey) {
      throw new ApiError(
        "BYOK_INVALID",
        "A personal OpenAI-compatible API key is required when using a custom base URL.",
      );
    }
    const cleanFallbackTitle =
      sanitizeMovieTitle(input.movieContext?.title || input.titleHint) || "Video Recap";
    const isPro = input.mode === "PRO";
    const hasVisualFrames = isPro && Boolean(input.keyframes && input.keyframes.length > 0);
    const geminiModelId = "gemini-2.5-flash";
    const groqModelId = sanitizeEnvValue(process.env.GROQ_MODEL) ?? "llama-3.3-70b-versatile";
    const openrouterModelId =
      sanitizeEnvValue(process.env.OPENROUTER_MODEL) ?? "google/gemini-2.0-flash-001";
    const openaiModelId = sanitizeEnvValue(process.env.OPENAI_MODEL) ?? "gpt-4o-mini";
    const compatBaseUrl = normalizeOpenAiCompatBaseUrl(openaiBaseUrl);

    const ordered = resolveAiProviderOrder({
      providerPreference: opts?.providerPreference,
      providerOrder: config?.providerOrder,
    }).map((p) => (p === "openai-compat" ? "openai" : p));

    const providers: string[] = [];
    for (const p of ordered) {
      if (p === "gemini" && (opts?.userKeys?.gemini || geminiPool.size > 0)) providers.push("gemini");
      if (p === "groq" && (opts?.userKeys?.groq || groqPool.size > 0)) providers.push("groq");
      if (p === "openrouter" && (opts?.userKeys?.openrouter || openrouterKey)) providers.push("openrouter");
      if (p === "openai" && (opts?.userKeys?.openai || opts?.userKeys?.openaiBaseUrl || openaiKey || openaiBaseUrl)) providers.push("openai");
      if (p === "deepseek" && deepseekKey) providers.push("deepseek");
    }

    if (providers.length === 0) {
      return buildFallbackRecapPlan(input.durationSeconds, cleanFallbackTitle, input.targetLength);
    }

    for (let i = 0; i < providers.length; i += 1) {
      const provider = providers[i]!;
      const nextProvider = providers[i + 1];
      if (!breaker.canRequest(`recap:${provider}`)) {
        emitDiagnostic(opts?.onProviderEvent, {
          operation: "recap-script",
          provider,
          ...(nextProvider ? { nextProvider } : {}),
          status: nextProvider ? "failover" : "failed",
          reason: "circuit_open",
          message: `Recap script provider ${provider} skipped (circuit open) — ${
            nextProvider ? `switching to ${nextProvider}` : "falling back to timestamp summary"
          }`,
        });
        continue;
      }
      try {
        let planOut: RecapPlan | undefined;
        if (provider === "gemini" && opts?.userKeys?.gemini) {
          const keys = [...new Set([opts.userKeys.gemini, ...(opts.userKeys.geminiKeys ?? [])].filter(Boolean))];
          let usedTier = 1;
          planOut = await withUserKeyFailover(keys, async (apiKey, index) => {
            usedTier = index + 1;
            return createGeminiRecapAdapter({ apiKey, fetchImpl: registryFetch, throwOnHttpError: true }).plan(input, opts);
          });
          if (usedTier > 1) emitDiagnostic(opts?.onProviderEvent, { operation: "recap-script", provider: "gemini", status: "success", reason: "rate_limit", message: `Tier ${usedTier} Gemini backup key used after primary failure` });
        } else if (provider === "gemini") {
          planOut = await executeWithKeyPool({
            pool: geminiPool,
            modelId: geminiModelId,
            providerLabel: "Gemini",
            providerId: "gemini",
            exhaustedCode: "TRANSLATE_UNREACHABLE",
            fn: (apiKey) =>
              createGeminiRecapAdapter({
                apiKey,
                fetchImpl: registryFetch,
                throwOnHttpError: true,
              }).plan(input, opts),
          });
        } else if (provider === "groq" && opts?.userKeys?.groq) {
          planOut = await createOpenAiCompatibleRecapAdapter({
            id: "groq",
            url: "https://api.groq.com/openai/v1/chat/completions",
            apiKey: opts.userKeys.groq,
            model: groqModelId,
            supportsVision: false,
            fetchImpl: registryFetch,
            throwOnHttpError: true,
          }).plan(input, opts);
        } else if (provider === "groq") {
          planOut = await executeWithKeyPool({
            pool: groqPool,
            modelId: groqModelId,
            providerLabel: "Groq",
            providerId: "groq",
            exhaustedCode: "TRANSLATE_UNREACHABLE",
            fn: (apiKey) =>
              createOpenAiCompatibleRecapAdapter({
                id: "groq",
                url: "https://api.groq.com/openai/v1/chat/completions",
                apiKey,
                model: groqModelId,
                supportsVision: false,
                fetchImpl: registryFetch,
                throwOnHttpError: true,
              }).plan(input, opts),
          });
        } else if (provider === "openrouter") {
          const openrouterModels = [...new Set([
            openrouterModelId,
            "google/gemini-2.0-flash-001",
            "meta-llama/llama-3.3-70b-instruct:free",
          ])];
          let lastOpenrouterError: unknown;
          for (const model of openrouterModels) {
            try {
              planOut = await createOpenAiCompatibleRecapAdapter({
                id: "openrouter",
                url: "https://openrouter.ai/api/v1/chat/completions",
                apiKey: opts?.userKeys?.openrouter || openrouterKey,
                model,
                extraHeaders: { "X-Title": "ALICE Recap Studio" },
                supportsVision: true,
                fetchImpl: registryFetch,
                throwOnHttpError: true,
              }).plan(input, opts);
              break;
            } catch (modelErr) {
              lastOpenrouterError = modelErr;
              const status = modelErr instanceof ApiError && typeof modelErr.details?.httpStatus === "number"
                ? modelErr.details.httpStatus
                : undefined;
              if (![400, 404, 429, 502, 503].includes(status ?? 0)) throw modelErr;
            }
          }
          if (!planOut && lastOpenrouterError) throw lastOpenrouterError;
        } else if (provider === "openai") {
          const useUserKey = Boolean(opts?.userKeys?.openai || opts?.userKeys?.openaiBaseUrl);
          const baseUrl = normalizeOpenAiCompatBaseUrl(useUserKey ? opts?.userKeys?.openaiBaseUrl : openaiBaseUrl);
          planOut = await createOpenAiCompatibleRecapAdapter({
            id: "openai",
            url: `${baseUrl}/chat/completions`,
            apiKey: useUserKey ? opts?.userKeys?.openai ?? "" : openaiKey,
            model: openaiModelId,
            supportsVision: true,
            fetchImpl: registryFetch,
            throwOnHttpError: true,
          }).plan(input, opts);
        } else if (provider === "deepseek") {
          planOut = await createOpenAiCompatibleRecapAdapter({
            id: "deepseek",
            url: "https://api.deepseek.com/chat/completions",
            apiKey: deepseekKey,
            model: "deepseek-chat",
            supportsVision: false,
            fetchImpl: registryFetch,
            throwOnHttpError: true,
          }).plan(input, opts);
        }
        if (planOut) {
          breaker.recordSuccess(`recap:${provider}`);
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "recap-script",
            provider,
            status: "success",
            message: `Recap script generated with ${provider}`,
          });
          return { ...planOut, provider };
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        const httpStatus =
          err instanceof ApiError && typeof err.details?.httpStatus === "number"
            ? err.details.httpStatus
            : undefined;
        const terminalKind = classifyTerminalProviderFailure({
          httpStatus,
          detail: err instanceof ApiError ? err.details?.detail : undefined,
          message: err instanceof Error ? err.message : String(err),
        });
        if (terminalKind) {
          // Geo-block / billing / rejected key: never retry this provider again
          // during this process window; fall over to the next configured one.
          breaker.trip(`recap:${provider}`);
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "recap-script",
            provider,
            ...(nextProvider ? { nextProvider } : {}),
            status: nextProvider ? "failover" : "failed",
            httpStatus,
            reason: describeProviderFailure(terminalKind, httpStatus),
            message: `Recap script provider ${provider} is non-retryable (${describeProviderFailure(terminalKind, httpStatus)}) — ${
              nextProvider ? `switching to ${nextProvider}` : "falling back to timestamp summary"
            }`,
          });
          continue;
        }
        breaker.recordFailure(`recap:${provider}`);
        const reason = err instanceof ApiError ? err.code : "provider_error";
        if (nextProvider) {
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "recap-script",
            provider,
            nextProvider,
            status: "failover",
            httpStatus,
            reason,
            message: `Recap script provider ${provider} failed (${httpStatus ? `HTTP ${httpStatus}` : reason}) — switching to ${nextProvider}`,
          });
        } else {
          emitDiagnostic(opts?.onProviderEvent, {
            operation: "recap-script",
            provider,
            status: "failed",
            httpStatus,
            reason,
            message: `Recap script provider ${provider} failed (${httpStatus ? `HTTP ${httpStatus}` : reason}) — falling back to timestamp summary`,
          });
        }
      }
    }

    return buildFallbackRecapPlan(input.durationSeconds, cleanFallbackTitle, input.targetLength);
  }

  async function lookupMovieContext(
    input: { title: string },
    opts?: {
      providerPreference?: string | null;
      onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
      signal?: AbortSignal;
    },
  ): Promise<MovieContext> {
    return runMovieContextLookup({
      title: input.title,
      aiMock,
      geminiPool,
      groqPool,
      openaiKey,
      openaiBaseUrl,
      deepseekKey,
      openrouterKey,
      providerPreference: opts?.providerPreference,
      providerOrder: config?.providerOrder,
      onProviderEvent: (ev) => emitDiagnostic(opts?.onProviderEvent, ev),
      cache,
      fetchImpl: registryFetch,
      signal: opts?.signal,
    });
  }

  async function condenseScript(
    input: CondenseScriptInput,
    opts?: {
      providerPreference?: string | null;
      onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
      signal?: AbortSignal;
    },
  ) {
    return condenseRecapScript(input, {
      aiMock,
      geminiPool,
      groqPool,
      openaiKey,
      openaiBaseUrl,
      deepseekKey,
      openrouterKey,
      providerPreference: opts?.providerPreference,
      providerOrder: config?.providerOrder,
      onProviderEvent: (ev) => emitDiagnostic(opts?.onProviderEvent, ev),
      fetchImpl: registryFetch,
      signal: opts?.signal,
    });
  }

  async function generateHooks(
    input: Omit<GeneratePosterHooksParams, "aiMock" | "geminiPool" | "groqPool" | "fetchImpl">,
    opts?: {
      providerPreference?: string | null;
      onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
      signal?: AbortSignal;
    },
  ) {
    return runPosterHooks({
      ...input,
      aiMock,
      geminiPool,
      groqPool,
      openaiKey,
      openaiBaseUrl,
      deepseekKey,
      openrouterKey,
      providerPreference: opts?.providerPreference ?? input.providerPreference,
      providerOrder: config?.providerOrder,
      onProviderEvent: (ev) => emitDiagnostic(opts?.onProviderEvent ?? input.onProviderEvent, ev),
      fetchImpl: registryFetch,
      signal: opts?.signal ?? input.signal,
    });
  }

  async function generateCover(
    input: Omit<GenerateAiPosterCoverParams, "aiMock" | "geminiPool" | "fetchImpl">,
    opts?: { signal?: AbortSignal },
  ) {
    return runAiPosterCover({
      ...input,
      aiMock,
      geminiPool,
      fetchImpl: registryFetch,
      signal: opts?.signal ?? input.signal,
    });
  }

  const ttsProviderRegistry = createTtsProviderRegistry({
    providers: config?.ttsProviders,
    fetchImpl: registryFetch,
  });

  async function generateDubbingScript(
    input: {
      segments: readonly Segment[];
      targetLang: string;
      movieContext?: MovieContext;
      narrativePov?: NarrativePov;
    },
    opts?: {
      providerPreference?: string | null;
      onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
      signal?: AbortSignal;
    },
  ) {
    return runGenerateDubbingScript(input.segments, input.targetLang, input.movieContext, {
      aiMock,
      geminiPool,
      groqPool,
      openaiKey,
      openaiBaseUrl,
      deepseekKey,
      openrouterKey,
      providerPreference: opts?.providerPreference,
      providerOrder: config?.providerOrder,
      onProviderEvent: (ev) => emitDiagnostic(opts?.onProviderEvent, ev),
      fetchImpl: registryFetch,
      signal: opts?.signal,
    });
  }

  async function synthesizeTts(
    input: {
      text: string;
      voiceId: string;
      externalVoiceId?: string;
      voiceIdOverride?: string;
      modelId?: string;
      provider?: TtsProviderId;
      sampleAudioUrl?: string | null;
      lang?: string;
      userVoiceProfiles?: readonly UserVoiceProfileRef[];
      rate?: number;
      pitch?: number;
      genre?: Exclude<VoiceGenre, "auto">;
    },
    opts?: { signal?: AbortSignal },
  ): Promise<{ audio: Buffer; seconds: number; provider: string; cacheHit: boolean; fallback?: FallbackNotice }> {
    const resolvedVoice = input.provider
      ? {
          provider: input.provider,
          voiceId: input.voiceId,
          externalVoiceId: input.externalVoiceId,
          sampleAudioUrl: input.sampleAudioUrl,
        }
      : resolveVoiceProfileTarget({
          voiceId: input.voiceId,
          userVoiceProfiles: input.userVoiceProfiles,
        });

    const safeRate = Math.max(0.5, Math.min(2, input.rate ?? 1));
    const cacheKeyHash = createHash("sha256")
      .update(
        `${resolvedVoice.provider}|${resolvedVoice.voiceId}|${input.externalVoiceId ?? resolvedVoice.externalVoiceId ?? ""}|${input.voiceIdOverride ?? ""}|${input.modelId ?? ""}|${safeRate}|${input.pitch ?? 0}|${input.genre ?? ""}|${input.text}`,
      )
      .digest("hex");
    const cacheKey = `alice:tts:${cacheKeyHash}`;
    const cachedB64 = await cache.get(cacheKey);
    if (cachedB64) {
      const audio = Buffer.from(cachedB64, "base64");
      return {
        audio,
        seconds: Math.max(1, Math.ceil(input.text.length / (13 * safeRate))),
        provider: "cache",
        cacheHit: true,
      };
    }

    const usePluggableProvider =
      Boolean(config?.ttsProviders?.length) || resolvedVoice.provider !== "edge";
    if (usePluggableProvider) {
      if (
        aiMock &&
        !config?.ttsProviders?.length &&
        !config?.fetchImpl &&
        resolvedVoice.provider !== "edge" &&
        !process.env.ELEVENLABS_API_KEY &&
        !process.env.FISH_AUDIO_API_KEY &&
        !process.env.CUSTOM_VOICE_CLONE_URL
      ) {
        const res = await mockTtsAdapter.synthesize(
          { ...input, voiceId: resolvedVoice.voiceId },
          { signal: opts?.signal },
        );
        return { ...res, provider: resolvedVoice.provider, cacheHit: false };
      }

      const res = await ttsProviderRegistry.synthesize(
        {
          ...input,
          provider: resolvedVoice.provider,
          voiceId: resolvedVoice.voiceId,
          externalVoiceId: resolvedVoice.externalVoiceId,
          sampleAudioUrl: resolvedVoice.sampleAudioUrl,
        },
        { signal: opts?.signal },
      );
      if (res.audio.byteLength <= 1024 * 1024) {
        await cache.set(cacheKey, res.audio.toString("base64"), TRANSLATION_TTL_SECONDS);
      }
      return { ...res, cacheHit: false };
    }

    const chain: TtsAdapter[] = config?.ttsAdapters?.length
      ? config.ttsAdapters
      : aiMock
        ? [mockTtsAdapter]
        : [
            createEdgeTtsAdapter(),
            ...(geminiPool.size > 0 ? [createPoolBackedGeminiTtsAdapter()] : []),
            ...(openaiKey ? [createOpenAiTtsAdapter(registryFetch, openaiKey)] : []),
            createGoogleTranslateTtsAdapter(registryFetch),
          ];

    let firstFailure: { id: string; err: unknown } | null = null;
    let skippedReason: { id: string; reason: string } | null = null;

    for (const adapter of chain) {
      if (!breaker.canRequest(`tts:${adapter.id}`)) {
        if (!skippedReason) skippedReason = { id: adapter.id, reason: "circuit_open" };
        continue;
      }

      try {
        const res = await adapter.synthesize(
          { ...input, voiceId: resolvedVoice.voiceId },
          { signal: opts?.signal },
        );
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
    generateDubbingScript,
    lookupMovieContext,
    condenseScript,
    generateHooks,
    generateCover,
    synthesizeTts,
    ttsProviderRegistry,
    breaker,
    cache,
    geminiKeyPool: geminiPool,
    groqKeyPool: groqPool,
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
  const clean = sanitizeEnvValue(opts.apiKey) ?? "";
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
    let res: { ok: boolean; message?: string };
    switch (opts.provider) {
      case "GROQ":
        res = await createGroqSttAdapter({
          apiKey: clean,
          id: "user-groq",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
        break;
      case "ASSEMBLYAI":
        res = await createAssemblyAiSttAdapter({
          apiKey: clean,
          id: "user-assemblyai",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
        break;
      case "GEMINI":
        res = await createGeminiTranslateAdapter({
          apiKey: clean,
          id: "user-gemini",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
        break;
      case "OPENROUTER":
        res = await createOpenRouterTranslateAdapter({
          apiKey: clean,
          id: "user-openrouter",
          fetchImpl: opts.fetchImpl,
        }).healthCheck(clean);
        break;
    }
    return res.message ? { ok: res.ok, message: redactSecrets(res.message) } : res;
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? redactSecrets(err.message) : "Validation timed out",
    };
  } finally {
    clearTimeout(timer);
  }
}
