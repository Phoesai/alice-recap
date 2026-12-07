/**
 * ALICE Recap — the ONE look/settings schema shared by client and server (plan §10.1).
 * Includes Standard Blur-Fill Cinema Pad (`frameBg: "blur_fill"`) and
 * Facebook 9:16 Poster-Background Anti-Copyright composite layout (`layout: "fb_poster_bg"`).
 */
import { z } from "zod";

export const RATIOS = ["16:9", "9:16", "1:1", "4:5", "original"] as const;
export const QUALITIES = ["720p", "1080p"] as const;
export const TARGET_LENGTHS = ["short", "standard", "extended"] as const;
export const VOICE_GENRES = ["auto", "horror", "romance", "action", "mystery"] as const;
export const SUBTITLE_LANGUAGES = ["same", "my", "en", "dual", "none"] as const;
export const GENRE_BGM_PRESETS = [
  "none",
  "horror-ambient",
  "romance-piano",
  "action-pulse",
  "mystery-pad",
] as const;
export const LEGACY_BGM_PRESETS = ["calm", "emotional", "suspense"] as const;
export const BGM_PRESETS = [...GENRE_BGM_PRESETS, ...LEGACY_BGM_PRESETS] as const;
export const DURATION_FIT_MODES = ["auto", "speed_up", "condense", "extend_video"] as const;
export const ORIGINAL_AUDIO = ["keep", "duck", "mute"] as const;
export const LOGO_CORNERS = ["tl", "tr", "bl", "br"] as const;
export const CAPTION_POSITIONS = ["top", "middle", "bottom"] as const;
export const RECAP_LAYOUTS = ["standard", "fb_poster_bg", "collage_3stack"] as const;
export const COLLAGE_CLIP_STYLES = ["bw_contrast", "warm_film", "zoom_crop"] as const;
export const LOGO_MASKS = ["original", "circle", "square"] as const;
export const FRAME_BORDER_COLORS = ["#FACC15", "#FFFFFF", "#E11D48", "#22D3EE"] as const;
export const FRAME_BGS = ["crop", "blur_fill"] as const;
export const FB_BG_MODES = ["auto_blur", "poster_image", "ai_cover"] as const;
export const CLIP_GRADES = ["natural", "noir_bw", "cinematic"] as const;
export const SPLIT_MODES = ["none", "3min"] as const;
export const DEFAULT_SPLIT_SECONDS_3MIN = 180;

export type TargetLength = (typeof TARGET_LENGTHS)[number];
export type VoiceGenre = (typeof VOICE_GENRES)[number];
export type SubtitleLanguage = (typeof SUBTITLE_LANGUAGES)[number];
export type GenreBgmPreset = (typeof GENRE_BGM_PRESETS)[number];
export type DurationFitMode = (typeof DURATION_FIT_MODES)[number];
export type SplitMode = (typeof SPLIT_MODES)[number];

export function normalizeBgmPreset(preset?: string | null): GenreBgmPreset {
  switch (preset) {
    case "calm":
      return "mystery-pad";
    case "emotional":
      return "romance-piano";
    case "suspense":
      return "horror-ambient";
    case "horror-ambient":
    case "romance-piano":
    case "action-pulse":
    case "mystery-pad":
    case "none":
      return preset;
    default:
      return "none";
  }
}

export const captionStyleSchema = z.object({
  size: z.number().min(50).max(200).default(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#FFFFFF"),
  strokeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#000000"),
  strokeWidth: z.number().min(0).max(10).default(4),
  position: z.enum(CAPTION_POSITIONS).default("bottom"),
  subtitleYPercent: z.number().min(5).max(95).optional(),
  verticalPct: z.number().min(5).max(94).nullable().default(null),
  maxLines: z.number().int().min(1).max(3).default(2),
  uppercase: z.boolean().default(false),
  bold: z.boolean().default(true),
  boxBg: z.boolean().default(false),
  boxOpacity: z.number().min(0).max(1).default(0.6),
  strokeStrength: z.number().min(0).max(10).default(4),
  subOverBlur: z.boolean().default(false),
});

export const fbPosterSchema = z.object({
  hookLine1: z.string().max(80).default(""),
  hookLine2: z.string().max(80).default(""),
  titleTag: z.string().max(60).default(""),
  bgMode: z.enum(FB_BG_MODES).default("auto_blur"),
  bgImagePath: z.string().max(240).nullable().default(null),
  bgBlur: z.number().min(0).max(40).default(12),
  bgDim: z.number().min(0).max(0.85).default(0.38),
  clipGrade: z.enum(CLIP_GRADES).default("natural"),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#FACC15"),
  collageClipStyle: z.enum(COLLAGE_CLIP_STYLES).default("bw_contrast"),
  seriesTitle: z.string().max(60).default(""),
});

export const dubbingVoicesSchema = z.object({
  maleVoiceId: z.string().trim().min(1).max(120).default("my-MM-ThihaNeural"),
  femaleVoiceId: z.string().trim().min(1).max(120).default("my-MM-NilarNeural"),
  narratorVoiceId: z.string().trim().min(1).max(120).optional(),
  duckOriginalAudio: z.boolean().default(true),
});

export type DubbingVoicesConfig = z.infer<typeof dubbingVoicesSchema>;

export const EXPORT_MODES = ["full_mp4", "audio_srt", "script_srt"] as const;
export type ExportMode = (typeof EXPORT_MODES)[number];

export const SYNC_MODES = ["freeze", "slowmo"] as const;
export type SyncMode = (typeof SYNC_MODES)[number];

export function computeFreezeSyncPlan(opts: {
  clipDuration: number;
  ttsDuration: number;
  syncMode?: SyncMode;
  maxFreezeSec?: number;
}): {
  videoSpeed: number;
  freezeSec: number;
  atempo: number;
} {
  const clip = Math.max(0.1, opts.clipDuration);
  const tts = Math.max(0, opts.ttsDuration);
  const mode = opts.syncMode ?? "freeze";
  const maxFreeze = Math.min(6.0, Math.max(0.5, opts.maxFreezeSec ?? 2.5));

  if (tts <= clip) {
    return { videoSpeed: 1.0, freezeSec: 0, atempo: 1.0 };
  }

  const overflow = tts - clip;
  if (mode === "slowmo") {
    return {
      videoSpeed: Math.max(0.25, clip / tts),
      freezeSec: 0,
      atempo: 1.0,
    };
  }

  const freezeSec = Math.min(overflow, maxFreeze);
  const remainingOverflow = Math.max(0, overflow - freezeSec);
  const atempo =
    remainingOverflow > 0
      ? Math.min(1.25, Math.max(1.0, tts / (clip + freezeSec)))
      : 1.0;

  return {
    videoSpeed: 1.0,
    freezeSec,
    atempo,
  };
}

export const lookSchema = z.object({
  narrativePov: z.enum(["third_person", "first_person", "multi_character"]).default("third_person"),
  exportMode: z.enum(EXPORT_MODES).default("full_mp4"),
  syncMode: z.enum(SYNC_MODES).default("freeze"),
  maxFreezeSec: z.number().min(0.5).max(6.0).default(2.5),
  layout: z.enum(RECAP_LAYOUTS).default("standard"),
  frameBg: z.enum(FRAME_BGS).default("crop"),
  blurStrength: z.number().min(0).max(35).default(14),
  frameDim: z.number().min(0).max(0.85).default(0.38),
  fbPoster: fbPosterSchema.default({}),
  ratio: z.enum(RATIOS).default("original"),
  zoom: z.number().min(1).max(2).default(1),
  mirror: z.boolean().default(false),
  randCropPx: z.number().int().min(0).max(20).default(0),
  blurSourceSubs: z.boolean().default(false),
  /** Original-subtitle blur band coordinates in final-source-frame percentages. */
  blurBandY: z.number().min(0).max(98).default(78),
  blurBandHeight: z.number().min(2).max(100).default(18),
  speed: z.number().min(0.5).max(2).default(1),
  voiceGenre: z.enum(VOICE_GENRES).default("auto"),
  speechRate: z.number().min(0.75).max(1.75).default(1),
  subtitleLang: z.enum(SUBTITLE_LANGUAGES).default("same"),
  targetLength: z.enum(TARGET_LENGTHS).default("standard"),
  durationFitMode: z.enum(DURATION_FIT_MODES).default("auto"),
  fontId: z.string().min(1).default("noto-sans-myanmar"),
  captionStyle: captionStyleSchema.default({}),
  bgm: z
    .object({
      preset: z.enum(BGM_PRESETS).default("none"),
      volume: z.number().min(0).max(1).default(0.15),
      autoDuck: z.boolean().optional(),
    })
    .default({}),
  logo: z
    .object({
      enabled: z.boolean().default(false),
      corner: z.enum(LOGO_CORNERS).default("tr"),
      opacity: z.number().min(0.1).max(1).default(0.8),
      text: z.string().max(40).default(""),
      imageKey: z.string().nullable().default(null),
      mask: z.enum(LOGO_MASKS).default("original"),
      sizePct: z.number().min(4).max(40).default(12),
      xPct: z.number().min(0).max(100).default(82),
      yPct: z.number().min(0).max(100).default(10),
    })
    .default({}),
  frameBorder: z.object({
    enabled: z.boolean().default(false),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#FACC15"),
    width: z.number().int().min(2).max(16).default(4),
    inset: z.number().int().min(0).max(24).default(8),
  }).default({}),
  customFontFamily: z.string().trim().min(1).max(100).optional(),
  customFontAssFamily: z.string().trim().min(1).max(100).optional(),
  customFontFileName: z.string().trim().max(160).optional(),
  customFontAssetPath: z.string().trim().max(240).optional(),
  /** Pipeline resilience options are stored with the Look so old jobs remain valid. */
  doNotDisturbAutoRetry: z.boolean().default(false),
  skipSilentOrBgmSegments: z.boolean().default(false),
  maxAutoRetries: z.number().int().min(0).max(3).default(3),
  introText: z.string().max(120).default(""),
  outroText: z.string().max(120).default(""),
  originalAudio: z.enum(ORIGINAL_AUDIO).default("duck"),
  dubbingVoices: dubbingVoicesSchema.default({}),
  splitMode: z.enum(SPLIT_MODES).default("none"),
  chunkSeconds: z.number().int().min(0).max(3600).default(0),
  quality: z.enum(QUALITIES).default("720p"),
  watermark: z.boolean().default(true),
});

export type Look = z.infer<typeof lookSchema>;
export type FbPosterConfig = z.infer<typeof fbPosterSchema>;

export const DEFAULT_LOOK: Look = lookSchema.parse({});

export function resolveLookSplitSeconds(
  look?: Partial<Pick<Look, "splitMode" | "chunkSeconds">> | null,
): number {
  if (!look) return 0;
  if (look.splitMode === "3min") {
    return typeof look.chunkSeconds === "number" && look.chunkSeconds > 0
      ? Math.max(10, Math.round(look.chunkSeconds))
      : DEFAULT_SPLIT_SECONDS_3MIN;
  }
  if (look.splitMode === "none") {
    return 0;
  }
  if (typeof look.chunkSeconds === "number" && look.chunkSeconds > 0) {
    return Math.max(10, Math.round(look.chunkSeconds));
  }
  return 0;
}

export function defaultBlurSourceSubsForMode(mode?: string | null): boolean {
  return mode === "AI" || mode === "PRO" || mode === "DUBBING";
}

export function applyModeLookDefaults(
  mode: string | null | undefined,
  look: Look,
  explicitBlurSourceSubsProvided?: boolean,
): Look {
  if (!explicitBlurSourceSubsProvided && defaultBlurSourceSubsForMode(mode)) {
    return {
      ...look,
      blurSourceSubs: true,
    };
  }
  return look;
}
