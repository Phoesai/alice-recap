import {
  normalizeOpenAiCompatBaseUrl,
  resolveAiProviderOrder,
  sanitizeEnvValue,
} from "@alice/core/ai-gateway";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { sanitizeMovieTitle, type MovieContext } from "@alice/core/pipeline";
import { callGeminiGenerateContent } from "../gemini-models";
import { redactSecrets, type KeyPool } from "../key-pool";
import type { AiProviderDiagnosticEvent } from "../types";

export interface PosterHooksResult {
  titleTag: string;
  hookLine1: string;
  hookLine2: string;
  provider: string;
}

export interface GeneratePosterHooksParams {
  title?: string;
  movieContext?: MovieContext | null;
  lang: "my" | "en";
  variationSeed?: number;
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
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

interface HookPair {
  hookLine1: string;
  hookLine2: string;
}

const MY_GENRE_HOOKS: Record<string, HookPair[]> = {
  horror: [
    { hookLine1: "တံခါးနောက်ကွယ်က ကြောက်စရာ လျှို့ဝှက်ချက်", hookLine2: "နောက်ဆုံးအခန်းကို မထင်မှတ်ထားဘူး!" },
    { hookLine1: "ညသန်းခေါင်မှာ စတင်ခဲ့တဲ့ အိပ်မက်ဆိုး", hookLine2: "အသက်ရှင်ကျန်ဖို့ ဘယ်လိုရုန်းကန်မလဲ?" },
    { hookLine1: "ဘယ်သူမှ ဝင်ခွင့်မရှိတဲ့ အခန်းထဲက အသံ", hookLine2: "ကြည့်ရင်းနဲ့ ကြက်သီးထစေမယ့် ဇာတ်သိမ်း" },
    { hookLine1: "အိမ်သစ်ပြောင်းလာပြီးမှ ကြုံရတဲ့ ကျိန်စာ", hookLine2: "အဖြစ်မှန်ကို သိလိုက်ရချိန် နောက်ကျသွားပြီ" },
  ],
  romance: [
    { hookLine1: "နှလုံးသားချင်း နီးစပ်ဖို့ ကြိုးစားခဲ့ပေမယ့်", hookLine2: "မထင်မှတ်ထားတဲ့ ကံကြမ္မာ အလှည့်အပြောင်း" },
    { hookLine1: "တစ်သက်လုံး မမေ့နိုင်တဲ့ ပထမဆုံး အချစ်", hookLine2: "နောက်ဆုံးမှာ ပြန်ဆုံနိုင်ကြပါ့မလား?" },
    { hookLine1: "လျှို့ဝှက်ထားခဲ့တဲ့ နှလုံးသား စကားတစ်ခွန်း", hookLine2: "မျက်ရည်ဝဲစေမယ့် ဇာတ်သိမ်းပိုင်း" },
    { hookLine1: "မတူညီတဲ့ ဘဝနှစ်ခုကြားက ချစ်ခြင်းမေတ္တာ", hookLine2: "အချိန်မနှောင်းခင် သိခွင့်ရလိုက်တဲ့ အမှန်တရား" },
  ],
  action: [
    { hookLine1: "တစ်ယောက်တည်းနဲ့ ရန်သူတစ်ဖွဲ့လုံးကို ရင်ဆိုင်သူ", hookLine2: "အသက်ရှူမှားစေမယ့် တိုက်ပွဲ ဇာတ်သိမ်း!" },
    { hookLine1: "သစ္စာဖောက်ခံရပြီးနောက် ပြန်လာတဲ့ လက်စားချေမှု", hookLine2: "နောက်ဆုံး စက္ကန့်အထိ အကြိတ်အနယ်!" },
    { hookLine1: "မဖြစ်နိုင်ဘူးလို့ ထင်ထားတဲ့ မစ်ရှင်တစ်ခု", hookLine2: "ဘယ်လိုအကွက်တွေနဲ့ အနိုင်ယူသွားမလဲ?" },
    { hookLine1: "အန္တရာယ်အပြည့်ကြားက အသက်လု ပြေးလွှားမှု", hookLine2: "ထင်မှတ်မထားတဲ့ ဇာတ်ကောင် ပြန်ပေါ်လာချိန်" },
  ],
  mystery: [
    { hookLine1: "ပျောက်ဆုံးသွားတဲ့ သက်သေနောက်ကွယ်က အမှန်တရား", hookLine2: "တရားခံအစစ်က အနီးဆုံးလူ ဖြစ်နေမလား?" },
    { hookLine1: "အစကတည်းက အားလုံးကို လှည့်စားထားတဲ့ ဂိမ်း", hookLine2: "နောက်ဆုံး ၁ မိနစ်မှာ အားလုံးပြောင်းပြန်ဖြစ်!" },
    { hookLine1: "ဘယ်သူ့ကိုမှ မယုံသင့်တဲ့ လျှို့ဝှက်အမှု", hookLine2: "သဲလွန်စတစ်ခုတည်းက အဖြေကို ဖော်ထုတ်မယ်" },
    { hookLine1: "တိတ်ဆိတ်တဲ့ မြို့ငယ်လေးထဲက ထူးဆန်းမှု", hookLine2: "အဆုံးထိ ခန့်မှန်းရခက်တဲ့ Twist ကြီး!" },
  ],
  comedy: [
    { hookLine1: "အလွဲပေါင်းများစွာနဲ့ စတင်ခဲ့တဲ့ အကြံအစည်", hookLine2: "ရယ်ရင်းနဲ့ နောက်ဆုံးမှာ ဘာတွေဖြစ်ကုန်မလဲ?" },
    { hookLine1: "မထင်မှတ်ဘဲ ဝင်မိသွားတဲ့ ဟာသအရှုပ်တော်ပုံ", hookLine2: "အစအဆုံး မပျင်းရစေမယ့် ဇာတ်လမ်း" },
    { hookLine1: "လူမှားပြီး စွပ်စွဲခံလိုက်ရတဲ့ တစ်နေ့တာ", hookLine2: "အဆုံးသတ်ကတော့ ထင်ထားတာထက် ပိုမိုက်!" },
  ],
  "sci-fi": [
    { hookLine1: "အချိန်ခရီးသွားမှုက ပြောင်းလဲပစ်လိုက်တဲ့ အနာဂတ်", hookLine2: "နောက်ဆုံး ရွေးချယ်မှုက ဘာဖြစ်မလဲ?" },
    { hookLine1: "လူသားတွေ မသိသေးတဲ့ အခြားကမ္ဘာတစ်ခု", hookLine2: "စည်းမျဉ်းတစ်ခု ချိုးဖောက်မိလိုက်တဲ့အခါ..." },
    { hookLine1: "အတိတ်ကို ပြင်ဖို့ ကြိုးစားတိုင်း ပိုဆိုးလာတဲ့ ကံကြမ္မာ", hookLine2: "မထင်မှတ်ထားတဲ့ Sci-Fi ဇာတ်သိမ်း" },
  ],
  drama: [
    { hookLine1: "ဘဝကို ပြောင်းလဲသွားစေတဲ့ ဆုံးဖြတ်ချက်တစ်ခု", hookLine2: "မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်းပိုင်း!" },
    { hookLine1: "အမှန်တရားကို ဖုံးကွယ်ထားတဲ့ မိသားစု လျှို့ဝှက်ချက်", hookLine2: "နောက်ဆုံးမှာ ဘယ်သူ နောင်တရမလဲ?" },
    { hookLine1: "နှစ်ပေါင်းများစွာ စောင့်မျှော်ခဲ့ရတဲ့ တရားမျှတမှု", hookLine2: "ရင်ထဲ ထိစေမယ့် ဇာတ်လမ်းအကျဉ်း" },
    { hookLine1: "မနက်ဖြန်အတွက် အားလုံးစွန့်လွှတ်ခဲ့ရတဲ့ ခရီး", hookLine2: "အဆုံးထိ ကြည့်ပြီးမှ သိရမယ့် အဖြေ" },
  ],
};

const EN_GENRE_HOOKS: Record<string, HookPair[]> = {
  horror: [
    { hookLine1: "WHAT WAS LOCKED BEHIND THAT DOOR?", hookLine2: "YOU WON'T SURVIVE THIS ENDING" },
    { hookLine1: "ONE RULE KEPT THE HOUSE SAFE", hookLine2: "THEN SOMEONE BROKE IT AT MIDNIGHT" },
    { hookLine1: "THE BASEMENT KEPT A DARK SECRET", hookLine2: "WAIT UNTIL YOU SEE WHO ANSWERS" },
    { hookLine1: "IT LOOKED LIKE A QUIET NEW HOME", hookLine2: "UNTIL THE WALLS STARTED WATCHING" },
  ],
  romance: [
    { hookLine1: "ONE UNSPOKEN PROMISE CHANGED EVERYTHING", hookLine2: "CAN FATE BRING THEM BACK IN TIME?" },
    { hookLine1: "TWO WORLDS THAT NEVER SHOULD HAVE MET", hookLine2: "THE FINAL LETTER BREAKS EVERY HEART" },
    { hookLine1: "SHE HID THE TRUTH TO PROTECT HIM", hookLine2: "THE ENDING LEAVES EVERYONE SPEECHLESS" },
    { hookLine1: "YEARS APART, ONE LAST CHANCE", hookLine2: "WATCH WHAT HAPPENS AT THE STATION" },
  ],
  action: [
    { hookLine1: "ONE SURVIVOR AGAINST AN ENTIRE SYNDICATE", hookLine2: "THE FINAL SHOWDOWN CHANGES EVERYTHING" },
    { hookLine1: "THEY LEFT HIM FOR DEAD YEARS AGO", hookLine2: "NOW HE IS BACK FOR PAYBACK" },
    { hookLine1: "60 SECONDS TO ESCAPE AN IMPOSSIBLE TRAP", hookLine2: "NOBODY SAW HIS NEXT MOVE COMING" },
    { hookLine1: "BETRAYED BY THE ONLY TEAM HE TRUSTED", hookLine2: "THE REAL MASTERMIND WAS WATCHING" },
  ],
  mystery: [
    { hookLine1: "EVERY CLUE POINTED TO THE WRONG SUSPECT", hookLine2: "THE REAL KILLER WAS IN THE ROOM" },
    { hookLine1: "A PERFECT LIE BUILT FOR TEN YEARS", hookLine2: "ONE MISTAKE UNRAVELS THE WHOLE CASE" },
    { hookLine1: "WHO ERASED THE SECURITY FOOTAGE?", hookLine2: "WAIT FOR THE FINAL 30-SECOND TWIST" },
    { hookLine1: "TRUST NO ONE INSIDE THIS HOUSE", hookLine2: "THE ENDING FLIPS EVERY SINGLE SCENE" },
  ],
  comedy: [
    { hookLine1: "ONE TERRIBLE PLAN, ZERO BACKUP", hookLine2: "HOW DID THINGS ESCALATE THIS FAST?" },
    { hookLine1: "MISTAKEN FOR A BILLIONAIRE OVERNIGHT", hookLine2: "THE CHAOTIC ENDING IS PURE GOLD" },
    { hookLine1: "HE JUST WANTED A QUIET WEEKEND", hookLine2: "INSTEAD HE GOT THE WILDEST CHASE" },
  ],
  "sci-fi": [
    { hookLine1: "EVERY TIME HE REWINDS THE CLOCK", hookLine2: "THE FUTURE PAYS A DARKER PRICE" },
    { hookLine1: "A SIGNAL FROM OUTSIDE OUR TIMELINE", hookLine2: "THE TRUTH HIDES IN THE FINAL FRAME" },
    { hookLine1: "ONE GLITCH EXPOSED THE WHOLE WORLD", hookLine2: "WAIT UNTIL HE OPENS THE LAST DOOR" },
  ],
  drama: [
    { hookLine1: "ONE DECISION CHANGED EVERY LIFE FOREVER", hookLine2: "YOU WON'T EXPECT THIS ENDING" },
    { hookLine1: "A FAMILY SECRET BURIED FOR YEARS", hookLine2: "THE FINAL REVEAL CHANGES EVERYTHING" },
    { hookLine1: "EVERYTHING LOOKED NORMAL ON THE SURFACE", hookLine2: "UNTIL THE TRUTH CAME OUT IN COURT" },
    { hookLine1: "SACRIFICING EVERYTHING FOR ONE CHANCE", hookLine2: "THE ENDING HITS HARDER THAN EXPECTED" },
  ],
};

function cleanHookText(raw: string | undefined, maxLen: number): string {
  return (raw ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function resolvePosterTitleTag(title?: string, movieContext?: MovieContext | null): string {
  const candidate =
    sanitizeMovieTitle(title ?? "") ||
    sanitizeMovieTitle(movieContext?.title ?? "") ||
    (title ?? "").trim() ||
    (movieContext?.title ?? "").trim();
  if (!candidate) return "";
  return candidate.slice(0, 60);
}

function normalizeGenreKey(genre?: string): string {
  const g = (genre ?? "").toLowerCase();
  if (/horror|ghost|haunt|curse|demon|thriller|slasher|zombie/.test(g)) return "horror";
  if (/rom|love|melodrama/.test(g)) return "romance";
  if (/action|martial|war|heist|fight|crime/.test(g)) return "action";
  if (/myst|detective|suspense|noir|whodunit/.test(g)) return "mystery";
  if (/comedy|funny|parody|humor/.test(g)) return "comedy";
  if (/sci|space|future|time|cyber|alien/.test(g)) return "sci-fi";
  return "drama";
}

export function buildFallbackPosterHooks(params: {
  title?: string;
  movieContext?: MovieContext | null;
  lang: "my" | "en";
  variationSeed?: number;
}): PosterHooksResult {
  const genreKey = normalizeGenreKey(params.movieContext?.genre);
  const bank = params.lang === "en" ? EN_GENRE_HOOKS : MY_GENRE_HOOKS;
  const list = bank[genreKey] ?? bank.drama!;
  const seed = Math.abs(Math.floor(params.variationSeed ?? 0));
  const picked = list[seed % list.length]!;

  const titleTag = resolvePosterTitleTag(params.title, params.movieContext);
  const leadChar = params.movieContext?.characters?.[0]?.trim();

  let hookLine1 = picked.hookLine1;
  let hookLine2 = picked.hookLine2;

  if (leadChar && seed % 3 === 1) {
    hookLine1 =
      params.lang === "en"
        ? `${leadChar.toUpperCase()} NEVER SAW THIS TRAP COMING`
        : `${leadChar} မထင်မှတ်ထားခဲ့တဲ့ ထောင်ချောက်`;
  } else if (titleTag && seed % 4 === 2 && params.movieContext?.vibeSummary) {
    const shortVibe = params.movieContext.vibeSummary.split(/[.,;!?]/)[0]?.trim() ?? "";
    if (shortVibe.length >= 10 && shortVibe.length <= 58 && params.lang === "en") {
      hookLine1 = shortVibe.toUpperCase();
    }
  }

  return {
    titleTag,
    hookLine1: cleanHookText(hookLine1, 80),
    hookLine2: cleanHookText(hookLine2, 80),
    provider: "fallback",
  };
}

function buildHookGeneratorPrompt(params: {
  titleTag: string;
  movieContext?: MovieContext | null;
  lang: "my" | "en";
  variationSeed: number;
}): string {
  const targetLang = params.lang === "my" ? "Burmese (Myanmar Unicode)" : "English";
  return `You write viral vertical 9:16 movie recap poster headlines in ${targetLang}.
Given movie metadata, output strict JSON with exactly:
{
  "titleTag": "clean movie/series title <= 50 chars",
  "hookLine1": "punchy curiosity-driven top gold headline <= 65 chars",
  "hookLine2": "dramatic punchline / twist teaser <= 65 chars"
}
Rules:
- Never use generic placeholders like "Movie Recap (2026)" when a movie title is provided.
- Make variation #${params.variationSeed} distinct, vivid, suspenseful, and faithful to the movie's genre and vibe.
- Keep both lines short so they fit cleanly on a 9:16 mobile poster banner without wrapping onto 3 lines.`;
}

function tryParseHookJson(
  rawText: string,
  fallbackTitleTag: string,
  lang: "my" | "en",
): { titleTag: string; hookLine1: string; hookLine2: string } | null {
  const stripped = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    const parsed = JSON.parse(stripped) as Record<string, unknown>;
    const hookLine1 = cleanHookText(typeof parsed.hookLine1 === "string" ? parsed.hookLine1 : "", 80);
    const hookLine2 = cleanHookText(typeof parsed.hookLine2 === "string" ? parsed.hookLine2 : "", 80);
    const titleTag =
      cleanHookText(typeof parsed.titleTag === "string" ? parsed.titleTag : "", 60) ||
      fallbackTitleTag;
    if (!hookLine1 || !hookLine2) return null;
    if (lang === "my" && !/[\u1000-\u109F]/.test(hookLine1 + hookLine2)) {
      return null;
    }
    return { titleTag, hookLine1, hookLine2 };
  } catch {
    return null;
  }
}

async function callOpenAiCompatibleHooks(params: {
  url: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
  system: string;
  user: string;
  fetchFn: typeof fetch;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; status: number; text: string | null }> {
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
      temperature: 0.75,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: params.system },
        { role: "user", content: params.user },
      ],
    }),
    signal: params.signal,
  });
  if (!res.ok) return { ok: false, status: res.status, text: null };
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return {
    ok: true,
    status: res.status,
    text: data.choices?.[0]?.message?.content?.trim() || null,
  };
}

export async function generatePosterHooks(
  params: GeneratePosterHooksParams,
): Promise<PosterHooksResult> {
  const fallback = buildFallbackPosterHooks({
    title: params.title,
    movieContext: params.movieContext,
    lang: params.lang,
    variationSeed: params.variationSeed,
  });

  if (params.aiMock && !params.fetchImpl) {
    return fallback;
  }

  const fetchFn = params.fetchImpl ?? fetchWithPublicDnsPinning;
  const system = buildHookGeneratorPrompt({
    titleTag: fallback.titleTag,
    movieContext: params.movieContext,
    lang: params.lang,
    variationSeed: params.variationSeed ?? 0,
  });
  const userPayload = JSON.stringify({
    title: fallback.titleTag || params.title || "Untitled",
    genre: params.movieContext?.genre ?? "drama",
    tone: params.movieContext?.suggestedTone ?? "suspense",
    vibe: params.movieContext?.vibeSummary ?? "",
    plot: params.movieContext?.plotContext ?? "",
    characters: params.movieContext?.characters ?? [],
    variation: params.variationSeed ?? 0,
  });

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
            contents: [{ role: "user", parts: [{ text: userPayload }] }],
            generationConfig: {
              temperature: 0.75,
              responseMimeType: "application/json",
            },
          },
          signal: params.signal,
        });
        httpStatus = res.status;
        if (res.status === 429 || res.status >= 500) {
          params.geminiPool.markKeyCooldown(picked.id, "gemini-2.5-flash-lite", 60_000);
          failureReason = `HTTP ${res.status}`;
        } else if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
        } else {
          failureReason = `HTTP ${res.status}`;
        }
      } else if (provider === "groq" && params.groqPool) {
        const picked = params.groqPool.pickKeyForModel("llama-3.3-70b-versatile");
        if (!picked) continue;
        optsSafeRecord(params.groqPool, picked.id);
        const out = await callOpenAiCompatibleHooks({
          url: "https://api.groq.com/openai/v1/chat/completions",
          apiKey: picked.rawKey,
          model: sanitizeEnvValue(process.env.GROQ_MODEL) ?? "llama-3.3-70b-versatile",
          system,
          user: userPayload,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "openrouter" && openrouterKey) {
        const out = await callOpenAiCompatibleHooks({
          url: "https://openrouter.ai/api/v1/chat/completions",
          apiKey: openrouterKey,
          model: sanitizeEnvValue(process.env.OPENROUTER_MODEL) ?? "google/gemini-2.0-flash-001",
          extraHeaders: { "X-Title": "ALICE Recap Studio" },
          system,
          user: userPayload,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "openai") {
        const out = await callOpenAiCompatibleHooks({
          url: `${compatBaseUrl}/chat/completions`,
          apiKey: openaiKey!,
          model: sanitizeEnvValue(process.env.OPENAI_MODEL) ?? "gpt-4o-mini",
          system,
          user: userPayload,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      } else if (provider === "deepseek" && deepseekKey) {
        const out = await callOpenAiCompatibleHooks({
          url: "https://api.deepseek.com/chat/completions",
          apiKey: deepseekKey,
          model: "deepseek-chat",
          system,
          user: userPayload,
          fetchFn,
          signal: params.signal,
        });
        httpStatus = out.status;
        if (out.ok) rawText = out.text;
        else failureReason = `HTTP ${out.status}`;
      }

      if (rawText) {
        const parsed = tryParseHookJson(rawText, fallback.titleTag, params.lang);
        if (parsed) {
          params.onProviderEvent?.({
            operation: "hooks",
            provider,
            status: "success",
            message: `Hooks generated via ${provider}`,
          });
          return { ...parsed, provider };
        }
      }

      if (!failureReason) failureReason = "invalid_or_empty_json";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      failureReason = err instanceof Error ? redactSecrets(err.message) : "error";
    }

    if (nextProvider) {
      params.onProviderEvent?.({
        operation: "hooks",
        provider,
        nextProvider,
        status: "failover",
        httpStatus,
        reason: failureReason,
        message: `Poster hook generator ${provider} failed (${failureReason ?? "error"}) — switching to ${nextProvider}`,
      });
    }
  }

  return fallback;
}

function optsSafeRecord(pool: KeyPool, keyId: string) {
  pool.recordKeyModelRequest(keyId, "llama-3.3-70b-versatile");
}
