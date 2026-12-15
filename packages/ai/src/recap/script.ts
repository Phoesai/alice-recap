import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import type { TargetLength } from "@alice/core/look";
import { buildKeepNamesPromptInstruction } from "@alice/core/glossary";
import { narrativePovPromptInstruction, type NarrativePov } from "@alice/core/studio";
import {
  buildFallbackRecapPlan,
  computeTargetRecapDuration,
  getTargetLengthGuide,
  normalizeRecapPlan,
  sanitizeMovieTitle,
  validateRecapPlan,
  type MovieContext,
  type RecapPlan,
} from "@alice/core/pipeline";
import { callGeminiGenerateContent } from "../gemini-models";
import { redactSecrets } from "../key-pool";
import type { RecapKeyframe, RecapScriptAdapter, Segment } from "../types";
import { buildBurmeseHumanizerInstruction, extractJsonObject } from "../translate/common";

const DEFAULT_AI_MODEL = "gemini-2.5-flash";
const DEFAULT_PRO_MODEL = "gemini-2.5-flash";

const recapPlanSchema = z.object({
  keep: z.array(
    z.object({
      start: z.coerce.number(),
      end: z.coerce.number(),
      narration: z.string().optional(),
    }),
  ),
  order: z.array(z.coerce.number().int()).optional(),
  title: z.string().default("Video Recap"),
  hook: z.string().default(""),
});

function formatTimestampMmSs(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function languageDisplayName(lang: string): string {
  if (lang === "my") return "Burmese (natural spoken Myanmar storytelling style)";
  return "English (concise cinematic recap narration)";
}

/**
 * Condenses very long transcripts (e.g. 1-hour+ films) into timestamped beats
 * so LLMs receive the complete narrative arc without blowing context limits.
 */
function condenseTranscriptForPrompt(segments: readonly Segment[], maxEntries = 220): Array<{
  start: number;
  end: number;
  text: string;
}> {
  const cleaned = segments
    .map((s) => ({
      start: Number(s.start.toFixed(1)),
      end: Number(s.end.toFixed(1)),
      text: (s.translated ?? s.text ?? "").trim(),
    }))
    .filter((s) => s.text.length > 0);

  if (cleaned.length <= maxEntries) return cleaned;

  const groupSize = Math.ceil(cleaned.length / maxEntries);
  const grouped: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < cleaned.length; i += groupSize) {
    const slice = cleaned.slice(i, i + groupSize);
    if (slice.length === 0) continue;
    grouped.push({
      start: slice[0]!.start,
      end: slice[slice.length - 1]!.end,
      text: slice.map((x) => x.text).join(" "),
    });
  }
  return grouped;
}

/**
 * Builds the system instruction for recap plan generation. Exported so tests and
 * callers can assert on POV / length-preset wiring without running the adapter.
 */
export function buildRecapSystemInstruction(input: {
  mode: "AI" | "PRO";
  lang: string;
  durationSeconds: number;
  hasVisualFrames: boolean;
  movieContext?: MovieContext;
  targetLength?: TargetLength;
  narrativePov?: NarrativePov;
  keepNames?: readonly string[];
}): string {
  const povLine = input.narrativePov
    ? narrativePovPromptInstruction(input.narrativePov, input.lang)
    : null;
  const ctxLines: string[] = [];
  if (input.movieContext) {
    ctxLines.push(
      `Movie/Series Context: Title="${input.movieContext.title}", Genre="${input.movieContext.genre}", Vibe="${input.movieContext.vibeSummary}".`,
    );
    if (input.movieContext.characters.length > 0) {
      ctxLines.push(
        `Main characters (ALWAYS preserve these exact names verbatim in original spelling): ${input.movieContext.characters.join(", ")}.`,
      );
    }
    if (input.movieContext.plotContext) {
      ctxLines.push(`Plot context: ${input.movieContext.plotContext}`);
    }
  }
  const keepNamesInstruction = buildKeepNamesPromptInstruction(input.keepNames);
  if (keepNamesInstruction) ctxLines.push(keepNamesInstruction);
  const humanizerInstruction = input.lang === "my" ? buildBurmeseHumanizerInstruction("recap") : null;

  if (input.mode !== "PRO") {
    return [
      "Select the most engaging intervals for a short video recap.",
      `Target language for title and hook: ${languageDisplayName(input.lang)}.`,
      ...(humanizerInstruction ? [humanizerInstruction] : []),
      ...(povLine ? [povLine] : []),
      ...ctxLines,
      'Return strict JSON: { "keep": [{"start":0,"end":10}], "order":[0], "title":"...", "hook":"..." }.',
      "Rules: total kept duration <= 60% of source, each segment >= 2s, no duplicates. Never output raw filenames or .mp4 extensions in title or hook.",
    ].join(" ");
  }

  const targetLength = input.targetLength ?? "standard";
  const target = computeTargetRecapDuration(input.durationSeconds, targetLength);
  const guide = getTargetLengthGuide(targetLength);
  const targetLang = languageDisplayName(input.lang);
  const paceHint =
    input.lang === "my"
      ? `Write roughly 10-12 characters of narration per second of clip length (${guide.myCharRange} total). CRITICAL MYANMAR RULES: Keep ALL English/foreign character names, person names, and proper nouns in their original English spelling (e.g. Alex, Sarah, John, Emma) — NEVER translate or transliterate names into Burmese script. Use accurate standard Myanmar Unicode spelling and warm, expressive spoken storytelling phrasing punctuated with clear ။ sentence stops and ၊ breath pauses (never robotic run-on text or Zawgyi).`
      : `Write roughly 2.2 words of narration per second of clip length (${guide.wordRange} total). Keep character names in original spelling.`;

  return [
    "Select the most engaging intervals for a short video recap and write a true visual storytelling movie recap script.",
    `Target language: ${targetLang}.`,
    `CRITICAL OUTPUT LANGUAGE REQUIREMENT: You MUST write "title", "hook", AND every "keep[i].narration" in ${targetLang}. Do NOT leave "title" or "hook" in English when the target language is Burmese, and NEVER use raw filenames or extensions like .mp4/.mkv as the title or hook.`,
    ...ctxLines,
    input.hasVisualFrames
      ? "You are given timestamped video keyframes AND the spoken dialogue transcript. Look closely at the visual scenes (characters, actions, emotions, locations, twists) together with the dialogue."
      : "Use the timestamped dialogue transcript to reconstruct the complete story arc (setup, conflict, climax, resolution).",
    "Do NOT literally translate dialogue line-by-line. Instead, narrate what happens in the story in engaging third-person storytelling prose (like a movie recap narrator).",
    "Humanize the narration: use natural spoken-storytelling cadence, varied sentence openings, and direct, specific phrasing; avoid robotic AI clichés, repetitive transitions, and stiff wording.",
    ...(humanizerInstruction ? [humanizerInstruction] : []),
    ...(povLine ? [povLine] : []),
    `Recap length preset (${guide.label}): keep total selected clip duration concise between ${target.minSec}s and ${target.maxSec}s (target ~${target.targetSec}s; ~${guide.wordRange}; never exceed 58% of source duration, even for 20+ minute source films, so output stays punchy in 3-5 parts).`,
    "Choose 4 to 14 key visual scenes (`keep`), each >= 3s (or >= 2s for short clips), chronological, non-overlapping, within [0, duration].",
    "For each kept clip, write `narration` in the target language describing what unfolds visually and dramatically during that clip.",
    paceHint,
    "Optionally use `order` to put a dramatic hook scene first (e.g. [2, 0, 1, 3]), otherwise [0, 1, 2, ...].",
    'Return strict JSON only: { "keep": [{"start":0,"end":15,"narration":"..."}], "order":[0], "title":"...", "hook":"..." }.',
  ].join(" ");
}

function buildUserParts(
  input: {
    segments: Segment[];
    durationSeconds: number;
    mode: "AI" | "PRO";
    lang: string;
    keyframes?: RecapKeyframe[];
    titleHint?: string;
    movieContext?: MovieContext;
  },
  isPro: boolean,
): Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  const keyframes = isPro ? input.keyframes ?? [] : [];

  if (keyframes.length > 0) {
    parts.push({
      text: `Visual keyframes sampled across this ${Math.round(input.durationSeconds)}s video:`,
    });
    for (const kf of keyframes) {
      parts.push({
        text: `[Frame at ${formatTimestampMmSs(kf.timestampSec)} / ${kf.timestampSec.toFixed(1)}s]`,
      });
      parts.push({
        inlineData: {
          mimeType: kf.mimeType,
          data: kf.dataBase64,
        },
      });
    }
  }

  const cleanHint = sanitizeMovieTitle(input.movieContext?.title || input.titleHint) || input.titleHint;
  parts.push({
    text: JSON.stringify({
      titleHint: cleanHint,
      movieContext: input.movieContext
        ? {
            title: input.movieContext.title,
            genre: input.movieContext.genre,
            vibeSummary: input.movieContext.vibeSummary,
            characters: input.movieContext.characters,
            plotContext: input.movieContext.plotContext,
          }
        : undefined,
      duration: Number(input.durationSeconds.toFixed(2)),
      mode: input.mode,
      lang: input.lang,
      transcript: condenseTranscriptForPrompt(input.segments),
    }),
  });

  return parts;
}

function buildJsonPayloadText(
  input: {
    segments: Segment[];
    durationSeconds: number;
    mode: "AI" | "PRO";
    lang: string;
    keyframes?: RecapKeyframe[];
    titleHint?: string;
    movieContext?: MovieContext;
  },
  isPro: boolean,
): string {
  const cleanHint =
    sanitizeMovieTitle(input.movieContext?.title || input.titleHint) || input.titleHint;
  const keyframes = isPro ? input.keyframes ?? [] : [];
  return JSON.stringify({
    titleHint: cleanHint,
    movieContext: input.movieContext
      ? {
          title: input.movieContext.title,
          genre: input.movieContext.genre,
          vibeSummary: input.movieContext.vibeSummary,
          characters: input.movieContext.characters,
          plotContext: input.movieContext.plotContext,
        }
      : undefined,
    duration: Number(input.durationSeconds.toFixed(2)),
    mode: input.mode,
    lang: input.lang,
    keyframeTimestampsSec: keyframes.map((k) => Number(k.timestampSec.toFixed(1))),
    transcript: condenseTranscriptForPrompt(input.segments),
  });
}

export function createGeminiRecapAdapter(opts: {
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
  throwOnHttpError?: boolean;
}): RecapScriptAdapter {
  const fetchFn = opts.fetchImpl ?? fetch;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";

  return {
    id: "gemini",
    async plan(input, callOpts): Promise<RecapPlan> {
      const fallbackTitle =
        sanitizeMovieTitle(input.movieContext?.title || input.titleHint) || "Video Recap";
      const targetLength = input.targetLength ?? "standard";
      if (!apiKey) {
        if (opts.throwOnHttpError) {
          throw new ApiError("TRANSLATE_UNREACHABLE", "Gemini API key missing", {
            provider: "gemini",
          });
        }
        return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength);
      }

      const isPro = input.mode === "PRO";
      const hasVisualFrames = isPro && Boolean(input.keyframes && input.keyframes.length > 0);
      const model =
        opts.model ?? (isPro || hasVisualFrames ? DEFAULT_PRO_MODEL : DEFAULT_AI_MODEL);
      const system = buildRecapSystemInstruction({
        mode: input.mode,
        lang: input.lang,
        durationSeconds: input.durationSeconds,
        hasVisualFrames,
        movieContext: input.movieContext,
        targetLength,
        narrativePov: input.narrativePov,
        keepNames: input.keepNames,
      });
      const userParts = buildUserParts(input, isPro);
      const maxAttempts = isPro ? 2 : 1;
      let validationAttempts = 0;
      let transientRetries = 0;
      const transientBackoffMs = [1500, 3000, 5000] as const;
      let lastError: unknown = null;

      while (validationAttempts < maxAttempts) {
        try {
          const preferredModel = transientRetries === 0 ? opts.model ?? model : "gemini-2.0-flash";
          const { res } = await callGeminiGenerateContent({
            fetchFn,
            apiKey,
            tier: "flash",
            preferredModel,
            ignoreCachedModel: transientRetries > 0,
            body: {
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: "user", parts: userParts }],
              generationConfig: {
                temperature: isPro ? 0.45 : 0.3,
                responseMimeType: "application/json",
              },
            },
            signal: callOpts?.signal,
          });

          if (!res.ok) {
            const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
            if ([429, 503].includes(res.status) && transientRetries < transientBackoffMs.length) {
              await new Promise((resolve) => setTimeout(resolve, transientBackoffMs[transientRetries]!));
              transientRetries += 1;
              continue;
            }
            if (opts.throwOnHttpError) {
              if (res.status === 401 || res.status === 403) {
                throw new ApiError("TRANSLATE_UNREACHABLE", "Gemini key rejected", {
                  provider: "gemini", httpStatus: res.status, detail,
                });
              }
              if (res.status === 429) {
                const retryHeaderRaw = res.headers.get("retry-after");
                const parsedRetry = retryHeaderRaw ? Number.parseInt(retryHeaderRaw, 10) : Number.NaN;
                const retryAfterHeaderSec = Number.isFinite(parsedRetry) ? parsedRetry : undefined;
                throw new ApiError("RATE_LIMITED_PROVIDER", "Gemini recap rate limited", {
                  provider: "gemini", httpStatus: 429,
                  retryAfterSec: retryAfterHeaderSec ?? 20,
                  ...(retryAfterHeaderSec !== undefined ? { retryAfterHeaderSec } : {}), detail,
                });
              }
              throw new ApiError("TRANSLATE_UNREACHABLE", `Gemini recap HTTP ${res.status}`, {
                provider: "gemini", httpStatus: res.status, detail,
              });
            }
            return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength);
          }

          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
          const parsedRaw = recapPlanSchema.parse(extractJsonObject(raw));
          const candidate: RecapPlan = {
            keep: parsedRaw.keep,
            order: parsedRaw.order && parsedRaw.order.length > 0
              ? parsedRaw.order
              : parsedRaw.keep.map((_, i) => i),
            title: parsedRaw.title || fallbackTitle,
            hook: parsedRaw.hook || "",
            visualAnalyzed: hasVisualFrames,
          };
          const normalized = normalizeRecapPlan(candidate, input.durationSeconds, targetLength);
          if (normalized) return normalized;
          if (validateRecapPlan(candidate, input.durationSeconds)) return candidate;
          lastError = new ApiError("TRANSLATE_UNREACHABLE", "Gemini recap plan failed validation", {
            provider: "gemini",
          });
          validationAttempts += 1;
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          const status = err instanceof ApiError && typeof err.details?.httpStatus === "number"
            ? err.details.httpStatus
            : undefined;
          if ([429, 503].includes(status ?? 0) && transientRetries < transientBackoffMs.length) {
            await new Promise((resolve) => setTimeout(resolve, transientBackoffMs[transientRetries]!));
            transientRetries += 1;
            continue;
          }
          if (err instanceof ApiError && opts.throwOnHttpError) throw err;
          lastError = err;
          validationAttempts += 1;
        }
      }

      if (opts.throwOnHttpError && lastError) {
        if (lastError instanceof ApiError) throw lastError;
        throw new ApiError(
          "TRANSLATE_UNREACHABLE",
          lastError instanceof Error ? lastError.message : "Gemini recap plan failed",
          { provider: "gemini" },
        );
      }

      return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength);
    },
  };
}

export function createOpenAiCompatibleRecapAdapter(opts: {
  id: "groq" | "openrouter" | "openai" | "deepseek";
  url: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
  supportsVision?: boolean;
  fetchImpl?: typeof fetch;
  throwOnHttpError?: boolean;
}): RecapScriptAdapter {
  const fetchFn = opts.fetchImpl ?? fetch;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";

  return {
    id: opts.id,
    async plan(input, callOpts): Promise<RecapPlan> {
      const fallbackTitle =
        sanitizeMovieTitle(input.movieContext?.title || input.titleHint) || "Video Recap";
      const targetLength = input.targetLength ?? "standard";
      if (!apiKey && opts.id !== "openai") {
        throw new ApiError("TRANSLATE_UNREACHABLE", `${opts.id} API key missing`, {
          provider: opts.id,
        });
      }

      const isPro = input.mode === "PRO";
      const keyframes = isPro && opts.supportsVision ? (input.keyframes ?? []).slice(0, 6) : [];
      const hasVisualFrames = keyframes.length > 0;
      const system = buildRecapSystemInstruction({
        mode: input.mode,
        lang: input.lang,
        durationSeconds: input.durationSeconds,
        hasVisualFrames,
        movieContext: input.movieContext,
        targetLength,
        narrativePov: input.narrativePov,
        keepNames: input.keepNames,
      });
      const jsonText = buildJsonPayloadText(input, isPro);

      const userContent:
        | string
        | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> =
        hasVisualFrames
          ? [
              ...keyframes.map((kf) => ({
                type: "image_url" as const,
                image_url: { url: `data:${kf.mimeType};base64,${kf.dataBase64}` },
              })),
              { type: "text" as const, text: jsonText },
            ]
          : jsonText;

      const sendRequest = async (includeJsonFormat: boolean, forceTextOnly: boolean) =>
        fetchFn(opts.url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey || "local-compat"}`,
            "Content-Type": "application/json",
            ...(opts.extraHeaders ?? {}),
          },
          body: JSON.stringify({
            model: opts.model,
            temperature: isPro ? 0.45 : 0.3,
            ...(includeJsonFormat ? { response_format: { type: "json_object" } } : {}),
            messages: [
              { role: "system", content: system },
              { role: "user", content: forceTextOnly ? jsonText : userContent },
            ],
          }),
          signal: callOpts?.signal,
        });

      let res = await sendRequest(true, false);
      if (res.status === 400) {
        const preview = await res.clone().text().catch(() => "");
        const needsPlainText = /image_url|vision|multimodal/i.test(preview);
        const needsNoFormat = /response_format|json_object|unsupported/i.test(preview);
        if (needsPlainText || needsNoFormat) {
          res = await sendRequest(!needsNoFormat, needsPlainText);
        }
      }

      if (!res.ok) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        if (res.status === 429) {
          const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "15", 10);
          throw new ApiError("RATE_LIMITED_PROVIDER", `${opts.id} recap rate limited`, {
            provider: opts.id,
            httpStatus: 429,
            retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : 15,
            detail,
          });
        }
        throw new ApiError("TRANSLATE_UNREACHABLE", `${opts.id} recap HTTP ${res.status}`, {
          provider: opts.id,
          httpStatus: res.status,
          detail,
        });
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = data.choices?.[0]?.message?.content ?? "";
      const parsedRaw = recapPlanSchema.parse(extractJsonObject(raw));
      const candidate: RecapPlan = {
        keep: parsedRaw.keep,
        order:
          parsedRaw.order && parsedRaw.order.length > 0
            ? parsedRaw.order
            : parsedRaw.keep.map((_, i) => i),
        title: parsedRaw.title || fallbackTitle,
        hook: parsedRaw.hook || "",
        visualAnalyzed: hasVisualFrames,
      };
      const normalized = normalizeRecapPlan(candidate, input.durationSeconds, targetLength);
      if (normalized) return normalized;
      if (validateRecapPlan(candidate, input.durationSeconds)) return candidate;

      if (opts.throwOnHttpError) {
        throw new ApiError("TRANSLATE_UNREACHABLE", `${opts.id} recap returned invalid intervals`, {
          provider: opts.id,
        });
      }
      return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength);
    },
  };
}
