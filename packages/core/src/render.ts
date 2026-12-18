import {
  DEFAULT_SPLIT_SECONDS_3MIN,
  resolveLookSplitSeconds,
  type Look,
  type VoiceGenre,
} from "./look";
import {
  getOrderedRecapClips,
  maxCharsPerLine,
  type RecapKeepRange,
  type RecapPlan,
  type TranscriptSegment,
  wrapSubtitleLines,
} from "./pipeline";
import { splitSubtitleCue, splitSubtitleCues, type SubtitleLang } from "./subtitle-split";

function toSubtitleSplitLang(lang: string): SubtitleLang {
  if (lang === "my") return "my-MM";
  if (lang === "en") return "en-US";
  return "auto";
}

/**
 * Wraps a caption or poster hook into <= `maxLines` lines, using Myanmar-aware
 * word/syllable segmentation from `subtitle-split` for 1-2 line captions.
 */
export function wrapAssCaptionLines(
  text: string,
  maxChars: number,
  maxLines: number,
  lang: string,
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (maxLines <= 1) {
    return wrapSubtitleLines(clean, maxChars, 1);
  }
  if (maxLines === 2) {
    const [cue] = splitSubtitleCue(
      { startMs: 0, endMs: 10_000, text: clean },
      {
        lang: toSubtitleSplitLang(lang),
        maxLineChars: maxChars,
        maxCueChars: 100_000,
        maxWordsPerCue: 10_000,
      },
    );
    return (cue?.text ?? clean).split("\n").filter(Boolean);
  }
  return wrapSubtitleLines(clean, maxChars, maxLines);
}

export type FontItem = {
  id: string;
  family: string;
  label: string;
  lang: "my" | "en";
  url: string | null;
};

export type VoiceItem = {
  id: string;
  name: string;
  gender: "female" | "male";
  lang: "my" | "en";
  tier: "free" | "pro";
  edgeVoice: string;
  previewText: string;
};

export const FONTS_CATALOG: readonly FontItem[] = [
  { id: "noto-sans-myanmar", family: "Noto Sans Myanmar", label: "Noto Sans Myanmar (Clean)", lang: "my", url: null },
  { id: "noto-serif-myanmar", family: "Noto Serif Myanmar", label: "Noto Serif Myanmar (Cinema)", lang: "my", url: null },
  { id: "pyidaungsu", family: "Pyidaungsu", label: "Pyidaungsu (Standard)", lang: "my", url: null },
  { id: "padauk", family: "Padauk", label: "Padauk (Bold Story)", lang: "my", url: null },
  { id: "padauk-book", family: "Padauk Book", label: "Padauk Book (Crisp)", lang: "my", url: null },
  { id: "inter", family: "Inter", label: "Inter (English Modern)", lang: "en", url: null },
  { id: "liberation-sans", family: "Liberation Sans", label: "Liberation Sans (Bold Reels)", lang: "en", url: null },
  { id: "liberation-serif", family: "Liberation Serif", label: "Liberation Serif (Title Serif)", lang: "en", url: null },
];

export const VOICES_CATALOG: readonly VoiceItem[] = [
  { id: "my-nilar", name: "Nilar (Burmese)", gender: "female", lang: "my", tier: "free", edgeVoice: "my-MM-NilarNeural", previewText: "မင်္ဂလာပါ — ALICE Recap မှ ကြိုဆိုပါတယ်။" },
  { id: "my-thiha", name: "Thiha (Burmese)", gender: "male", lang: "my", tier: "free", edgeVoice: "my-MM-ThihaNeural", previewText: "မင်္ဂလာပါ — ဒီနေ့ ဇာတ်လမ်းအကျဉ်းကို ကြည့်ကြရအောင်။" },
  { id: "en-jenny", name: "Jenny (English US)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-US-JennyNeural", previewText: "Welcome to ALICE Recap. Let us look at the key highlights." },
  { id: "en-guy", name: "Guy (English US)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-US-GuyNeural", previewText: "Here is everything you need to know about this video." },
  { id: "en-aria", name: "Aria (English US)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-US-AriaNeural", previewText: "A quick breakdown of the story from start to finish." },
  { id: "en-davis", name: "Davis (English US)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-US-DavisNeural", previewText: "Watch closely as the plot takes an unexpected turn." },
  { id: "en-sonia", name: "Sonia (English UK)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-GB-SoniaNeural", previewText: "Welcome back for another concise video recap." },
  { id: "en-ryan", name: "Ryan (English UK)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-GB-RyanNeural", previewText: "Let us break down the best moments step by step." },
  { id: "en-natasha", name: "Natasha (English AU)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-AU-NatashaNeural", previewText: "Everything you missed, narrated clearly in minutes." },
  { id: "en-william", name: "William (English AU)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-AU-WilliamNeural", previewText: "Starting right from the opening scene." },
  { id: "en-clara", name: "Clara (English CA)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-CA-ClaraNeural", previewText: "Crisp voiceover tuned for mobile short recaps." },
  { id: "en-liam", name: "Liam (English CA)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-CA-LiamNeural", previewText: "Clean narration for documentaries and tutorials." },
  { id: "en-neerja", name: "Neerja (English IN)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-IN-NeerjaNeural", previewText: "Easy-to-follow narration for explainer videos." },
  { id: "en-prabhat", name: "Prabhat (English IN)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-IN-PrabhatNeural", previewText: "Let us walk through each section clearly." },
  { id: "en-luna", name: "Luna (English SG)", gender: "female", lang: "en", tier: "free", edgeVoice: "en-SG-LunaNeural", previewText: "Ready to summarize your favorite videos." },
  { id: "en-wayne", name: "Wayne (English SG)", gender: "male", lang: "en", tier: "free", edgeVoice: "en-SG-WayneNeural", previewText: "Fast, clear narration for daily recaps." },
  { id: "en-emma", name: "Emma (Expressive)", gender: "female", lang: "en", tier: "pro", edgeVoice: "en-US-EmmaMultilingualNeural", previewText: "Multilingual expressive storytelling voice." },
];

export type VoiceGenreProfile = {
  id: VoiceGenre;
  pitchHz: number;
  rateMultiplier: number;
  suggestedBgm: "none" | "horror-ambient" | "romance-piano" | "action-pulse" | "mystery-pad";
  previewText: { my: string; en: string };
};

export const VOICE_GENRE_PROFILES: Record<VoiceGenre, VoiceGenreProfile> = {
  auto: {
    id: "auto",
    pitchHz: 0,
    rateMultiplier: 1.0,
    suggestedBgm: "mystery-pad",
    previewText: {
      my: "မင်္ဂလာပါ — ALICE Recap မှ ဇာတ်လမ်းအကျဉ်းကို စတင်ကြည့်ရှုကြရအောင်။",
      en: "Welcome to ALICE Recap. Let us explore the story from the very first scene.",
    },
  },
  horror: {
    id: "horror",
    pitchHz: -8,
    rateMultiplier: 0.92,
    suggestedBgm: "horror-ambient",
    previewText: {
      my: "ညသန်းခေါင်ယံမှာ အောက်ထပ်အခန်းထဲက မထင်မှတ်ထားတဲ့ အသံတစ်ခု ထွက်ပေါ်လာခဲ့ပါတယ်။",
      en: "At the stroke of midnight, an eerie whisper echoed from the locked room below.",
    },
  },
  romance: {
    id: "romance",
    pitchHz: 3,
    rateMultiplier: 0.96,
    suggestedBgm: "romance-piano",
    previewText: {
      my: "နှစ်တွေကြာသွားပေမယ့် သူတို့နှစ်ယောက်ကြားက အမှတ်တရတွေကတော့ ဘယ်တော့မှ မပျောက်ပျက်ခဲ့ပါဘူး။",
      en: "Even after all those years apart, the quiet warmth between them never faded.",
    },
  },
  action: {
    id: "action",
    pitchHz: 2,
    rateMultiplier: 1.12,
    suggestedBgm: "action-pulse",
    previewText: {
      my: "စက္ကန့်ပိုင်းအတွင်းမှာပဲ ထွက်ပြေးလွတ်မြောက်ဖို့ အန္တရာယ်အပြည့်နဲ့ တိုက်ပွဲကြီး စတင်ပါတော့တယ်။",
      en: "With only seconds left on the clock, the high-stakes chase erupts across the city!",
    },
  },
  mystery: {
    id: "mystery",
    pitchHz: -3,
    rateMultiplier: 0.98,
    suggestedBgm: "mystery-pad",
    previewText: {
      my: "သဲလွန်စတစ်ခုချင်းစီကို ဆက်စပ်ကြည့်လိုက်တဲ့အခါ ဖုံးကွယ်ထားတဲ့ အမှန်တရားက ပေါ်ထွက်လာပါတယ်။",
      en: "As every hidden clue falls into place, the truth behind the disappearance emerges.",
    },
  },
};

export const SPEECH_SPEED_PRESETS = [
  { id: "slow", rate: 0.9, label: "Slow 0.9x" },
  { id: "normal", rate: 1.0, label: "Normal 1.0x" },
  { id: "fast", rate: 1.15, label: "Fast 1.15x" },
  { id: "turbo", rate: 1.25, label: "Turbo 1.25x" },
] as const;

export const DEFAULT_SOURCE_DUCK_VOLUME = "0.06";
export const SOURCE_VOCAL_SUPPRESS_FILTER =
  "equalizer=f=1000:t=q:w=0.8:g=-12,equalizer=f=2400:t=q:w=1.0:g=-12";

const BURMESE_CLAUSE_BREAK_RE =
  /(?<=[^\s၊။])\s+(?=(?:ပြီးတော့|ဒါပေမယ့်|အဲဒီနောက်|ဘာဖြစ်လို့လဲဆိုတော့|နောက်ဆုံးတော့|ရုတ်တရက်|ဒါကြောင့်|တကယ်တော့))/g;

/**
 * Shapes narration text for natural spoken prosody and breathing pauses
 * without mutating English character names or short phrases.
 */
export function shapeTtsTextForProsody(rawText: string, lang?: string | null): string {
  const clean = rawText.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const isBurmese = lang === "my" || /[\u1000-\u109F]/.test(clean);
  if (!isBurmese) {
    return clean.replace(/\s*([—–]|;{1}|(?:\.{3}|…))\s*/g, ", ").replace(/\s+/g, " ").trim();
  }
  if ([...clean].length < 12) {
    return clean;
  }

  let shaped = clean
    .replace(/\s*(?:\.{3}|…|[—–]|;)\s*/g, "၊ ")
    .replace(/။(?=[^\s])/g, "။ ")
    .replace(/၊(?=[^\s])/g, "၊ ");

  // Insert gentle breathing pauses before storytelling transitions inside long Burmese clauses
  const clauses = shaped.split(/([။၊])/);
  shaped = clauses
    .map((part) => {
      if (part === "။" || part === "၊" || [...part].length < 70) return part;
      const withTransitions = part.replace(BURMESE_CLAUSE_BREAK_RE, "၊ ");
      if (withTransitions !== part) return withTransitions;
      const chars = [...part];
      const mid = Math.floor(chars.length / 2);
      let bestSpace = -1;
      for (let d = 0; d < Math.floor(chars.length * 0.3); d += 1) {
        if (chars[mid + d] === " ") {
          bestSpace = mid + d;
          break;
        }
        if (chars[mid - d] === " ") {
          bestSpace = mid - d;
          break;
        }
      }
      if (bestSpace > 10 && bestSpace < chars.length - 10) {
        return `${chars.slice(0, bestSpace).join("")}၊ ${chars.slice(bestSpace + 1).join("")}`;
      }
      return withTransitions;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();

  if (shaped && !/[။!?]$/.test(shaped)) {
    shaped = `${shaped}။`;
  }
  return shaped;
}

/**
 * Broadcast vocal mastering chain for TTS narration: cleans sub-bass rumble,
 * adds warm chest body, sharpens speech presence, and levels loudness smoothly.
 */
export function buildNarrationMasteringFilter(): string {
  return "highpass=f=85,equalizer=f=220:t=q:w=1.1:g=2.5,equalizer=f=3200:t=q:w=1.2:g=2.0,acompressor=threshold=-18dB:ratio=3:attack=10:release=120:makeup=4dB,alimiter=limit=0.95";
}

function isBurmeseVoiceTarget(lang?: string | null, voiceId?: string | null): boolean {
  const cleanLang = lang?.trim().toLowerCase() ?? "";
  if (cleanLang === "my" || cleanLang.startsWith("my-")) {
    return true;
  }
  const cleanVoice = voiceId?.trim().toLowerCase() ?? "";
  if (!cleanVoice) return false;
  if (cleanVoice.startsWith("my-")) return true;
  const matched = VOICES_CATALOG.find(
    (item) => item.id.toLowerCase() === cleanVoice || item.edgeVoice.toLowerCase() === cleanVoice,
  );
  return matched?.lang === "my";
}

export function resolveVoiceProsody(params: {
  voiceGenre?: VoiceGenre | null;
  speechRate?: number | null;
  movieTone?: Exclude<VoiceGenre, "auto"> | null;
  preserveExactRate?: boolean;
  lang?: string | null;
  voiceId?: string | null;
}): {
  resolvedGenre: Exclude<VoiceGenre, "auto">;
  pitchHz: number;
  effectiveRate: number;
} {
  const reqGenre = params.voiceGenre ?? "auto";
  const resolvedGenre: Exclude<VoiceGenre, "auto"> =
    reqGenre === "auto" ? params.movieTone ?? "mystery" : reqGenre;
  const profile =
    reqGenre === "auto" && !params.movieTone
      ? VOICE_GENRE_PROFILES.auto
      : VOICE_GENRE_PROFILES[resolvedGenre];
  const baseRate =
    typeof params.speechRate === "number" && Number.isFinite(params.speechRate)
      ? Math.max(0.75, Math.min(1.75, params.speechRate))
      : 1.0;
  const multiplier = params.preserveExactRate ? 1 : profile.rateMultiplier;
  const effectiveRate = Number(
    Math.max(0.75, Math.min(1.75, baseRate * multiplier)).toFixed(2),
  );
  // Edge TTS Burmese voices (my-MM-ThihaNeural / my-MM-NilarNeural) reject non-zero pitch shifts
  const pitchHz = isBurmeseVoiceTarget(params.lang, params.voiceId) ? 0 : profile.pitchHz;
  return {
    resolvedGenre,
    pitchHz,
    effectiveRate,
  };
}

export function resolveVoiceConfig(voiceId?: string | null, lang = "my"): VoiceItem {
  if (voiceId) {
    const found = VOICES_CATALOG.find((v) => v.id === voiceId || v.edgeVoice === voiceId);
    if (found) return found;
  }
  const normalizedLang = lang === "en" ? "en" : "my";
  const byLang = VOICES_CATALOG.find((v) => v.lang === normalizedLang);
  return byLang ?? VOICES_CATALOG[0]!;
}

export function resolveFontFamily(fontId?: string | null): string {
  if (fontId) {
    const found = FONTS_CATALOG.find((f) => f.id === fontId);
    if (found && found.id !== "noto-sans-myanmar") return found.family;
  }
  return "PT16_Burmese";
}

export function resolveRenderDimensions(
  ratio: Look["ratio"],
  quality: Look["quality"],
  sourceWidth = 1280,
  sourceHeight = 720,
): { width: number; height: number } {
  const shortSide = quality === "1080p" ? 1080 : 720;
  const longSide = quality === "1080p" ? 1920 : 1280;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

  switch (ratio) {
    case "16:9":
      return { width: longSide, height: shortSide };
    case "9:16":
      return { width: shortSide, height: longSide };
    case "1:1":
      return { width: shortSide, height: shortSide };
    case "4:5":
      return { width: shortSide, height: even((shortSide * 5) / 4) };
    case "original": {
      const safeW = Math.max(320, sourceWidth);
      const safeH = Math.max(240, sourceHeight);
      if (safeW >= safeH) {
        const scaledH = even((safeH / safeW) * longSide);
        return { width: longSide, height: Math.min(shortSide, scaledH) };
      }
      const scaledW = even((safeW / safeH) * longSide);
      return { width: Math.min(shortSide, scaledW), height: longSide };
    }
  }
}

/** Resolves final output canvas dimensions; `fb_poster_bg` is always 9:16 vertical. */
export function resolveEffectiveRenderDimensions(
  look: Look,
  sourceWidth = 1280,
  sourceHeight = 720,
): { width: number; height: number } {
  if (look.layout === "fb_poster_bg" || look.layout === "collage_3stack") {
    return resolveRenderDimensions("9:16", look.quality, sourceWidth, sourceHeight);
  }
  return resolveRenderDimensions(look.ratio, look.quality, sourceWidth, sourceHeight);
}

/** Resolves compact H.264 CRF: 720p Balanced uses CRF 26 for compact cloud/mobile output; 1080p High uses CRF 23 (26 on low-RAM hosts). */
export function resolveEncodeCrf(quality: Look["quality"], isLowMem = false): string {
  if (quality === "720p") return "26";
  return isLowMem ? "26" : "23";
}

/** Resolves the centered 16:9 strip dimensions used inside `fb_poster_bg` composite mode. */
export function resolveClipExtractDimensions(
  look: Look,
  fullDims: { width: number; height: number },
): { width: number; height: number } {
  if (look.layout !== "fb_poster_bg") return fullDims;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const clipW = fullDims.width;
  const clipH = even((clipW * 9) / 16);
  return { width: clipW, height: clipH };
}

/** Converts `#RRGGBB` into ASS BGR hex `&H00BBGGRR`. */
export function hexToAssColor(hex: string, alphaHex = "00"): string {
  const clean = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `&H${alphaHex}FFFFFF`;
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H${alphaHex}${b}${g}${r}`;
}

export function formatAssTimestamp(rawSeconds: number): string {
  const clamped = Math.max(0, Number.isFinite(rawSeconds) ? rawSeconds : 0);
  const cs = Math.round(clamped * 100);
  const csec = cs % 100;
  const totalSec = Math.floor(cs / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${hr}:${p2(min)}:${p2(sec)}.${p2(csec)}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
}

/**
 * Generates an ASS subtitle file honouring Look font, colours, outline, position, line limits,
 * optional corner watermark/logo (`look.logo`), intro/outro text, and Facebook 9:16 Poster-BG
 * two-tone hook + movie title tag layers (`look.layout === "fb_poster_bg"`).
 */
export type EditorAssHookLine = {
  text: string;
  enabled: boolean;
  color: string;
  size: number;
  yPercent: number;
  backdrop: boolean;
};

export type EditorAssHookLines = { line1: EditorAssHookLine; line2: EditorAssHookLine };

export function segmentsToAss(
  segments: readonly TranscriptSegment[],
  look: Look,
  lang: string,
  dims: { width: number; height: number },
  totalDurationSec?: number,
  editorHookLines?: EditorAssHookLines,
): string {
  const font = look.customFontAssFamily?.trim() || look.customFontFamily?.trim() || resolveFontFamily(look.fontId);
  const isPosterBg = look.layout === "fb_poster_bg";
  const isCollage3Stack = look.layout === "collage_3stack";
  const refScale = isPosterBg || isCollage3Stack
    ? dims.width / 720
    : Math.min(dims.width, dims.height) / 720;
  const baseFontSize = isPosterBg || isCollage3Stack
    ? Math.round(refScale * 42 * (look.captionStyle.size / 100))
    : Math.round(refScale * 46 * (look.captionStyle.size / 100));
  const primaryColor = hexToAssColor(look.captionStyle.color);
  const strokeColor = hexToAssColor(look.captionStyle.strokeColor);
  const rawOutline = look.captionStyle.strokeWidth;
  const boldFlag = look.captionStyle.bold === false ? 0 : 1;
  const hasBoxBg = Boolean(look.captionStyle.boxBg);
  const borderStyle = hasBoxBg ? 3 : 1;
  // In libass BorderStyle=3, OutlineColour is the backdrop box color (translucent dark pill behind text)
  const boxAlpha = Math.round((1 - look.captionStyle.boxOpacity) * 255).toString(16).padStart(2, "0").toUpperCase();
  const outlineColor = hasBoxBg ? `&H${boxAlpha}000000` : strokeColor;
  const outlineWidth = hasBoxBg
    ? Math.max(14, rawOutline + 10)
    : rawOutline > 0
      ? Math.max(3, rawOutline)
      : 0;
  const backColor = hasBoxBg ? `&H${boxAlpha}000000` : "&H96000000";

  let alignment: number;
  let marginV: number;
  const vPct = look.captionStyle.verticalPct;
  let subtitlePositionOverride = "";

  if (look.blurSourceSubs && look.captionStyle.subOverBlur) {
    const bandCenter = Math.max(4, Math.min(96, look.blurBandY + look.blurBandHeight / 2));
    subtitlePositionOverride = `{\\an5\\pos(${Math.round(dims.width / 2)},${Math.round(dims.height * (bandCenter / 100))})}`;
    alignment = 5;
    marginV = 0;
  } else if (typeof vPct === "number" && Number.isFinite(vPct)) {
    const clamped = Math.max(8, Math.min(92, vPct));
    subtitlePositionOverride = `{\\an5\\pos(${Math.round(dims.width / 2)},${Math.round(dims.height * (clamped / 100))})}`;
    if (clamped < 38) {
      alignment = 8;
      marginV = Math.max(24, Math.round(dims.height * (clamped / 100)));
    } else if (clamped <= 62) {
      alignment = 5;
      marginV = 0;
    } else {
      alignment = 2;
      marginV = Math.max(24, Math.round(dims.height * ((96 - clamped) / 100)));
    }
  } else {
    alignment =
      look.captionStyle.position === "top"
        ? 8
        : look.captionStyle.position === "middle"
          ? 5
          : 2;
    // In fb_poster_bg, keep bottom captions neatly below the centered 16:9 strip & above FB UI bar;
    // in standard layouts, sit comfortably inside the 0.78–0.96 subtitle zone.
    marginV = isPosterBg
      ? look.captionStyle.position === "bottom"
        ? Math.max(54, Math.round(dims.height * 0.24))
        : look.captionStyle.position === "top"
          ? Math.max(36, Math.round(dims.height * 0.05))
          : 24
      : Math.max(48, Math.round(dims.height * 0.085));
  }

  const maxChars = maxCharsPerLine(lang);
  const maxLines = look.captionStyle.maxLines;

  const maxSegEnd = segments.reduce((m, s) => Math.max(m, Number.isFinite(s.end) ? s.end : 0), 0);
  const totalDur = Math.max(2.5, totalDurationSec ?? 0, maxSegEnd);

  const styles: string[] = [
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${font},${baseFontSize},${primaryColor},&H000000FF,${outlineColor},${backColor},${boldFlag},0,0,0,100,100,0,0,${borderStyle},${outlineWidth},2,${alignment},36,36,${marginV},1`,
  ];

  if (isPosterBg || isCollage3Stack) {
    const hookStyles = ([
      ...(look.fbPoster.hookLinesEnabled !== false && look.fbPoster.hookLine1Enabled !== false
        ? [{ name: "HookTop" as const, size: look.fbPoster.hookLine1Size, color: look.fbPoster.hookLine1Color, backdrop: look.fbPoster.hookLine1Backdrop }]
        : []),
      ...(look.fbPoster.hookLinesEnabled !== false && look.fbPoster.hookLine2Enabled !== false
        ? [{ name: "HookPunch" as const, size: look.fbPoster.hookLine2Size, color: look.fbPoster.hookLine2Color, backdrop: look.fbPoster.hookLine2Backdrop }]
        : []),
    ] as const).map(({ name, size, color, backdrop }) => {
      const scaledSize = Math.max(14, Math.round((dims.width / 720) * size));
      const outline = backdrop ? Math.max(10, Math.round(scaledSize * 0.42)) : Math.max(2, Math.round(scaledSize * 0.1));
      const backColor = backdrop ? "&H55000000" : "&HFF000000";
      const outlineColor = backdrop ? "&H55000000" : "&H00000000";
      const borderStyle = backdrop ? 3 : 1;
      return `Style: ${name},${font},${scaledSize},${hexToAssColor(color)},&H000000FF,${outlineColor},${backColor},1,0,0,0,100,100,0,0,${borderStyle},${outline},2,8,24,24,18,1`;
    });
    const titleSize = Math.max(22, Math.round((dims.width / 720) * 28));
    styles.push(...hookStyles);
    // Bold Yellow movie title pill right above centered strip
    if (look.fbPoster.titleTagEnabled !== false) {
      styles.push(
        `Style: TitleTag,${font},${titleSize},&H0047E0FD,&H000000FF,&H00000000,&HAA000000,1,0,0,0,100,100,0,0,1,3,2,5,36,36,20,1`,
      );
    }
  }

  if (editorHookLines) {
    for (const [name, line] of [["EditorHook1", editorHookLines.line1], ["EditorHook2", editorHookLines.line2]] as const) {
      if (!line.enabled || !line.text.trim()) continue;
      const scaledSize = Math.max(14, Math.round((dims.width / 720) * line.size));
      const color = /^#[0-9a-fA-F]{6}$/.test(line.color) ? hexToAssColor(line.color) : "&H00FFFFFF";
      const borderStyle = line.backdrop ? 3 : 1;
      const outline = line.backdrop ? Math.max(10, Math.round(scaledSize * 0.42)) : Math.max(2, Math.round(scaledSize * 0.1));
      const backColor = line.backdrop ? "&H55000000" : "&HFF000000";
      styles.push(`Style: ${name},${font},${scaledSize},${color},&H000000FF,${backColor},${backColor},1,0,0,0,100,100,0,0,${borderStyle},${outline},2,8,24,24,18,1`);
    }
  }

  if (look.logo.enabled) {
    const logoSize = Math.max(12, Math.round(((isPosterBg || isCollage3Stack ? dims.width : dims.height) / 720) * 22 * (look.logo.sizePct / 12)));
    const logoAlpha = Math.round((1 - Math.max(0.1, Math.min(1, look.logo.opacity))) * 255)
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
    const logoPrimary = hexToAssColor("#FFFFFF", logoAlpha);
    const logoOutline = hexToAssColor("#000000", logoAlpha);
    const logoAlignment =
      look.logo.corner === "tl"
        ? 7
        : look.logo.corner === "tr"
          ? 9
          : look.logo.corner === "bl"
            ? 1
            : 3;
    styles.push(
      `Style: Logo,${font},${logoSize},${logoPrimary},&H000000FF,${logoOutline},&H80000000,1,0,0,0,100,100,0,0,1,2,1,${logoAlignment},28,28,28,1`,
    );
  }

  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${dims.width}`,
    `PlayResY: ${dims.height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    ...styles,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  if (look.logo.enabled) {
    const logoText = look.logo.text.trim() || "ALICE Recap";
    const logoX = Math.round(dims.width * (look.logo.xPct / 100));
    const logoY = Math.round(dims.height * (look.logo.yPct / 100));
    const logoRadius = Math.max(8, Math.round(Math.min(dims.width, dims.height) * (look.logo.sizePct / 200)));
    const cx = Math.max(logoRadius, Math.min(dims.width - logoRadius, logoX));
    const cy = Math.max(logoRadius, Math.min(dims.height - logoRadius, logoY));
    const k = Math.round(logoRadius * 0.5523);
    const logoClip = look.logo.mask === "circle"
      ? `\\clip(m ${cx - logoRadius} ${cy} b ${cx - logoRadius} ${cy - k} ${cx - k} ${cy - logoRadius} ${cx} ${cy - logoRadius} b ${cx + k} ${cy - logoRadius} ${cx + logoRadius} ${cy - k} ${cx + logoRadius} ${cy} b ${cx + logoRadius} ${cy + k} ${cx + k} ${cy + logoRadius} ${cx} ${cy + logoRadius} b ${cx - k} ${cy + logoRadius} ${cx - logoRadius} ${cy + k} ${cx - logoRadius} ${cy})`
      : look.logo.mask === "square"
        ? `\\clip(${cx - logoRadius},${cy - logoRadius},${cx + logoRadius},${cy + logoRadius})`
        : "";
    lines.push(
      `Dialogue: 3,0:00:00.00,${formatAssTimestamp(totalDur)},Logo,,0,0,0,,{\\an5\\pos(${cx},${cy})${logoClip}}${escapeAssText(logoText)}`,
    );
  }

  if (isPosterBg || isCollage3Stack) {
    const cx = Math.round(dims.width / 2);
    const line1 = (look.fbPoster.hookLinesEnabled === false || look.fbPoster.hookLine1Enabled === false) ? "" : look.fbPoster.hookLine1.trim();
    const line2 = (look.fbPoster.hookLinesEnabled === false || look.fbPoster.hookLine2Enabled === false) ? "" : look.fbPoster.hookLine2.trim();
    const titleTag = (look.fbPoster.titleTagEnabled === false ? "" : isCollage3Stack ? look.fbPoster.seriesTitle : look.fbPoster.titleTag).trim();
    if (line1) {
      const wrapped1 = wrapAssCaptionLines(line1, lang === "my" ? 26 : 30, 2, lang)
        .map(escapeAssText)
        .join("\\N");
      const y1 = Math.round(dims.height * (Math.max(4, Math.min(92, look.fbPoster.hookLine1YPercent)) / 100));
      lines.push(
        `Dialogue: 2,0:00:00.00,${formatAssTimestamp(totalDur)},HookTop,,0,0,0,,{\\an8\\pos(${cx},${y1})}${wrapped1}`,
      );
    }
    if (line2) {
      const wrapped2 = wrapAssCaptionLines(line2, lang === "my" ? 26 : 30, 2, lang)
        .map(escapeAssText)
        .join("\\N");
      const y2 = Math.round(dims.height * (Math.max(4, Math.min(92, look.fbPoster.hookLine2YPercent)) / 100));
      lines.push(
        `Dialogue: 2,0:00:00.00,${formatAssTimestamp(totalDur)},HookPunch,,0,0,0,,{\\an8\\pos(${cx},${y2})}${wrapped2}`,
      );
    }
    if (titleTag) {
      const yTitle = Math.round(dims.height * 0.315);
      lines.push(
        `Dialogue: 2,0:00:00.00,${formatAssTimestamp(totalDur)},TitleTag,,0,0,0,,{\\an5\\pos(${cx},${yTitle})}${escapeAssText(titleTag)}`,
      );
    }
  }

  if (editorHookLines) {
    const cx = Math.round(dims.width / 2);
    for (const [styleName, hook] of [["EditorHook1", editorHookLines.line1], ["EditorHook2", editorHookLines.line2]] as const) {
      if (!hook.enabled || !hook.text.trim()) continue;
      const y = Math.round(dims.height * Math.max(4, Math.min(92, hook.yPercent)) / 100);
      const wrapped = wrapAssCaptionLines(hook.text.trim(), lang === "my" ? 26 : 30, 2, lang)
        .map(escapeAssText)
        .join("\\N");
      lines.push(`Dialogue: 2,0:00:00.00,${formatAssTimestamp(totalDur)},${styleName},,0,0,0,,{\\an8\\pos(${cx},${y})}${wrapped}`);
    }
  }

  if (look.introText.trim()) {
    lines.push(
      `Dialogue: 1,0:00:00.00,0:00:02.50,Default,,0,0,0,,{\\an8}${escapeAssText(look.introText.trim())}`,
    );
  }

  const subtitleMode = look.subtitleLang ?? "same";
  const splitLang = toSubtitleSplitLang(lang);
  const rawCues: Array<{ startMs: number; endMs: number; text: string }> = [];
  if (subtitleMode !== "none") {
    for (const seg of segments) {
      const start = Math.max(0, seg.start);
      const end = Math.max(start + 0.1, seg.end);
      let text = (seg.translated ?? seg.text ?? "").trim();
      if (!text) continue;
      if (look.captionStyle.uppercase) text = text.toUpperCase();
      rawCues.push({
        startMs: Math.round(start * 1000),
        endMs: Math.round(end * 1000),
        text,
      });
    }
  }

  const maxCueChars = maxLines === 1 ? maxChars : maxChars * 2;
  const maxWordsPerCue = lang === "my" ? 28 : 16;

  if (subtitleMode === "dual") {
    for (const cue of rawCues) {
      const parts = cue.text
        .split(/\r?\n/)
        .map((p) => p.trim())
        .filter(Boolean);
      const wrappedParts = parts.flatMap((part, idx) => {
        const lineLang = idx === 0 && /[\u1000-\u109F]/.test(part) ? "my" : "en";
        return wrapSubtitleLines(part, maxCharsPerLine(lineLang), 1);
      });
      const wrapped = wrappedParts.slice(0, 3).map(escapeAssText).join("\\N");
      if (wrapped) {
        lines.push(
          `Dialogue: 0,${formatAssTimestamp(cue.startMs / 1000)},${formatAssTimestamp(cue.endMs / 1000)},Default,,0,0,0,,${subtitlePositionOverride}${wrapped}`,
        );
      }
    }
  } else if (maxLines > 2) {
    for (const cue of rawCues) {
      if ([...cue.text].length <= maxChars * maxLines) {
        const wrapped = wrapSubtitleLines(cue.text, maxChars, maxLines)
          .map(escapeAssText)
          .join("\\N");
        lines.push(
          `Dialogue: 0,${formatAssTimestamp(cue.startMs / 1000)},${formatAssTimestamp(cue.endMs / 1000)},Default,,0,0,0,,${subtitlePositionOverride}${wrapped}`,
        );
      } else {
        const splitCues = splitSubtitleCue(cue, {
          lang: splitLang,
          maxLineChars: maxChars,
          maxCueChars,
          maxWordsPerCue,
          minCueDurationMs: 800,
        });
        for (const sc of splitCues) {
          const wrapped = sc.text.split("\n").map(escapeAssText).join("\\N");
          lines.push(
            `Dialogue: 0,${formatAssTimestamp(sc.startMs / 1000)},${formatAssTimestamp(sc.endMs / 1000)},Default,,0,0,0,,${subtitlePositionOverride}${wrapped}`,
          );
        }
      }
    }
  } else if (rawCues.length > 0) {
    const splitCues = splitSubtitleCues(rawCues, {
      lang: splitLang,
      maxLineChars: maxChars,
      maxCueChars,
      maxWordsPerCue,
      minCueDurationMs: 800,
      preventOverlap: true,
    });
    for (const sc of splitCues) {
      const cueLines =
        maxLines === 1
          ? wrapSubtitleLines(sc.text.replace(/\n+/g, " "), maxChars, 1)
          : sc.text.split("\n");
      const wrapped = cueLines.map(escapeAssText).join("\\N");
      lines.push(
        `Dialogue: 0,${formatAssTimestamp(sc.startMs / 1000)},${formatAssTimestamp(sc.endMs / 1000)},Default,,0,0,0,,${subtitlePositionOverride}${wrapped}`,
      );
    }
  }

  if (look.outroText.trim()) {
    const outroStart = Math.max(0, totalDur - 3.5);
    lines.push(
      `Dialogue: 1,${formatAssTimestamp(outroStart)},${formatAssTimestamp(totalDur)},Default,,0,0,0,,{\\an5\\fad(250,250)}${escapeAssText(look.outroText.trim())}`,
    );
  }

  return `${lines.join("\n")}\n`;
}

export function buildBgmLavfiSpec(
  preset: Look["bgm"]["preset"],
  durationSec?: number,
): string | null {
  if (preset === "none") return null;
  const durPart =
    typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0
      ? `:d=${Math.max(2, durationSec + 1).toFixed(2)}`
      : "";
  switch (preset) {
    case "calm":
      return `aevalsrc='0.24*sin(2*PI*261.63*t)+0.18*sin(2*PI*329.63*t)+0.16*sin(2*PI*392.00*t)+0.10*sin(2*PI*493.88*t)*(0.55+0.35*sin(2*PI*0.18*t))':s=44100:c=stereo${durPart}`;
    case "emotional":
      return `aevalsrc='0.25*sin(2*PI*220.00*t)+0.20*sin(2*PI*261.63*t)+0.17*sin(2*PI*329.63*t)+0.14*sin(2*PI*174.61*t)*(0.5+0.4*sin(2*PI*0.22*t))':s=44100:c=stereo${durPart}`;
    case "suspense":
    case "horror-ambient":
      return `aevalsrc='0.26*sin(2*PI*65.41*t)+0.20*sin(2*PI*98.00*t)+0.16*sin(2*PI*130.81*t)+0.12*sin(2*PI*138.59*t)*(0.45+0.45*sin(2*PI*1.1*t))':s=44100:c=stereo${durPart}`;
    case "romance-piano":
      return `aevalsrc='0.24*sin(2*PI*220.00*t)+0.19*sin(2*PI*261.63*t)+0.16*sin(2*PI*329.63*t)+0.12*sin(2*PI*392.00*t)*(0.5+0.35*sin(2*PI*0.25*t))':s=44100:c=stereo${durPart}`;
    case "action-pulse":
      return `aevalsrc='(0.28*sin(2*PI*110.00*t)+0.18*sin(2*PI*164.81*t)+0.14*sin(2*PI*220.00*t))*(0.55+0.45*sin(2*PI*2.4*t))':s=44100:c=stereo${durPart}`;
    case "mystery-pad":
      return `aevalsrc='0.22*sin(2*PI*146.83*t)+0.18*sin(2*PI*220.00*t)+0.15*sin(2*PI*261.63*t)+0.10*sin(2*PI*329.63*t)*(0.55+0.35*sin(2*PI*0.15*t))':s=44100:c=stereo${durPart}`;
  }
}

export function buildClipGradeFilter(grade: Look["fbPoster"]["clipGrade"]): string[] {
  if (grade === "noir_bw") {
    return ["hue=s=0", "eq=contrast=1.18:brightness=-0.02"];
  }
  if (grade === "cinematic") {
    return ["eq=contrast=1.10:saturation=1.14"];
  }
  return [];
}

export function buildSpatialLookVideoChain(
  look: Look,
  dims: { width: number; height: number },
): string[] {
  const vChain: string[] = [];
  const zoomFactor = Math.max(1, Math.min(2, look.zoom));
  const extraPx = look.randCropPx > 0 ? look.randCropPx * 2 : 0;
  const targetW = dims.width + extraPx;
  const targetH = dims.height + extraPx;

  if (zoomFactor > 1 || extraPx > 0) {
    const zW = Math.round(targetW * zoomFactor);
    const zH = Math.round(targetH * zoomFactor);
    vChain.push(`scale=${zW}:${zH}:force_original_aspect_ratio=increase`);
    if (extraPx > 0) {
      const xOff = Math.floor(extraPx / 3);
      const yOff = Math.floor(extraPx / 4);
      vChain.push(`crop=${dims.width}:${dims.height}:${xOff}:${yOff}`);
    } else {
      vChain.push(`crop=${dims.width}:${dims.height}`);
    }
  } else {
    vChain.push(`scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase`);
    vChain.push(`crop=${dims.width}:${dims.height}`);
  }

  if (look.mirror) {
    vChain.push("hflip");
  }
  if (look.layout === "fb_poster_bg") {
    vChain.push(...buildClipGradeFilter(look.fbPoster.clipGrade));
  }
  return vChain;
}

export function buildAudioMixFilter(params: {
  look: Look;
  hasSourceAudio: boolean;
  narrationInputIdx: number | null;
  bgmInputIdx: number | null;
  padNarration?: boolean;
  targetDurationSec?: number;
  sourceDuckVolume?: string;
}): string | null {
  const {
    look,
    hasSourceAudio,
    narrationInputIdx,
    bgmInputIdx,
    padNarration,
    targetDurationSec,
    sourceDuckVolume,
  } = params;
  const useSource = hasSourceAudio && look.originalAudio !== "mute";
  const hasNarration = narrationInputIdx !== null;
  const useBgm = bgmInputIdx !== null && look.bgm.preset !== "none" && look.bgm.volume > 0;
  const duckSourceWithNarration = useSource && hasNarration && look.originalAudio === "duck";
  const autoDuckBgm = hasNarration && useBgm && look.bgm.autoDuck !== false;

  if (useSource && !hasNarration && !useBgm) {
    return null;
  }

  const filterDefs: string[] = [];
  const labels: string[] = [];

  if (hasNarration) {
    const boundedApad =
      typeof targetDurationSec === "number" && targetDurationSec > 0
        ? `,apad=whole_dur=${targetDurationSec.toFixed(2)}`
        : useSource
          ? ",apad"
          : "";
    if (!useSource && !useBgm) {
      return `[${narrationInputIdx}:a]aresample=44100${padNarration && typeof targetDurationSec === "number" && targetDurationSec > 0 ? `,apad=whole_dur=${targetDurationSec.toFixed(2)}` : ""}[ao]`;
    }
    const narSteps = [
      "volume=1.0",
      "aresample=44100",
      "aformat=channel_layouts=stereo",
      ...(padNarration && boundedApad ? [boundedApad.replace(/^,/, "")] : []),
    ].join(",");
    const splitOutputs = ["[a1]"];
    if (duckSourceWithNarration) splitOutputs.push("[a1sc_src]");
    if (autoDuckBgm) splitOutputs.push("[a1sc_bgm]");
    if (splitOutputs.length > 1) {
      filterDefs.push(
        `[${narrationInputIdx}:a]${narSteps},asplit=${splitOutputs.length}${splitOutputs.join("")}`,
      );
    } else {
      filterDefs.push(`[${narrationInputIdx}:a]${narSteps}[a1]`);
    }
    labels.push("[a1]");
  }

  if (useSource) {
    const origGain =
      !hasNarration && !useBgm
        ? "1.0"
        : look.originalAudio === "duck"
          ? (sourceDuckVolume ?? DEFAULT_SOURCE_DUCK_VOLUME)
          : "0.85";
    if (duckSourceWithNarration) {
      filterDefs.push(
        `[0:a]volume=${origGain},${SOURCE_VOCAL_SUPPRESS_FILTER},aresample=44100,aformat=channel_layouts=stereo[a0_pre]`,
      );
      filterDefs.push(
        `[a0_pre][a1sc_src]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=300[a0]`,
      );
    } else {
      filterDefs.push(
        `[0:a]volume=${origGain},aresample=44100,aformat=channel_layouts=stereo[a0]`,
      );
    }
    labels.push("[a0]");
  }

  if (useBgm) {
    const bgmVol = Math.max(0.02, Math.min(1, look.bgm.volume)).toFixed(2);
    if (!useSource && !hasNarration) {
      return `[${bgmInputIdx}:a]volume=${bgmVol},lowpass=f=1200,aresample=44100[ao]`;
    }
    if (autoDuckBgm) {
      filterDefs.push(
        `[${bgmInputIdx}:a]volume=${bgmVol},lowpass=f=2400,aresample=44100,aformat=channel_layouts=stereo[abgm_raw]`,
      );
      filterDefs.push(
        `[abgm_raw][a1sc_bgm]sidechaincompress=threshold=0.03:ratio=8:attack=25:release=350[abgm]`,
      );
    } else {
      filterDefs.push(
        `[${bgmInputIdx}:a]volume=${bgmVol},lowpass=f=1200,aresample=44100,aformat=channel_layouts=stereo[abgm]`,
      );
    }
    labels.push("[abgm]");
  }

  if (labels.length === 0) return null;
  const amixDuration =
    useSource || (hasNarration && (!padNarration || typeof targetDurationSec === "number"))
      ? "first"
      : "longest";
  filterDefs.push(
    `${labels.join("")}amix=inputs=${labels.length}:duration=${amixDuration}:dropout_transition=2:normalize=0,alimiter=limit=0.96[ao]`,
  );
  return filterDefs.join(";");
}

function buildAssFilterExpr(assPathEscaped: string, fontsDirEscaped?: string | null, look?: Look): string {
  const cleanFontsDir = fontsDirEscaped?.trim();
  const ass = cleanFontsDir
    ? `ass='${assPathEscaped}':fontsdir='${cleanFontsDir}'`
    : `ass='${assPathEscaped}'`;
  if (!look?.frameBorder.enabled) return ass;
  const { color, width, inset } = look.frameBorder;
  const hex = /^#[0-9a-fA-F]{6}$/.test(color) ? color.slice(1) : "FACC15";
  const safeWidth = Math.max(2, Math.min(16, width));
  const safeInset = Math.max(0, Math.min(24, inset));
  return `${ass},drawbox=x=${safeInset}:y=${safeInset}:w=iw-${safeInset * 2}:h=ih-${safeInset * 2}:color=0x${hex}:t=${safeWidth}`;
}

export function buildSourceSubsBlurGraph(
  inputPad: string,
  outputPad: string,
  targetHeight = 720,
  trailingFilters?: string,
  blurBandY = 78,
  blurBandHeight = 18,
  coverStyle: "blur" | "solid" = "blur",
): string {
  const safeY = Math.max(0, Math.min(98, Number.isFinite(blurBandY) ? blurBandY : 78));
  const safeHeight = Math.max(
    2,
    Math.min(100 - safeY, Number.isFinite(blurBandHeight) ? blurBandHeight : 18),
  );
  const yRatio = String(Number((safeY / 100).toFixed(4)));
  const heightRatio = String(Number((safeHeight / 100).toFixed(4)));
  const needs444 = targetHeight < 560;
  const prefix = needs444 ? "format=yuv444p," : "";
  const suffix = needs444 ? ",format=yuv420p" : "";
  const tail = trailingFilters ? `,${trailingFilters}` : "";
  return [
    `[${inputPad}]split=2[vsub_base][vsub_band]`,
    `[vsub_band]${prefix}crop=iw:ih*${heightRatio}:0:ih*${yRatio},${coverStyle === "solid" ? "drawbox=x=0:y=0:w=iw:h=ih:color=0x10131d@0.92:t=fill" : "boxblur=24:4,drawbox=x=0:y=0:w=iw:h=ih:color=black@0.42:t=fill"}${suffix}[vsub_blur]`,
    `[vsub_base][vsub_blur]overlay=0:H*${yRatio}${tail}[${outputPad}]`,
  ].join(";");
}

function buildPosterCompositeVideoFilter(params: {
  look: Look;
  dims: { width: number; height: number };
  assPathEscaped: string;
  fontsDirEscaped?: string | null;
  posterInputIndex: number | null;
  speedScaleInThisPass: boolean;
  preSizedFg: boolean;
  extendSlowFactor?: number;
  extendPadSec?: number;
}): string {
  const {
    look,
    dims,
    assPathEscaped,
    fontsDirEscaped,
    posterInputIndex,
    speedScaleInThisPass,
    preSizedFg,
    extendSlowFactor,
    extendPadSec,
  } = params;
  const assExpr = buildAssFilterExpr(assPathEscaped, fontsDirEscaped, look);
  const stripDims = resolveClipExtractDimensions(look, dims);
  const bgDim = Math.max(0, Math.min(0.85, look.fbPoster.bgDim));
  const rawBlur = Math.max(0, Math.min(40, look.fbPoster.bgBlur));
  const bgBrightness = (-Math.min(0.45, bgDim * 0.55)).toFixed(2);

  const fgSteps = preSizedFg
    ? []
    : buildSpatialLookVideoChain(look, stripDims);
  const combinedPtsScale =
    (speedScaleInThisPass ? 1 / look.speed : 1) *
    (extendSlowFactor && extendSlowFactor > 1.01 ? extendSlowFactor : 1);
  const speedFilter =
    Math.abs(combinedPtsScale - 1) > 0.01 ? `setpts=${combinedPtsScale.toFixed(4)}*PTS` : null;
  if (speedFilter) {
    fgSteps.push(speedFilter);
  }
  if (extendPadSec && extendPadSec > 0.05) {
    fgSteps.push(`tpad=stop_mode=clone:stop_duration=${extendPadSec.toFixed(3)}`);
  }
  fgSteps.push("fps=30", "setsar=1", "format=yuv420p");

  const fgExpr = fgSteps.length > 0 ? fgSteps.join(",") : "null";
  const fgGraph = look.blurSourceSubs
    ? [
        `[0:v]${fgExpr}[vfg_raw]`,
        buildSourceSubsBlurGraph("vfg_raw", "vfg", stripDims.height, undefined, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur"),
      ]
    : [`[0:v]${fgExpr}[vfg]`];

  if (posterInputIndex !== null) {
    const posterBlur = rawBlur > 0 ? `,gblur=sigma=${Math.max(1, rawBlur * 0.45).toFixed(1)}` : "";
    return [
      `[${posterInputIndex}:v]scale=${dims.width}:${dims.height}:force_original_aspect_ratio=increase,crop=${dims.width}:${dims.height}${posterBlur},eq=brightness=${bgBrightness},setsar=1,format=yuv420p[vbg]`,
      ...fgGraph,
      `[vbg][vfg]overlay=(W-w)/2:(H-h)/2:shortest=1,${assExpr},fps=30,format=yuv420p[vo]`,
    ].join(";");
  }

  const bgW = Math.max(180, Math.round(dims.width / 4) & ~1);
  const bgH = Math.max(180, Math.round(dims.height / 4) & ~1);
  const bgSteps = [
    `scale=${bgW}:${bgH}:force_original_aspect_ratio=increase`,
    `crop=${bgW}:${bgH}`,
    "boxblur=6:1",
    `eq=brightness=${bgBrightness}`,
    `scale=${dims.width}:${dims.height}:flags=bilinear`,
    ...(speedFilter ? [speedFilter] : []),
    ...(extendPadSec && extendPadSec > 0.05
      ? [`tpad=stop_mode=clone:stop_duration=${extendPadSec.toFixed(3)}`]
      : []),
    "fps=30",
    "setsar=1",
    "format=yuv420p",
  ];
  return [
    `[0:v]split=2[vsrc_bg][vsrc_fg]`,
    `[vsrc_bg]${bgSteps.join(",")}[vbg]`,
    ...(look.blurSourceSubs
      ? [
          `[vsrc_fg]${fgExpr}[vfg_raw]`,
          buildSourceSubsBlurGraph("vfg_raw", "vfg", stripDims.height, undefined, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur"),
        ]
      : [`[vsrc_fg]${fgExpr}[vfg]`]),
    `[vbg][vfg]overlay=(W-w)/2:(H-h)/2:shortest=1,${assExpr},fps=30,format=yuv420p[vo]`,
  ].join(";");
}

/**
 * Builds deterministic FFmpeg `-filter_complex` expression for single-pass full-video render (§10.4).
 */
export function buildServerFfmpegFilter(params: {
  look: Look;
  dims: { width: number; height: number };
  assPathEscaped: string;
  fontsDirEscaped?: string | null;
  hasNarration: boolean;
  hasSourceAudio?: boolean;
  bgmInputIndex?: number | null;
  posterInputIndex?: number | null;
  collageTopInputIndex?: number | null;
  collageBottomInputIndex?: number | null;
  extendSlowFactor?: number;
  extendPadSec?: number;
  sourceDuckVolume?: string;
}): { videoFilter: string; audioFilter: string | null } {
  const {
    look,
    dims,
    assPathEscaped,
    fontsDirEscaped,
    hasNarration,
    hasSourceAudio = true,
    bgmInputIndex = null,
    posterInputIndex = null,
    collageTopInputIndex = null,
    collageBottomInputIndex = null,
    extendSlowFactor,
    extendPadSec,
    sourceDuckVolume,
  } = params;
  const assExpr = buildAssFilterExpr(assPathEscaped, fontsDirEscaped, look);

  const combinedPtsScale =
    (1 / look.speed) * (extendSlowFactor && extendSlowFactor > 1.01 ? extendSlowFactor : 1);
  const speedFilter =
    Math.abs(combinedPtsScale - 1) > 0.01 ? `setpts=${combinedPtsScale.toFixed(4)}*PTS` : null;
  const padFilter =
    extendPadSec && extendPadSec > 0.05
      ? `tpad=stop_mode=clone:stop_duration=${extendPadSec.toFixed(3)}`
      : null;

  let videoFilter: string;
  if (look.layout === "fb_poster_bg") {
    videoFilter = buildPosterCompositeVideoFilter({
      look,
      dims,
      assPathEscaped,
      fontsDirEscaped,
      posterInputIndex,
      speedScaleInThisPass: true,
      preSizedFg: false,
      extendSlowFactor,
      extendPadSec,
    });
  } else if (look.layout === "collage_3stack") {
    const panelHeight = (ratio: number) => Math.max(2, Math.floor((dims.height * ratio) / 2) * 2);
    const topHeight = panelHeight(0.28);
    const middleHeight = panelHeight(0.38);
    const bottomHeight = Math.max(2, dims.height - topHeight - middleHeight);
    const midStyle = look.fbPoster.collageClipStyle === "bw_contrast"
      ? ",hue=s=0,eq=contrast=1.2"
      : look.fbPoster.collageClipStyle === "warm_film"
        ? ",colorbalance=rs=.08:gs=.02:bs=-.06,eq=saturation=1.15"
        : look.fbPoster.collageClipStyle === "zoom_crop"
          ? `,scale=${Math.round(dims.width * 1.2)}:${Math.round(middleHeight * 1.2)}:force_original_aspect_ratio=increase,crop=${dims.width}:${middleHeight}`
          : `,scale=${dims.width}:${middleHeight}:force_original_aspect_ratio=increase,crop=${dims.width}:${middleHeight}`;
    const speedSteps = [speedFilter, padFilter].filter(Boolean).join(",");
    const collagePre = look.blurSourceSubs
      ? [`[0:v]null[collage_pre]`, buildSourceSubsBlurGraph("collage_pre", "collage_clean", dims.height, undefined, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur")]
      : [];
    const collageSource = look.blurSourceSubs ? "[collage_clean]" : "[0:v]";
    const bgPanel = (fill: string, idx: number | null, src: string, h: number, label: string) => {
      if (fill === "upload" && idx !== null) return `[${idx}:v]scale=${dims.width}:${h}:force_original_aspect_ratio=increase,crop=${dims.width}:${h},fps=30,setsar=1[${label}]`;
      const blurW = Math.max(180, Math.round(dims.width / 4) & ~1);
      const blurH = Math.max(90, Math.round(h / 4) & ~1);
      return `${src}scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=6:1,scale=${dims.width}:${h}:flags=bilinear,eq=brightness=-0.18,fps=30,setsar=1[${label}]`;
    };
    const topFill = look.fbPoster.topFill ?? "blur_video";
    const bottomFill = look.fbPoster.bottomFill ?? "blur_video";
    const hasTopImage = topFill === "upload" && collageTopInputIndex !== null;
    const hasBottomImage = bottomFill === "upload" && collageBottomInputIndex !== null;
    const splitCount = 1 + Number(!hasTopImage) + Number(!hasBottomImage);
    const sourceSteps = `${collageSource}${speedSteps ? `${speedSteps},` : ""}`;
    const bgSourceSplit = splitCount === 1
      ? `${sourceSteps}null[stack_mid_src]`
      : `${sourceSteps}split=${splitCount}[stack_mid_src]${!hasTopImage ? "[stack_top_src]" : ""}${!hasBottomImage ? "[stack_bottom_src]" : ""}`;
    videoFilter = [
      ...collagePre,
      bgSourceSplit,
      `[stack_mid_src]scale=${dims.width}:${middleHeight}:force_original_aspect_ratio=increase,crop=${dims.width}:${middleHeight}${midStyle}${look.mirror ? ",hflip" : ""},fps=30,setsar=1[stack_mid]`,
      bgPanel(topFill, collageTopInputIndex ?? null, "[stack_top_src]", topHeight, "stack_top"),
      bgPanel(bottomFill, collageBottomInputIndex ?? null, "[stack_bottom_src]", bottomHeight, "stack_bottom"),
      `color=c=black:s=${dims.width}x${dims.height}:r=30,format=yuv420p[stack_bg]`,
      `[stack_bg][stack_top]overlay=0:0:shortest=1[stack_stage]`,
      `[stack_stage][stack_mid]overlay=0:${topHeight}:shortest=1[stack_stage_mid]`,
      `[stack_stage_mid][stack_bottom]overlay=0:${topHeight + middleHeight}:shortest=1,${assExpr},fps=30,format=yuv420p[vo]`,
    ].join(";");
  } else if (look.frameBg === "blur_fill") {
    const blurSigma = Math.max(2, Math.min(35, look.blurStrength ?? 14));
    const dimBr = (-Math.min(0.45, Math.max(0, look.frameDim ?? 0.38) * 0.55)).toFixed(2);
    const bgW = Math.max(180, Math.round(dims.width / 4) & ~1);
    const bgH = Math.max(180, Math.round(dims.height / 4) & ~1);
    const fgSteps = [
      `scale=${dims.width}:${dims.height}:force_original_aspect_ratio=decrease`,
      ...(look.mirror ? ["hflip"] : []),
      ...(speedFilter ? [speedFilter] : []),
      ...(padFilter ? [padFilter] : []),
      "fps=30",
      "setsar=1",
      "format=yuv420p",
    ];
    const bgSteps = [
      `scale=${bgW}:${bgH}:force_original_aspect_ratio=increase`,
      `crop=${bgW}:${bgH}`,
      `gblur=sigma=${blurSigma}`,
      `eq=brightness=${dimBr}`,
      `scale=${dims.width}:${dims.height}:flags=bilinear`,
      ...(speedFilter ? [speedFilter] : []),
      ...(padFilter ? [padFilter] : []),
      "fps=30",
      "setsar=1",
      "format=yuv420p",
    ];
    videoFilter = [
      `[0:v]split=2[vsrc_bg][vsrc_fg]`,
      `[vsrc_bg]${bgSteps.join(",")}[vbg]`,
      ...(look.blurSourceSubs
        ? [
            `[vsrc_fg]${fgSteps.join(",")}[vfg_raw]`,
            buildSourceSubsBlurGraph("vfg_raw", "vfg", 0, undefined, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur"),
          ]
        : [`[vsrc_fg]${fgSteps.join(",")}[vfg]`]),
      `[vbg][vfg]overlay=(W-w)/2:(H-h)/2:shortest=1,${assExpr},fps=30[vo]`,
    ].join(";");
  } else {
    const vChain = buildSpatialLookVideoChain(look, dims);
    if (speedFilter) {
      vChain.push(speedFilter);
    }
    if (padFilter) {
      vChain.push(padFilter);
    }
    if (look.blurSourceSubs) {
      const preAss = vChain.length > 0 ? vChain.join(",") : "null";
      videoFilter = [
        `[0:v]${preAss}[vsub_src]`,
        buildSourceSubsBlurGraph("vsub_src", "vo", dims.height, `${assExpr},fps=30`, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur"),
      ].join(";");
    } else {
      vChain.push(assExpr);
      vChain.push("fps=30");
      videoFilter = `[0:v]${vChain.join(",")}[vo]`;
    }
  }

  const audioFilter = buildAudioMixFilter({
    look,
    hasSourceAudio,
    narrationInputIdx: hasNarration ? 1 : null,
    bgmInputIdx: bgmInputIndex,
    padNarration: false,
    sourceDuckVolume,
  });

  return { videoFilter, audioFilter };
}

/**
 * Builds FFmpeg arguments to extract and normalize a single recap clip segment
 * using fast keyframe seeking (`-ss` before `-i`) so long 10-60 min videos stay fast and low-RAM.
 */
export function buildClipExtractFfmpegArgs(params: {
  sourceAbsPath: string;
  outClipAbsPath: string;
  startSec: number;
  endSec: number;
  targetSeconds?: number;
  look: Look;
  dims: { width: number; height: number };
  includeSourceAudio: boolean;
  hasSourceVideo?: boolean;
}): string[] {
  const {
    sourceAbsPath,
    outClipAbsPath,
    startSec,
    endSec,
    targetSeconds,
    look,
    dims,
    includeSourceAudio,
    hasSourceVideo = true,
  } = params;

  const safeStart = Math.max(0, startSec);
  const origDur = Math.max(0.5, endSec - safeStart);
  const targetDur =
    typeof targetSeconds === "number" && targetSeconds > 0.5 ? targetSeconds : origDur;
  const clipDims = resolveClipExtractDimensions(look, dims);

  const vChain =
    hasSourceVideo && !(look.layout === "standard" && look.frameBg === "blur_fill")
      ? buildSpatialLookVideoChain(look, clipDims)
      : [];

  const timingSteps: string[] = [];
  if (targetDur > origDur + 0.05) {
    const slowFactor = Math.min(1.35, targetDur / origDur);
    if (slowFactor > 1.01) {
      timingSteps.push(`setpts=${slowFactor.toFixed(4)}*PTS`);
    }
    const slowedDur = origDur * slowFactor;
    const padSec = targetDur - slowedDur;
    if (padSec > 0.05) {
      timingSteps.push(`tpad=stop_mode=clone:stop_duration=${padSec.toFixed(3)}`);
    }
  }
  timingSteps.push("fps=30", "setsar=1", "format=yuv420p");

  const args: string[] = ["-y"];
  if (hasSourceVideo) {
    args.push("-ss", safeStart.toFixed(3), "-t", origDur.toFixed(3), "-i", sourceAbsPath);
  } else {
    args.push(
      "-f",
      "lavfi",
      "-i",
      `color=c=#0b0f19:s=${clipDims.width}x${clipDims.height}:r=30:d=${targetDur.toFixed(3)}`,
    );
    if (includeSourceAudio) {
      args.push("-ss", safeStart.toFixed(3), "-t", origDur.toFixed(3), "-i", sourceAbsPath);
    }
  }

  const useMappedVideo =
    hasSourceVideo && look.layout === "standard" && look.frameBg === "blur_fill";

  if (useMappedVideo) {
    const blurSigma = Math.max(2, Math.min(35, look.blurStrength ?? 14));
    const dimBr = (-Math.min(0.45, Math.max(0, look.frameDim ?? 0.38) * 0.55)).toFixed(2);
    const bgW = Math.max(180, Math.round(clipDims.width / 4) & ~1);
    const bgH = Math.max(180, Math.round(clipDims.height / 4) & ~1);
    const fgScale = [
      `scale=${clipDims.width}:${clipDims.height}:force_original_aspect_ratio=decrease`,
      ...(look.mirror ? ["hflip"] : []),
      ...timingSteps,
    ].join(",");
    const bgScale = [
      `scale=${bgW}:${bgH}:force_original_aspect_ratio=increase`,
      `crop=${bgW}:${bgH}`,
      `gblur=sigma=${blurSigma}`,
      `eq=brightness=${dimBr}`,
      `scale=${clipDims.width}:${clipDims.height}:flags=bilinear`,
      ...timingSteps,
    ].join(",");
    const fgBranch = look.blurSourceSubs
      ? `[vsrc_fg]${fgScale}[vfg_raw];${buildSourceSubsBlurGraph("vfg_raw", "vfg", 0, undefined, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur")}`
      : `[vsrc_fg]${fgScale}[vfg]`;
    args.push(
      "-filter_complex",
      `[0:v]split=2[vsrc_bg][vsrc_fg];[vsrc_bg]${bgScale}[vbg];${fgBranch};[vbg][vfg]overlay=(W-w)/2:(H-h)/2[vo]`,
    );
  } else {
    vChain.push(...timingSteps);
    args.push("-vf", vChain.join(","));
  }
  args.push("-t", targetDur.toFixed(3));
  args.push(
    "-threads",
    "1",
    "-filter_complex_threads",
    "1",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "26",
    "-max_muxing_queue_size",
    "512",
    "-pix_fmt",
    "yuv420p",
  );

  if (includeSourceAudio) {
    const aInputIdx = hasSourceVideo ? "0:a?" : "1:a?";
    const afParts = ["aresample=44100", "asetpts=PTS-STARTPTS"];
    if (targetDur > origDur + 0.05) {
      afParts.push(`apad=whole_dur=${targetDur.toFixed(3)}`);
    }
    args.push(
      "-map",
      useMappedVideo ? "[vo]" : hasSourceVideo ? "0:v:0" : "0:v",
      "-map",
      aInputIdx,
      "-af",
      afParts.join(","),
      "-c:a",
      "aac",
      "-ar",
      "44100",
      "-ac",
      "2",
      "-b:a",
      "128k",
    );
  } else {
    if (useMappedVideo) {
      args.push("-map", "[vo]");
    }
    args.push("-an");
  }

  args.push(outClipAbsPath);
  return args;
}

export type BgmInputSpec =
  | { type: "file"; path: string }
  | { type: "lavfi"; expr: string };

/**
 * Builds final FFmpeg command to concatenate pre-cut clips, optionally composite the
 * Facebook 9:16 Poster-Background frame, burn ASS captions/hooks, and mix audio.
 */
export function buildFinalConcatFfmpegArgs(params: {
  concatListAbsPath: string;
  narrationAbsPath: string | null;
  assPathEscaped: string;
  fontsDirEscaped?: string | null;
  outVideoAbsPath: string;
  look: Look;
  dims?: { width: number; height: number };
  posterBgAbsPath?: string | null;
  collageTopAbsPath?: string | null;
  collageBottomAbsPath?: string | null;
  hasConcatAudio: boolean;
  preset: string;
  skipSpeedScale?: boolean;
  bgmInputSpec?: BgmInputSpec | null;
  enableKeyframeSplit?: boolean;
  splitSegmentSeconds?: number;
  targetDurationSec?: number;
  sourceDuckVolume?: string;
}): string[] {
  const {
    concatListAbsPath,
    narrationAbsPath,
    assPathEscaped,
    fontsDirEscaped,
    outVideoAbsPath,
    look,
    dims,
    posterBgAbsPath = null,
    collageTopAbsPath = null,
    collageBottomAbsPath = null,
    hasConcatAudio,
    preset,
    skipSpeedScale = true,
    bgmInputSpec = null,
    enableKeyframeSplit = true,
    splitSegmentSeconds,
    targetDurationSec,
    sourceDuckVolume,
  } = params;
  const assExpr = buildAssFilterExpr(assPathEscaped, fontsDirEscaped, look);

  const args: string[] = ["-y", "-f", "concat", "-safe", "0", "-i", concatListAbsPath];
  let nextIdx = 1;

  const narrationIdx = narrationAbsPath ? nextIdx++ : null;
  if (narrationAbsPath) {
    args.push("-i", narrationAbsPath);
  }

  let bgmIdx: number | null = null;
  if (bgmInputSpec && look.bgm.preset !== "none" && look.bgm.volume > 0) {
    bgmIdx = nextIdx++;
    if (bgmInputSpec.type === "file") {
      args.push("-stream_loop", "-1", "-i", bgmInputSpec.path);
    } else {
      args.push("-f", "lavfi", "-i", bgmInputSpec.expr);
    }
  }

  let posterIdx: number | null = null;
  if (
    look.layout === "fb_poster_bg" &&
    (look.fbPoster.bgMode === "poster_image" || look.fbPoster.bgMode === "ai_cover") &&
    posterBgAbsPath
  ) {
    posterIdx = nextIdx++;
    args.push("-loop", "1", "-i", posterBgAbsPath);
  }
  const collageTopIdx = look.layout === "collage_3stack" && look.fbPoster.topFill === "upload" && collageTopAbsPath ? nextIdx++ : null;
  if (collageTopIdx !== null) args.push("-loop", "1", "-i", collageTopAbsPath!);
  const collageBottomIdx = look.layout === "collage_3stack" && look.fbPoster.bottomFill === "upload" && collageBottomAbsPath ? nextIdx++ : null;
  if (collageBottomIdx !== null) args.push("-loop", "1", "-i", collageBottomAbsPath!);

  let videoFilter: string;
  if (look.layout === "fb_poster_bg") {
    const targetDims = dims ?? resolveEffectiveRenderDimensions(look);
    videoFilter = buildPosterCompositeVideoFilter({
      look,
      dims: targetDims,
      assPathEscaped,
      fontsDirEscaped,
      posterInputIndex: posterIdx,
      speedScaleInThisPass: !skipSpeedScale,
      preSizedFg: true,
    });
  } else {
    const vChain: string[] = [];
    if (!skipSpeedScale && Math.abs(look.speed - 1) > 0.01) {
      vChain.push(`setpts=${(1 / look.speed).toFixed(3)}*PTS`);
    }
    if (look.layout === "collage_3stack") {
      const targetDims = dims ?? resolveEffectiveRenderDimensions(look);
      const topH = Math.max(2, Math.floor((targetDims.height * 0.28) / 2) * 2);
      const midH = Math.max(2, Math.floor((targetDims.height * 0.38) / 2) * 2);
      const botH = Math.max(2, targetDims.height - topH - midH);
      const midGrade = look.fbPoster.collageClipStyle === "bw_contrast" ? ",hue=s=0,eq=contrast=1.2" : look.fbPoster.collageClipStyle === "warm_film" ? ",colorbalance=rs=.08:gs=.02:bs=-.06,eq=saturation=1.15" : look.fbPoster.collageClipStyle === "zoom_crop" ? `,scale=${Math.round(targetDims.width * 1.2)}:${Math.round(midH * 1.2)}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${midH}` : `,scale=${targetDims.width}:${midH}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${midH}`;
      const concatCollagePre = look.blurSourceSubs ? ["[0:v]null[concat_pre]", buildSourceSubsBlurGraph("concat_pre", "concat_clean", targetDims.height, undefined, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur")] : [];
      const source = look.blurSourceSubs ? "[concat_clean]" : "[0:v]";
      const topSrc = collageTopIdx === null ? "[concat_top_src]" : `[${collageTopIdx}:v]`;
      const botSrc = collageBottomIdx === null ? "[concat_bottom_src]" : `[${collageBottomIdx}:v]`;
      const topFilter = collageTopIdx !== null
        ? `${topSrc}scale=${targetDims.width}:${topH}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${topH},fps=30,setsar=1[concat_top]`
        : `[concat_top_src]scale=${targetDims.width}:${topH}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${topH},boxblur=14:4,eq=brightness=-0.18,fps=30,setsar=1[concat_top]`;
      const bottomFilter = collageBottomIdx !== null
        ? `${botSrc}scale=${targetDims.width}:${botH}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${botH},fps=30,setsar=1[concat_bottom]`
        : `[concat_bottom_src]scale=${targetDims.width}:${botH}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${botH},boxblur=14:4,eq=brightness=-0.18,fps=30,setsar=1[concat_bottom]`;
      const splitCount = 1 + Number(collageTopIdx === null) + Number(collageBottomIdx === null);
      const splitLabels = `[concat_mid_src]${collageTopIdx === null ? "[concat_top_src]" : ""}${collageBottomIdx === null ? "[concat_bottom_src]" : ""}`;
      const concatSource = `${source}${vChain.length ? `${vChain.join(",")},` : ""}`;
      const concatSplit = splitCount === 1 ? `${concatSource}null[concat_mid_src]` : `${concatSource}split=${splitCount}${splitLabels}`;
      videoFilter = [
        ...concatCollagePre,
        concatSplit,
        `[concat_mid_src]scale=${targetDims.width}:${midH}:force_original_aspect_ratio=increase,crop=${targetDims.width}:${midH}${midGrade}${look.mirror ? ",hflip" : ""},fps=30,setsar=1[concat_mid]`,
        topFilter,
        bottomFilter,
        `color=c=black:s=${targetDims.width}x${targetDims.height}:r=30,format=yuv420p[concat_bg]`,
        `[concat_bg][concat_top]overlay=0:0:shortest=1[concat_stage_top]`,
        `[concat_stage_top][concat_mid]overlay=0:${topH}:shortest=1[concat_stage]`,
        `[concat_stage][concat_bottom]overlay=0:${topH + midH}:shortest=1,${assExpr},fps=30,format=yuv420p[vo]`,
      ].join(";");
    } else if (look.blurSourceSubs && !(skipSpeedScale && look.frameBg === "blur_fill")) {
      const targetDims = dims ?? resolveEffectiveRenderDimensions(look);
      if (vChain.length > 0) {
        videoFilter = [
          `[0:v]${vChain.join(",")}[vsub_src]`,
          buildSourceSubsBlurGraph("vsub_src", "vo", targetDims.height, `${assExpr},fps=30,format=yuv420p`, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle ?? "blur"),
        ].join(";");
      } else {
        videoFilter = buildSourceSubsBlurGraph(
          "0:v",
          "vo",
          targetDims.height,
          `${assExpr},fps=30,format=yuv420p`,
          look.blurBandY,
          look.blurBandHeight,
          look.blurSourceSubsStyle ?? "blur",
        );
      }
    } else {
      vChain.push(assExpr, "fps=30", "format=yuv420p");
      videoFilter = `[0:v]${vChain.join(",")}[vo]`;
    }
  }

  const audioFilter = buildAudioMixFilter({
    look,
    hasSourceAudio: hasConcatAudio,
    narrationInputIdx: narrationIdx,
    bgmInputIdx: bgmIdx,
    padNarration: true,
    targetDurationSec,
    sourceDuckVolume,
  });

  const filterComplex = audioFilter ? `${videoFilter};${audioFilter}` : videoFilter;
  args.push("-filter_complex", filterComplex, "-map", "[vo]");
  if (audioFilter) {
    args.push("-map", "[ao]");
  } else if (hasConcatAudio) {
    args.push("-map", "0:a?");
  } else {
    args.push("-an");
  }

  args.push("-threads", "1", "-filter_complex_threads", "1", "-c:v", "libx264", "-preset", preset, "-crf", "26", "-max_muxing_queue_size", "512");
  const resolvedSplitSec = splitSegmentSeconds ?? resolveLookSplitSeconds(look);
  if (enableKeyframeSplit && resolvedSplitSec > 0) {
    args.push("-force_key_frames", `expr:gte(t,n_forced*${resolvedSplitSec})`);
  }
  if (bgmInputSpec?.type === "file" && !hasConcatAudio && !narrationAbsPath) {
    args.push("-shortest");
  }
  args.push("-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", outVideoAbsPath);
  return args;
}

/**
 * Builds FFmpeg command to auto-split an exported recap MP4 into optional multi-minute parts
 * (default 180s = 3m when enabled) using `-f segment -segment_time <N>` with `-c copy`.
 */
export function buildSegmentSplitFfmpegArgs(params: {
  inputAbsPath: string;
  outputPatternAbsPath: string;
  segmentSeconds?: number;
}): string[] {
  const segSec = Math.max(10, Math.round(params.segmentSeconds ?? DEFAULT_SPLIT_SECONDS_3MIN));
  return [
    "-y",
    "-i",
    params.inputAbsPath,
    "-c",
    "copy",
    "-map",
    "0",
    "-f",
    "segment",
    "-segment_time",
    String(segSec),
    "-segment_start_number",
    "1",
    "-reset_timestamps",
    "1",
    "-movflags",
    "+faststart",
    params.outputPatternAbsPath,
  ];
}

/**
 * Generates PostKit `.txt` (3 viral hooks/titles, Facebook Reels description, 15 hashtags in MM/EN) per plan §10.6.
 */
export function generatePostKit(params: {
  title?: string;
  hook?: string;
  segments: readonly TranscriptSegment[];
  lang: "my" | "en" | string;
}): string {
  const baseTitle = (params.title ?? "Video Recap").trim();
  const hookLine = (params.hook ?? "").trim();
  const sampleLine = (params.segments[0]?.translated ?? params.segments[0]?.text ?? baseTitle).trim();
  const secondLine = (params.segments[1]?.translated ?? params.segments[1]?.text ?? "").trim();

  if (params.lang !== "en") {
    const titles = [
      `1. 🔥 ${baseTitle} — အစအဆုံး မိနစ်ပိုင်းအတွင်း ဇာတ်လမ်းအကျဉ်း`,
      `2. 😱 ဒီအခန်းကို မကြည့်ရသေးရင် မလွတ်သင့်ဘူး | ${baseTitle}`,
      `3. 🎬 ဇာတ်သိမ်းပိုင်းမှာ ဘယ်လိုလှည့်ကွက်ဖြစ်သွားလဲ? — ${baseTitle}`,
    ];
    const description = [
      hookLine ? `✨ ${hookLine}` : "",
      sampleLine,
      secondLine,
      "👉 Full Recap ကို ကြည့်ပြီး Like & Share လုပ်ပေးသွားပါဦးနော်!",
      "ALICE Recap ဖြင့် ဖန်တီးထားသည်။",
    ]
      .filter(Boolean)
      .join("\n");
    const tags = [
      "#alicerecap",
      "#myanmar",
      "#burmeserecap",
      "#movierecap",
      "#movierecapmyanmar",
      "#videorecap",
      "#recapmyanmar",
      "#storytime",
      "#viralshorts",
      "#reelsmm",
      "#tiktokmyanmar",
      "#trendingmm",
      "#summary",
      "#mustwatch",
      "#subtitles",
    ];
    return `TITLES\n${titles.join("\n")}\n\nDESCRIPTION\n${description}\n\nHASHTAGS\n${tags.join(" ")}\n`;
  }

  const titles = [
    `1. 🔥 ${baseTitle} — Complete Story Breakdown in Minutes`,
    `2. 😱 The Twist Nobody Saw Coming in ${baseTitle}`,
    `3. 🎬 ${baseTitle} Explained Start to Finish`,
  ];
  const description = [
    hookLine ? `✨ ${hookLine}` : "",
    sampleLine,
    secondLine,
    "👉 Watch till the end & follow for daily recaps!",
    "Created with ALICE Recap.",
  ]
    .filter(Boolean)
    .join("\n");
  const tags = [
    "#alicerecap",
    "#videorecap",
    "#recap",
    "#explained",
    "#storybreakdown",
    "#movierecap",
    "#shorts",
    "#reels",
    "#tiktok",
    "#mustwatch",
    "#highlights",
    "#summary",
    "#trending",
    "#subtitles",
    "#creator",
  ];
  return `TITLES\n${titles.join("\n")}\n\nDESCRIPTION\n${description}\n\nHASHTAGS\n${tags.join(" ")}\n`;
}

export type RenderJobMode = "AI" | "PRO" | "SUBTITLE" | "MANUAL" | "DUBBING";

export type TimelineClipSegment = {
  index: number;
  srcStart: number;
  srcEnd: number;
  outStart: number;
  outEnd: number;
  targetSeconds: number;
  speed: number;
};

export type RecapTimelinePlan = {
  isClipped: boolean;
  totalDurationSec: number;
  clips: TimelineClipSegment[];
};

/**
 * Resolves exact source-to-output timeline mapping shared by browser WebCodecs,
 * ffmpeg.wasm, and server FFmpeg rendering. Supports PRO `recapClips` timestamps
 * in ordered cut-and-concat sequence as well as continuous single-timeline modes.
 */
export function resolveRecapTimelinePlan(params: {
  mode?: RenderJobMode | string;
  durationSeconds: number;
  sourceVideoSeconds?: number;
  look: Look;
  recap?: RecapPlan | null;
  recapClips?: readonly RecapKeepRange[] | null;
  keepOriginalOrder?: boolean;
}): RecapTimelinePlan {
  const rawClips =
    params.recapClips && params.recapClips.length > 0
      ? [...params.recapClips]
      : params.mode === "PRO" && params.recap?.keep?.length
        ? getOrderedRecapClips(params.recap, params.sourceVideoSeconds)
        : [];

  if (!params.keepOriginalOrder && params.mode === "PRO" && rawClips.length > 0) {
    const clips: TimelineClipSegment[] = [];
    let cursor = 0;
    for (let i = 0; i < rawClips.length; i += 1) {
      const c = rawClips[i]!;
      const srcStart = Math.max(0, Number(c.start.toFixed(3)));
      const srcEnd = Math.max(srcStart + 0.25, Number(c.end.toFixed(3)));
      const origDur = Math.max(0.25, srcEnd - srcStart);
      const targetSeconds = Number(
        Math.max(
          0.5,
          c.targetSeconds && c.targetSeconds > 0 ? c.targetSeconds : origDur,
        ).toFixed(3),
      );
      const speed = Number(Math.max(0.5, Math.min(2.5, origDur / targetSeconds)).toFixed(4));
      const outStart = Number(cursor.toFixed(3));
      const outEnd = Number((cursor + targetSeconds).toFixed(3));
      clips.push({
        index: i,
        srcStart,
        srcEnd,
        outStart,
        outEnd,
        targetSeconds,
        speed,
      });
      cursor = outEnd;
    }
    return {
      isClipped: true,
      totalDurationSec: Number(Math.max(0.5, cursor).toFixed(3)),
      clips,
    };
  }

  const speed = Math.max(0.5, Math.min(2, params.look.speed || 1));
  const safeOutDur = Math.max(1, Number((params.durationSeconds || 30).toFixed(3)));
  const srcDur = Math.max(
    1,
    Number((params.sourceVideoSeconds ?? safeOutDur * speed).toFixed(3)),
  );
  return {
    isClipped: false,
    totalDurationSec: safeOutDur,
    clips: [
      {
        index: 0,
        srcStart: 0,
        srcEnd: srcDur,
        outStart: 0,
        outEnd: safeOutDur,
        targetSeconds: safeOutDur,
        speed,
      },
    ],
  };
}

/**
 * Maps an output timestamp `outTimeSec` onto the corresponding source video timestamp
 * across ordered PRO `recapClips` (or continuous single-timeline video).
 */
export function mapOutputTimeToSourceTime(
  plan: RecapTimelinePlan,
  outTimeSec: number,
): { srcTimeSec: number; clipIndex: number } {
  const t = Math.max(0, Number.isFinite(outTimeSec) ? outTimeSec : 0);
  if (plan.clips.length === 0) {
    return { srcTimeSec: t, clipIndex: 0 };
  }

  for (const clip of plan.clips) {
    if (t <= clip.outEnd || clip.index === plan.clips.length - 1) {
      const localOut = Math.max(0, Math.min(clip.targetSeconds, t - clip.outStart));
      const rawSrc = clip.srcStart + localOut * clip.speed;
      const clampedSrc = Math.max(clip.srcStart, Math.min(clip.srcEnd - 0.01, rawSrc));
      return {
        srcTimeSec: Number(clampedSrc.toFixed(4)),
        clipIndex: clip.index,
      };
    }
  }

  const last = plan.clips[plan.clips.length - 1]!;
  return { srcTimeSec: last.srcEnd, clipIndex: last.index };
}

export type AudioMixPlan = {
  originalAudioMode: Look["originalAudio"];
  sourceGain: number;
  narrationGain: number;
  bgmGain: number;
  autoDuckBgm: boolean;
  sourceDuckVolume?: string;
};

/**
 * Resolves consistent audio mixing gains across browser WebAudio/AudioEncoder,
 * ffmpeg.wasm, and server FFmpeg. DUBBING honors `duckOriginalAudio` with
 * `-24 dB` (`0.063`) ducking so multi-speaker aligned tracks stay clear.
 */
export function resolveAudioMixPlan(params: {
  mode?: RenderJobMode | string;
  look: Look;
  hasSourceAudio: boolean;
  hasNarration: boolean;
}): AudioMixPlan {
  const { mode, look, hasSourceAudio, hasNarration } = params;
  const effectiveOriginalAudio: Look["originalAudio"] =
    mode === "DUBBING"
      ? look.dubbingVoices?.duckOriginalAudio === false
        ? "mute"
        : "duck"
      : look.originalAudio;

  const bgmGain =
    look.bgm.preset !== "none" && look.bgm.volume > 0
      ? Number(Math.max(0.02, Math.min(1, look.bgm.volume)).toFixed(2))
      : 0;
  const autoDuckBgm = hasNarration && bgmGain > 0 && look.bgm.autoDuck !== false;

  let sourceGain = 0;
  if (hasSourceAudio && effectiveOriginalAudio !== "mute") {
    if (!hasNarration && bgmGain === 0) {
      sourceGain = 1.0;
    } else if (effectiveOriginalAudio === "duck") {
      sourceGain = mode === "DUBBING" ? 0.063 : 0.06;
    } else {
      sourceGain = 0.85;
    }
  }

  return {
    originalAudioMode: effectiveOriginalAudio,
    sourceGain,
    narrationGain: hasNarration ? 1.0 : 0,
    bgmGain,
    autoDuckBgm,
    sourceDuckVolume:
      effectiveOriginalAudio === "duck"
        ? mode === "DUBBING"
          ? "0.063"
          : DEFAULT_SOURCE_DUCK_VOLUME
        : undefined,
  };
}

export type BrowserRenderRoutingDecision = {
  browserFirst: boolean;
  reason:
    | "CLOUD_FIRST_BROWSER_LADDER"
    | "USER_SELECTED_SERVER"
    | "BROWSER_RENDER_DISABLED"
    | "LINK_INGESTED_SERVER_DEFAULT";
};

/**
 * v2 Cloud-First render routing policy:
 * Never forces `preferServer: true` for PRO or DUBBING. Runs the 3-tier
 * browser-first ladder across SUBTITLE, AI, PRO, MANUAL, and DUBBING whenever
 * a local browser file exists (or non-link job), reserving server FFmpeg strictly
 * as an automatic fallback or for link-ingested jobs without a local file.
 */
export function shouldUseBrowserRender(params: {
  mode?: RenderJobMode | string;
  isLinkIngested?: boolean;
  hasLocalFile?: boolean;
  forceServer?: boolean;
  browserRenderEnabled?: boolean;
}): BrowserRenderRoutingDecision {
  if (params.forceServer) {
    return { browserFirst: false, reason: "USER_SELECTED_SERVER" };
  }
  if (params.browserRenderEnabled === false) {
    return { browserFirst: false, reason: "BROWSER_RENDER_DISABLED" };
  }
  if (params.isLinkIngested && !params.hasLocalFile) {
    return { browserFirst: false, reason: "LINK_INGESTED_SERVER_DEFAULT" };
  }
  return { browserFirst: true, reason: "CLOUD_FIRST_BROWSER_LADDER" };
}

/**
 * Builds single-thread `ffmpeg.wasm` arguments supporting SUBTITLE, AI, PRO
 * (`recapClips` timestamps trim+concat), MANUAL, and DUBBING (aligned multi-speaker
 * `narration.wav` + `-24 dB` source audio ducking).
 */
export function buildBrowserFfmpegWasmArgs(params: {
  inputName: string;
  narrationName?: string | null;
  assName?: string | null;
  fontsDirName?: string | null;
  outputName: string;
  mode?: RenderJobMode | string;
  look: Look;
  dims: { width: number; height: number };
  durationSeconds: number;
  sourceVideoSeconds?: number;
  recap?: RecapPlan | null;
  recapClips?: readonly RecapKeepRange[] | null;
  hasSourceAudio?: boolean;
  includeSubtitles?: boolean;
  collageTopImageName?: string | null;
  collageBottomImageName?: string | null;
  posterBackgroundImageName?: string | null;
  bgmName?: string | null;
  sourceAudioGain?: number;
  narrationGain?: number;
  bgmVolume?: number;
  /** Caller asserts the source dimensions already match output and no video transform is needed. */
  copyVideo?: boolean;
}): string[] {
  const hasNarration = Boolean(params.narrationName);
  const hasSourceAudio = params.hasSourceAudio !== false;
  const timeline = resolveRecapTimelinePlan({
    mode: params.mode,
    durationSeconds: params.durationSeconds,
    sourceVideoSeconds: params.sourceVideoSeconds,
    look: params.look,
    recap: params.recap,
    recapClips: params.recapClips,
  });
  const mix = resolveAudioMixPlan({
    mode: params.mode,
    look: params.look,
    hasSourceAudio,
    hasNarration,
  });

  const args: string[] = ["-y", "-i", params.inputName];
  if (params.narrationName) {
    args.push("-i", params.narrationName);
  }
  const bgmVolume = Math.max(0, Math.min(1, params.bgmVolume ?? params.look.bgm.volume));
  const useBgm = bgmVolume > 0 && (Boolean(params.bgmName) || params.look.bgm.preset !== "none");
  const copySourceAudioGain = Math.max(0, Math.min(1, params.sourceAudioGain ?? mix.sourceGain));
  const isCopySafeLook = params.look.layout === "standard" &&
    params.look.frameBorder.enabled === false && !params.look.mirror &&
    !params.look.blurSourceSubs && Math.abs((params.look.speed || 1) - 1) <= 0.01;
  const canCopyVideo = params.copyVideo === true && isCopySafeLook &&
    !timeline.isClipped && !hasNarration && !useBgm &&
    !(params.includeSubtitles !== false && Boolean(params.assName));
  if (canCopyVideo) {
    const copyArgs = ["-y", "-i", params.inputName, "-map", "0:v:0"];
    if (params.hasSourceAudio !== false && copySourceAudioGain === 1) {
      copyArgs.push("-map", "0:a?", "-c:a", "copy");
    } else {
      copyArgs.push("-an");
    }
    copyArgs.push("-c:v", "copy", "-movflags", "+faststart", params.outputName);
    return copyArgs;
  }
  const bgmInputIndex = useBgm ? (params.narrationName ? 2 : 1) : null;
  if (useBgm && params.bgmName) {
    args.push("-stream_loop", "-1", "-i", params.bgmName);
  } else if (useBgm) {
    const bgmSpec = buildBgmLavfiSpec(params.look.bgm.preset, params.durationSeconds);
    if (bgmSpec) args.push("-f", "lavfi", "-i", bgmSpec);
  }
  let nextImageIdx = useBgm ? (params.narrationName ? 3 : 2) : (params.narrationName ? 2 : 1);
  const collageTopIdx = params.look.layout === "collage_3stack" && params.look.fbPoster.topFill === "upload" && params.collageTopImageName ? nextImageIdx++ : null;
  if (collageTopIdx !== null) args.push("-loop", "1", "-i", params.collageTopImageName!);
  const collageBottomIdx = params.look.layout === "collage_3stack" && params.look.fbPoster.bottomFill === "upload" && params.collageBottomImageName ? nextImageIdx++ : null;
  if (collageBottomIdx !== null) args.push("-loop", "1", "-i", params.collageBottomImageName!);
  const posterBackgroundIdx = params.look.layout === "fb_poster_bg" && params.look.fbPoster.bgMode !== "auto_blur" && params.posterBackgroundImageName ? nextImageIdx++ : null;
  if (posterBackgroundIdx !== null) args.push("-loop", "1", "-i", params.posterBackgroundImageName!);

  const w = params.dims.width;
  const h = params.dims.height;
  const baseScale =
    params.look.frameBg === "crop"
      ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`
      : `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black`;
  const mirrorStep = params.look.mirror ? ",hflip" : "";
  const borderStep = params.look.frameBorder.enabled
    ? `,drawbox=x=${Math.max(0, Math.min(24, params.look.frameBorder.inset))}:y=${Math.max(0, Math.min(24, params.look.frameBorder.inset))}:w=iw-${Math.max(0, Math.min(24, params.look.frameBorder.inset)) * 2}:h=ih-${Math.max(0, Math.min(24, params.look.frameBorder.inset)) * 2}:color=0x${params.look.frameBorder.color.replace(/^#/, "")}:t=${Math.max(2, Math.min(16, params.look.frameBorder.width))}`
    : "";
  const hasAss = params.includeSubtitles !== false && Boolean(params.assName);
  const assFilter = hasAss && params.assName
    ? `ass=${params.assName}${params.fontsDirName ? `:fontsdir=${params.fontsDirName}` : ""}`
    : "";
  const assStep = `${hasAss && params.look.layout !== "collage_3stack" && params.look.layout !== "fb_poster_bg" ? `,${assFilter}` : ""}${params.look.layout !== "collage_3stack" && params.look.layout !== "fb_poster_bg" ? borderStep : ""}`;

  const filters: string[] = [];
  let videoLabel = "[vo]";
  let audioLabel: string | null = null;
  const sourceGain = Math.max(0, Math.min(1, params.sourceAudioGain ?? mix.sourceGain));
  const narrationGain = Math.max(0, Math.min(1, params.narrationGain ?? mix.narrationGain));
  const keepSourceAudio = sourceGain > 0 && hasSourceAudio;
  const duckSourceAudio = keepSourceAudio && hasNarration && mix.originalAudioMode === "duck";

  if (timeline.isClipped && timeline.clips.length > 0) {
    const vPads: string[] = [];
    const aPads: string[] = [];

    for (let i = 0; i < timeline.clips.length; i += 1) {
      const clip = timeline.clips[i]!;
      const ptsMul = (1 / clip.speed).toFixed(4);
      const vp = `[vc${i}]`;
      filters.push(
        `[0:v]trim=start=${clip.srcStart.toFixed(3)}:end=${clip.srcEnd.toFixed(3)},setpts=${ptsMul}*(PTS-STARTPTS),${baseScale}${mirrorStep},setsar=1,fps=24${vp}`,
      );
      vPads.push(vp);

      if (keepSourceAudio) {
        const ap = `[ac${i}]`;
        // Match the video segment's output tempo (including shortened/extended PRO
        // clips); otherwise audio concatenation drifts from the video cuts.
        filters.push(
          `[0:a]atrim=start=${clip.srcStart.toFixed(3)}:end=${clip.srcEnd.toFixed(3)},asetpts=PTS-STARTPTS,atempo=${clip.speed.toFixed(4)},aresample=44100${ap}`,
        );
        aPads.push(ap);
      }
    }

    if (keepSourceAudio) {
      const pairInputs = vPads.map((vp, idx) => `${vp}${aPads[idx]}`).join("");
      filters.push(`${pairInputs}concat=n=${timeline.clips.length}:v=1:a=1[vcat][acat]`);
      if (params.look.blurSourceSubs) {
        filters.push(
          buildSourceSubsBlurGraph("vcat", "vo", h, `${assStep ? `${assStep.slice(1)},` : ""}format=yuv420p`, params.look.blurBandY, params.look.blurBandHeight, params.look.blurSourceSubsStyle ?? "blur"),
        );
      } else if (assStep) {
        filters.push(`[vcat]${assStep.slice(1)},format=yuv420p[vo]`);
      } else {
        filters.push(`[vcat]format=yuv420p[vo]`);
      }
      if (hasNarration) {
        if (duckSourceAudio) {
          filters.push(`[1:a]volume=${narrationGain},aresample=44100,aformat=channel_layouts=stereo,asplit=2[anar][anar_sc]`);
          filters.push(`[acat]volume=${sourceGain},${SOURCE_VOCAL_SUPPRESS_FILTER},aresample=44100,aformat=channel_layouts=stereo[asrc_pre]`);
          filters.push(`[asrc_pre][anar_sc]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=300[asrc]`);
        } else {
          filters.push(`[acat]volume=${sourceGain},aresample=44100,aformat=channel_layouts=stereo[asrc]`);
          filters.push(`[1:a]volume=${narrationGain},aresample=44100,aformat=channel_layouts=stereo[anar]`);
        }
        filters.push(`[asrc][anar]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0,alimiter=limit=0.96[ao]`);
        audioLabel = "[ao]";
      } else {
        filters.push(`[acat]volume=${sourceGain}[ao]`);
        audioLabel = "[ao]";
      }
    } else {
      filters.push(`${vPads.join("")}concat=n=${timeline.clips.length}:v=1:a=0[vcat]`);
      if (params.look.blurSourceSubs) {
        filters.push(
          buildSourceSubsBlurGraph("vcat", "vo", h, `${assStep ? `${assStep.slice(1)},` : ""}format=yuv420p`, params.look.blurBandY, params.look.blurBandHeight, params.look.blurSourceSubsStyle ?? "blur"),
        );
      } else if (assStep) {
        filters.push(`[vcat]${assStep.slice(1)},format=yuv420p[vo]`);
      } else {
        filters.push(`[vcat]format=yuv420p[vo]`);
      }
      if (hasNarration) {
        filters.push(`[1:a]volume=${narrationGain},aresample=44100[ao]`);
        audioLabel = "[ao]";
      }
    }
  } else {
    const speedStep =
      Math.abs((params.look.speed || 1) - 1) > 0.01
        ? `,setpts=${(1 / params.look.speed).toFixed(3)}*PTS`
        : "";
    if (params.look.blurSourceSubs) {
      filters.push(`[0:v]${baseScale}${mirrorStep}${speedStep}[vsub_src]`);
      filters.push(
        buildSourceSubsBlurGraph("vsub_src", "vo", h, `${assStep ? `${assStep.slice(1)},` : ""}fps=24,format=yuv420p`, params.look.blurBandY, params.look.blurBandHeight, params.look.blurSourceSubsStyle ?? "blur"),
      );
    } else {
      filters.push(
        `[0:v]${baseScale}${mirrorStep}${speedStep}${assStep},fps=24,format=yuv420p[vo]`,
      );
    }

    if (keepSourceAudio && hasNarration) {
      if (duckSourceAudio) {
        filters.push(`[1:a]volume=${narrationGain},aresample=44100,aformat=channel_layouts=stereo,asplit=2[anar][anar_sc]`);
        filters.push(`[0:a]volume=${sourceGain},${SOURCE_VOCAL_SUPPRESS_FILTER},aresample=44100,aformat=channel_layouts=stereo[asrc_pre]`);
        filters.push(`[asrc_pre][anar_sc]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=300[asrc]`);
      } else {
        filters.push(`[0:a]volume=${sourceGain},aresample=44100,aformat=channel_layouts=stereo[asrc]`);
        filters.push(`[1:a]volume=${narrationGain},aresample=44100,aformat=channel_layouts=stereo[anar]`);
      }
      filters.push(`[asrc][anar]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.96[ao]`);
      audioLabel = "[ao]";
    } else if (hasNarration) {
      filters.push(`[1:a]volume=${narrationGain},aresample=44100[ao]`);
      audioLabel = "[ao]";
    } else if (keepSourceAudio) {
      filters.push(`[0:a]volume=${sourceGain},aresample=44100[ao]`);
      audioLabel = "[ao]";
    }
  }

  if (params.look.layout === "collage_3stack") {
    let outputFilterIndex = -1;
    for (let i = filters.length - 1; i >= 0; i -= 1) {
      if (filters[i]!.includes("[vo]")) { outputFilterIndex = i; break; }
    }
    if (outputFilterIndex >= 0) {
      const filter = filters[outputFilterIndex]!;
      const outAt = filter.lastIndexOf("[vo]");
      filters[outputFilterIndex] = `${filter.slice(0, outAt)}[vstack_input]`;
      const h = params.dims.height;
      const w = params.dims.width;
      const topH = Math.max(2, Math.floor((h * 0.28) / 2) * 2);
      const midH = Math.max(2, Math.floor((h * 0.38) / 2) * 2);
      const botH = Math.max(2, h - topH - midH);
      const midStyle = params.look.fbPoster.collageClipStyle === "bw_contrast" ? ",hue=s=0,eq=contrast=1.2" : params.look.fbPoster.collageClipStyle === "warm_film" ? ",colorbalance=rs=.08:gs=.02:bs=-.06,eq=saturation=1.15" : params.look.fbPoster.collageClipStyle === "zoom_crop" ? `,scale=${Math.round(w * 1.2)}:${Math.round(midH * 1.2)}:force_original_aspect_ratio=increase,crop=${w}:${midH}` : `,scale=${w}:${midH}:force_original_aspect_ratio=increase,crop=${w}:${midH}`;
      const useTopImage = collageTopIdx !== null;
      const useBottomImage = collageBottomIdx !== null;
      const splitCount = 1 + Number(!useTopImage) + Number(!useBottomImage);
      const splitLabels = `[wasm_mid_src]${!useTopImage ? "[wasm_top_src]" : ""}${!useBottomImage ? "[wasm_bottom_src]" : ""}`;
      const wasmSplit = splitCount === 1 ? "[vstack_input]null[wasm_mid_src]" : `[vstack_input]split=${splitCount}${splitLabels}`;
      const topFilter = useTopImage
        ? `[${collageTopIdx}:v]scale=${w}:${topH}:force_original_aspect_ratio=increase,crop=${w}:${topH},fps=24,setsar=1[wasm_top]`
        : `[wasm_top_src]scale=${w}:${topH}:force_original_aspect_ratio=increase,crop=${w}:${topH},boxblur=14:4,eq=brightness=-0.18,fps=24,setsar=1[wasm_top]`;
      const bottomFilter = useBottomImage
        ? `[${collageBottomIdx}:v]scale=${w}:${botH}:force_original_aspect_ratio=increase,crop=${w}:${botH},fps=24,setsar=1[wasm_bottom]`
        : `[wasm_bottom_src]scale=${w}:${botH}:force_original_aspect_ratio=increase,crop=${w}:${botH},boxblur=14:4,eq=brightness=-0.18,fps=24,setsar=1[wasm_bottom]`;
      const collageAss = hasAss ? `,${assFilter}` : "";
      filters.push(
        wasmSplit,
        `[wasm_mid_src]scale=${w}:${midH}:force_original_aspect_ratio=increase,crop=${w}:${midH}${midStyle}${params.look.mirror ? ",hflip" : ""},fps=24,setsar=1[wasm_mid]`,
        topFilter,
        bottomFilter,
        `color=c=black:s=${w}x${h}:r=24,format=yuv420p[wasm_bg]`,
        `[wasm_bg][wasm_top]overlay=0:0:shortest=1[wasm_stage_top]`,
        `[wasm_stage_top][wasm_mid]overlay=0:${topH}:shortest=1[wasm_stage_mid]`,
        `[wasm_stage_mid][wasm_bottom]overlay=0:${topH + midH}:shortest=1${collageAss}${borderStep},fps=24,format=yuv420p[vstack_out]`,
      );
      videoLabel = "[vstack_out]";
    }
  }

  if (params.look.layout === "fb_poster_bg") {
    const stripHeight = Math.max(2, Math.floor((w * 9 / 16) / 2) * 2);
    const stripY = Math.round((h - stripHeight) / 2);
    const blur = Math.max(0, Math.min(40, params.look.fbPoster.bgBlur));
    const dim = Math.max(0, Math.min(0.85, params.look.fbPoster.bgDim));
    const bgFilter = posterBackgroundIdx !== null
      ? `[${posterBackgroundIdx}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}${blur > 0 ? `,gblur=sigma=${Math.max(1, blur * .45).toFixed(1)}` : ""},eq=brightness=${(-dim * .55).toFixed(2)},setsar=1[wasm_poster_bg]`
      : `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},gblur=sigma=${Math.max(4, blur)},eq=brightness=${(-dim * .55).toFixed(2)},setsar=1[wasm_poster_bg]`;
    filters.push(
      bgFilter,
      `[0:v]scale=${w}:${stripHeight}:force_original_aspect_ratio=increase,crop=${w}:${stripHeight}:setsar=1[wasm_poster_fg]`,
      `[wasm_poster_bg][wasm_poster_fg]overlay=0:${stripY}:shortest=1${hasAss ? `,${assFilter}` : ""}${borderStep},fps=24,format=yuv420p[wasm_poster_out]`,
    );
    videoLabel = "[wasm_poster_out]";
  }

  if (useBgm && bgmInputIndex !== null) {
    const bgmVol = bgmVolume.toFixed(2);
    filters.push(`[${bgmInputIndex}:a]volume=${bgmVol},lowpass=f=2400,atrim=duration=${Math.max(0.1, params.durationSeconds).toFixed(3)},aresample=44100,aformat=channel_layouts=stereo[wasm_bgm_raw]`);
    if (hasNarration && params.look.bgm.autoDuck !== false) {
      filters.push(`[wasm_bgm_raw][1:a]sidechaincompress=threshold=0.03:ratio=8:attack=25:release=350[wasm_bgm]`);
    } else {
      filters.push(`[wasm_bgm_raw]anull[wasm_bgm]`);
    }
    if (audioLabel) {
      filters.push(`${audioLabel}[wasm_bgm]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.96[wasm_mix]`);
      audioLabel = "[wasm_mix]";
    } else {
      audioLabel = "[wasm_bgm]";
    }
  }

  args.push("-filter_complex", filters.join(";"), "-map", videoLabel);
  if (audioLabel) {
    args.push("-map", audioLabel, "-c:a", "aac", "-ar", "44100", "-ac", "2", "-b:a", "128k");
  } else {
    args.push("-an");
  }

  args.push(
    "-threads",
    "1",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    resolveEncodeCrf(params.look.quality, true),
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    params.outputName,
  );
  return args;
}

