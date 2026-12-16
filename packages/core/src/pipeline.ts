import { z } from "zod";
import { ApiError } from "./errors";
import { CAST_VOICE_SLOT_IDS, type CastVoiceSlot, type SubtitleLanguage, type TargetLength } from "./look";
import type { EndingStyle } from "./studio";

export const JOB_STATUSES = [
  "QUEUED",
  "AWAITING_VIDEO",
  "RUNNING",
  "PAUSED",
  "AWAITING_TRANSLATION",
  "AWAITING_REVIEW",
  "AWAITING_BROWSER_RENDER",
  "DONE",
  "FAILED",
  "CANCELLED",
  "EXPIRED",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** Allowed job state transitions (plan §9.1 + invariant I5 + retry from FAILED/CANCELLED §7.3). */
export const ALLOWED_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  QUEUED: ["AWAITING_VIDEO", "QUEUED", "RUNNING", "PAUSED", "FAILED", "CANCELLED"],
  AWAITING_VIDEO: ["QUEUED", "CANCELLED"],
  RUNNING: [
    "PAUSED",
    "AWAITING_TRANSLATION",
    "AWAITING_REVIEW",
    "AWAITING_BROWSER_RENDER",
    "DONE",
    "FAILED",
    "CANCELLED",
  ],
  PAUSED: ["QUEUED", "PAUSED", "CANCELLED"],
  AWAITING_TRANSLATION: ["RUNNING", "PAUSED", "CANCELLED"],
  AWAITING_REVIEW: ["RUNNING", "PAUSED", "CANCELLED"],
  AWAITING_BROWSER_RENDER: ["RUNNING", "PAUSED", "DONE", "FAILED", "CANCELLED"],
  DONE: ["EXPIRED"],
  FAILED: ["QUEUED"],
  CANCELLED: ["QUEUED"],
  EXPIRED: [],
};

export function canTransition(from: string, to: string): boolean {
  const allowed = ALLOWED_TRANSITIONS[from as JobStatus];
  if (!allowed) return false;
  return (allowed as readonly string[]).includes(to);
}

export function assertValidTransition(from: string, to: string): void {
  if (!canTransition(from, to)) {
    throw new ApiError("JOB_NOT_READY", `Invalid job transition ${from} -> ${to}`);
  }
}

export type TranscriptSegment = {
  start: number;
  end: number;
  text: string;
  translated?: string;
  /** Optional secondary subtitle text when subtitle language differs from voice language (e.g. EN on MY voice). */
  subtitleText?: string;
};

export const PART_SPEECH_RATE_OPTIONS = [0.85, 0.95, 1, 1.1, 1.2, 1.3] as const;
export type PartSpeechRate = (typeof PART_SPEECH_RATE_OPTIONS)[number];
export const partSpeechRateSchema = z.number().refine(
  (rate): rate is PartSpeechRate => PART_SPEECH_RATE_OPTIONS.some((option) => option === rate),
  "Unsupported per-part speech rate.",
);

export type PartSpeedBadge =
  | { kind: "synced"; rate: 1 }
  | { kind: "fast"; rate: number }
  | { kind: "freeze"; extraSeconds: number };

/** Turns clip/TTS durations into the review-grid speed hint. */
export function resolvePartSpeedBadge(clipDurationSec: number, audioDurationSec: number): PartSpeedBadge {
  const clip = Math.max(0.1, Number.isFinite(clipDurationSec) ? clipDurationSec : 0.1);
  const audio = Math.max(0, Number.isFinite(audioDurationSec) ? audioDurationSec : 0);
  const ratio = audio / clip;
  if (ratio <= 0.9) return { kind: "synced", rate: 1 };
  if (ratio <= 1.25) return { kind: "fast", rate: Number(Math.max(1.1, ratio).toFixed(2)) };
  return { kind: "freeze", extraSeconds: Number(Math.max(0, audio - clip).toFixed(1)) };
}

const NO_SPEECH_OR_BGM_MARKER = /^\s*(?:\[?(?:music|instrumental(?: music)?|background music|silence|silent|no speech|inaudible|sound effects?|applause|laughter|unintelligible)\]?)[\s.!…-]*$/i;

export function isNoSpeechOrBgmText(text: string): boolean {
  const clean = text.trim();
  return !clean || NO_SPEECH_OR_BGM_MARKER.test(clean) || /^[\p{P}\p{S}\s]+$/u.test(clean);
}

/** Drops known no-speech/instrumental placeholders without touching normal dialogue. */
export function skipNoSpeechOrBgmSegments<T extends { text: string }>(segments: readonly T[], enabled = false): T[] {
  return enabled ? segments.filter((segment) => !isNoSpeechOrBgmText(segment.text)) : [...segments];
}

export function isTransientAutoRetryError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === "AbortError") return false;
  if (err instanceof ApiError) {
    return ["RATE_LIMITED", "RATE_LIMITED_PROVIDER", "STT_FAILED", "TRANSLATE_UNREACHABLE", "TTS_FAILED", "INTERNAL"].includes(err.code);
  }
  const message = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /network|fetch|timeout|timed out|socket|ECONN|ETIMEDOUT|temporar|rate.?limit|too many requests|HTTP 429|HTTP 503/i.test(message);
}

export async function withAutoRetry<T>(
  operation: () => Promise<T>,
  opts: { maxRetries?: number; baseDelayMs?: number; signal?: AbortSignal; shouldRetry?: (err: unknown) => boolean; onRetry?: (retry: number, err: unknown) => void | Promise<void>; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const maxRetries = Math.max(0, Math.min(3, Math.floor(opts.maxRetries ?? 3)));
  const baseDelay = Math.max(0, Math.min(30_000, Math.floor(opts.baseDelayMs ?? 1_000)));
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      return await operation();
    } catch (err) {
      if (attempt >= maxRetries || !(opts.shouldRetry ?? isTransientAutoRetryError)(err)) throw err;
      await opts.onRetry?.(attempt + 1, err);
      await sleep(Math.min(30_000, baseDelay * 2 ** attempt));
    }
  }
}

export type DubbingTimingBadge =
  | { kind: "fits"; ratio: number; overflowSeconds: 0 }
  | { kind: "slow"; ratio: number; overflowSeconds: number };

/** Dubbing lines tolerate a small ADR cushion; overflow is shown for trimming or tempo adjustment. */
export function resolveDubbingTimingBadge(slotDurationSec: number, speechDurationSec: number): DubbingTimingBadge {
  const slot = Math.max(0.1, Number.isFinite(slotDurationSec) ? slotDurationSec : 0.1);
  const speech = Math.max(0, Number.isFinite(speechDurationSec) ? speechDurationSec : 0);
  const ratio = speech / slot;
  if (ratio <= 1.05) return { kind: "fits", ratio: Number(ratio.toFixed(3)), overflowSeconds: 0 };
  return { kind: "slow", ratio: Number(ratio.toFixed(3)), overflowSeconds: Number(Math.max(0, speech - slot).toFixed(1)) };
}

export const DUBBING_SPEAKERS = ["MALE", "FEMALE", "NARRATOR"] as const;
export type DubbingSpeaker = (typeof DUBBING_SPEAKERS)[number];

export const dubbingCueSchema = z.object({
  index: z.number().int().min(0),
  start: z.number().min(0),
  end: z.number().min(0),
  speaker: z.enum(DUBBING_SPEAKERS),
  speakerLabel: z.string().trim().max(60).optional(),
  /** Stable diarization identity, e.g. speaker_1; optional for legacy jobs. */
  speakerId: z.string().trim().max(80).optional(),
  /** Selected cast slot, optional for backward-compatible single male/female jobs. */
  castVoiceId: z.enum(CAST_VOICE_SLOT_IDS).optional(),
  originalText: z.string(),
  translatedText: z.string(),
});

export type DubbingCue = z.infer<typeof dubbingCueSchema>;

export function toggleDubbingCueGender(cue: DubbingCue, slots: readonly CastVoiceSlot[]): DubbingCue {
  const nextGender = cue.speaker === "FEMALE" ? "male" : "female";
  const slot = slots.find((entry) => entry.enabled && entry.gender === nextGender)
    ?? slots.find((entry) => entry.gender === nextGender);
  return {
    ...cue,
    speaker: nextGender === "male" ? "MALE" : "FEMALE",
    ...(slot ? { castVoiceId: slot.id } : {}),
  };
}

export function dubbingCuesToSegments(cues: readonly DubbingCue[]): TranscriptSegment[] {
  return cues.map((cue) => ({
    start: Number(Math.max(0, cue.start).toFixed(3)),
    end: Number(Math.max(cue.start + 0.2, cue.end).toFixed(3)),
    text: cue.originalText,
    translated: cue.translatedText,
  }));
}

export const MOVIE_GENRES = [
  "horror",
  "romance",
  "action",
  "mystery",
  "drama",
  "comedy",
  "sci-fi",
  "other",
] as const;

export const MOVIE_TONE_PRESETS = ["horror", "romance", "action", "mystery"] as const;

export const MOVIE_BGM_SUGGESTIONS = [
  "none",
  "horror-ambient",
  "romance-piano",
  "action-pulse",
  "mystery-pad",
] as const;

export const movieContextSchema = z.object({
  title: z.string().trim().min(1).max(200),
  genre: z.enum(MOVIE_GENRES).default("mystery"),
  suggestedTone: z.enum(MOVIE_TONE_PRESETS).default("mystery"),
  suggestedBgm: z.enum(MOVIE_BGM_SUGGESTIONS).default("mystery-pad"),
  vibeSummary: z.string().trim().max(400).default(""),
  toneKeywords: z.array(z.string().trim().max(40)).max(10).default([]),
  characters: z.array(z.string().trim().max(80)).max(20).default([]),
  plotContext: z.string().trim().max(1000).default(""),
  source: z.enum(["ai", "heuristic", "mock"]).default("heuristic"),
});

export type MovieContext = z.infer<typeof movieContextSchema>;

const MEDIA_EXT_RE = /\.(mp4|mov|mkv|webm|avi|m4v|flv|wmv|ts|m2ts|mp3|wav|m4a|aac|ogg|srt|vtt|part|bin)+$/i;
const GENERIC_MEDIA_NAME_RE =
  /^(?:video|clip|movie|audio|sound|source|recording|screen[\s_-]?recording|untitled|download|whatsapp[\s_-]?video|tiktok|reels|shorts|output|media|(?:vid|img|mov|clip|video|rec)[\s_-]?\d+)$/i;

/**
 * Cleans uploaded filenames or YouTube/TikTok video titles into a human-friendly Movie/Series title.
 * Example:
 * "The Room Below (2026) Movie Recap | Horror Thriller Mystery [OEJJK_kPWmE].mp4" -> "The Room Below (2026)"
 */
export function sanitizeMovieTitle(raw?: string | null): string {
  if (!raw) return "";
  let s = raw.trim();
  if (!s || /^https?:\/\//i.test(s)) return "";

  // Drop directory prefixes if any
  const slashIdx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  if (slashIdx >= 0 && slashIdx < s.length - 1) {
    s = s.slice(slashIdx + 1).trim();
  }

  // Strip trailing media extensions (including double extensions like .mp4.part)
  while (MEDIA_EXT_RE.test(s)) {
    s = s.replace(MEDIA_EXT_RE, "").trim();
  }

  // Replace dot/underscore release formatting when no spaces exist
  if (!/\s/.test(s) && (s.includes("_") || /\.(?=\()/.test(s) || (s.match(/\./g)?.length ?? 0) >= 2)) {
    s = s.replace(/[_]+/g, " ").replace(/\.(?=\()/g, " ");
    if ((s.match(/\./g)?.length ?? 0) >= 2) {
      s = s.replace(/\.+/g, " ");
    }
  }

  // Strip square-bracketed IDs / tags like [OEJJK_kPWmE], [1080p], [Eng Sub]
  s = s.replace(/\s*\[[^\]]*\]\s*/g, " ");

  // Strip parenthesized technical / generic descriptors while preserving release years like (2026)
  s = s.replace(
    /\s*\((?:1080p|720p|480p|2160p|4k|hd|uhd|hdrip|web-dl|webrip|bluray|official\s*(?:trailer|video|recap)|full\s*movie|recap|eng\s*sub|myanmar\s*sub)\)\s*/gi,
    " ",
  );

  // Strip SEO pipe or double-slash suffixes like "| Horror Thriller Mystery" or "// Ending Explained"
  s = s.replace(/\s*(?:\||\/\/)\s*.*$/, "");

  // Strip dash/colon SEO recap suffixes
  s = s.replace(
    /\s+[-–—:]\s*(?:full\s+)?(?:movie\s+)?(?:recap|story\s+recap|ending\s+explained|story\s+explained|explained|summary|review|breakdown|trailer|teaser|full\s+movie|horror|thriller|mystery|romance|drama|action|sci-fi|part\s+\d+).*$/i,
    "",
  );

  // Strip trailing unseparated recap / quality tags repeatedly
  const trailingTagRe =
    /\s+(?:full\s+movie\s+recap|movie\s+recap|story\s+recap|ending\s+explained|story\s+explained|full\s+movie|official\s+trailer|recap|explained|breakdown|summary|review|1080p|720p|480p|2160p|4k|hdrip|web-dl|webrip|bluray|x264|x265|hevc|aac|subbed|dubbed|eng\s*sub|myanmar\s*sub)\s*$/i;
  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s.replace(trailingTagRe, "").trim();
  }

  // Format bare 4-digit year after release-style dots if no parens yet? Leave natural unless it's "(2026)"
  s = s.replace(/\s+/g, " ").replace(/^[\s\-–—|:.,/]+|[\s\-–—|:.,/]+$/g, "").trim();
  return s;
}

export function isGenericMediaTitle(raw?: string | null): boolean {
  const clean = sanitizeMovieTitle(raw);
  if (!clean || [...clean].length < 2) return true;
  return GENERIC_MEDIA_NAME_RE.test(clean);
}

export function looksLikeRawFilename(text?: string | null): boolean {
  if (!text) return false;
  const t = text.trim();
  if (!t) return false;
  return MEDIA_EXT_RE.test(t) || /\[[A-Za-z0-9_-]{6,}\]\s*$/.test(t);
}

export function hasTargetLanguageScript(text: string | null | undefined, lang: string): boolean {
  const clean = (text ?? "").trim();
  if (!clean) return false;
  if (lang === "my") {
    return /[\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF]/.test(clean);
  }
  if (lang === "th") {
    return /[\u0E00-\u0E7F]/.test(clean);
  }
  return /[A-Za-z]/.test(clean);
}

export type DurationMismatchAction = "speed_up" | "condense" | "extend_video";

export type DurationMismatchAnalysis = {
  sourceDurationSec: number;
  narrationDurationSec: number;
  excessSeconds: number;
  excessRatio: number;
  excessPercent: number;
  exceedsThreshold: boolean;
  recommendedSpeechRate: number;
  targetScriptChars: number;
};

/**
 * Checks whether generated narration audio exceeds the source video duration by >10%,
 * and computes concrete recovery targets for Speed Up or Condense actions.
 */
export function analyzeDurationMismatch(params: {
  sourceDurationSec: number;
  narrationDurationSec: number;
  currentSpeechRate?: number;
  lang?: string;
}): DurationMismatchAnalysis {
  const safeSource = Math.max(0, Number.isFinite(params.sourceDurationSec) ? params.sourceDurationSec : 0);
  const safeNarr = Math.max(0, Number.isFinite(params.narrationDurationSec) ? params.narrationDurationSec : 0);
  const safeRate = Math.max(0.75, Math.min(1.75, params.currentSpeechRate ?? 1));
  const exceedsThreshold = safeSource > 0 && safeNarr > safeSource * 1.10;
  const excessSeconds = Number(Math.max(0, safeNarr - safeSource).toFixed(1));
  const excessRatio =
    safeSource > 0 ? Number(Math.max(0, (safeNarr - safeSource) / safeSource).toFixed(3)) : 0;
  const excessPercent = Math.max(0, Math.round(excessRatio * 100));

  const idealRate = safeSource > 0 ? safeRate * (safeNarr / (safeSource * 0.97)) : safeRate;
  const recommendedSpeechRate = Number(
    Math.max(1.05, Math.min(1.65, Math.ceil(idealRate * 20) / 20)).toFixed(2),
  );
  const charsPerSecond = (params.lang ?? "my") === "my" ? 11.5 : 14.5;
  const targetScriptChars = Math.max(40, Math.floor(safeSource * 0.95 * charsPerSecond * safeRate));

  return {
    sourceDurationSec: Number(safeSource.toFixed(2)),
    narrationDurationSec: Number(safeNarr.toFixed(2)),
    excessSeconds,
    excessRatio,
    excessPercent,
    exceedsThreshold,
    recommendedSpeechRate,
    targetScriptChars,
  };
}

/**
 * Resolves the effective display segments for SRT/ASS captions according to Look.subtitleLang
 * (`same`, `my`, `en`, `dual`, `none`).
 */
export function buildSubtitleSegmentsForLook(
  segments: readonly TranscriptSegment[],
  opts: {
    voiceLang: string;
    subtitleLang?: SubtitleLanguage;
    secondaryTexts?: readonly string[];
  },
): TranscriptSegment[] {
  const mode = opts.subtitleLang ?? "same";
  if (mode === "none") return [];
  if (mode === "same" || mode === opts.voiceLang) {
    return segments.map((s) => ({ ...s }));
  }

  return segments.map((seg, idx) => {
    const primaryVoiceText = (seg.translated ?? seg.text ?? "").trim();
    const secondary = (opts.secondaryTexts?.[idx] ?? seg.subtitleText ?? "").trim();
    const sourceRaw = (seg.text ?? "").trim();

    if (mode === "dual") {
      const myLine =
        opts.voiceLang === "my"
          ? primaryVoiceText
          : secondary || (hasTargetLanguageScript(sourceRaw, "my") ? sourceRaw : primaryVoiceText);
      const enLine =
        opts.voiceLang === "en"
          ? primaryVoiceText
          : secondary || (sourceRaw && !hasTargetLanguageScript(sourceRaw, "my") ? sourceRaw : "");
      const combined =
        myLine && enLine && myLine !== enLine
          ? `${myLine}\n${enLine}`
          : myLine || enLine || primaryVoiceText;
      return {
        ...seg,
        translated: combined,
      };
    }

    // Requested subtitle language differs from voice language (e.g. EN subs on MY voice, or MY subs on EN voice)
    const fallbackSameScript =
      mode === "my"
        ? hasTargetLanguageScript(sourceRaw, "my")
          ? sourceRaw
          : primaryVoiceText
        : sourceRaw && !hasTargetLanguageScript(sourceRaw, "my")
          ? sourceRaw
          : primaryVoiceText;

    return {
      ...seg,
      translated: secondary || fallbackSameScript,
    };
  });
}

export type RecapKeepRange = {
  start: number;
  end: number;
  /** Storytelling narration line(s) spoken over this kept scene (in target language). */
  narration?: string;
  /** Optional output clip duration in seconds after audio-beat sync. */
  targetSeconds?: number;
};

export type CreatorPostKit = {
  youtubeTitles: [string, string, string];
  youtubeDescription: string;
  youtubeChapters: Array<{ timestamp: string; title: string }>;
  socialCaption: string;
  hashtags: string[];
  thumbnailTexts: [string, string, string];
};

export type RecapPlan = {
  keep: RecapKeepRange[];
  order: number[];
  title: string;
  hook: string;
  endingStyle?: EndingStyle;
  suggestedPersonalTake?: string;
  personalTake?: string;
  originalMovieCredit?: string;
  postKit?: CreatorPostKit | null;
  /** Provider ID that produced this plan (e.g. "gemini", "groq", "openrouter", "openai", "deepseek", "fallback"). */
  provider?: string;
  /** True when visual keyframes / video frames were analyzed (PRO mode). */
  visualAnalyzed?: boolean;
  /** Storytelling narration segments aligned to the cut output timeline [0 .. recapSeconds]. */
  narrationSegments?: TranscriptSegment[];
};

export function creatorPostKitToText(kit: CreatorPostKit): string {
  return [
    "CREATOR POST KIT · 0 CREDITS",
    "",
    "YOUTUBE TITLES",
    ...kit.youtubeTitles.map((title, index) => `${index + 1}. ${title}`),
    "",
    "YOUTUBE DESCRIPTION · SEO",
    kit.youtubeDescription,
    "",
    "YOUTUBE CHAPTERS",
    ...kit.youtubeChapters.map((chapter) => `${chapter.timestamp} ${chapter.title}`),
    "",
    "TIKTOK / FACEBOOK REELS CAPTION",
    kit.socialCaption,
    "",
    "HASHTAGS",
    kit.hashtags.join(" "),
    "",
    "THUMBNAIL OVERLAYS",
    ...kit.thumbnailTexts.map((text, index) => `${index + 1}. ${text}`),
    "",
  ].join("\n");
}

export function appendApprovedRecapCommentary(
  plan: RecapPlan | undefined,
  segments: readonly TranscriptSegment[],
  personalTake?: string | null,
  originalMovieCredit?: string | null,
): TranscriptSegment[] {
  const additions = [personalTake?.trim(), originalMovieCredit?.trim()].filter(Boolean) as string[];
  if (additions.length === 0) return segments.map((segment) => ({ ...segment }));
  const suffix = additions.join(" ");
  if (plan?.keep.length) {
    const last = plan.keep[plan.keep.length - 1]!;
    const narration = last.narration?.trim() ?? "";
    if (!narration.endsWith(suffix)) last.narration = narration ? `${narration} ${suffix}` : suffix;
    return segments.map((segment) => ({ ...segment }));
  }
  const out = segments.map((segment) => ({ ...segment }));
  const last = out[out.length - 1];
  if (!last) return out;
  const caption = (last.translated ?? last.text ?? "").trim();
  if (!caption.endsWith(suffix)) {
    last.translated = caption ? `${caption} ${suffix}` : suffix;
    last.text = last.text ? `${last.text} ${suffix}` : suffix;
  }
  return out;
}

function timestampMmSs(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

/** Deterministic, zero-credit Creator Post Kit used when providers are unavailable or return legacy JSON. */
export function buildFallbackCreatorPostKit(input: {
  title: string;
  hook?: string;
  keep?: readonly RecapKeepRange[];
  lang?: string;
}): CreatorPostKit {
  const title = input.title.trim() || "Video Recap";
  const hook = input.hook?.trim() || (input.lang === "en" ? "A story of choices, risk, and unexpected change." : "ရွေးချယ်မှု၊ စွန့်စားမှုနဲ့ မမျှော်လင့်ထားတဲ့ အပြောင်းအလဲတွေ ပါဝင်တဲ့ ဇာတ်လမ်း။");
  const burmese = input.lang !== "en";
  const youtubeTitles: [string, string, string] = burmese
    ? [`🔥 ${title} — ဇာတ်လမ်းအကျဉ်း`, `ဒီဇာတ်လမ်းရဲ့ မထင်မှတ်ထားတဲ့ လှည့်ကွက် | ${title}`, `${title} ကို အစမှအဆုံး အကျဉ်းချုပ်`]
    : [`🔥 ${title} — Story Recap`, `The unexpected turn in ${title}`, `${title} explained from start to finish`];
  const chapters = (input.keep ?? []).slice(0, 5).map((clip, index, list) => {
    const outStart = list.slice(0, index).reduce((sum, item) => sum + Math.max(0, item.targetSeconds ?? item.end - item.start), 0);
    return { timestamp: timestampMmSs(outStart), title: clip.narration?.trim().slice(0, 64) || (burmese ? `ဇာတ်ကွက် ${index + 1}` : `Story beat ${index + 1}`) };
  });
  if (chapters.length === 0) chapters.push({ timestamp: "00:00", title: burmese ? "ဇာတ်လမ်းအစ" : "Story begins" });
  const hashtags = burmese
    ? ["#MovieRecapMyanmar", "#ဇာတ်ကားအကျဉ်း", "#Myanmar", "#BurmeseRecap", "#MovieRecap", "#ဇာတ်လမ်း", "#RecapMyanmar", "#Storytime", "#TikTokMyanmar", "#FacebookReels", "#YouTubeShorts", "#FilmStory", "#MovieExplained", "#ALICERecap", "#ReelsMM"]
    : ["#MovieRecap", "#FilmRecap", "#StoryBreakdown", "#MovieExplained", "#YouTubeShorts", "#TikTok", "#FacebookReels", "#Creator", "#Storytime", "#Cinema", "#PlotTwist", "#FilmTok", "#Recap", "#ALICERecap", "#Shorts"];
  return {
    youtubeTitles,
    youtubeDescription: `${hook}\n\n${burmese ? "ဇာတ်လမ်းအပြည့်အစုံကို ကြည့်ရှုပြီး သင့်အမြင်ကို မှတ်ချက်ပေးပါ။" : "Watch the complete recap and share your take in the comments."}`,
    youtubeChapters: chapters,
    socialCaption: `${hook}\n\n${burmese ? "ဒီဇာတ်လမ်းအပေါ် သင့်အမြင်က ဘာလဲ?" : "What would you have done in this story?"}`,
    hashtags,
    thumbnailTexts: burmese ? ["မထင်မှတ်တဲ့ ဇာတ်လမ်း လှည့်ကွက်", "ရွေးချယ်မှုနောက်က အကျိုးဆက်", "ဇာတ်သိမ်းကို အဆုံးထိ ကြည့်ပါ"] : ["One Impossible Choice", "The Hidden Twist", "Watch The Ending"],
  };
}

export type RecapSplitPart = {
  index: number;
  path: string;
  bytes: number;
  seconds: number;
};

/** Safe find-and-replace across recap scripts (ASCII words use word boundaries; non-ASCII replaces verbatim). */
export function applyCharacterReplacements(
  text: string,
  replacements: readonly { from: string; to: string }[],
): string {
  let result = text;
  for (const r of replacements) {
    const from = r.from.trim();
    if (!from) continue;
    if (/^[A-Za-z0-9_ ]+$/.test(from) && /^[A-Za-z0-9_]/.test(from) && /[A-Za-z0-9_]$/.test(from)) {
      const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      result = result.replace(new RegExp(`\\b${escaped}\\b`, "g"), r.to);
    } else {
      result = result.split(from).join(r.to);
    }
  }
  return result;
}

/** Estimates TTS voiceover duration in seconds from character count, language, and Look speed. */
export function estimateSpeechDurationSeconds(
  text: string,
  lang = "my",
  speed = 1,
): number {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return 0;
  const codePoints = [...clean].length;
  const charsPerSecond = lang === "my" ? 11.5 : 14.5;
  const safeSpeed = Math.max(0.5, Math.min(2, Number.isFinite(speed) ? speed : 1));
  return Number(Math.max(1, codePoints / (charsPerSecond * safeSpeed)).toFixed(2));
}

export function maxCharsPerLine(lang: string): number {
  return lang === "my" ? 35 : 42;
}

export function getTargetLengthGuide(targetLength: TargetLength = "standard"): {
  label: string;
  minSec: number;
  maxSec: number;
  targetSec: number;
  wordRange: string;
  myCharRange: string;
} {
  if (targetLength === "short") {
    return {
      label: "Short (2–3m)",
      minSec: 120,
      maxSec: 180,
      targetSec: 150,
      wordRange: "~300–450 words",
      myCharRange: "~1,400–2,100 Myanmar characters",
    };
  }
  if (targetLength === "extended") {
    return {
      label: "Extended (6–8m)",
      minSec: 360,
      maxSec: 480,
      targetSec: 420,
      wordRange: "~900–1,200 words",
      myCharRange: "~4,100–5,500 Myanmar characters",
    };
  }
  return {
    label: "Standard (3–5m)",
    minSec: 180,
    maxSec: 300,
    targetSec: 240,
    wordRange: "~450–750 words",
    myCharRange: "~2,000–3,400 Myanmar characters",
  };
}

export function computeTargetRecapDuration(
  sourceSeconds: number,
  targetLength: TargetLength = "standard",
): {
  minSec: number;
  maxSec: number;
  targetSec: number;
} {
  const safe = Math.max(4, Number.isFinite(sourceSeconds) ? sourceSeconds : 60);
  const guide = getTargetLengthGuide(targetLength);
  const maxAllowedBySource = Math.max(3, Math.round(safe * 0.58));

  if (safe >= 360) {
    const maxSec = Math.min(guide.maxSec, maxAllowedBySource);
    const minSec = Math.min(guide.minSec, maxSec);
    const targetSec = Math.min(maxSec, Math.max(minSec, Math.min(guide.targetSec, maxAllowedBySource)));
    return { minSec, maxSec, targetSec };
  }
  if (safe >= 120) {
    const maxSec = Math.min(guide.maxSec, maxAllowedBySource);
    const ratioMin = targetLength === "short" ? 0.28 : 0.35;
    const minSec = Math.min(maxSec, Math.round(safe * ratioMin));
    const targetSec = Math.min(maxSec, Math.max(minSec, Math.round(safe * 0.48)));
    return { minSec, maxSec, targetSec };
  }
  return {
    minSec: Math.max(2, Math.round(safe * 0.35)),
    maxSec: Math.max(3, Math.round(safe * 0.58)),
    targetSec: Math.max(3, Math.round(safe * 0.5)),
  };
}

export function getOrderedRecapClips(
  plan: Pick<RecapPlan, "keep" | "order">,
  sourceSeconds?: number,
): RecapKeepRange[] {
  if (!Array.isArray(plan.keep) || plan.keep.length === 0) return [];
  const indices =
    Array.isArray(plan.order) && plan.order.length > 0
      ? plan.order
      : plan.keep.map((_, idx) => idx);
  const maxEnd =
    typeof sourceSeconds === "number" && Number.isFinite(sourceSeconds)
      ? Math.max(0.5, sourceSeconds)
      : Number.POSITIVE_INFINITY;

  const out: RecapKeepRange[] = [];
  for (const idx of indices) {
    const raw = plan.keep[idx];
    if (!raw) continue;
    const start = Math.max(0, Number(raw.start) || 0);
    const end = Math.min(maxEnd, Number(raw.end) || 0);
    if (end <= start) continue;
    out.push({
      ...raw,
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
    });
  }
  return out;
}

export function formatSrtTimestamp(rawSeconds: number): string {
  const clamped = Math.max(0, Number.isFinite(rawSeconds) ? rawSeconds : 0);
  const totalMs = Math.round(clamped * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);

  const p2 = (n: number) => String(n).padStart(2, "0");
  const p3 = (n: number) => String(n).padStart(3, "0");
  return `${p2(hr)}:${p2(min)}:${p2(sec)},${p3(ms)}`;
}

/**
 * Wraps caption text into at most `maxLines` lines, each <= `maxChars` code points.
 * Handles both space-delimited Latin text and space-free Burmese/Thai text.
 */
export function wrapSubtitleLines(text: string, maxChars: number, maxLines = 2): string[] {
  const normalized = text.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return [""];

  const chars = [...normalized];
  if (chars.length <= maxChars) return [normalized];

  const lines: string[] = [];
  let cursor = 0;

  while (cursor < chars.length && lines.length < maxLines) {
    const remaining = chars.length - cursor;
    if (remaining <= maxChars) {
      lines.push(chars.slice(cursor).join("").trim());
      cursor = chars.length;
      break;
    }

    if (lines.length === maxLines - 1) {
      const slice = chars.slice(cursor, cursor + maxChars).join("").trimEnd();
      lines.push(slice.length > 1 ? `${slice.slice(0, -1)}…` : slice);
      cursor = chars.length;
      break;
    }

    const windowEnd = cursor + maxChars;
    let breakAt = -1;
    for (let i = windowEnd; i > cursor + Math.floor(maxChars * 0.4); i -= 1) {
      if (chars[i] === " ") {
        breakAt = i;
        break;
      }
    }
    if (breakAt === -1) breakAt = windowEnd;

    lines.push(chars.slice(cursor, breakAt).join("").trim());
    cursor = chars[breakAt] === " " ? breakAt + 1 : breakAt;
  }

  return lines.filter((l) => l.length > 0);
}

/**
 * Converts segments into strict UTF-8 LF SRT per plan §10.6:
 * - <= 2 lines per cue
 * - <= 35 chars/line for Burmese/Thai, <= 42 otherwise
 */
export function segmentsToSrt(segments: readonly TranscriptSegment[], lang: string): string {
  const maxChars = maxCharsPerLine(lang);
  const blocks: string[] = [];
  let index = 1;

  for (const seg of segments) {
    const start = Math.max(0, seg.start);
    const end = Math.max(start + 0.1, seg.end);
    const rawText = (seg.translated ?? seg.text ?? "").trim();
    if (!rawText) continue;

    const lines = wrapSubtitleLines(rawText, maxChars, 2);
    blocks.push(`${index}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${lines.join("\n")}`);
    index += 1;
  }

  return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

/**
 * Validates recap-script plan per plan §11.5:
 * - each kept range >= 2s (unless total source < 4s)
 * - total kept duration <= 60% of source
 * - no duplicate segments or out-of-range order indices
 */
export function validateRecapPlan(plan: RecapPlan, sourceSeconds: number): boolean {
  if (!Array.isArray(plan.keep) || plan.keep.length === 0) return false;
  if (!Array.isArray(plan.order) || plan.order.length !== plan.keep.length) return false;

  const minSegLen = sourceSeconds >= 6 ? 2 : 0.5;
  const maxTotal = Math.max(minSegLen, sourceSeconds * 0.6);

  const seenOrder = new Set<number>();
  for (const idx of plan.order) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= plan.keep.length || seenOrder.has(idx)) {
      return false;
    }
    seenOrder.add(idx);
  }

  let total = 0;
  for (let i = 0; i < plan.keep.length; i += 1) {
    const r = plan.keep[i]!;
    if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start < 0 || r.end > sourceSeconds + 0.5) {
      return false;
    }
    const dur = r.end - r.start;
    if (dur < minSegLen) return false;
    if (i > 0 && r.start < plan.keep[i - 1]!.end - 0.05) return false;
    total += dur;
  }

  return total <= maxTotal + 0.25;
}

/**
 * Normalizes LLM-generated recap plans: clamps to [0, sourceSeconds], sorts `keep`,
 * fixes slight overlaps, preserves `order` & per-clip `narration`, and enforces duration budget.
 */
export function normalizeRecapPlan(
  raw: RecapPlan,
  sourceSeconds: number,
  targetLength: TargetLength = "standard",
): RecapPlan | null {
  if (!Array.isArray(raw.keep) || raw.keep.length === 0) return null;
  const safeDur = Math.max(2, Number.isFinite(sourceSeconds) ? sourceSeconds : 60);
  const minSegLen = safeDur >= 6 ? 2 : 0.5;
  const target = computeTargetRecapDuration(safeDur, targetLength);
  const maxBudget = Number(Math.max(minSegLen, Math.min(target.maxSec, safeDur * 0.58)).toFixed(2));

  type TaggedRange = RecapKeepRange & { origIdx: number };
  const cleaned: TaggedRange[] = [];

  for (let i = 0; i < raw.keep.length; i += 1) {
    const item = raw.keep[i];
    if (!item) continue;
    const start = Math.max(0, Number(item.start));
    const end = Math.min(safeDur, Number(item.end));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < minSegLen) continue;
    cleaned.push({
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      ...(item.narration?.trim() ? { narration: item.narration.trim() } : {}),
      ...(typeof item.targetSeconds === "number" && item.targetSeconds > 0
        ? { targetSeconds: item.targetSeconds }
        : {}),
      origIdx: i,
    });
  }

  if (cleaned.length === 0) return null;

  cleaned.sort((a, b) => a.start - b.start || a.end - b.end);

  const nonOverlapping: TaggedRange[] = [];
  for (const seg of cleaned) {
    const prev = nonOverlapping[nonOverlapping.length - 1];
    const adjStart = prev ? Math.max(seg.start, Number((prev.end + 0.05).toFixed(2))) : seg.start;
    if (seg.end - adjStart >= minSegLen) {
      nonOverlapping.push({ ...seg, start: adjStart });
    }
  }

  if (nonOverlapping.length === 0) return null;

  // Trim from the end if total duration exceeds budget
  let total = nonOverlapping.reduce((acc, r) => acc + (r.end - r.start), 0);
  while (total > maxBudget && nonOverlapping.length > 0) {
    const excess = total - maxBudget;
    const last = nonOverlapping[nonOverlapping.length - 1]!;
    const lastDur = last.end - last.start;
    if (lastDur - excess >= minSegLen) {
      last.end = Number((last.end - excess).toFixed(2));
      total = maxBudget;
    } else if (nonOverlapping.length > 1) {
      nonOverlapping.pop();
      total -= lastDur;
    } else {
      last.end = Number(Math.min(safeDur, last.start + maxBudget).toFixed(2));
      break;
    }
  }

  const origToNew = new Map<number, number>();
  nonOverlapping.forEach((item, newIdx) => origToNew.set(item.origIdx, newIdx));

  const nextOrder: number[] = [];
  const seen = new Set<number>();
  if (Array.isArray(raw.order)) {
    for (const origIdx of raw.order) {
      const mapped = origToNew.get(origIdx);
      if (mapped !== undefined && !seen.has(mapped)) {
        nextOrder.push(mapped);
        seen.add(mapped);
      }
    }
  }
  for (let i = 0; i < nonOverlapping.length; i += 1) {
    if (!seen.has(i)) nextOrder.push(i);
  }

  const keep: RecapKeepRange[] = nonOverlapping.map(({ origIdx: _orig, ...rest }) => rest);
  const candidate: RecapPlan = {
    keep,
    order: nextOrder,
    title: (raw.title ?? "").trim() || "Video Recap",
    hook: (raw.hook ?? "").trim(),
    ...(raw.endingStyle ? { endingStyle: raw.endingStyle } : {}),
    ...(raw.suggestedPersonalTake ? { suggestedPersonalTake: raw.suggestedPersonalTake } : {}),
    ...(raw.personalTake ? { personalTake: raw.personalTake } : {}),
    ...(raw.originalMovieCredit ? { originalMovieCredit: raw.originalMovieCredit } : {}),
    ...(raw.postKit !== undefined ? { postKit: raw.postKit } : {}),
    ...(raw.visualAnalyzed !== undefined ? { visualAnalyzed: raw.visualAnalyzed } : {}),
  };

  return validateRecapPlan(candidate, safeDur) ? candidate : null;
}

/**
 * Splits a storytelling narration beat into short 2-line-safe subtitle chunks
 * so neither SRT nor ASS truncates narration text.
 */
export function splitNarrationIntoCueChunks(text: string, lang: string): string[] {
  const clean = text.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return [];

  const maxChunkChars = maxCharsPerLine(lang) * 2 - 4;
  if ([...clean].length <= maxChunkChars) return [clean];

  // Split first on sentence boundaries (English .!? and Burmese ။ / clause —)
  const rawSentences = clean
    .split(/(?<=[.!?။])\s*|(?<=။)/u)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = "";

  const flushBuffer = () => {
    if (buffer.trim()) chunks.push(buffer.trim());
    buffer = "";
  };

  for (const sentence of rawSentences.length > 0 ? rawSentences : [clean]) {
    const sChars = [...sentence];
    if (sChars.length > maxChunkChars) {
      flushBuffer();
      let cursor = 0;
      while (cursor < sChars.length) {
        if (sChars.length - cursor <= maxChunkChars) {
          chunks.push(sChars.slice(cursor).join("").trim());
          break;
        }
        let breakAt = -1;
        for (let i = cursor + maxChunkChars; i > cursor + Math.floor(maxChunkChars * 0.45); i -= 1) {
          const ch = sChars[i];
          if (ch === " " || ch === "၊" || ch === ",") {
            breakAt = ch === " " ? i : i + 1;
            break;
          }
        }
        if (breakAt === -1) breakAt = cursor + maxChunkChars;
        const piece = sChars.slice(cursor, breakAt).join("").trim();
        if (piece) chunks.push(piece);
        cursor = sChars[breakAt] === " " ? breakAt + 1 : breakAt;
      }
      continue;
    }

    const joined = buffer ? `${buffer} ${sentence}` : sentence;
    if ([...joined].length <= maxChunkChars) {
      buffer = joined;
    } else {
      flushBuffer();
      buffer = sentence;
    }
  }
  flushBuffer();

  return chunks.filter(Boolean);
}

/**
 * Remaps either per-clip storytelling `narration` beats or source dialogue segments
 * onto the concatenated recap output timeline `[0 .. sum(clipDur)]`.
 */
export function remapSegmentsToRecapTimeline(
  plan: RecapPlan,
  sourceSegments: readonly TranscriptSegment[],
  lang = "my",
): TranscriptSegment[] {
  const ordered = getOrderedRecapClips(plan);
  if (ordered.length === 0) return [...sourceSegments];

  const out: TranscriptSegment[] = [];
  let outCursor = 0;

  for (const clip of ordered) {
    const clipDur = Math.max(
      0.5,
      clip.targetSeconds && clip.targetSeconds > 0 ? clip.targetSeconds : clip.end - clip.start,
    );
    const outStart = outCursor;
    const outEnd = Number((outCursor + clipDur).toFixed(2));
    outCursor = outEnd;

    if (clip.narration?.trim()) {
      const cues = splitNarrationIntoCueChunks(clip.narration, lang);
      const weights = cues.map((c) => Math.max(1, [...c].length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let segCursor = outStart;

      for (let i = 0; i < cues.length; i += 1) {
        const isLast = i === cues.length - 1;
        const span = (clipDur * weights[i]!) / totalWeight;
        const start = Number(segCursor.toFixed(2));
        const end = isLast
          ? outEnd
          : Number(Math.min(outEnd, Math.max(start + 0.25, segCursor + span)).toFixed(2));
        segCursor = end;
        out.push({
          start,
          end,
          text: cues[i]!,
          translated: cues[i]!,
        });
      }
      continue;
    }

    // Fallback: remap any source segments falling inside [clip.start, clip.end]
    const rawClipDur = Math.max(0.25, clip.end - clip.start);
    const scale = clipDur / rawClipDur;
    for (const seg of sourceSegments) {
      const overlapStart = Math.max(seg.start, clip.start);
      const overlapEnd = Math.min(seg.end, clip.end);
      if (overlapEnd - overlapStart < 0.15) continue;

      const relStart = (overlapStart - clip.start) * scale;
      const relEnd = (overlapEnd - clip.start) * scale;
      out.push({
        ...seg,
        start: Number((outStart + relStart).toFixed(2)),
        end: Number(Math.min(outEnd, Math.max(outStart + relStart + 0.2, outStart + relEnd)).toFixed(2)),
      });
    }
  }

  return out;
}

/**
 * Deterministic fallback recap intervals (plan §11.5):
 * samples the complete timeline for long sources (8–12 clips), capped at the
 * selected target duration and <= 60% of source; shorter sources use three beats.
 */
export function buildFallbackRecapPlan(
  sourceSeconds: number,
  title = "Video Recap",
  targetLength: TargetLength = "standard",
  endingStyle: EndingStyle = "human-nature",
  lang = "my",
): RecapPlan {
  const safeDur = Math.max(4, sourceSeconds);
  const guide = getTargetLengthGuide(targetLength);
  const fallbackPlan = (keep: RecapKeepRange[]): RecapPlan => {
    const hook = title;
    return {
      keep,
      order: keep.map((_, index) => index),
      title,
      hook,
      endingStyle,
      suggestedPersonalTake: lang === "en"
        ? "This story is a reminder that our choices can change more than we expect."
        : "ဒီဇာတ်လမ်းက ကိုယ်ရွေးချယ်တဲ့လမ်းကြောင်းတွေဟာ မျှော်လင့်ထားတာထက် ပိုပြီး ဘဝကို ပြောင်းလဲစေနိုင်တယ်ဆိုတာ သတိပေးနေပါတယ်။",
      postKit: buildFallbackCreatorPostKit({ title, hook, keep, lang }),
    };
  };
  const budget =
    safeDur >= 360
      ? Math.min(guide.targetSec, Number((safeDur * 0.55).toFixed(2)))
      : Math.max(2, safeDur * 0.55);

  if (safeDur < 12) {
    return fallbackPlan([{ start: 0, end: Number(Math.min(safeDur, budget).toFixed(2)) }]);
  }

  if (safeDur >= 600) {
    const clipCount = Math.max(8, Math.min(12, Math.ceil(safeDur / 90)));
    const clipDuration = Math.min(safeDur, budget) / clipCount;
    const maxStart = Math.max(0, safeDur - clipDuration);
    const keep: RecapKeepRange[] = Array.from({ length: clipCount }, (_, index) => {
      const start = clipCount === 1 ? 0 : (maxStart * index) / (clipCount - 1);
      return {
        start: Number(start.toFixed(2)),
        end: Number(Math.min(safeDur, start + clipDuration).toFixed(2)),
      };
    });
    return fallbackPlan(keep);
  }

  const s1Dur = Math.max(2, Number((budget * 0.4).toFixed(2)));
  const s2Dur = Math.max(2, Number((budget * 0.3).toFixed(2)));
  const s3Dur = Math.max(2, Number((budget * 0.3).toFixed(2)));

  const s1Start = 0;
  const s2Start = Number(Math.max(s1Start + s1Dur + 0.5, safeDur * 0.42).toFixed(2));
  const s3Start = Number(Math.max(s2Start + s2Dur + 0.5, safeDur - s3Dur).toFixed(2));

  const keep: RecapKeepRange[] = [
    { start: s1Start, end: Number(Math.min(safeDur, s1Start + s1Dur).toFixed(2)) },
    { start: s2Start, end: Number(Math.min(safeDur, s2Start + s2Dur).toFixed(2)) },
  ];
  if (s3Start < safeDur - 1.5 && s3Start > keep[1]!.end) {
    keep.push({ start: s3Start, end: Number(Math.min(safeDur, s3Start + s3Dur).toFixed(2)) });
  }

  return fallbackPlan(keep);
}
