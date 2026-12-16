import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { deflateSync } from "node:zlib";
import { sanitizeMovieTitle, type MovieContext } from "@alice/core/pipeline";
import type { KeyPool } from "../key-pool";

export interface GenerateAiPosterCoverParams {
  title?: string;
  movieContext?: MovieContext | null;
  hookLine1?: string;
  hookLine2?: string;
  customPrompt?: string;
  lang: "my" | "en";
  aiMock?: boolean;
  geminiPool?: KeyPool;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface AiPosterCoverResult {
  bytes: Buffer;
  format: "jpg" | "png";
  provider: string;
  promptUsed: string;
}

interface Palette {
  topRgb: [number, number, number];
  midRgb: [number, number, number];
  botRgb: [number, number, number];
  glowRgb: [number, number, number];
  accentRgb: [number, number, number];
}

function selectGenrePalette(genre?: string, customPrompt?: string): Palette {
  const hint = `${genre ?? ""} ${customPrompt ?? ""}`.toLowerCase();
  if (/horror|ghost|curse|demon|blood|dark|nightmare|terror/.test(hint)) {
    return {
      topRgb: [16, 4, 8],
      midRgb: [86, 12, 24],
      botRgb: [10, 4, 12],
      glowRgb: [220, 38, 38],
      accentRgb: [250, 204, 21],
    };
  }
  if (/rom|love|sunset|warm|pink|heart/.test(hint)) {
    return {
      topRgb: [24, 10, 28],
      midRgb: [122, 34, 68],
      botRgb: [18, 8, 22],
      glowRgb: [244, 114, 182],
      accentRgb: [251, 191, 36],
    };
  }
  if (/action|heist|war|fire|explos|fight/.test(hint)) {
    return {
      topRgb: [8, 18, 32],
      midRgb: [22, 62, 92],
      botRgb: [14, 10, 8],
      glowRgb: [249, 115, 22],
      accentRgb: [56, 189, 248],
    };
  }
  if (/myst|detective|noir|emerald|fog|thriller/.test(hint)) {
    return {
      topRgb: [6, 16, 22],
      midRgb: [16, 62, 68],
      botRgb: [8, 10, 22],
      glowRgb: [45, 212, 191],
      accentRgb: [245, 158, 11],
    };
  }
  if (/sci|space|cyber|neon|future|alien/.test(hint)) {
    return {
      topRgb: [8, 10, 32],
      midRgb: [42, 22, 102],
      botRgb: [6, 14, 28],
      glowRgb: [56, 189, 248],
      accentRgb: [192, 132, 252],
    };
  }
  if (/comedy|fun|bright|gold/.test(hint)) {
    return {
      topRgb: [24, 14, 48],
      midRgb: [104, 42, 98],
      botRgb: [18, 12, 32],
      glowRgb: [251, 146, 60],
      accentRgb: [250, 204, 21],
    };
  }
  // Cinematic drama default
  return {
    topRgb: [10, 14, 28],
    midRgb: [38, 52, 86],
    botRgb: [12, 10, 22],
    glowRgb: [245, 158, 11],
    accentRgb: [226, 232, 240],
  };
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(data.length, 0);
  const crcPayload = Buffer.concat([typeBuf, data]);
  const crc = Buffer.allocUnsafe(4);
  crc.writeUInt32BE(crc32(crcPayload), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Generates a high-contrast 9:16 vertical cinematic poster PNG in pure Node.js
 * (zero native deps, safe inside both web container and worker container).
 */
export function renderCinematicFallbackPosterPng(params: {
  width?: number;
  height?: number;
  genre?: string;
  customPrompt?: string;
  seedText?: string;
}): Buffer {
  const width = params.width ?? 540;
  const height = params.height ?? 960;
  const palette = selectGenrePalette(params.genre, params.customPrompt);
  const seed = hashSeed(`${params.seedText ?? "alice"}|${params.customPrompt ?? ""}`);
  const angleOffset = ((seed % 100) / 100 - 0.5) * 0.35;

  const stride = 1 + width * 3;
  const raw = Buffer.allocUnsafe(stride * height);

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // PNG filter type None
    const ny = y / (height - 1);

    // Base vertical 3-stop atmospheric gradient
    const baseR =
      ny < 0.5
        ? palette.topRgb[0] + (palette.midRgb[0] - palette.topRgb[0]) * (ny * 2)
        : palette.midRgb[0] + (palette.botRgb[0] - palette.midRgb[0]) * ((ny - 0.5) * 2);
    const baseG =
      ny < 0.5
        ? palette.topRgb[1] + (palette.midRgb[1] - palette.topRgb[1]) * (ny * 2)
        : palette.midRgb[1] + (palette.botRgb[1] - palette.midRgb[1]) * ((ny - 0.5) * 2);
    const baseB =
      ny < 0.5
        ? palette.topRgb[2] + (palette.midRgb[2] - palette.topRgb[2]) * (ny * 2)
        : palette.midRgb[2] + (palette.botRgb[2] - palette.midRgb[2]) * ((ny - 0.5) * 2);

    // Top/bottom darker contrast framing zones so 9:16 hook banners stay razor legible
    const topBannerDark = ny < 0.24 ? 0.45 + 0.55 * (ny / 0.24) : 1;
    const botBannerDark = ny > 0.78 ? 1 - 0.5 * ((ny - 0.78) / 0.22) : 1;
    const bannerShade = topBannerDark * botBannerDark;

    for (let x = 0; x < width; x++) {
      const nx = x / (width - 1);
      const dx = (nx - 0.5) * 1.1;
      const dy = (ny - 0.46) * 1.35;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const spotlight = Math.max(0, 1 - dist * 1.05);
      const glow = spotlight * spotlight * 0.58;

      // Diagonal rim light slash
      const diag = Math.abs(nx - 0.5 - (ny - 0.48) * (0.45 + angleOffset));
      const slash = Math.max(0, 1 - diag * 5.2);
      const rim = slash * slash * 0.26 * (1 - Math.abs(ny - 0.48) * 1.3);

      // Subtle deterministic film grain to avoid banding
      const noise = ((((x * 73856093) ^ (y * 19349663) ^ seed) & 0xff) / 255 - 0.5) * 7;

      const r = (baseR + palette.glowRgb[0] * glow + palette.accentRgb[0] * Math.max(0, rim)) * bannerShade + noise;
      const g = (baseG + palette.glowRgb[1] * glow + palette.accentRgb[1] * Math.max(0, rim)) * bannerShade + noise;
      const b = (baseB + palette.glowRgb[2] * glow + palette.accentRgb[2] * Math.max(0, rim)) * bannerShade + noise;

      const p = rowOff + 1 + x * 3;
      raw[p] = r < 0 ? 0 : r > 255 ? 255 : r | 0;
      raw[p + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0;
      raw[p + 2] = b < 0 ? 0 : b > 255 ? 255 : b | 0;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function buildAiCoverPrompt(params: GenerateAiPosterCoverParams): string {
  const cleanTitle =
    sanitizeMovieTitle(params.title ?? "") ||
    sanitizeMovieTitle(params.movieContext?.title ?? "") ||
    (params.title ?? "").trim() ||
    "Cinematic Thriller";
  const genre = params.movieContext?.genre ?? "cinematic drama";
  const vibe = params.movieContext?.vibeSummary ?? params.movieContext?.plotContext ?? "";
  const extra = params.customPrompt?.trim() ?? "";

  return [
    `Vertical 9:16 cinematic movie poster artwork inspired by "${cleanTitle}" (${genre}).`,
    vibe ? `Mood and story atmosphere: ${vibe}.` : "",
    extra ? `Visual direction: ${extra}.` : "",
    "Dramatic atmospheric lighting, rich high-contrast chiaroscuro, darker vignette at the top and bottom edges so title overlays stay readable.",
    "Pure visual poster artwork only — NO text, NO letters, NO watermarks, NO logos.",
  ]
    .filter(Boolean)
    .join(" ");
}

const GEMINI_IMAGE_MODELS = [
  "gemini-2.0-flash-exp-image-generation",
  "gemini-2.5-flash-image",
] as const;

export async function generateAiPosterCover(
  params: GenerateAiPosterCoverParams,
): Promise<AiPosterCoverResult> {
  const promptUsed = buildAiCoverPrompt(params);
  const fetchFn = params.fetchImpl ?? fetchWithPublicDnsPinning;

  if (!params.aiMock && params.geminiPool && params.geminiPool.size > 0) {
    for (const modelId of GEMINI_IMAGE_MODELS) {
      const picked = params.geminiPool.pickKeyForModel(modelId);
      if (!picked) continue;
      params.geminiPool.recordKeyModelRequest(picked.id, modelId);
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(picked.rawKey)}`;
        const res = await fetchFn(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: promptUsed }] }],
            generationConfig: {
              responseModalities: ["IMAGE"],
            },
          }),
          signal: params.signal,
        });
        if (res.status === 429 || res.status >= 500) {
          params.geminiPool.markKeyCooldown(picked.id, modelId, 60_000);
          continue;
        }
        if (!res.ok) continue;

        const data = (await res.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                inlineData?: { mimeType?: string; data?: string };
              }>;
            };
          }>;
        };
        const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (part?.inlineData?.data) {
          const bytes = Buffer.from(part.inlineData.data, "base64");
          if (bytes.length > 512) {
            const isJpg = part.inlineData.mimeType?.includes("jpeg") || (bytes[0] === 0xff && bytes[1] === 0xd8);
            return {
              bytes,
              format: isJpg ? "jpg" : "png",
              provider: modelId,
              promptUsed,
            };
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
      }
    }
  }

  const fallbackPng = renderCinematicFallbackPosterPng({
    genre: params.movieContext?.genre,
    customPrompt: params.customPrompt,
    seedText: `${params.title ?? ""}|${params.hookLine1 ?? ""}|${params.hookLine2 ?? ""}`,
  });

  return {
    bytes: fallbackPng,
    format: "png",
    provider: "cinematic-fallback",
    promptUsed,
  };
}
