/**
 * ALICE Recap — the ONE look/settings schema shared by client and server (plan §10.1).
 * Do not duplicate this shape anywhere else.
 */
import { z } from "zod";

export const RATIOS = ["16:9", "9:16", "1:1", "4:5", "original"] as const;
export const QUALITIES = ["720p", "1080p"] as const;
export const BGM_PRESETS = ["none", "calm", "emotional", "suspense"] as const;
export const ORIGINAL_AUDIO = ["keep", "duck", "mute"] as const;
export const LOGO_CORNERS = ["tl", "tr", "bl", "br"] as const;
export const CAPTION_POSITIONS = ["top", "middle", "bottom"] as const;

export const captionStyleSchema = z.object({
  size: z.number().min(50).max(200).default(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#FFFFFF"),
  strokeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#000000"),
  strokeWidth: z.number().min(0).max(10).default(3),
  position: z.enum(CAPTION_POSITIONS).default("bottom"),
  maxLines: z.number().int().min(1).max(3).default(2),
  uppercase: z.boolean().default(false),
});

export const lookSchema = z.object({
  ratio: z.enum(RATIOS).default("original"),
  zoom: z.number().min(1).max(2).default(1),
  mirror: z.boolean().default(false),
  randCropPx: z.number().int().min(0).max(20).default(0),
  speed: z.number().min(0.5).max(2).default(1),
  fontId: z.string().min(1).default("noto-sans-myanmar"),
  captionStyle: captionStyleSchema.default({}),
  bgm: z
    .object({
      preset: z.enum(BGM_PRESETS).default("none"),
      volume: z.number().min(0).max(1).default(0.15),
    })
    .default({}),
  logo: z
    .object({
      enabled: z.boolean().default(false),
      corner: z.enum(LOGO_CORNERS).default("tr"),
      opacity: z.number().min(0.1).max(1).default(0.8),
      text: z.string().max(40).default(""),
      imageKey: z.string().nullable().default(null),
    })
    .default({}),
  introText: z.string().max(120).default(""),
  outroText: z.string().max(120).default(""),
  originalAudio: z.enum(ORIGINAL_AUDIO).default("duck"),
  quality: z.enum(QUALITIES).default("1080p"),
  watermark: z.boolean().default(true),
});

export type Look = z.infer<typeof lookSchema>;

export const DEFAULT_LOOK: Look = lookSchema.parse({});
