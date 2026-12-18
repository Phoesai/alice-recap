import { sanitizeEnvValue, validateOpenAiCompatRequestUrl } from "@alice/core/ai-gateway";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import type { TargetLength } from "@alice/core/look";
import { ENDING_STYLE_LABELS, type EndingStyle } from "@alice/core/studio";
import { buildKeepNamesPromptInstruction } from "@alice/core/glossary";
import { narrativePovPromptInstruction, type NarrativePov } from "@alice/core/studio";
import {
  buildFallbackCreatorPostKit,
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

const endingStyleSchema = z.enum(["human-nature", "transformation", "question", "true-fact", "lighthearted"]);
const postKitSchema = z.object({
  youtubeTitles: z.tuple([z.string().trim().min(1), z.string().trim().min(1), z.string().trim().min(1)]),
  youtubeDescription: z.string().trim().min(1),
  youtubeChapters: z.array(z.object({ timestamp: z.string().trim().min(1), title: z.string().trim().min(1) })),
  socialCaption: z.string().trim().min(1),
  hashtags: z.array(z.string().trim().min(1)),
  thumbnailTexts: z.tuple([z.string().trim().min(1), z.string().trim().min(1), z.string().trim().min(1)]),
});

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
  endingStyle: endingStyleSchema.optional(),
  suggestedPersonalTake: z.string().optional(),
  postKit: z.unknown().nullable().optional(),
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
  endingStyle?: EndingStyle;
  noEnding?: boolean;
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
    if (input.movieContext.plotContext) ctxLines.push(`Plot context: ${input.movieContext.plotContext}`);
  }
  const keepNamesInstruction = buildKeepNamesPromptInstruction(input.keepNames);
  if (keepNamesInstruction) ctxLines.push(keepNamesInstruction);
  const humanizerInstruction = input.lang === "my" ? buildBurmeseHumanizerInstruction("recap") : null;
  const endingStyle = input.endingStyle ?? "human-nature";
  const endingLabel = ENDING_STYLE_LABELS[endingStyle];
  const targetLength = input.targetLength ?? "standard";
  const target = computeTargetRecapDuration(input.durationSeconds, targetLength);
  const guide = getTargetLengthGuide(targetLength);
  const targetLang = languageDisplayName(input.lang);
  const paceHint = input.lang === "my"
    ? "Use natural spoken Burmese prose (စကားပြေ), correctly punctuated with ။ and ၊ for Edge TTS Nilar/Thiha. Aim for about 10–12 Myanmar characters per spoken second: the opening-hook narration is about 600–720 characters for 60 seconds; each later body beat is about 250–325 characters for 25–27 seconds. Preserve locked names exactly in original spelling and honor supplied custom lexicon replacements."
    : "Use natural spoken prose paced for Edge TTS. The opening-hook narration should be about 120–140 words for 60 seconds; each later body beat should be about 55–65 words for 25–27 seconds. Preserve character names exactly in original spelling.";

  const endingInstructions = input.noEnding
    ? [
        "NO ENDING / NO OUTRO MODE: Do NOT add any outro, closing commentary, moral lesson, personal take, or call-to-action (CTA) at the end of the final keep[i].narration.",
        "End strictly on the last story event/action itself. Return suggestedPersonalTake as an empty string \"\".",
      ]
    : [
        `SELECTED ENDING STYLE: ${endingStyle} — Burmese label “${endingLabel.my}” / English “${endingLabel.en}”. Tailor the last narration beat to this style without claiming unsupported facts.`,
        `ENDING STYLE GUIDE: human-nature = compare the character's choice with a relatable human impulse; transformation = summarize how the character changed; question = end on one provocative audience question; true-fact = add a verified real-world/behind-the-scenes fact only if explicitly supported by the supplied context, otherwise use a cautious contextual observation; lighthearted = finish with a gentle witty wrap-up that fits the story.`,
        "Return suggestedPersonalTake as exactly one natural Burmese creator-commentary sentence (for English narration, still write this creator take in Burmese) that adds a clearly personal/transformative interpretation rather than retelling plot.",
      ];

  return [
    "Select the most engaging intervals in chronological order and write a complete, human-sounding recap narration with a useful creator post kit.",
    `Target language for title, hook, narration, commentary, and post-kit copy: ${targetLang}.`,
    `CRITICAL OUTPUT LANGUAGE REQUIREMENT: Write title, hook, every keep[i].narration, suggestedPersonalTake, and Burmese social copy in the requested target language. Keep all locked character names, person names, and proper nouns exactly as supplied; never transliterate them.`,
    ...ctxLines,
    input.hasVisualFrames
      ? "Analyze the timestamped video keyframes together with the dialogue transcript: use visible actions, locations, emotion, and turning points, and never invent facts absent from the material."
      : "Use the timestamped dialogue transcript to reconstruct the story world, rules, protagonist, goal, obstacle, stakes, transformation, climax, and resolution without inventing facts.",
    "OPENING 60-SECOND HOOK: The first keep[0].narration is a complete opening hook lasting about 60 spoken seconds. From its very first sentence establish the story world's rules, the protagonist's concrete goal, the main obstacle, and immediate stakes. Start in the action or with a specific dilemma; do not waste time on greetings or generic setup.",
    `STRICTLY FORBIDDEN robotic openings (never use these phrases or close variants): "ဒီနေ့မှာတော့ ကျွန်တော်တို့ ကြည့်ရှုသွားမှာကတော့..." and "မင်္ဂလာပါ ပရိသတ်ကြီးခင်ဗျာ...". No channel greetings, AI self-introductions, or promises to explain the movie.`,
    "25–27 SECOND NARRATIVE BEATS: Every keep[i].narration after keep[0] is one tight 25–27 second spoken story beat. Each beat advances cause-and-effect, varies its sentence opening, avoids repetitive transitions, and ends on a meaningful reveal, decision, or consequence.",
    ...endingInstructions,
    "Do NOT translate dialogue literally. Use a natural spoken-storytelling cadence and specific human motivations; vary cadence, use breath-friendly clauses, and avoid robotic AI clichés.",
    ...(humanizerInstruction ? [humanizerInstruction] : []),
    ...(povLine ? [povLine] : []),
    `Recap clip-selection budget (${guide.label}): choose between ${target.minSec}s and ${target.maxSec}s of total selected source clip duration (target ~${target.targetSec}s; never exceed 58% of source). Choose 4–14 chronological, non-overlapping intervals (>=3s each, >=2s for short sources). The requested spoken hook/beat durations are narration pacing targets; do not fabricate or mislabel source timestamps to satisfy them.`,
    "For English 3–5 minute recaps, aim for ~450–750 words total; use spoken-duration and Burmese character guidance for Burmese narration.",
    paceHint,
    "Create one coherent narration arc. `hook` is a concise title-card hook; `keep[0].narration` contains the actual 60-second spoken opener, and subsequent keep narrations are 25–27 second body beats.",
    `Return strict JSON only: { "keep":[{"start":0,"end":30,"narration":"..."}], "order":[0], "title":"...", "hook":"...", "endingStyle":"human-nature", "suggestedPersonalTake":"...", "postKit":{"youtubeTitles":["...","...","..."],"youtubeDescription":"...","youtubeChapters":[{"timestamp":"00:00","title":"..."}],"socialCaption":"...","hashtags":["#MovieRecapMyanmar","#ဇာတ်ကားအကျဉ်း"],"thumbnailTexts":["...","...","..."]}}.`,
    "postKit requirements: exactly 3 high-CTR Burmese or bilingual YouTube titles; SEO-ready Burmese description; timestamped chapters aligned to the concatenated recap timeline starting at 00:00; ready-to-post TikTok/Facebook Reels caption; relevant Burmese and English hashtags; exactly 3 thumbnail overlays, each 3–5 short words. Produce this in the same response/call as the recap, at no extra generation or credit cost. Never include unsupported copyright/ownership claims.",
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
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";

  return {
    id: "gemini",
    async plan(input, callOpts): Promise<RecapPlan> {
      const fallbackTitle =
        sanitizeMovieTitle(input.movieContext?.title || input.titleHint) || "Video Recap";
      const targetLength = input.targetLength ?? "standard";
      const noEnding = Boolean((input as { noEnding?: boolean }).noEnding);
      if (!apiKey) {
        if (opts.throwOnHttpError) {
          throw new ApiError("TRANSLATE_UNREACHABLE", "Gemini API key missing", {
            provider: "gemini",
          });
        }
        return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength, input.endingStyle, input.lang);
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
        endingStyle: input.endingStyle,
        noEnding,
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
            return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength, input.endingStyle, input.lang);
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
            endingStyle: parsedRaw.endingStyle ?? input.endingStyle ?? "human-nature",
            suggestedPersonalTake: noEnding
              ? ""
              : parsedRaw.suggestedPersonalTake?.trim() || buildFallbackRecapPlan(
                  input.durationSeconds,
                  parsedRaw.title || fallbackTitle,
                  targetLength,
                  parsedRaw.endingStyle ?? input.endingStyle,
                  input.lang,
                ).suggestedPersonalTake,
            postKit: postKitSchema.safeParse(parsedRaw.postKit).success
              ? postKitSchema.parse(parsedRaw.postKit)
              : buildFallbackCreatorPostKit({ title: parsedRaw.title || fallbackTitle, hook: parsedRaw.hook, keep: parsedRaw.keep, lang: input.lang }),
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

      return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength, input.endingStyle, input.lang);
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
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";
  const requestUrl = validateOpenAiCompatRequestUrl(opts.url);

  return {
    id: opts.id,
    async plan(input, callOpts): Promise<RecapPlan> {
      const fallbackTitle =
        sanitizeMovieTitle(input.movieContext?.title || input.titleHint) || "Video Recap";
      const targetLength = input.targetLength ?? "standard";
      const noEnding = Boolean((input as { noEnding?: boolean }).noEnding);
      if (!apiKey) {
        throw new ApiError("GEMINI_KEY_NEEDED", `${opts.id} API key missing`, {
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
        endingStyle: input.endingStyle,
        noEnding,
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
        fetchFn(requestUrl, {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: `Bearer ${apiKey}`,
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
        endingStyle: parsedRaw.endingStyle ?? input.endingStyle ?? "human-nature",
        suggestedPersonalTake: noEnding
          ? ""
          : parsedRaw.suggestedPersonalTake?.trim() || buildFallbackRecapPlan(
              input.durationSeconds,
              parsedRaw.title || fallbackTitle,
              targetLength,
              parsedRaw.endingStyle ?? input.endingStyle,
              input.lang,
            ).suggestedPersonalTake,
        postKit: postKitSchema.safeParse(parsedRaw.postKit).success
          ? postKitSchema.parse(parsedRaw.postKit)
          : buildFallbackCreatorPostKit({ title: parsedRaw.title || fallbackTitle, hook: parsedRaw.hook, keep: parsedRaw.keep, lang: input.lang }),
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
      return buildFallbackRecapPlan(input.durationSeconds, fallbackTitle, targetLength, input.endingStyle, input.lang);
    },
  };
}
