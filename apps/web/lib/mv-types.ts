/**
 * ALICE Recap — Hip-Hop Music Video Studio (/music-video) Module 1 Core Types.
 * 100% client-side Web Audio + OffscreenCanvas + WebCodecs ($0 server compute).
 */

export type MvAspectRatio = "16:9" | "9:16" | "1:1";

export interface MvDimensionSpec {
  id: MvAspectRatio;
  width: number;
  height: number;
  labelEn: string;
  labelMy: string;
}

export const MV_DIMENSIONS: Record<MvAspectRatio, MvDimensionSpec> = {
  "16:9": {
    id: "16:9",
    width: 1920,
    height: 1080,
    labelEn: "16:9 Landscape (1920×1080 YouTube)",
    labelMy: "16:9 အလျားလိုက် (1920×1080 YouTube)",
  },
  "9:16": {
    id: "9:16",
    width: 1080,
    height: 1920,
    labelEn: "9:16 Vertical (1080×1920 TikTok / Reels)",
    labelMy: "9:16 ဒေါင်လိုက် (1080×1920 TikTok / Reels)",
  },
  "1:1": {
    id: "1:1",
    width: 1080,
    height: 1080,
    labelEn: "1:1 Square (1080×1080 Feed)",
    labelMy: "1:1 လေးထောင့် (1080×1080 Feed)",
  },
};

export const MV_ASPECT_RATIOS: readonly MvAspectRatio[] = ["16:9", "9:16", "1:1"];

export type MvVisualizerStyle =
  | "bars-64"
  | "dual-mirror"
  | "circular-ring"
  | "waveline"
  | "none";

export type MvVisualMode = "cover-spectrum" | "pixel-loop";

export type MvPixelSceneId =
  | "rainy-yangon"
  | "cyberpunk-alley"
  | "lofi-rooftop"
  | "underground-subway"
  | "firefly-forest";

export type MvPixelMotionPreset =
  | "rapper-bounce"
  | "head-nod"
  | "rain-neon"
  | "fireflies"
  | "808-shockwave";

export type MvPixelPaletteId =
  | "scene-default"
  | "truecolor-16bit"
  | "cyberpunk-neon"
  | "sunset-lofi"
  | "gameboy-retro";

export type MvTypographyFont = "Padauk" | "Noto Sans Myanmar" | "Pyidaungsu";

export type MvMotionStyle =
  | "zoom-pulse"
  | "pan-slow"
  | "drift-diagonal"
  | "shake-808"
  | "vignette-breathe";

export interface MvUserTouchedFlags {
  title: boolean;
  artist: boolean;
  channelName: boolean;
}

export interface MvTrackMeta {
  title: string;
  artist: string;
  channelName: string;
  featuring: string;
  bpmOverride: number | null;
  fileName: string | null;
  fileSizeBytes: number;
  durationSec: number;
  mimeType: string | null;
  userTouched: MvUserTouchedFlags;
}

export interface MvFrameEnergy {
  /** 20–65 Hz sub-bass / 808 energy (0..1) */
  sub808: number;
  /** 65–135 Hz kick punch energy (0..1) */
  punch: number;
  /** 1.0–3.8 kHz vocal presence energy (0..1) */
  vocal: number;
  /** 6–14 kHz hi-hat / air energy (0..1) */
  hihat: number;
  /** Broadband normalized RMS energy (0..1) */
  rms: number;
  /** 64 log-spaced spectrum bars (0..1) */
  bars: number[];
}

export interface MvWaveformBucket {
  min: number;
  max: number;
}

export interface MvAudioAnalysis {
  sampleRate: number;
  channels: number;
  durationSec: number;
  fps: number;
  totalFrames: number;
  frames: MvFrameEnergy[];
  bpm: number;
  bpmConfidence: number;
  /** ITU-R BS.1770-4 K-weighted Integrated Loudness (LUFS) */
  integratedLufs: number;
  /** 4x oversampled True Peak level (dBFS) */
  truePeakDbfs: number;
  /** Gain (dB) needed to reach -14 LUFS while respecting -1.0 dBFS peak headroom */
  gainDbForMinus14: number;
  isClipping: boolean;
  isTooQuiet: boolean;
  needsNormalization: boolean;
  /** Precomputed 1,200 min/max waveform peak buckets */
  waveformPeaks: MvWaveformBucket[];
}

export type MvMoodCategory = "boom-bap" | "trap-drill" | "melodic-rnb" | "street-cypher" | "night-vibe";

export interface MvMoodPalette {
  bgPrimary: string;
  bgSecondary: string;
  accent: string;
  accentGlow: string;
  textPrimary: string;
  textMuted: string;
  vignetteColor: string;
}

export interface MvMoodPreset {
  id: string;
  nameEn: string;
  nameMy: string;
  category: MvMoodCategory;
  palette: MvMoodPalette;
  motionStyle: MvMotionStyle;
  defaultVisualizer: MvVisualizerStyle;
  coverPromptTemplate: string;
  descriptionEn: string;
  descriptionMy: string;
}

export interface MvLyricSegment {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string;
  isHook?: boolean;
}

export type MvBeatLicenseType = "free-for-profit-credit" | "leased" | "original";

export interface MvBeatCreditConfig {
  beatProducer: string;
  licenseType: MvBeatLicenseType;
  introTagPosition: "intro" | "outro" | "both";
  duckDb: number;
  playbackRate: number;
}

export interface MvYoutubeSeoPack {
  titles: string[];
  description: string;
  tags: string[];
}

export interface MvTranscribeResult {
  mode: "transcribe" | "align";
  lyrics: MvLyricSegment[];
  detectedMoodId: string;
  subGenre: string;
  youtubeSeo: MvYoutubeSeoPack;
}

export interface MvRenderConfig {
  aspectRatio: MvAspectRatio;
  moodId: string;
  visualMode: MvVisualMode;
  pixelSceneId: MvPixelSceneId;
  pixelCrtScanlines: boolean;
  pixelMotionPreset?: MvPixelMotionPreset;
  pixelLoopSpeed?: number;
  pixelPaletteId?: MvPixelPaletteId;
  pixelCustomBackdropUrl?: string | null;
  pixelCustomPrompt?: string;
  visualizer: MvVisualizerStyle;
  fontFamily: MvTypographyFont;
  normalizeToMinus14Lufs: boolean;
  fps: number;
  videoBitrate: number;
  audioBitrate: number;
  showFilmGrain: boolean;
  showBpmBadge: boolean;
  introFadeSec: number;
  outroFadeSec: number;
  lyrics: MvLyricSegment[];
  coverImageUrl: string | null;
}

export type MvExportEncoder = "webcodecs" | "mediarecorder";

export interface MvExportProgress {
  phase: "preparing" | "encoding-audio" | "encoding-video" | "muxing" | "done" | "cancelled";
  encodedFrames: number;
  totalFrames: number;
  percent: number;
  elapsedMs: number;
  estimatedRemainingMs: number | null;
  encoderName: MvExportEncoder;
}
