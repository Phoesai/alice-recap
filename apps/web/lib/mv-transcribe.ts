import { z } from "zod";
import { MV_MOODS } from "./mv-moods";
import { injectBeatCreditIntoDescription } from "./mv-srt";
import type {
  MvBeatLicenseType,
  MvLyricSegment,
  MvTranscribeResult,
} from "./mv-types";

export const MAX_TRANSCRIBE_PAYLOAD_BYTES = Math.floor(3.5 * 1024 * 1024); // 3.5 MB

const MOOD_ID_LIST = MV_MOODS.map((m) => m.id);
const MOOD_ID_SET = new Set<string>(MOOD_ID_LIST);

export const mvTranscribeRequestSchema = z.object({
  mode: z.enum(["transcribe", "align"]).default("transcribe"),
  audioBase64: z.string().trim().min(16).max(5_200_000),
  audioMimeType: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .default("audio/wav"),
  durationSec: z.number().min(0.1).max(1800).optional(),
  startOffsetSec: z.number().min(0).max(1800).default(0),
  rawLyrics: z.string().trim().max(25_000).optional(),
  title: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(150).optional(),
  bpm: z.number().min(40).max(240).optional(),
  moodId: z.string().trim().max(80).optional(),
  beatProducer: z.string().trim().max(150).optional(),
  licenseType: z
    .enum(["free-for-profit-credit", "leased", "original"])
    .default("free-for-profit-credit"),
  byokGeminiKey: z.string().trim().max(512).optional(),
});

export type MvTranscribeRequest = z.infer<typeof mvTranscribeRequestSchema>;

export const GEMINI_MV_TRANSCRIBE_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    lyrics: {
      type: "array",
      items: {
        type: "object",
        properties: {
          startSec: { type: "number" },
          endSec: { type: "number" },
          text: { type: "string" },
          isHook: { type: "boolean" },
        },
        required: ["startSec", "endSec", "text", "isHook"],
      },
    },
    detectedMoodId: {
      type: "string",
      enum: MOOD_ID_LIST,
    },
    subGenre: { type: "string" },
    youtubeSeo: {
      type: "object",
      properties: {
        titles: {
          type: "array",
          items: { type: "string" },
        },
        description: { type: "string" },
        tags: {
          type: "array",
          items: { type: "string" },
        },
      },
      required: ["titles", "description", "tags"],
    },
  },
  required: ["lyrics", "detectedMoodId", "subGenre", "youtubeSeo"],
} as const;

export function normalizeAudioMimeForGemini(rawMime: string): string {
  const base = rawMime.split(";")[0]?.trim().toLowerCase() || "audio/wav";
  if (base === "audio/x-wav" || base === "audio/wave") return "audio/wav";
  if (base === "audio/x-m4a") return "audio/mp4";
  if (base === "audio/mp3") return "audio/mpeg";
  return base;
}

export function buildMvTranscribePrompt(input: MvTranscribeRequest): string {
  const trackLabel = [input.artist, input.title].filter(Boolean).join(" - ") || "Untitled Track";
  const bpmNote = input.bpm ? `Detected BPM: ${input.bpm}.` : "";
  const moodList = MOOD_ID_LIST.join(", ");

  if (input.mode === "align" && input.rawLyrics?.trim()) {
    return [
      "You are an expert Myanmar (Burmese) & English Hip-Hop vocal forced-alignment and YouTube SEO producer.",
      `Track: "${trackLabel}". ${bpmNote}`,
      `Audio starts at offset ${input.startOffsetSec}s.`,
      "TASK 1 (Forced Alignment): Align EVERY line of the pasted raw Burmese/Myanglish/English lyrics below to the exact vocal phrasing in the audio.",
      "Preserve Myanmar Unicode spelling accurately without changing words. Return timestamps (startSec, endSec) relative to this audio segment, and set isHook=true for chorus/hook bars.",
      "TASK 2 (Mood & Sub-Genre): Pick the closest detectedMoodId from: " + moodList,
      "TASK 3 (YouTube Hip-Hop SEO): Generate 3 high-CTR bilingual Myanmar Underground Hip-Hop video titles, a formatted YouTube description, and 12 relevant tags.",
      "",
      "RAW LYRICS TO ALIGN:",
      input.rawLyrics.trim(),
    ].join("\n");
  }

  return [
    "You are an expert Myanmar (Burmese) & English Hip-Hop transcriber and YouTube SEO producer.",
    `Track: "${trackLabel}". ${bpmNote}`,
    `Audio starts at offset ${input.startOffsetSec}s.`,
    "TASK 1 (Transcribe Audio): Transcribe the vocals verbatim in Burmese (Myanmar Unicode) and English slang/ad-libs line by line with accurate startSec, endSec, text, and isHook=true for chorus/hook lines.",
    "TASK 2 (Mood & Sub-Genre): Pick the closest detectedMoodId from: " + moodList,
    "TASK 3 (YouTube Hip-Hop SEO): Generate 3 high-CTR bilingual Myanmar Underground Hip-Hop video titles, a formatted YouTube description, and 12 relevant tags.",
  ].join("\n");
}

function normalizeSeoPack(
  title: string,
  artist: string,
  subGenre: string,
  producer: string,
  licenseType: MvBeatLicenseType,
  rawSeo?: { titles?: unknown; description?: unknown; tags?: unknown },
) {
  const safeTitle = title.trim() || "Yangon Midnight";
  const safeArtist = artist.trim() || "ALICE MC";

  const titles = Array.isArray(rawSeo?.titles)
    ? rawSeo.titles
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        .map((t) => t.trim())
        .slice(0, 5)
    : [];

  if (titles.length === 0) {
    titles.push(
      `${safeArtist} - ${safeTitle} (${subGenre} | Official Lyric Visualizer)`,
      `${safeTitle} — ${safeArtist} [Myanmar Hip-Hop / Burmese Lyrics]`,
      `${safeArtist} | ${safeTitle} (1080p Audio Visualizer)`,
    );
  }

  const rawDesc =
    typeof rawSeo?.description === "string" && rawSeo.description.trim().length > 0
      ? rawSeo.description.trim()
      : `${safeArtist} — ${safeTitle} (${subGenre})\n\nမြန်မာ Hip-Hop & Underground စာသားပါ Lyric Visualizer ဗီဒီယို။\nSubscribe for more Myanmar Rap, Drill & Boom-Bap visuals.`;

  const description = injectBeatCreditIntoDescription(rawDesc, producer, licenseType);

  const tags = Array.isArray(rawSeo?.tags)
    ? rawSeo.tags
        .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
        .map((t) => t.trim())
        .slice(0, 20)
    : [
        "Myanmar Hip Hop",
        "Burmese Rap",
        "Yangon Underground",
        safeArtist,
        safeTitle,
        subGenre,
        "Myanmar Lyrics",
        "Burmese Lyric Video",
      ];

  return { titles, description, tags };
}

export function buildMockMvTranscribeResult(input: MvTranscribeRequest): MvTranscribeResult {
  const offset = input.startOffsetSec || 0;
  const duration = Math.max(8, input.durationSec ?? 24);
  const title = input.title?.trim() || "Yangon Midnight";
  const artist = input.artist?.trim() || "ALICE MC";
  const detectedMoodId =
    input.moodId && MOOD_ID_SET.has(input.moodId)
      ? input.moodId
      : (input.bpm ?? 92) >= 130
        ? "myanmar-drill"
        : "yangon-boombap";
  const subGenre = detectedMoodId === "myanmar-drill" ? "Myanmar Drill" : "Yangon Boom-Bap";

  let lyrics: MvLyricSegment[];
  if (input.mode === "align" && input.rawLyrics?.trim()) {
    const rawLines = input.rawLyrics
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const lines = rawLines.length > 0 ? rawLines : [title];
    const slot = Math.max(1.2, (duration - 0.8) / lines.length);
    lyrics = lines.map((line, idx) => {
      const startSec = Number((offset + 0.4 + idx * slot).toFixed(2));
      const endSec = Number(Math.max(startSec + 0.8, startSec + slot - 0.12).toFixed(2));
      const lower = line.toLowerCase();
      return {
        id: `lyric-${idx + 1}`,
        startSec,
        endSec,
        text: line,
        isHook: lower.includes("hook") || lower.includes("chorus") || idx % 4 === 2,
      };
    });
  } else {
    const sampleLines: Array<{ text: string; isHook: boolean }> = [
      { text: "ရန်ကုန်ညရဲ့ လမ်းမထက်မှာ 808 Bass တွေ တုန်ခါနေတယ်", isHook: false },
      { text: "Yeah, straight out the concrete — no sleep till we win", isHook: false },
      { text: "အမှောင်ထုထဲက အလင်းတန်း — ငါတို့အသံတွေ မိုးထိပျံ", isHook: true },
      { text: "Every bar heavy like Yangon rain on the tin roof, ayy!", isHook: true },
    ];
    const slot = Math.max(1.8, (duration - 1.0) / sampleLines.length);
    lyrics = sampleLines.map((row, idx) => {
      const startSec = Number((offset + 0.5 + idx * slot).toFixed(2));
      const endSec = Number((startSec + slot - 0.15).toFixed(2));
      return {
        id: `lyric-${idx + 1}`,
        startSec,
        endSec,
        text: row.text,
        isHook: row.isHook,
      };
    });
  }

  return {
    mode: input.mode,
    lyrics,
    detectedMoodId,
    subGenre,
    youtubeSeo: normalizeSeoPack(
      title,
      artist,
      subGenre,
      input.beatProducer ?? "",
      input.licenseType,
    ),
  };
}

export function parseGeminiMvTranscribeJson(
  rawText: string,
  input: MvTranscribeRequest,
  fallback: MvTranscribeResult,
): MvTranscribeResult {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    return fallback;
  }

  const offset = input.startOffsetSec || 0;
  const rawLyrics = Array.isArray(parsed.lyrics) ? parsed.lyrics : [];
  const lyrics: MvLyricSegment[] = [];

  for (let i = 0; i < rawLyrics.length; i++) {
    const item = rawLyrics[i] as Record<string, unknown> | undefined;
    if (!item || typeof item !== "object") continue;
    const text = typeof item.text === "string" ? item.text.trim() : "";
    const startRaw = Number(item.startSec);
    const endRaw = Number(item.endSec);
    if (!text || !Number.isFinite(startRaw)) continue;
    const startSec = Number(Math.max(0, startRaw + offset).toFixed(2));
    const endSec = Number(
      Math.max(startSec + 0.4, (Number.isFinite(endRaw) ? endRaw + offset : startRaw + offset + 3)).toFixed(2),
    );
    lyrics.push({
      id: `lyric-${lyrics.length + 1}`,
      startSec,
      endSec,
      text,
      isHook: Boolean(item.isHook),
    });
  }

  lyrics.sort((a, b) => a.startSec - b.startSec);

  const detectedMoodId =
    typeof parsed.detectedMoodId === "string" && MOOD_ID_SET.has(parsed.detectedMoodId)
      ? parsed.detectedMoodId
      : fallback.detectedMoodId;
  const subGenre =
    typeof parsed.subGenre === "string" && parsed.subGenre.trim()
      ? parsed.subGenre.trim()
      : fallback.subGenre;

  const rawSeo =
    parsed.youtubeSeo && typeof parsed.youtubeSeo === "object"
      ? (parsed.youtubeSeo as { titles?: unknown; description?: unknown; tags?: unknown })
      : undefined;

  return {
    mode: input.mode,
    lyrics: lyrics.length > 0 ? lyrics : fallback.lyrics,
    detectedMoodId,
    subGenre,
    youtubeSeo: normalizeSeoPack(
      input.title ?? "Yangon Midnight",
      input.artist ?? "ALICE MC",
      subGenre,
      input.beatProducer ?? "",
      input.licenseType,
      rawSeo,
    ),
  };
}
