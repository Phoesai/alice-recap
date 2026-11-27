/**
 * ALICE Recap — upload protocol constants & magic-byte media checks (plan §8, §15.4).
 * Shared between client and server so chunk sizes and accepted media stay in sync.
 */
export const CHUNK_SIZE = 10 * 1024 * 1024; // 10 MiB server hard ceiling per chunk
export const CLIENT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB default chunk constant
export const FAST_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024; // 8 MiB fast browser chunk for Step 1 uploads
export const FAST_UPLOAD_CONCURRENCY = 3; // 3 concurrent chunk streams for Step 1 uploads

export type SourceKind = "VIDEO" | "AUDIO" | "LINK";

export type MediaFormat = "mp4" | "mov" | "webm" | "mkv" | "avi" | "flv" | "wav" | "ogg" | "mp3" | "aac";

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Inspects leading magic bytes (never trusts the filename extension).
 * Returns the detected container format or null if unrecognised / unsafe.
 */
export function detectMediaFormat(bytes: Uint8Array, kind: "VIDEO" | "AUDIO"): MediaFormat | null {
  if (bytes.length < 4) return null;

  // ISO BMFF (MP4 / MOV / M4A): "ftyp" box at offset 4 (or after a small leading wide/free atom within first 64 bytes)
  const scanMax = Math.min(bytes.length - 8, 60);
  for (let off = 4; off <= scanMax; off += 4) {
    if (matchesAscii(bytes, off, "ftyp")) {
      const brand =
        bytes.length >= off + 8
          ? String.fromCharCode(bytes[off + 4]!, bytes[off + 5]!, bytes[off + 6]!, bytes[off + 7]!)
          : "";
      if (brand === "qt  ") return "mov";
      return "mp4";
    }
    if (off === 4 && !matchesAscii(bytes, 4, "wide") && !matchesAscii(bytes, 4, "free") && !matchesAscii(bytes, 4, "skip")) {
      break;
    }
  }

  // EBML (Matroska / WebM): 1A 45 DF A3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "webm";
  }

  if (kind === "VIDEO") {
    // AVI: "RIFF" .... "AVI "
    if (bytes.length >= 12 && matchesAscii(bytes, 0, "RIFF") && matchesAscii(bytes, 8, "AVI ")) {
      return "avi";
    }
    // FLV: "FLV\x01"
    if (matchesAscii(bytes, 0, "FLV") && bytes[3] === 0x01) {
      return "flv";
    }
  }

  if (kind === "AUDIO") {
    // WAV: "RIFF" .... "WAVE"
    if (bytes.length >= 12 && matchesAscii(bytes, 0, "RIFF") && matchesAscii(bytes, 8, "WAVE")) {
      return "wav";
    }
    // OGG: "OggS"
    if (matchesAscii(bytes, 0, "OggS")) {
      return "ogg";
    }
    // MP3 with ID3 tag: "ID3"
    if (matchesAscii(bytes, 0, "ID3")) {
      return "mp3";
    }
    // Raw MP3 / AAC ADTS sync word: 0xFF 0xE0..0xFF
    if (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
      return (bytes[1]! & 0x06) === 0x00 ? "aac" : "mp3";
    }
  }

  return null;
}

const ALLOWED_LINK_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "tiktok.com",
  "www.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "fb.watch",
  "bilibili.com",
  "www.bilibili.com",
  "m.bilibili.com",
  "b23.tv",
  "bili2233.cn",
  "xiaohongshu.com",
  "www.xiaohongshu.com",
  "xhslink.com",
  "xhs.cn",
  "www.xhs.cn",
]);

/**
 * SSRF guard for LINK mode (plan §15.4): only allowlisted video domains over https/http.
 */
export function isAllowedSourceUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_LINK_HOSTS.has(host);
  } catch {
    return false;
  }
}
