import { createHash } from "node:crypto";
import {
  normalizeOpenAiCompatBaseUrl,
  resolveAiProviderOrder,
  sanitizeEnvValue,
} from "@alice/core/ai-gateway";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import {
  movieContextSchema,
  sanitizeMovieTitle,
  type MovieContext,
} from "@alice/core/pipeline";
import { callGeminiGenerateContent } from "../gemini-models";
import { redactSecrets, type KeyPool } from "../key-pool";
import { extractJsonObject } from "../translate/common";
import type { TranslationCacheStore } from "../translate-cache";
import type { AiProviderDiagnosticEvent } from "../types";

const MOVIE_CTX_TTL_SEC = 30 * 24 * 60 * 60;

export function inferHeuristicMovieContext(
  rawTitle: string,
  source: MovieContext["source"] = "heuristic",
): MovieContext {
  const title = sanitizeMovieTitle(rawTitle) || rawTitle.trim() || "Untitled";
  const lower = `${rawTitle} ${title}`.toLowerCase();

  if (
    /(horror|thriller|room below|basement|haunt|ghost|demon|curse|conjuring|nightmare|terror|scream|evil|paranormal|exorcist|blood|killer|slasher|witch)/i.test(
      lower,
    )
  ) {
    return {
      title,
      genre: "horror",
      suggestedTone: "horror",
      suggestedBgm: "horror-ambient",
      vibeSummary: "Dark, suspenseful atmosphere with rising psychological tension.",
      toneKeywords: ["suspenseful", "eerie", "tense"],
      characters: [],
      plotContext: `Horror/thriller story centered around "${title}". Keep character names consistent and emphasize suspenseful pacing.`,
      source,
    };
  }

  if (
    /(romance|love|heart|wedding|bride|groom|kiss|lover|forever|valentine|darling|marriage|affair|sweet)/i.test(
      lower,
    )
  ) {
    return {
      title,
      genre: "romance",
      suggestedTone: "romance",
      suggestedBgm: "romance-piano",
      vibeSummary: "Warm, emotional, relationship-driven storytelling cadence.",
      toneKeywords: ["warm", "emotional", "intimate"],
      characters: [],
      plotContext: `Romantic drama centered around "${title}". Highlight emotional arcs and interpersonal moments.`,
      source,
    };
  }

  if (
    /(action|wick|mission|heist|fast|furious|war|battle|raid|assassin|fighter|avenger|combat|escape|chase|soldier|rescue|fury|gun)/i.test(
      lower,
    )
  ) {
    return {
      title,
      genre: "action",
      suggestedTone: "action",
      suggestedBgm: "action-pulse",
      vibeSummary: "Fast-paced, high-stakes momentum with punchy scene transitions.",
      toneKeywords: ["energetic", "urgent", "intense"],
      characters: [],
      plotContext: `High-energy action story centered around "${title}". Keep exposition crisp and emphasize key confrontations.`,
      source,
    };
  }

  return {
    title,
    genre: "mystery",
    suggestedTone: "mystery",
    suggestedBgm: "mystery-pad",
    vibeSummary: "Intriguing, clue-driven storytelling with steady narrative tension.",
    toneKeywords: ["intriguing", "steady", "investigative"],
    characters: [],
    plotContext: `Narrative recap for "${title}". Maintain consistent character names and steady investigative pacing.`,
    source,
  };
}

function normalizeCandidateContext(raw: unknown, title: string): MovieContext {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const heuristic = inferHeuristicMovieContext(title, "ai");

  const genreRaw = typeof obj.genre === "string" ? obj.genre.toLowerCase().trim() : "";
  const genre: MovieContext["genre"] =
    genreRaw === "horror" ||
    genreRaw === "romance" ||
    genreRaw === "action" ||
    genreRaw === "mystery" ||
    genreRaw === "drama" ||
    genreRaw === "comedy" ||
    genreRaw === "sci-fi"
      ? genreRaw
      : genreRaw.includes("thrill") || genreRaw.includes("horror")
        ? "horror"
        : genreRaw.includes("rom") || genreRaw.includes("love")
          ? "romance"
          : genreRaw.includes("act") || genreRaw.includes("adv")
            ? "action"
            : heuristic.genre;

  const toneRaw =
    typeof obj.suggestedTone === "string" ? obj.suggestedTone.toLowerCase().trim() : "";
  const suggestedTone: MovieContext["suggestedTone"] =
    toneRaw === "horror" || toneRaw === "romance" || toneRaw === "action" || toneRaw === "mystery"
      ? toneRaw
      : genre === "horror"
        ? "horror"
        : genre === "romance" || genre === "drama"
          ? "romance"
          : genre === "action" || genre === "sci-fi"
            ? "action"
            : "mystery";

  const bgmMap: Record<MovieContext["suggestedTone"], MovieContext["suggestedBgm"]> = {
    horror: "horror-ambient",
    romance: "romance-piano",
    action: "action-pulse",
    mystery: "mystery-pad",
  };

  const bgmRaw = typeof obj.suggestedBgm === "string" ? obj.suggestedBgm.trim() : "";
  const suggestedBgm: MovieContext["suggestedBgm"] =
    bgmRaw === "horror-ambient" ||
    bgmRaw === "romance-piano" ||
    bgmRaw === "action-pulse" ||
    bgmRaw === "mystery-pad" ||
    bgmRaw === "none"
      ? bgmRaw
      : bgmMap[suggestedTone];

  const chars = Array.isArray(obj.characters)
    ? obj.characters
        .map((c) => (typeof c === "string" ? c.trim() : ""))
        .filter((c) => c.length > 0 && c.length <= 60)
        .slice(0, 12)
    : [];

  const keywords = Array.isArray(obj.toneKeywords)
    ? obj.toneKeywords
        .map((k) => (typeof k === "string" ? k.trim() : ""))
        .filter((k) => k.length > 0 && k.length <= 32)
        .slice(0, 6)
    : heuristic.toneKeywords;

  return movieContextSchema.parse({
    title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : title,
    genre,
    suggestedTone,
    suggestedBgm,
    vibeSummary:
      typeof obj.vibeSummary === "string" && obj.vibeSummary.trim()
        ? obj.vibeSummary.trim().slice(0, 380)
        : heuristic.vibeSummary,
    toneKeywords: keywords,
    characters: chars,
    plotContext:
      typeof obj.plotContext === "string" && obj.plotContext.trim()
        ? obj.plotContext.trim().slice(0, 950)
        : heuristic.plotContext,
    source: "ai",
  });
}

function buildMovieContextPrompt(): string {
  return [
    "You are a film and TV series metadata assistant for video recap creators.",
    "Given a movie or series title, infer its primary genre, tone, suggested BGM, main character names (in original English spelling), and a concise 2-sentence plot context.",
    "If the title is unfamiliar or ambiguous, infer cautiously from the title wording without inventing fake celebrity credits, and keep characters empty if unknown.",
    "Return strict JSON only:",
    '{"title":"...","genre":"horror|romance|action|mystery|drama|comedy|sci-fi|other","suggestedTone":"horror|romance|action|mystery","suggestedBgm":"horror-ambient|romance-piano|action-pulse|mystery-pad","vibeSummary":"...","toneKeywords":["..."],"characters":["Name1","Name2"],"plotContext":"..."}',
  ].join(" ");
}

async function callOpenAiCompatibleJson(params: {
  url: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
  system: string;
  user: string;
  fetchFn: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; status: number; text: string | null; detail?: string }> {
  const res = await params.fetchFn(params.url, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
      ...(params.extraHeaders ?? {}),
    },
    body: JSON.stringify({
      model: params.model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
    }),
    signal: params.signal,
  });
  if (!res.ok) {
    const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 200));
    return { ok: false, status: res.status, text: null, detail };
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return {
    ok: true,
    status: res.status,
    text: data.choices?.[0]?.message?.content?.trim() || null,
  };
}

export async function lookupMovieContext(params: {
  title: string;
  aiMock?: boolean;
  geminiPool?: KeyPool;
  groqPool?: KeyPool;
  openaiKey?: string;
  openaiBaseUrl?: string;
  deepseekKey?: string;
  openrouterKey?: string;
  providerPreference?: string | null;
  providerOrder?: readonly string[] | string | null;
  onProviderEvent?: (ev: AiProviderDiagnosticEvent) => void;
  cache?: TranslationCacheStore;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<MovieContext> {
  const cleanTitle = sanitizeMovieTitle(params.title) || params.title.trim();
  if (!cleanTitle) {
    return inferHeuristicMovieContext("Untitled", "heuristic");
  }

  const hash = createHash("sha256").update(cleanTitle.toLowerCase()).digest("hex");
  const cacheKey = `alice:movie_ctx:v1:${hash}`;
  if (params.cache) {
    const cached = await params.cache.get(cacheKey).catch(() => null);
    if (cached) {
      try {
        return movieContextSchema.parse(JSON.parse(cached));
      } catch {
        // ignore stale cache
      }
    }
  }

  if (params.aiMock && !params.fetchImpl) {
    const mockCtx = inferHeuristicMovieContext(cleanTitle, "mock");
    if (mockCtx.characters.length === 0 && cleanTitle.toLowerCase().includes("room below")) {
      mockCtx.characters = ["Elena", "Marcus", "Clara"];
      mockCtx.plotContext =
        "After moving into a quiet house, Elena uncovers a locked basement chamber whose dark past draws Marcus and Clara into escalating terror.";
    }
    if (params.cache) {
      await params.cache.set(cacheKey, JSON.stringify(mockCtx), MOVIE_CTX_TTL_SEC).catch(() => {});
    }
    return mockCtx;
  }

  const fetchFn = params.fetchImpl ?? fetchWithPublicDnsPinning;
  const system = buildMovieContextPrompt();
  const user = JSON.stringify({ title: cleanTitle });

  const openaiKey = sanitizeEnvValue(params.openaiKey);
  const openrouterKey = sanitizeEnvValue(params.openrouterKey);
  const deepseekKey = sanitizeEnvValue(params.deepseekKey);
  const compatBaseUrl = normalizeOpenAiCompatBaseUrl(
    sanitizeEnvValue(params.openaiBaseUrl) ?? sanitizeEnvValue(process.env.OPENAI_BASE_URL),
  );

  const ordered = resolveAiProviderOrder({
    providerPreference: params.providerPreference,
    providerOrder: params.providerOrder,
  }).map((p) => (p === "openai-compat" ? "openai" : p));

  const providers: string[] = [];
  for (const p of ordered) {
    if (p === "gemini" && params.geminiPool && params.geminiPool.size > 0) providers.push("gemini");
    else if (p === "groq" && params.groqPool && params.groqPool.size > 0) providers.push("groq");
    else if (p === "openrouter" && openrouterKey) providers.push("openrouter");
    else if (p === "openai" && openaiKey) providers.push("openai");
  }
  if (deepseekKey && !providers.includes("deepseek")) providers.push("deepseek");

  for (let i = 0; i < providers.length; i += 1) {
    const provider = providers[i]!;
    const nextProvider = providers[i + 1];
    let httpStatus: number | undefined;
    let failureReason: string | undefined;

    try {
      let rawText: string | null = null;

      if (provider === "gemini" && params.geminiPool) {
        const picked = params.geminiPool.pickKeyForModel("gemini-2.5-flash-lite");
        if (!picked) continue;
        params.geminiPool.recordKeyModelRequest(picked.id, "gemini-2.5-flash-lite");
        const { res } = await callGeminiGenerateContent({
          fetchFn,
          apiKey: picked.rawKey,
          tier: "lite",
          body: {
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: "application/json",
            },
          },
          signal: params.signal,
        });
        httpStatus = res.status;
        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
        } else {
          if (res.status === 429) {
            params.geminiPool.markKeyCooldown(picked.id, "gemini-2.5-flash-lite", 30_000);
          }
          failureReason = `HTTP ${res.status}`;
        }
      } else if (provider === "groq" && params.groqPool) {
        const picked = params.groqPool.pickKeyForModel("llama-3.3-70b-versatile");
        if (!picked) continue;
        params.groqPool.recordKeyModelRequest(picked.id, "llama-3.3-70b-versatile");
        const out = await callOpenAiCompatibleJson({
          url: "https://api.groq.com/openai/v1/chat/completions",
          apiKey: picked.rawKey,
          model: sanitizeEnvValue(process.env.GROQ_MODEL) ?? "llama-3.3-70b-versatile",
          system,
          user,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "openrouter" && openrouterKey) {
        const out = await callOpenAiCompatibleJson({
          url: "https://openrouter.ai/api/v1/chat/completions",
          apiKey: openrouterKey,
          model: sanitizeEnvValue(process.env.OPENROUTER_MODEL) ?? "google/gemini-2.0-flash-001",
          extraHeaders: { "X-Title": "ALICE Recap Studio" },
          system,
          user,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "openai") {
        const out = await callOpenAiCompatibleJson({
          url: `${compatBaseUrl}/chat/completions`,
          apiKey: openaiKey!,
          model: sanitizeEnvValue(process.env.OPENAI_MODEL) ?? "gpt-4o-mini",
          system,
          user,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "deepseek" && deepseekKey) {
        const out = await callOpenAiCompatibleJson({
          url: "https://api.deepseek.com/chat/completions",
          apiKey: deepseekKey,
          model: "deepseek-chat",
          system,
          user,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      }

      if (rawText) {
        const parsed = extractJsonObject(rawText);
        const ctx = normalizeCandidateContext(parsed, cleanTitle);
        if (params.cache) {
          await params.cache.set(cacheKey, JSON.stringify(ctx), MOVIE_CTX_TTL_SEC).catch(() => {});
        }
        params.onProviderEvent?.({
          operation: "movie-context",
          provider,
          status: "success",
          message: `Movie context resolved via ${provider}`,
        });
        return ctx;
      }

      if (!failureReason) failureReason = "invalid_or_empty_json";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      failureReason = err instanceof Error ? redactSecrets(err.message) : "error";
    }

    if (nextProvider) {
      params.onProviderEvent?.({
        operation: "movie-context",
        provider,
        nextProvider,
        status: "failover",
        httpStatus,
        reason: failureReason,
        message: `Movie context provider ${provider} failed (${failureReason ?? "error"}) — switching to ${nextProvider}`,
      });
    }
  }

  return inferHeuristicMovieContext(cleanTitle, "heuristic");
}
