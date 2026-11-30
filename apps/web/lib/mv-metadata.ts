import type { MvTrackMeta } from "./mv-types";

export const MAX_AUDIO_FILE_BYTES = 100 * 1024 * 1024; // 100 MB

export const ACCEPTED_AUDIO_EXTENSIONS = [
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".flac",
] as const;

export const ACCEPTED_AUDIO_MIME_TYPES = [
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/mp4",
  "audio/x-m4a",
  "audio/aac",
  "audio/ogg",
  "audio/flac",
  "audio/x-flac",
] as const;

export type AudioValidationResult =
  | { ok: true }
  | { ok: false; code: "EMPTY_FILE" | "FILE_TOO_LARGE" | "UNSUPPORTED_AUDIO_FORMAT" };

export function validateAudioFile(file: {
  name: string;
  size: number;
  type?: string;
}): AudioValidationResult {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, code: "EMPTY_FILE" };
  }
  if (file.size > MAX_AUDIO_FILE_BYTES) {
    return { ok: false, code: "FILE_TOO_LARGE" };
  }
  const lowerName = file.name.trim().toLowerCase();
  const hasValidExt = ACCEPTED_AUDIO_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  const lowerType = (file.type || "").trim().toLowerCase();
  const hasValidMime =
    lowerType.startsWith("audio/") ||
    ACCEPTED_AUDIO_MIME_TYPES.includes(lowerType as (typeof ACCEPTED_AUDIO_MIME_TYPES)[number]);

  if (!hasValidExt && !hasValidMime) {
    return { ok: false, code: "UNSUPPORTED_AUDIO_FORMAT" };
  }
  return { ok: true };
}

export interface ParsedTrackFilename {
  title: string;
  artist: string;
  featuring: string;
}

const PROMO_TAGS_RE =
  /\s*[\[(]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric(?:s)?(?:\s*video)?)|lyrics?|hd|4k|hq|\d{2,3}\s*kbps|prod\.?\s*(?:by)?[^)\]]*|free\s*beat|type\s*beat|master(?:ed)?|final(?:\s*mix)?(?:\s*v\d+)?)\s*[\])]/gi;
const SUFFIX_NOISE_RE =
  /(?:[-_\s]+(?:official|audio|lyrics|master(?:ed)?|final|mix|v\d+|\d{2,3}kbps|yt\d+s?))+$/gi;
const FEAT_RE = /\s*(?:[\[(])?(?:feat\.?|ft\.?)\s+([^)\]]+)(?:[\])])?/i;

/**
 * Clean a raw uploaded audio filename into clean Title / Artist / Featuring fields.
 * Never invents fake artist names if no separator is present.
 */
export function cleanFilename(filename: string): ParsedTrackFilename {
  const baseName = filename
    .trim()
    .replace(/^.*[\\/]/, "")
    .replace(/\.(?:mp3|wav|m4a|ogg|flac|aac|webm)$/i, "");

  let cleaned = baseName
    .replace(/_/g, " ")
    .replace(PROMO_TAGS_RE, " ")
    .replace(SUFFIX_NOISE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();

  let featuring = "";
  const featMatch = cleaned.match(FEAT_RE);
  if (featMatch && featMatch[1]) {
    featuring = featMatch[1].trim();
    cleaned = cleaned.replace(FEAT_RE, " ").replace(/\s+/g, " ").trim();
  }

  // Match "Artist - Title" or "Artist — Title" or "Artist – Title"
  const splitMatch = cleaned.match(/^(.+?)\s+[-—–]\s+(.+)$/);
  if (splitMatch && splitMatch[1] && splitMatch[2]) {
    return {
      artist: splitMatch[1].trim(),
      title: splitMatch[2].trim(),
      featuring,
    };
  }

  return {
    artist: "",
    title: cleaned || "Untitled Track",
    featuring,
  };
}

export function createInitialTrackMeta(): MvTrackMeta {
  return {
    title: "",
    artist: "",
    channelName: "ALICE Music",
    featuring: "",
    bpmOverride: null,
    fileName: null,
    fileSizeBytes: 0,
    durationSec: 0,
    mimeType: null,
    userTouched: {
      title: false,
      artist: false,
      channelName: false,
    },
  };
}

/**
 * Applies auto-parsed filename/audio metadata while strictly respecting `userTouched`
 * flags so user-edited `title`, `artist`, and `channelName` are NEVER overwritten.
 */
export function applyParsedMetadata(
  prev: MvTrackMeta,
  parsed: {
    title?: string;
    artist?: string;
    featuring?: string;
    channelName?: string;
    durationSec?: number;
    fileName?: string | null;
    fileSizeBytes?: number;
    mimeType?: string | null;
  },
): MvTrackMeta {
  return {
    ...prev,
    title: prev.userTouched.title ? prev.title : (parsed.title ?? prev.title),
    artist: prev.userTouched.artist ? prev.artist : (parsed.artist ?? prev.artist),
    channelName: prev.userTouched.channelName
      ? prev.channelName
      : (parsed.channelName ?? prev.channelName),
    featuring: parsed.featuring !== undefined ? parsed.featuring : prev.featuring,
    durationSec:
      typeof parsed.durationSec === "number" && Number.isFinite(parsed.durationSec)
        ? Math.max(0, parsed.durationSec)
        : prev.durationSec,
    fileName: parsed.fileName !== undefined ? parsed.fileName : prev.fileName,
    fileSizeBytes:
      typeof parsed.fileSizeBytes === "number" && Number.isFinite(parsed.fileSizeBytes)
        ? Math.max(0, parsed.fileSizeBytes)
        : prev.fileSizeBytes,
    mimeType: parsed.mimeType !== undefined ? parsed.mimeType : prev.mimeType,
  };
}

export function updateTrackMetaField(
  prev: MvTrackMeta,
  field: "title" | "artist" | "channelName",
  value: string,
): MvTrackMeta {
  return {
    ...prev,
    [field]: value,
    userTouched: {
      ...prev.userTouched,
      [field]: true,
    },
  };
}

export function revokeBlobUrlSafe(
  url: string | null | undefined,
  urlApi: Pick<typeof URL, "revokeObjectURL"> = URL,
): void {
  if (!url || !url.startsWith("blob:")) return;
  try {
    urlApi.revokeObjectURL(url);
  } catch {
    // ignore invalid/already-revoked object URLs
  }
}

export function replaceBlobUrl(
  prevUrl: string | null | undefined,
  nextBlob: Blob | null,
  urlApi: Pick<typeof URL, "createObjectURL" | "revokeObjectURL"> = URL,
): string | null {
  revokeBlobUrlSafe(prevUrl, urlApi);
  if (!nextBlob) return null;
  return urlApi.createObjectURL(nextBlob);
}

/**
 * Lightweight browser audio metadata probe to read duration before/alongside DSP decode.
 */
export async function probeAudioDurationFromBlob(file: Blob): Promise<number | null> {
  if (typeof window === "undefined" || typeof Audio === "undefined") return null;
  const objectUrl = URL.createObjectURL(file);
  try {
    const duration = await new Promise<number | null>((resolve) => {
      const audio = new Audio();
      audio.preload = "metadata";
      const timer = window.setTimeout(() => resolve(null), 3500);
      const done = (val: number | null) => {
        window.clearTimeout(timer);
        audio.removeAttribute("src");
        audio.load();
        resolve(val);
      };
      audio.onloadedmetadata = () => {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
        done(dur);
      };
      audio.onerror = () => done(null);
      audio.src = objectUrl;
    });
    return duration;
  } finally {
    revokeBlobUrlSafe(objectUrl);
  }
}
