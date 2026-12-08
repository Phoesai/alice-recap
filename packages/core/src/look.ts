/**
 * ALICE Recap — the ONE look/settings schema shared by client and server (plan §10.1).
 * Includes Standard Blur-Fill Cinema Pad (`frameBg: "blur_fill"`) and
 * Facebook 9:16 Poster-Background Anti-Copyright composite layout (`layout: "fb_poster_bg"`).
 */
import { z } from "zod";

export const RATIOS = ["16:9", "9:16", "1:1", "3:4", "4:5", "original"] as const;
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
export const LOGO_MASKS = ["original", "circle", "square"] as const;
export const CAPTION_POSITIONS = ["top", "middle", "bottom"] as const;
export const RECAP_LAYOUTS = ["standard", "collage_3stack", "fb_poster_bg"] as const;
export const COLLAGE_CLIP_STYLES = ["natural", "bw_contrast", "warm_film", "zoom_crop"] as const;
export const FRAME_BGS = ["crop", "blur_fill"] as const;
export const FB_BG_MODES = ["auto_blur", "poster_image", "ai_cover"] as const;
export const CLIP_GRADES = ["natural", "noir_bw", "cinematic"] as const;
export const SPLIT_MODES = ["none", "3min"] as const;
export const DEFAULT_SPLIT_SECONDS_3MIN = 180;
/** Fast Export: ship a full MP4, or bail out early with just the script / audio + SRT. */
export const EXPORT_MODES = ["full_mp4", "script_srt", "audio_srt"] as const;
/** How leftover audio/video duration mismatch is absorbed. */
export const SYNC_MODES = ["freeze", "slowmo"] as const;
export const DEFAULT_MAX_FREEZE_SEC = 2.5;
export const MAX_ATEMPO = 1.25;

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
  verticalPct: z.number().min(5).max(94).nullable().default(null),
  /** Explicit Y% used by the NLE preview monitor (kept in sync with `verticalPct`). */
  subtitleYPercent: z.number().min(0).max(100).nullable().default(null),
  /** Pin the burned caption onto the source-subtitle blur band instead of `verticalPct`. */
  subOverBlur: z.boolean().default(false),
  maxLines: z.number().int().min(1).max(3).default(2),
  uppercase: z.boolean().default(false),
  bold: z.boolean().default(true),
  boxBg: z.boolean().default(false),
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
  /** 3-stack viral collage: hook accent colour, clip grade and series badge. */
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#F8D613"),
  collageClipStyle: z.enum(COLLAGE_CLIP_STYLES).default("natural"),
  seriesTitle: z.string().max(60).default(""),
});

export const CAST_VOICE_SLOT_IDS = [
  "cast_01", "cast_02", "cast_03", "cast_04", "cast_05", "cast_06", "cast_07",
  "cast_08", "cast_09", "cast_10", "cast_11", "cast_12", "cast_13", "cast_14",
] as const;
export type CastVoiceSlotId = (typeof CAST_VOICE_SLOT_IDS)[number];
export const CAST_GENDERS = ["male", "female", "narrator"] as const;
export type CastGender = (typeof CAST_GENDERS)[number];

export const castVoiceSlotSchema = z.object({
  id: z.enum(CAST_VOICE_SLOT_IDS),
  label: z.string().trim().min(1).max(80),
  gender: z.enum(CAST_GENDERS).default("male"),
  enabled: z.boolean().default(false),
  voiceIdMy: z.string().trim().min(1).max(120),
  voiceIdEn: z.string().trim().min(1).max(120),
  pitchOffset: z.number().min(-8).max(8).default(0),
  /** Additive rate offset, clamped together with the Look speech rate by the TTS layer. */
  rateOffset: z.number().min(-0.2).max(0.2).default(0),
});
export type CastVoiceSlot = z.infer<typeof castVoiceSlotSchema>;

const CAST_SLOT_SEEDS: CastVoiceSlot[] = [
  { id: "cast_01", label: "မင်းသား (Lead Male)", gender: "male", enabled: true, voiceIdMy: "my-MM-ThihaNeural", voiceIdEn: "en-US-GuyNeural", pitchOffset: 0, rateOffset: 0 },
  { id: "cast_02", label: "မင်းသမီး (Lead Female)", gender: "female", enabled: true, voiceIdMy: "my-MM-NilarNeural", voiceIdEn: "en-US-JennyNeural", pitchOffset: 1.5, rateOffset: 0.02 },
  { id: "cast_03", label: "လူငယ်အမျိုးသား (Young Male)", gender: "male", enabled: false, voiceIdMy: "my-MM-ThihaNeural", voiceIdEn: "en-US-GuyNeural", pitchOffset: 3, rateOffset: 0.06 },
  { id: "cast_04", label: "လူငယ်အမျိုးသမီး (Young Female)", gender: "female", enabled: false, voiceIdMy: "my-MM-NilarNeural", voiceIdEn: "en-US-JennyNeural", pitchOffset: 4, rateOffset: 0.07 },
  { id: "cast_05", label: "လူကြီးအမျိုးသား (Elder Male)", gender: "male", enabled: false, voiceIdMy: "my-MM-ThihaNeural", voiceIdEn: "en-US-GuyNeural", pitchOffset: -3, rateOffset: -0.08 },
  { id: "cast_06", label: "လူကြီးအမျိုးသမီး (Elder Female)", gender: "female", enabled: false, voiceIdMy: "my-MM-NilarNeural", voiceIdEn: "en-US-JennyNeural", pitchOffset: -2, rateOffset: -0.06 },
  { id: "cast_07", label: "ရန်သူ (Antagonist)", gender: "male", enabled: false, voiceIdMy: "my-MM-ThihaNeural", voiceIdEn: "en-US-GuyNeural", pitchOffset: -5, rateOffset: -0.03 },
  { id: "cast_08", label: "ဇာတ်ကြောင်းပြောသူ (Narrator)", gender: "narrator", enabled: true, voiceIdMy: "my-MM-ThihaNeural", voiceIdEn: "en-US-GuyNeural", pitchOffset: -1, rateOffset: -0.02 },
  { id: "cast_09", label: "ဇာတ်ပို့အမျိုးသား (Supporting Male)", gender: "male", enabled: false, voiceIdMy: "my-MM-ThihaNeural", voiceIdEn: "en-US-GuyNeural", pitchOffset: 5, rateOffset: 0.1 },
  { id: "cast_10", label: "ဇာတ်ပို့အမျိုးသမီး (Supporting Female)", gender: "female", enabled: false, voiceIdMy: "my-MM-NilarNeural", voiceIdEn: "en-US-JennyNeural", pitchOffset: -5, rateOffset: 0.09 },
  { id: "cast_11", label: "ဟာသဇာတ်ကောင် (Comic Relief)", gender: "male", enabled: false, voiceIdMy: "my-MM-ThihaNeural", voiceIdEn: "en-US-GuyNeural", pitchOffset: 6, rateOffset: 0.14 },
  { id: "cast_12", label: "လျှို့ဝှက်ဆန်းကြယ်သူ (Mysterious Voice)", gender: "female", enabled: false, voiceIdMy: "my-MM-NilarNeural", voiceIdEn: "en-US-JennyNeural", pitchOffset: -6, rateOffset: -0.12 },
  { id: "cast_13", label: "ကလေးဇာတ်ကောင် (Child Character)", gender: "female", enabled: false, voiceIdMy: "my-MM-NilarNeural", voiceIdEn: "en-US-JennyNeural", pitchOffset: 6, rateOffset: 0.18 },
  { id: "cast_14", label: "ဇာတ်ကြောင်းပြောသူ ၂ (Narrator 2)", gender: "narrator", enabled: false, voiceIdMy: "my-MM-NilarNeural", voiceIdEn: "en-US-JennyNeural", pitchOffset: 2, rateOffset: 0.04 },
];

export const castVoiceSlotsSchema = z.array(castVoiceSlotSchema).length(14).default(CAST_SLOT_SEEDS);
export const DEFAULT_CAST_VOICE_SLOTS: CastVoiceSlot[] = CAST_SLOT_SEEDS.map((slot) => castVoiceSlotSchema.parse(slot));

export function castVoiceModelForLanguage(slot: CastVoiceSlot, lang: string): string {
  return lang === "en" ? slot.voiceIdEn : slot.voiceIdMy;
}

export function defaultCastGenderForSpeaker(speaker: string): CastGender {
  if (speaker === "FEMALE") return "female";
  if (speaker === "NARRATOR") return "narrator";
  return "male";
}

export function findCastVoiceSlot(
  slots: readonly CastVoiceSlot[],
  castVoiceId?: string | null,
  gender: CastGender = "male",
): CastVoiceSlot | undefined {
  const explicit = castVoiceId ? slots.find((slot) => slot.id === castVoiceId) : undefined;
  if (explicit) return explicit;
  return slots.find((slot) => slot.enabled && slot.gender === gender)
    ?? slots.find((slot) => slot.gender === gender)
    ?? slots[0];
}

/** Assigns stable cast slots to AI diarization labels and enables the needed presets. */
export function autoAssignDubbingCuesToCast<T extends {
  speaker: string;
  speakerLabel?: string;
  speakerId?: string;
  castVoiceId?: string;
}>(cues: readonly T[], inputSlots: readonly CastVoiceSlot[]): { cues: Array<T & { speakerId: string; castVoiceId: CastVoiceSlotId }>; slots: CastVoiceSlot[] } {
  const slots = inputSlots.map((slot) => ({ ...slot }));
  const bySpeaker = new Map<string, CastVoiceSlotId>();
  const assigned = cues.map((cue, idx) => {
    const identity = (cue.speakerId || cue.speakerLabel || `Speaker ${idx + 1}`).trim().toLocaleLowerCase();
    const gender = defaultCastGenderForSpeaker(cue.speaker);
    let slotId = bySpeaker.get(identity);
    if (!slotId && cue.castVoiceId && CAST_VOICE_SLOT_IDS.includes(cue.castVoiceId as CastVoiceSlotId)) {
      slotId = cue.castVoiceId as CastVoiceSlotId;
    }
    let slot = slotId ? slots.find((entry) => entry.id === slotId) : undefined;
    if (!slot) {
      const speakerNumber = identity.match(/speaker[_\s-]*(\d+)/i)?.[1];
      const indexed = speakerNumber ? slots[Number(speakerNumber) - 1] : undefined;
      slot = indexed?.gender === gender ? indexed : undefined;
      slot ??= slots.find((entry) => entry.enabled && entry.gender === gender);
      slot ??= slots.find((entry) => entry.gender === gender);
    }
    if (!slot) slot = slots[0]!;
    slot.enabled = true;
    bySpeaker.set(identity, slot.id);
    const speakerId = cue.speakerId?.trim() || cue.speakerLabel?.trim() || `speaker_${idx + 1}`;
    return { ...cue, speakerId, castVoiceId: slot.id } as T & { speakerId: string; castVoiceId: CastVoiceSlotId };
  });
  return { cues: assigned, slots };
}

export const dubbingVoicesSchema = z.object({
  maleVoiceId: z.string().trim().min(1).max(120).default("my-MM-ThihaNeural"),
  femaleVoiceId: z.string().trim().min(1).max(120).default("my-MM-NilarNeural"),
  narratorVoiceId: z.string().trim().min(1).max(120).optional(),
  duckOriginalAudio: z.boolean().default(true),
});

export type DubbingVoicesConfig = z.infer<typeof dubbingVoicesSchema>;

export const lookSchema = z.object({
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
      /** NLE overlay geometry: mask shape, width (% of frame) and drag position (%). */
      mask: z.enum(LOGO_MASKS).default("original"),
      sizePct: z.number().min(4).max(60).default(14),
      xPct: z.number().min(0).max(100).default(88),
      yPct: z.number().min(0).max(100).default(12),
    })
    .default({}),
  /** Rendered border frame around the output canvas. */
  frameBorder: z
    .object({
      enabled: z.boolean().default(false),
      width: z.number().min(0).max(24).default(6),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#F8D613"),
      inset: z.number().min(0).max(80).default(0),
    })
    .default({}),
  introText: z.string().max(120).default(""),
  outroText: z.string().max(120).default(""),
  originalAudio: z.enum(ORIGINAL_AUDIO).default("duck"),
  dubbingVoices: dubbingVoicesSchema.default({}),
  splitMode: z.enum(SPLIT_MODES).default("none"),
  chunkSeconds: z.number().int().min(0).max(3600).default(0),
  quality: z.enum(QUALITIES).default("720p"),
  /** Fast Export mode — `full_mp4` renders video, the `*_srt` modes stop after text/audio. */
  exportMode: z.enum(EXPORT_MODES).default("full_mp4"),
  /** Freeze the last frame (never slow-mo) unless the user explicitly asks for stretching. */
  syncMode: z.enum(SYNC_MODES).default("freeze"),
  /** Hard ceiling for the held freeze frame, in seconds. */
  maxFreezeSec: z.number().min(0).max(30).default(DEFAULT_MAX_FREEZE_SEC),
  watermark: z.boolean().default(true),
});

export type Look = z.infer<typeof lookSchema>;
export type FbPosterConfig = z.infer<typeof fbPosterSchema>;

export const DEFAULT_LOOK: Look = lookSchema.parse({});

/** Apply a Studio quick-mode deep-link preset to an existing look. */
export function applyStudioLookPreset(look: Look, preset?: string | null): Look {
  if (preset !== "collage_3stack") return look;
  return lookSchema.parse({
    ...look,
    layout: "collage_3stack",
    ratio: "9:16",
    fbPoster: {
      ...look.fbPoster,
      hookLine1: look.fbPoster.hookLine1 || "မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်းပိုင်း",
      collageClipStyle: "bw_contrast",
    },
  });
}

export type FreezeSyncPlan = {
  /** Playback rate applied to the source video (1.0 = untouched). */
  videoSpeed: number;
  /** Seconds of held last frame appended to the video track. */
  freezeSec: number;
  /** ffmpeg `atempo` factor applied to the voiceover (1.0 = untouched). */
  atempo: number;
};

/**
 * Resolve how to absorb a voiceover that is longer than the source clip.
 *
 * `freeze` (default): hold the last frame for up to `maxFreezeSec`, then speed the
 * remaining gap up with `atempo` (capped at 1.25 so the voice stays natural).
 * `slowmo`: never freeze — stretch the video instead, leaving audio untouched.
 */
export function computeFreezeSyncPlan(input: {
  clipDuration: number;
  ttsDuration: number;
  syncMode?: (typeof SYNC_MODES)[number];
  maxFreezeSec?: number;
}): FreezeSyncPlan {
  const clip = Number.isFinite(input.clipDuration) ? Math.max(0, input.clipDuration) : 0;
  const tts = Number.isFinite(input.ttsDuration) ? Math.max(0, input.ttsDuration) : 0;
  const syncMode = input.syncMode ?? "freeze";
  const maxFreezeSec =
    typeof input.maxFreezeSec === "number" && Number.isFinite(input.maxFreezeSec)
      ? Math.max(0, input.maxFreezeSec)
      : DEFAULT_MAX_FREEZE_SEC;

  if (syncMode === "slowmo") {
    const videoSpeed = tts > 0 && clip > 0 && clip < tts ? clip / tts : 1;
    return { videoSpeed, freezeSec: 0, atempo: 1 };
  }

  const deficit = Math.max(0, tts - clip);
  const freezeSec = Math.min(deficit, maxFreezeSec);
  const timeline = clip + freezeSec;
  const remaining = Math.max(0, tts - timeline);
  const atempo =
    timeline > 0 && remaining > 0
      ? Math.min(MAX_ATEMPO, Math.max(1, tts / timeline))
      : 1;

  return { videoSpeed: 1, freezeSec, atempo };
}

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
