import { execFile, spawn } from "node:child_process";
import dns from "node:dns/promises";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { isUnsafeOpenAiCompatHostname } from "@alice/core/ai-gateway";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { buildNarrationMasteringFilter } from "@alice/core/render";
import {
  canonicalizeMediaUrl,
  detectCookiePlatformForUrl,
  detectMediaFormat,
  isAllowedResolvedMediaHost,
  isAllowedSourceUrl,
  isPrivateOrReservedHost,
  isSafeExternalHttpUrl,
  isShortMediaUrl,
  normalizeCookiePayloadForPlatform,
  sanitizeDiagnosticText,
  type LinkDownloadLogEntry,
  type LinkDownloadLogLevel,
  type SpecificCookiePlatform,
} from "@alice/core/upload";

export type { LinkDownloadLogEntry, LinkDownloadLogLevel };

const execFileAsync = promisify(execFile);

function serverFfmpegBinary(): "ffmpeg" {
  if (process.env.ENABLE_SERVER_FFMPEG?.trim().toLowerCase() === "false") {
    throw new ApiError("FORBIDDEN", "Server FFmpeg is disabled by ENABLE_SERVER_FFMPEG=false.");
  }
  return "ffmpeg";
}

export type ProbeResult = {
  durationSeconds: number;
  hasAudio: boolean;
  hasVideo?: boolean;
  format: string;
};

function readMp4DurationSeconds(bytes: Buffer): number | null {
  const marker = Buffer.from("mvhd", "ascii");
  const typeOffset = bytes.indexOf(marker);
  if (typeOffset < 0 || typeOffset + 24 > bytes.length) return null;
  const version = bytes[typeOffset + 4];
  if (version === 1) {
    if (typeOffset + 36 > bytes.length) return null;
    const timescale = bytes.readUInt32BE(typeOffset + 24);
    const duration = Number(bytes.readBigUInt64BE(typeOffset + 28));
    return timescale > 0 && duration > 0 ? duration / timescale : null;
  }
  const timescale = bytes.readUInt32BE(typeOffset + 16);
  const duration = bytes.readUInt32BE(typeOffset + 20);
  return timescale > 0 && duration > 0 ? duration / timescale : null;
}

function readMp3DurationSeconds(bytes: Buffer, totalBytes: number): number | null {
  const bitrateTables: Record<string, number[]> = {
    "1-1": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    "1-3": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    "2-3": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  };
  for (let i = 0; i + 4 <= Math.min(bytes.length, 4096); i += 1) {
    const a = bytes[i]!;
    const b = bytes[i + 1]!;
    if (a !== 0xff || (b & 0xe0) !== 0xe0) continue;
    const versionId = (b >> 3) & 0x03;
    const layerId = (b >> 1) & 0x03;
    const bitrateIndex = (bytes[i + 2]! >> 4) & 0x0f;
    if (versionId === 1 || layerId === 0 || bitrateIndex === 0 || bitrateIndex === 15) continue;
    const version = versionId === 3 ? 1 : 2;
    const layer = 4 - layerId;
    const bitrate = bitrateTables[`${version}-${layer}`]?.[bitrateIndex] ?? 0;
    return bitrate > 0 ? (totalBytes * 8) / (bitrate * 1000) : null;
  }
  return null;
}

/** Inspect media headers without ffprobe; durationHintSec is trusted sourceSeconds metadata. */
export function inspectMediaHeader(
  bytesLike: Uint8Array,
  sourceKind: "VIDEO" | "AUDIO",
  durationHintSec?: number | null,
  totalBytes?: number,
): ProbeResult | null {
  const bytes = Buffer.from(bytesLike.buffer, bytesLike.byteOffset, bytesLike.byteLength);
  const format = detectMediaFormat(bytes, sourceKind) ?? detectMediaFormat(bytes, "AUDIO");
  if (!format) return null;

  const hint = typeof durationHintSec === "number" && Number.isFinite(durationHintSec) && durationHintSec > 0
    ? durationHintSec
    : null;
  let hasAudio = sourceKind === "AUDIO";
  let hasVideo = sourceKind === "VIDEO";
  let headerDuration: number | null = null;

  if (format === "wav" && bytes.length >= 44) {
    let offset = 12;
    let byteRate = 0;
    let dataSize: number | null = null;
    while (offset + 8 <= bytes.length) {
      const chunkName = bytes.toString("ascii", offset, offset + 4);
      const size = bytes.readUInt32LE(offset + 4);
      const start = offset + 8;
      if (chunkName === "fmt " && size >= 16 && start + 16 <= bytes.length) {
        byteRate = bytes.readUInt32LE(start + 8);
      }
      if (chunkName === "data") {
        dataSize = size;
        break;
      }
      if (start + size > bytes.length) break;
      offset = start + size + (size % 2);
    }
    hasAudio = true;
    hasVideo = false;
    if (byteRate > 0 && dataSize !== null) headerDuration = dataSize / byteRate;
  } else if (format === "mp4" || format === "mov") {
    headerDuration = readMp4DurationSeconds(bytes);
    hasAudio = bytes.indexOf(Buffer.from("soun", "ascii")) >= 0 || sourceKind === "AUDIO";
    hasVideo = bytes.indexOf(Buffer.from("vide", "ascii")) >= 0 || sourceKind === "VIDEO";
  } else if (format === "mp3" || format === "aac" || format === "ogg") {
    hasAudio = true;
    hasVideo = false;
    headerDuration = format === "mp3" ? readMp3DurationSeconds(bytes, totalBytes ?? bytes.length) : null;
  }

  const durationSeconds = hint ?? headerDuration;
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  return { durationSeconds, hasAudio, hasVideo, format };
}

export type ExtractedKeyframe = {
  timestampSec: number;
  mimeType: "image/jpeg";
  dataBase64: string;
};

export interface MediaTools {
  probe(opts: {
    absPath: string;
    sourceKind: "VIDEO" | "AUDIO";
    durationHintSec?: number | null;
    maxLenMin: number;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<ProbeResult>;
  downloadLink(opts: {
    url: string;
    outAbsPath: string;
    maxLenMin: number;
    includeVideo?: boolean;
    cookiesText?: string | null;
    dbCookiesText?: string | null;
    aiMock: boolean;
    signal?: AbortSignal;
    onLog?: (entry: LinkDownloadLogEntry) => void;
    onProgress?: (progress: ParsedYtDlpProgress) => void;
  }): Promise<ProbeResult>;
  extractAudio(opts: {
    sourceAbsPath: string;
    outAudioAbsPath: string;
    sourceKind: "VIDEO" | "AUDIO" | "LINK";
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<void>;
  extractKeyframes?(opts: {
    sourceAbsPath: string;
    durationSeconds: number;
    maxFrames?: number;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<ExtractedKeyframe[]>;
  syncBeatAudioClips?(opts: {
    beats: Array<{ audio: Buffer; minDurationSec: number; estimatedSec: number }>;
    outWavAbsPath: string;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<{ beatDurationsSec: number[]; totalSeconds: number }>;
  alignDubbingAudioClips?(opts: {
    cues: Array<{
      index: number;
      start: number;
      end: number;
      audio: Buffer;
      estimatedSec: number;
    }>;
    totalDurationSec?: number;
    mode?: "dubbing" | "narration";
    outWavAbsPath: string;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<{ placedCues: AlignedDubbingCuePlan[]; totalSeconds: number }>;
  masterNarrationAudio?(opts: {
    audio: Buffer;
    outWavAbsPath: string;
    estimatedSec?: number;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<{ totalSeconds: number }>;
}

export type AlignedDubbingCuePlan = {
  index: number;
  start: number;
  end: number;
  rawDurationSec: number;
  placedStart: number;
  placedEnd: number;
  atempo: number;
  playDurationSec: number;
  trimmed: boolean;
};

export function computeDubbingCueAlignment(
  cues: ReadonlyArray<{
    index?: number;
    start: number;
    end: number;
    rawDurationSec: number;
  }>,
  totalDurationSec?: number,
): { placedCues: AlignedDubbingCuePlan[]; totalSeconds: number } {
  const indexed = cues
    .map((c, pos) => ({
      index: typeof c.index === "number" ? c.index : pos,
      start: Math.max(0, c.start),
      end: Math.max(Math.max(0, c.start) + 0.35, c.end),
      rawDurationSec: Math.max(0.25, c.rawDurationSec),
    }))
    .sort((a, b) => a.start - b.start || a.index - b.index);

  const placedCues: AlignedDubbingCuePlan[] = [];
  let cursor = 0;

  for (let i = 0; i < indexed.length; i += 1) {
    const cue = indexed[i]!;
    const placedStart = Number(Math.max(cursor, cue.start).toFixed(3));
    const cueWindow = Math.max(0.4, cue.end - placedStart);
    const nextStart =
      i + 1 < indexed.length
        ? Math.max(placedStart + 0.3, indexed[i + 1]!.start)
        : Number.POSITIVE_INFINITY;

    const needsSpeedUp = cue.rawDurationSec > cueWindow + 0.02;
    const atempo = needsSpeedUp
      ? Number(Math.min(1.2, Math.max(1.0, cue.rawDurationSec / cueWindow)).toFixed(3))
      : 1;
    const spedDuration = cue.rawDurationSec / atempo;
    const maxNonOverlapWindow = Number.isFinite(nextStart)
      ? Math.max(0.25, nextStart - placedStart - 0.02)
      : spedDuration;

    const playDurationSec = Number(Math.min(spedDuration, maxNonOverlapWindow).toFixed(3));
    const trimmed = playDurationSec + 0.015 < spedDuration;
    const placedEnd = Number((placedStart + playDurationSec).toFixed(3));
    cursor = placedEnd;

    placedCues.push({
      index: cue.index,
      start: Number(cue.start.toFixed(3)),
      end: Number(cue.end.toFixed(3)),
      rawDurationSec: Number(cue.rawDurationSec.toFixed(3)),
      placedStart,
      placedEnd,
      atempo,
      playDurationSec,
      trimmed,
    });
  }

  const maxCueEnd = placedCues.length > 0 ? placedCues[placedCues.length - 1]!.placedEnd : 0;
  const totalSeconds = Number(
    Math.max(maxCueEnd, typeof totalDurationSec === "number" ? totalDurationSec : 0).toFixed(2),
  );
  return { placedCues, totalSeconds };
}

/**
 * Sequential non-overlapping alignment for AI storytelling narration:
 * never allows two cues to overlap AND never cuts off the end of a spoken sentence,
 * pushing subsequent cues forward cleanly with an 80 ms breathing pause.
 */
export function computeSequentialNarrationAlignment(
  cues: ReadonlyArray<{
    index?: number;
    start: number;
    end: number;
    rawDurationSec: number;
  }>,
  totalDurationSec?: number,
): { placedCues: AlignedDubbingCuePlan[]; totalSeconds: number } {
  const indexed = cues
    .map((c, pos) => ({
      index: typeof c.index === "number" ? c.index : pos,
      start: Math.max(0, c.start),
      end: Math.max(Math.max(0, c.start) + 0.5, c.end),
      rawDurationSec: Math.max(0.25, c.rawDurationSec),
    }))
    .sort((a, b) => a.start - b.start || a.index - b.index);

  const placedCues: AlignedDubbingCuePlan[] = [];
  let cursor = 0;

  for (let i = 0; i < indexed.length; i += 1) {
    const cue = indexed[i]!;
    const placedStart = Number(Math.max(cursor, cue.start).toFixed(3));
    const cueWindow = Math.max(0.6, cue.end - placedStart);
    const needsGentleTempo = cue.rawDurationSec > cueWindow + 0.15;
    const atempo = needsGentleTempo
      ? Number(Math.min(1.18, Math.max(1.0, cue.rawDurationSec / cueWindow)).toFixed(3))
      : 1;
    const playDurationSec = Number((cue.rawDurationSec / atempo).toFixed(3));
    const placedEnd = Number((placedStart + playDurationSec).toFixed(3));
    cursor = Number((placedEnd + 0.08).toFixed(3));

    placedCues.push({
      index: cue.index,
      start: Number(cue.start.toFixed(3)),
      end: Number(cue.end.toFixed(3)),
      rawDurationSec: Number(cue.rawDurationSec.toFixed(3)),
      placedStart,
      placedEnd,
      atempo,
      playDurationSec,
      trimmed: false,
    });
  }

  const maxCueEnd = placedCues.length > 0 ? placedCues[placedCues.length - 1]!.placedEnd : 0;
  const totalSeconds = Number(
    Math.max(maxCueEnd, typeof totalDurationSec === "number" ? totalDurationSec : 0).toFixed(2),
  );
  return { placedCues, totalSeconds };
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

function isCloudflareWorkerRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    process.env.CF_PAGES === "1" ||
    process.env.CLOUDFLARE === "1"
  );
}

function formatFromPath(absPath: string, sourceKind: "VIDEO" | "AUDIO"): string {
  const ext = path.extname(absPath).toLowerCase();
  const formats: Record<string, string> = {
    ".mp4": "mp4", ".m4v": "mp4", ".mov": "mov", ".m4a": "mp4", ".wav": "wav",
    ".mp3": "mp3", ".ogg": "ogg", ".webm": "webm", ".mkv": "matroska",
  };
  return formats[ext] ?? (sourceKind === "AUDIO" ? "audio" : "video");
}

function buildSilentWavStub(durationSec = 10): Buffer {
  const sampleRate = 16_000;
  const numSamples = Math.min(16_000 * 5, Math.max(1600, Math.round(durationSec * 160)));
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

async function probeMediaDurationSeconds(
  absPath: string,
  fallbackSec: number,
  signal?: AbortSignal,
): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "quiet", "-threads", "1", "-print_format", "json", "-show_format", absPath],
      { timeout: 15_000, signal },
    );
    const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
    const dur = Number(parsed.format?.duration);
    return Number.isFinite(dur) && dur > 0 ? dur : fallbackSec;
  } catch {
    return fallbackSec;
  }
}

export const DEFAULT_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MAX_SHORT_LINK_HOPS = 5;
const DEFAULT_SHORT_LINK_TIMEOUT_MS = 8000;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export function resolveLinkHeaders(url: string): {
  referer?: string;
  origin?: string;
  userAgent?: string;
} {
  const platform = detectLinkPlatform(url);
  if (platform === "Bilibili") {
    return {
      referer: "https://www.bilibili.com/",
      origin: "https://www.bilibili.com",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "RedNote") {
    return {
      referer: "https://www.xiaohongshu.com/",
      origin: "https://www.xiaohongshu.com",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "TikTok") {
    return {
      referer: "https://www.tiktok.com/",
      origin: "https://www.tiktok.com",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "Facebook") {
    return {
      referer: "https://www.facebook.com/",
      origin: "https://www.facebook.com",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "Instagram") {
    return {
      referer: "https://www.instagram.com/",
      origin: "https://www.instagram.com",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  return {};
}

export function buildCookieHeaderFromText(rawCookies?: string | null): string | undefined {
  const trimmed = rawCookies?.trim();
  if (!trimmed) return undefined;
  const lines = trimmed
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const netscapePairs: string[] = [];
  for (const line of lines) {
    if (line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length >= 7 && cols[5] && cols[6]) {
      netscapePairs.push(`${cols[5]}=${cols[6]}`);
    }
  }
  if (netscapePairs.length > 0) {
    return netscapePairs.join("; ");
  }
  const clean = trimmed.replace(/^cookie:\s*/i, "").replace(/[\r\n]+/g, "; ");
  return clean || undefined;
}

export type ResolveShortMediaUrlOptions = {
  cookieHeader?: string;
  cookiesText?: string | null;
  proxyUrl?: string | null;
  timeoutMs?: number;
  aiMock?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<string[]>;
  onLog?: (entry: LinkDownloadLogEntry) => void;
};

export function emitDownloadLog(
  onLog: ((entry: LinkDownloadLogEntry) => void) | undefined,
  level: LinkDownloadLogLevel,
  step: string,
  detail: string,
): void {
  if (!onLog) return;
  try {
    onLog({
      ts: new Date().toISOString(),
      level,
      step,
      detail: sanitizeDiagnosticText(detail),
    });
  } catch {
    // telemetry callback errors must never break downloads
  }
}

export const DEFAULT_TIKTOK_FALLBACK_API_URL = "https://www.tikwm.com/api/";
const MAX_TIKTOK_FALLBACK_BYTES = 500 * 1024 * 1024;
const TIKTOK_STREAM_ALLOWED_ROOTS = [
  "tiktok.com",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "tiktokcdn-in.com",
  "tiktokv.com",
  "tiktokv-us.com",
  "byteoversea.com",
  "ibytedtos.com",
  "ibyteimg.com",
  "muscdn.com",
  "tikwm.com",
  "akamaized.net",
  "cloudfront.net",
] as const;

const REDNOTE_STREAM_ALLOWED_ROOTS = [
  "xhscdn.com",
  "xiaohongshu.com",
  "xhslink.com",
  "akamaized.net",
  "cloudfront.net",
] as const;

export function getEnvCookiesSummary(
  envMap: Record<string, string | undefined> = process.env,
): Record<SpecificCookiePlatform, boolean> {
  const hasCombined = Boolean(
    envMap.MEDIA_COOKIES_B64?.trim() ||
      envMap.YTDLP_COOKIES_B64?.trim() ||
      envMap.YTDLP_COOKIES_PATH?.trim(),
  );
  return {
    youtube: Boolean(envMap.YOUTUBE_COOKIES_B64?.trim()) || hasCombined,
    tiktok: Boolean(envMap.TIKTOK_COOKIES_B64?.trim()) || hasCombined,
    bilibili: Boolean(envMap.BILIBILI_COOKIES_B64?.trim()) || hasCombined,
    rednote: Boolean(envMap.REDNOTE_COOKIES_B64?.trim()) || hasCombined,
  };
}

export function decodeEnvCookiesB64(rawValue: string | undefined, url: string): string {
  const trimmed = rawValue?.trim();
  if (!trimmed) return "";

  let decoded = "";
  if (
    /^#\s*(?:Netscape\s+)?HTTP Cookie File/i.test(trimmed) ||
    trimmed.includes("\t")
  ) {
    decoded = trimmed;
  } else {
    const compact = trimmed.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/_=-]+$/.test(compact)) {
      return "";
    }
    const buf = Buffer.from(compact, "base64");
    if (buf.byteLength === 0) return "";
    decoded = buf.toString("utf8");
  }

  if (!decoded || decoded.includes("\0")) return "";
  return normalizeCookiesToNetscape(decoded, url);
}

export function resolvePlatformEnvCookies(
  url: string,
  envMap: Record<string, string | undefined> = process.env,
): { cookiesText: string | null; cookiesPath: string | null } {
  const platform = detectCookiePlatformForUrl(url);
  const platformKey =
    platform === "youtube"
      ? envMap.YOUTUBE_COOKIES_B64
      : platform === "tiktok"
        ? envMap.TIKTOK_COOKIES_B64
        : platform === "bilibili"
          ? envMap.BILIBILI_COOKIES_B64
          : platform === "rednote"
            ? envMap.REDNOTE_COOKIES_B64
            : undefined;

  for (const candidate of [platformKey, envMap.MEDIA_COOKIES_B64, envMap.YTDLP_COOKIES_B64]) {
    const decoded = decodeEnvCookiesB64(candidate, url);
    if (decoded) {
      return { cookiesText: decoded, cookiesPath: null };
    }
  }

  const envPath = envMap.YTDLP_COOKIES_PATH?.trim();
  if (envPath) {
    return { cookiesText: null, cookiesPath: envPath };
  }

  return { cookiesText: null, cookiesPath: null };
}

export function resolveEffectiveMediaCookies(opts: {
  url: string;
  requestCookiesText?: string | null;
  dbCookiesText?: string | null;
  envMap?: Record<string, string | undefined>;
}): {
  cookiesText: string | null;
  cookiesPath: string | null;
  source: "request" | "db" | "env" | "none";
} {
  const reqRaw = opts.requestCookiesText?.trim();
  if (reqRaw) {
    const normalized = normalizeCookiesToNetscape(reqRaw, opts.url);
    if (normalized) {
      return { cookiesText: normalized, cookiesPath: null, source: "request" };
    }
  }

  const dbRaw = opts.dbCookiesText?.trim();
  if (dbRaw) {
    const normalized = normalizeCookiesToNetscape(dbRaw, opts.url);
    if (normalized) {
      return { cookiesText: normalized, cookiesPath: null, source: "db" };
    }
  }

  const envResolved = resolvePlatformEnvCookies(opts.url, opts.envMap ?? process.env);
  if (envResolved.cookiesText || envResolved.cookiesPath) {
    return { ...envResolved, source: "env" };
  }

  return { cookiesText: null, cookiesPath: null, source: "none" };
}

export function resolvePlatformProxyUrl(
  url: string,
  envMap: Record<string, string | undefined> = process.env,
): string | null {
  const platform = detectLinkPlatform(url);
  const candidates =
    platform === "TikTok"
      ? [envMap.TIKTOK_PROXY_URL, envMap.MEDIA_PROXY_URL, envMap.YTDLP_PROXY]
      : platform === "YouTube"
        ? [envMap.YOUTUBE_PROXY_URL, envMap.MEDIA_PROXY_URL, envMap.YTDLP_PROXY]
        : [envMap.MEDIA_PROXY_URL, envMap.YTDLP_PROXY];

  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed || /[\r\n\0\s]/.test(trimmed)) continue;
    try {
      const parsed = new URL(trimmed);
      if (
        parsed.protocol === "http:" ||
        parsed.protocol === "https:" ||
        parsed.protocol === "socks4:" ||
        parsed.protocol === "socks5:" ||
        parsed.protocol === "socks5h:"
      ) {
        return trimmed;
      }
    } catch {
      // ignore invalid proxy URL
    }
  }
  return null;
}

async function fetchViaHttpProxy(
  targetUrl: string,
  proxyUrl: string,
  init: RequestInit,
): Promise<Response> {
  const proxy = new URL(proxyUrl);
  const target = new URL(targetUrl);
  const method = (init.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = {};
  if (init.headers) {
    const h = new Headers(init.headers);
    h.forEach((v, k) => {
      headers[k] = v;
    });
  }
  const bodyBuf =
    typeof init.body === "string"
      ? Buffer.from(init.body, "utf8")
      : init.body instanceof Uint8Array
        ? Buffer.from(init.body)
        : undefined;
  if (bodyBuf && !headers["content-length"] && !headers["Content-Length"]) {
    headers["Content-Length"] = String(bodyBuf.byteLength);
  }
  const proxyAuth =
    proxy.username || proxy.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`
      : undefined;

  if (proxy.protocol.startsWith("socks")) {
    const curlArgs = [
      "-sS",
      "-i",
      "--max-redirs",
      "0",
      "--proxy",
      proxyUrl,
      "-X",
      method,
    ];
    for (const [k, v] of Object.entries(headers)) {
      curlArgs.push("-H", `${k}: ${v}`);
    }
    if (bodyBuf) {
      curlArgs.push("--data-binary", bodyBuf.toString("utf8"));
    }
    curlArgs.push(targetUrl);
    const { stdout } = await execFileAsync("curl", curlArgs, {
      encoding: "buffer",
      maxBuffer: 32 * 1024 * 1024,
      signal: init.signal ?? undefined,
    });
    const raw = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
    const sepIdx = raw.indexOf("\r\n\r\n");
    const headRaw = sepIdx >= 0 ? raw.subarray(0, sepIdx).toString("utf8") : raw.toString("utf8");
    const bodyOut = sepIdx >= 0 ? raw.subarray(sepIdx + 4) : Buffer.alloc(0);
    const statusBlocks = headRaw.split(/\r\n(?=HTTP\/)/);
    const lastHead = statusBlocks[statusBlocks.length - 1] ?? "";
    const headLines = lastHead.split("\r\n");
    const statusMatch = /^HTTP\/[0-9.]+\s+(\d{3})/.exec(headLines[0] ?? "");
    const status = statusMatch ? Number(statusMatch[1]) : 200;
    const respHeaders = new Headers();
    for (const line of headLines.slice(1)) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        respHeaders.append(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
      }
    }
    return new Response(bodyOut.byteLength > 0 ? new Uint8Array(bodyOut) : null, {
      status,
      headers: respHeaders,
    });
  }

  return await new Promise<Response>((resolve, reject) => {
    const proxyPort = Number(proxy.port) || (proxy.protocol === "https:" ? 443 : 80);
    const targetPort = Number(target.port) || (target.protocol === "https:" ? 443 : 80);

    const finishWithResponse = (res: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total <= MAX_TIKTOK_FALLBACK_BYTES + 1024 * 1024) {
          chunks.push(chunk);
        } else {
          res.destroy(new Error("Proxy response exceeded max allowed bytes"));
        }
      });
      res.on("end", () => {
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === "string") respHeaders.append(k, v);
          else if (Array.isArray(v)) {
            for (const item of v) respHeaders.append(k, item);
          }
        }
        const outBuf = Buffer.concat(chunks);
        const status = res.statusCode ?? 200;
        const bodyAllowed = status !== 204 && status !== 304 && !(status >= 300 && status < 400);
        resolve(
          new Response(bodyAllowed ? new Uint8Array(outBuf) : null, {
            status,
            headers: respHeaders,
          }),
        );
      });
      res.on("error", reject);
    };

    if (target.protocol === "http:" && proxy.protocol === "http:") {
      const reqHeaders: Record<string, string> = { ...headers, Host: target.host };
      if (proxyAuth) reqHeaders["Proxy-Authorization"] = proxyAuth;
      const req = http.request(
        {
          host: proxy.hostname,
          port: proxyPort,
          method,
          path: target.toString(),
          headers: reqHeaders,
          signal: init.signal ?? undefined,
        },
        finishWithResponse,
      );
      req.on("error", reject);
      if (bodyBuf) req.write(bodyBuf);
      req.end();
      return;
    }

    const socket =
      proxy.protocol === "https:"
        ? tls.connect({ host: proxy.hostname, port: proxyPort, servername: proxy.hostname })
        : net.connect({ host: proxy.hostname, port: proxyPort });

    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };
    const onAbort = () => fail(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
    if (init.signal) {
      if (init.signal.aborted) {
        onAbort();
        return;
      }
      init.signal.addEventListener("abort", onAbort, { once: true });
    }
    socket.on("error", fail);
    socket.once("connect", () => {
      const connectLines = [
        `CONNECT ${target.hostname}:${targetPort} HTTP/1.1`,
        `Host: ${target.hostname}:${targetPort}`,
      ];
      if (proxyAuth) connectLines.push(`Proxy-Authorization: ${proxyAuth}`);
      socket.write(`${connectLines.join("\r\n")}\r\n\r\n`);
    });
    let headBuf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      headBuf = Buffer.concat([headBuf, chunk]);
      const endIdx = headBuf.indexOf("\r\n\r\n");
      if (endIdx < 0) return;
      socket.off("data", onData);
      const statusLine = headBuf.subarray(0, endIdx).toString("utf8").split("\r\n")[0] ?? "";
      if (!/^HTTP\/[0-9.]+\s+200\b/.test(statusLine)) {
        fail(new Error(`Proxy CONNECT failed: ${statusLine}`));
        return;
      }
      const reqMod = target.protocol === "https:" ? https : http;
      const req = reqMod.request(
        target,
        {
          method,
          headers: { ...headers, Host: target.host },
          createConnection: () =>
            target.protocol === "https:"
              ? tls.connect({ socket, servername: target.hostname })
              : socket,
          signal: init.signal ?? undefined,
        },
        (res) => {
          settled = true;
          if (init.signal) init.signal.removeEventListener("abort", onAbort);
          finishWithResponse(res);
        },
      );
      req.on("error", fail);
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    };
    socket.on("data", onData);
  });
}

async function fetchWithOptionalProxy(
  url: string,
  init: RequestInit,
  opts: { proxyUrl?: string | null; fetchImpl?: typeof fetch },
): Promise<Response> {
  if (opts.fetchImpl) {
    return opts.fetchImpl(url, init);
  }
  const proxyUrl = opts.proxyUrl?.trim();
  if (proxyUrl) {
    return fetchViaHttpProxy(url, proxyUrl, init);
  }
  return fetch(url, init);
}

async function assertSafeResolvedHostname(
  targetUrl: string,
  lookupImpl?: (hostname: string) => Promise<string[]>,
  shouldCheckDns = true,
): Promise<void> {
  if (!isSafeExternalHttpUrl(targetUrl)) {
    throw new ApiError("LINK_UNREACHABLE", "Blocked unsafe redirect target.");
  }
  if (!shouldCheckDns && !lookupImpl) return;

  let hostname: string;
  try {
    hostname = new URL(targetUrl).hostname;
  } catch {
    throw new ApiError("LINK_UNREACHABLE", "Blocked invalid redirect target.");
  }
  if (isPrivateOrReservedHost(hostname)) {
    throw new ApiError("LINK_UNREACHABLE", "Blocked unsafe redirect target.");
  }

  try {
    const addrs = lookupImpl
      ? await lookupImpl(hostname)
      : (await dns.lookup(hostname, { all: true })).map((r) => r.address);
    if (addrs.some((addr) => isPrivateOrReservedHost(addr))) {
      throw new ApiError("LINK_UNREACHABLE", "Blocked unsafe redirect target.");
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // Ignore transient DNS lookup failures here; fetch() will fail/timeout and fall back safely
  }
}

export function isSafeCobaltHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      isSafeExternalHttpUrl(rawUrl) &&
      !isUnsafeOpenAiCompatHostname(parsed.hostname)
    );
  } catch {
    return false;
  }
}

async function fetchPinnedCobaltStream(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  return fetchWithPublicDnsPinning(
    input,
    { ...init, redirect: "manual" },
    { streamResponse: true },
  );
}

export async function resolveShortMediaUrl(
  rawUrl: string,
  options: ResolveShortMediaUrlOptions = {},
): Promise<string> {
  if (!isAllowedSourceUrl(rawUrl) || !isSafeExternalHttpUrl(rawUrl)) {
    throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
  }

  if (!isShortMediaUrl(rawUrl)) {
    return canonicalizeMediaUrl(rawUrl);
  }

  if (options.aiMock && !options.fetchImpl) {
    return canonicalizeMediaUrl(rawUrl);
  }

  emitDownloadLog(options.onLog, "info", "resolve", `Expanding short link (${new URL(rawUrl).hostname})...`);

  const shouldCheckDns = !options.fetchImpl || Boolean(options.lookupImpl);
  const effectiveProxyUrl = options.fetchImpl
    ? null
    : options.proxyUrl?.trim() || resolvePlatformProxyUrl(rawUrl);
  const timeoutMs = Math.max(250, Math.min(20_000, options.timeoutMs ?? DEFAULT_SHORT_LINK_TIMEOUT_MS));
  const effectiveCookieHeader =
    options.cookieHeader?.trim() || buildCookieHeaderFromText(options.cookiesText);
  const sourcePlatform = detectLinkPlatform(rawUrl);

  const timeoutController = new AbortController();
  const timer = setTimeout(() => {
    timeoutController.abort(new DOMException("Short link resolution timed out", "TimeoutError"));
  }, timeoutMs);
  const onExternalAbort = () => {
    timeoutController.abort(options.signal?.reason ?? new DOMException("Aborted", "AbortError"));
  };
  if (options.signal) {
    if (options.signal.aborted) onExternalAbort();
    else options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  let currentUrl = rawUrl;
  let hops = 0;

  try {
    for (let step = 0; step <= MAX_SHORT_LINK_HOPS; step += 1) {
      await assertSafeResolvedHostname(currentUrl, options.lookupImpl, shouldCheckDns);

      const headers: Record<string, string> = {
        "User-Agent": DEFAULT_BROWSER_USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9,zh-CN;q=0.8",
      };
      const stepHeaders = resolveLinkHeaders(currentUrl);
      const originHeaders = resolveLinkHeaders(rawUrl);
      const referer = stepHeaders.referer ?? originHeaders.referer;
      if (referer) headers.Referer = referer;
      if (effectiveCookieHeader && detectLinkPlatform(currentUrl) === sourcePlatform) {
        headers.Cookie = effectiveCookieHeader;
      }

      const res = await fetchWithOptionalProxy(
        currentUrl,
        {
          method: "GET",
          redirect: "manual",
          headers,
          signal: timeoutController.signal,
        },
        { proxyUrl: effectiveProxyUrl, fetchImpl: options.fetchImpl },
      );
      await res.body?.cancel?.().catch(() => {});

      if (REDIRECT_STATUS_CODES.has(res.status)) {
        const location = res.headers.get("location")?.trim();
        if (!location) {
          break;
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          throw new ApiError("LINK_UNREACHABLE", "Blocked invalid redirect target.");
        }

        await assertSafeResolvedHostname(nextUrl, options.lookupImpl, shouldCheckDns);

        if (hops >= MAX_SHORT_LINK_HOPS) {
          return rawUrl;
        }

        currentUrl = nextUrl;
        hops += 1;
        continue;
      }

      // Non-redirect response (200 challenge page, 403, etc.)
      if (hops === 0) {
        return rawUrl;
      }

      const finalHost = new URL(currentUrl).hostname;
      if (!isAllowedResolvedMediaHost(finalHost)) {
        throw new ApiError(
          "LINK_UNREACHABLE",
          "Short link redirected outside allowed video platforms.",
        );
      }
      const canonical = canonicalizeMediaUrl(currentUrl);
      emitDownloadLog(options.onLog, "ok", "resolve", `Expanded to ${new URL(canonical).hostname} (${hops} hop${hops > 1 ? "s" : ""})`);
      return canonical;
    }

    if (hops > 0) {
      const finalHost = new URL(currentUrl).hostname;
      if (!isAllowedResolvedMediaHost(finalHost)) {
        throw new ApiError(
          "LINK_UNREACHABLE",
          "Short link redirected outside allowed video platforms.",
        );
      }
      return isShortMediaUrl(currentUrl) ? rawUrl : canonicalizeMediaUrl(currentUrl);
    }

    return rawUrl;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (options.signal?.aborted) throw err;

    if (hops > 0 && !isShortMediaUrl(currentUrl)) {
      try {
        if (isAllowedResolvedMediaHost(new URL(currentUrl).hostname)) {
          return canonicalizeMediaUrl(currentUrl);
        }
      } catch {
        // ignore parse failure
      }
    }
    return rawUrl;
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export type LinkErrorReason =
  | "BOT_CHECK"
  | "PO_TOKEN_REQUIRED"
  | "AGE_RESTRICTED"
  | "FORMAT_UNAVAILABLE"
  | "GEO_BLOCKED"
  | "NETWORK_TIMEOUT"
  | "AUTH_REQUIRED"
  | "UNSUPPORTED_URL"
  | "BINARY_MISSING"
  | "UNKNOWN";

export function classifyLinkErrorReason(stderr: string, isEnoentErr = false): LinkErrorReason {
  if (isEnoentErr) return "BINARY_MISSING";
  const text = stderr ?? "";
  if (/po[_\s-]?token|gvs\s*po|proof of origin|requires a po token/i.test(text)) {
    return "PO_TOKEN_REQUIRED";
  }
  if (/age[- ]restricted|confirm your age|sign in to confirm your age|inappropriate for some users/i.test(text)) {
    return "AGE_RESTRICTED";
  }
  if (
    /not available in your country|geo[- ]?(?:block|restrict)|uploader has not made this video available|blocked in your country|area.?limit/i.test(
      text,
    )
  ) {
    return "GEO_BLOCKED";
  }
  if (/requested format is not available|no video formats|only images are available|formats? (?:are )?not available/i.test(text)) {
    return "FORMAT_UNAVAILABLE";
  }
  if (
    /timed?\s*out|etimedout|econnreset|econnrefused|enotfound|socket hang up|read timed out|connection reset|unable to download webpage|tls|ssl|stream stalled|throttl/i.test(
      text,
    )
  ) {
    return "NETWORK_TIMEOUT";
  }
  if (
    /not a bot|confirm you'?re not a bot|captcha|anti-?bot|waf|403|429|412|forbidden|blocked|access denied|http error 403/i.test(
      text,
    )
  ) {
    return "BOT_CHECK";
  }
  if (/sign in|login required|requires login|cookies|private video|members[- ]only|need login|10103/i.test(text)) {
    return "AUTH_REQUIRED";
  }
  if (/unsupported url|unable to extract|extractor error|video unavailable|has been removed|does not exist/i.test(text)) {
    return "UNSUPPORTED_URL";
  }
  return "UNKNOWN";
}

export function classifyLinkDownloadError(opts: {
  url: string;
  stderr: string;
  hasCookies: boolean;
  isEnoentErr?: boolean;
}): ApiError {
  const platform = detectLinkPlatform(opts.url);
  const stderr = opts.stderr ?? "";
  const reason = classifyLinkErrorReason(stderr, opts.isEnoentErr);
  const details = { reason, platform };

  if (reason === "BINARY_MISSING") {
    return new ApiError(
      "LINK_UNREACHABLE",
      "Video link downloader (yt-dlp) is unavailable on this server — please upload the MP4 file directly via 'Upload file'.",
      details,
    );
  }

  if (reason === "PO_TOKEN_REQUIRED") {
    return new ApiError(
      "LINK_IP_BLOCKED",
      "YouTube requested a PO Token (GVS proof-of-origin) from this server IP — add fresh YouTube cookies in 'Browse & Login / Cookies', configure COBALT_API_URL, or upload the MP4 via 'Upload file'.",
      details,
    );
  }

  if (reason === "AGE_RESTRICTED") {
    return new ApiError(
      "LINK_IP_BLOCKED",
      `This ${platform === "Other" ? "video" : `${platform} video`} is age-restricted and requires signed-in session cookies in 'Browse & Login / Cookies', or upload the MP4 directly via 'Upload file'.`,
      details,
    );
  }

  if (reason === "GEO_BLOCKED") {
    return new ApiError(
      "LINK_IP_BLOCKED",
      `This ${platform === "Other" ? "video" : `${platform} video`} is geo-blocked in the server's region — configure a regional proxy or upload the MP4 directly via 'Upload file'.`,
      details,
    );
  }

  if (reason === "FORMAT_UNAVAILABLE") {
    return new ApiError(
      "LINK_UNREACHABLE",
      `No downloadable video/audio format was returned by ${platform === "Other" ? "this link" : platform} (photo post, live stream, or restricted stream) — upload the MP4 directly via 'Upload file'.`,
      details,
    );
  }

  if (reason === "NETWORK_TIMEOUT") {
    return new ApiError(
      "LINK_UNREACHABLE",
      `Connection to ${platform === "Other" ? "the video host" : platform} timed out or stalled mid-stream — click Retry or upload the MP4 directly via 'Upload file'.`,
      details,
    );
  }

  if (platform === "RedNote") {
    if (!opts.hasCookies) {
      return new ApiError(
        reason === "BOT_CHECK" ? "LINK_IP_BLOCKED" : "LINK_UNREACHABLE",
        "RedNote requires session cookies — open 'Browse & Login / Cookies' above and paste your Cookie header or upload cookies.txt.",
        details,
      );
    }
    if (reason === "BOT_CHECK") {
      return new ApiError(
        "LINK_IP_BLOCKED",
        "RedNote blocked this request (anti-bot / 403) — refresh your a1/web_session cookies in 'Browse & Login / Cookies' or upload the MP4 directly via 'Upload file'.",
        details,
      );
    }
    return new ApiError(
      "LINK_UNREACHABLE",
      "Could not extract that RedNote video — refresh your RedNote cookies in 'Browse & Login / Cookies' or upload the MP4 directly via 'Upload file'.",
      details,
    );
  }

  if (platform === "TikTok") {
    return new ApiError(
      "LINK_IP_BLOCKED",
      reason === "BOT_CHECK"
        ? "TikTok rejected this request (anti-bot / 403) on the server IP — refresh TikTok cookies in 'Browse & Login / Cookies' or upload the MP4 directly via 'Upload file'."
        : "TikTok could not be downloaded cleanly from this server — upload the MP4 directly via 'Upload file'.",
      details,
    );
  }

  if (platform === "Bilibili") {
    if (!opts.hasCookies && (reason === "BOT_CHECK" || reason === "AUTH_REQUIRED")) {
      return new ApiError(
        "LINK_IP_BLOCKED",
        "Bilibili blocked this request or requires SESSDATA cookies — open 'Browse & Login / Cookies' above and paste your Cookie header, or upload the MP4 directly via 'Upload file'.",
        details,
      );
    }
    if (reason === "BOT_CHECK") {
      return new ApiError(
        "LINK_IP_BLOCKED",
        "Bilibili triggered an anti-bot check (403/412) on this server IP — refresh your SESSDATA cookie or upload the MP4 directly via 'Upload file'.",
        details,
      );
    }
  }

  if (reason === "BOT_CHECK" || reason === "AUTH_REQUIRED") {
    return new ApiError(
      "LINK_IP_BLOCKED",
      `${platform === "Other" ? "This site" : platform} triggered a bot-check or sign-in gate (${reason}) — add fresh cookies in 'Browse & Login / Cookies' or upload the MP4 directly via 'Upload file'.`,
      details,
    );
  }

  if (reason === "UNSUPPORTED_URL") {
    return new ApiError(
      "LINK_UNREACHABLE",
      `Could not extract video from this ${platform === "Other" ? "" : `${platform} `}link — paste the full canonical video URL or upload the MP4 directly via 'Upload file'.`,
      details,
    );
  }

  return new ApiError(
    "LINK_UNREACHABLE",
    `Could not download that ${platform === "Other" ? "" : `${platform} `}link (${reason}). Please upload the MP4 directly via 'Upload file'.`,
    details,
  );
}

export function normalizeCookiesToNetscape(rawCookies: string, url: string): string {
  return normalizeCookiePayloadForPlatform(rawCookies, url);
}

export const DEFAULT_MAX_LINK_DOWNLOAD_BYTES = 180 * 1024 * 1024;
export const MAX_LINK_VIDEO_HEIGHT = 720;

export function maxLinkDownloadBytes(
  envMap: Record<string, string | undefined> = process.env,
): number {
  const raw = envMap.MAX_LINK_DOWNLOAD_BYTES?.trim();
  if (!raw) return DEFAULT_MAX_LINK_DOWNLOAD_BYTES;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_LINK_DOWNLOAD_BYTES;
}

export const YOUTUBE_VIDEO_FORMAT_CASCADE =
  "bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=720][vcodec^=avc1]+ba/bv*[height<=720]+ba/b[height<=720]";
export const YOUTUBE_RELAXED_FORMAT_SELECTOR = "bv*[height<=720]+ba/b[height<=720]";

export function resolveYtDlpBinary(
  envMap: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
  homeDir = os.homedir(),
): string {
  const custom = envMap.YTDLP_BIN?.trim();
  if (custom && existsSync(custom)) {
    return custom;
  }
  const binName = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
  const candidates = [
    path.resolve(cwd, "bin", binName),
    path.resolve(cwd, "..", "bin", binName),
    path.resolve(cwd, "..", "..", "bin", binName),
    path.join(homeDir, ".local", "bin", binName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return "yt-dlp";
}

export function buildYtDlpExecEnv(
  envMap: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
  homeDir = os.homedir(),
): Record<string, string | undefined> {
  const extraDirs = [
    path.resolve(cwd, "bin"),
    path.resolve(cwd, "..", "bin"),
    path.resolve(cwd, "..", "..", "bin"),
    path.join(homeDir, ".local", "bin"),
    path.dirname(process.execPath),
  ];
  const existing = (envMap.PATH ?? "").split(path.delimiter).filter(Boolean);
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const dir of [...extraDirs, ...existing]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    deduped.push(dir);
  }
  return {
    ...envMap,
    PATH: deduped.join(path.delimiter),
  };
}

export function isRemoteComponentsEnabled(
  explicitFlag?: boolean,
  envMap: Record<string, string | undefined> = process.env,
): boolean {
  if (explicitFlag === false) return false;
  const raw = String(envMap.YTDLP_REMOTE_COMPONENTS ?? "").trim().toLowerCase();
  if (raw === "0" || raw === "false" || raw === "no" || raw === "none" || raw === "off") {
    return false;
  }
  return true;
}

export function stripRemoteComponentsArgs(args: string[]): string[] | null {
  const idx = args.indexOf("--remote-components");
  if (idx < 0) return null;
  const next = [...args];
  next.splice(idx, idx + 1 < next.length ? 2 : 1);
  return next;
}

export function isRemoteComponentsFailure(diagnostic: string): boolean {
  const text = diagnostic ?? "";
  if (
    /(?:no such option|unrecognized arguments?|unknown option)\s*:?\s*--remote-components/i.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /remote[-_\s]?components?/i.test(text) &&
    /(?:error|fail|unable|cannot|could not|timed?\s*out|offline|unavailable|unsupported|unrecognized|no such|refused|reset|http error|403|404|429|5\d\d)/i.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /\bejs(?::github)?\b/i.test(text) &&
    /(?:error|fail|unable|cannot|could not|timed?\s*out|offline|connection|enotfound|ssl|tls|http error|403|404|429|5\d\d)/i.test(
      text,
    )
  ) {
    return true;
  }
  if (/(?:github\.com|raw\.githubusercontent\.com|api\.github\.com)\/yt-dlp\/ejs/i.test(text)) {
    return true;
  }
  return false;
}

function extractPlayerClient(args: string[]): string {
  const eaIdx = args.indexOf("--extractor-args");
  const extractorArg = eaIdx >= 0 ? args[eaIdx + 1] ?? "" : "";
  const match = /player_client=([^\s]+)/.exec(extractorArg);
  return match?.[1] ?? "";
}

export function isRestrictedYouTubeClient(args: string[]): boolean {
  const client = extractPlayerClient(args);
  return /(?:^|,)(?:mweb|tv_embedded)(?:,|$)/i.test(client);
}

export function replaceYtDlpFormatSelector(
  args: string[],
  nextSelector: string,
): string[] | null {
  const fIdx = args.indexOf("-f");
  if (fIdx < 0 || fIdx + 1 >= args.length) return null;
  if (args[fIdx + 1] === nextSelector) return null;
  const next = [...args];
  next[fIdx + 1] = nextSelector;
  return next;
}

function isFormatUnavailableDiagnostic(diagnostic: string): boolean {
  return (
    /requested format is not available/i.test(diagnostic) ||
    classifyLinkErrorReason(diagnostic) === "FORMAT_UNAVAILABLE"
  );
}

export const TIKTOK_VIDEO_FORMAT_SELECTOR = "b[ext=mp4][vcodec^=avc1]/b[ext=mp4]/b";
export const DEFAULT_YTDLP_THROTTLE_MIN_KIB_PER_SEC = 35;
export const DEFAULT_YTDLP_THROTTLE_WINDOW_MS = 15_000;

export function hasAria2cBinary(
  pathEnv: string | undefined = buildYtDlpExecEnv().PATH,
  existsImpl: (p: string) => boolean = existsSync,
): boolean {
  const binName = process.platform === "win32" ? "aria2c.exe" : "aria2c";
  const dirs = (pathEnv ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    if (existsImpl(path.join(dir, binName))) {
      return true;
    }
  }
  return false;
}

export function buildYtDlpAttempts(opts: {
  url: string;
  outAbsPath: string;
  includeVideo?: boolean;
  cookiesPath?: string | null;
  proxy?: string | null;
  remoteComponents?: boolean;
  aria2cAvailable?: boolean;
}): string[][] {
  const platform = detectLinkPlatform(opts.url);

  const baseFormatArgs =
    platform === "YouTube"
      ? opts.includeVideo
        ? ["-f", YOUTUBE_VIDEO_FORMAT_CASCADE, "--merge-output-format", "mp4"]
        : ["-f", "bestaudio/best"]
      : platform === "Bilibili"
        ? opts.includeVideo
          ? ["-f", "bv*[height<=720]+ba/b[height<=720]", "--merge-output-format", "mp4"]
          : ["-f", "bestaudio/best"]
        : platform === "TikTok"
          ? opts.includeVideo
            ? ["-f", TIKTOK_VIDEO_FORMAT_SELECTOR]
            : ["-f", "bestaudio/best"]
          : opts.includeVideo
            ? [
                "-f",
                "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]",
                "--merge-output-format",
                "mp4",
              ]
            : ["-f", "bestaudio/best"];

  const sharedNetworkArgs = [
    "--max-filesize",
    `${maxLinkDownloadBytes()}B`,
    "--force-ipv4",
    "--no-check-certificates",
    "--geo-bypass",
    "--retries",
    "10",
    "--fragment-retries",
    "10",
    "--socket-timeout",
    "30",
    "--no-playlist",
    "--newline",
    "--progress",
  ];

  const proxyAndHeaderArgs: string[] = [];
  if (opts.proxy?.trim()) {
    proxyAndHeaderArgs.push("--proxy", opts.proxy.trim());
  }

  const headers = resolveLinkHeaders(opts.url);
  if (headers.referer) {
    proxyAndHeaderArgs.push("--referer", headers.referer);
    proxyAndHeaderArgs.push("--add-header", `Referer:${headers.referer}`);
  }
  if (headers.userAgent) {
    proxyAndHeaderArgs.push("--user-agent", headers.userAgent);
  }

  const cookieArgs: string[] = opts.cookiesPath?.trim()
    ? ["--cookies", opts.cookiesPath.trim()]
    : [];

  const commonTail = ["--max-filesize", "1G", "-o", opts.outAbsPath, "--", opts.url];

  // YouTube multi-client waterfall:
  // (1) cookieless tv_embedded -> (2) cookieless ios,android_vr ->
  // (3) cookie-auth mweb,tv_embedded -> (4) cookie-auth web
  if (platform === "YouTube") {
    const ytPerfArgs = ["--concurrent-fragments", "4"];
    const ytSolverArgs = isRemoteComponentsEnabled(opts.remoteComponents)
      ? ["--js-runtimes", "node", "--remote-components", "ejs:github"]
      : ["--js-runtimes", "node"];

    const attempts: string[][] = [
      [
        ...sharedNetworkArgs,
        ...ytPerfArgs,
        ...ytSolverArgs,
        "--extractor-args",
        "youtube:player_client=tv_embedded",
        ...proxyAndHeaderArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
      [
        ...sharedNetworkArgs,
        ...ytPerfArgs,
        ...ytSolverArgs,
        "--extractor-args",
        "youtube:player_client=ios,android_vr",
        ...proxyAndHeaderArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
    ];

    if (cookieArgs.length > 0) {
      attempts.push(
        [
          ...sharedNetworkArgs,
          ...ytPerfArgs,
          ...ytSolverArgs,
          "--extractor-args",
          "youtube:player_client=mweb,tv_embedded",
          ...cookieArgs,
          ...proxyAndHeaderArgs,
          ...baseFormatArgs,
          ...commonTail,
        ],
        [
          ...sharedNetworkArgs,
          ...ytPerfArgs,
          ...ytSolverArgs,
          "--impersonate",
          "chrome",
          "--extractor-args",
          "youtube:player_client=web",
          ...cookieArgs,
          ...proxyAndHeaderArgs,
          ...baseFormatArgs,
          ...commonTail,
        ],
      );
    }

    return attempts;
  }

  const extraAuthArgs = [...cookieArgs, ...proxyAndHeaderArgs];

  if (platform === "TikTok") {
    const useAria2c = opts.aria2cAvailable ?? hasAria2cBinary();
    const tiktokAriaArgs = useAria2c
      ? ["--downloader", "aria2c", "--downloader-args", "aria2c:-x 16 -s 16 -k 1M"]
      : [];
    return [
      [
        ...sharedNetworkArgs,
        "--impersonate",
        "chrome",
        "--extractor-args",
        "tiktok:api_hostname=api22-normal-c-useast2a.tiktokv.com,api16-normal-c-useast1a.tiktokv.com",
        ...tiktokAriaArgs,
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
      [
        ...sharedNetworkArgs,
        "--impersonate",
        "chrome",
        ...tiktokAriaArgs,
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
      [
        ...sharedNetworkArgs,
        ...tiktokAriaArgs,
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
    ];
  }

  return [
    [
      ...sharedNetworkArgs,
      "--impersonate",
      "chrome",
      ...extraAuthArgs,
      ...baseFormatArgs,
      ...commonTail,
    ],
    [
      ...sharedNetworkArgs,
      ...extraAuthArgs,
      ...baseFormatArgs,
      ...commonTail,
    ],
  ];
}

export function shouldRetryCookielessPublic(opts: {
  url: string;
  stderr: string;
  hasCookies: boolean;
  isEnoentErr: boolean;
}): boolean {
  if (!opts.hasCookies || opts.isEnoentErr) return false;
  const platform = detectLinkPlatform(opts.url);
  // YouTube cascade already executes cookieless tv_embedded + ios,android_vr first
  if (platform === "YouTube") return false;
  const msg = opts.stderr.toLowerCase();
  if (
    /403|forbidden|bot|not a bot|sign in|login|cookie|captcha|verify|blocked|unauthorized|invalid|expired|429|412|unable to extract/i.test(
      msg,
    )
  ) {
    return true;
  }
  return platform === "TikTok";
}

function describeYtDlpAttempt(url: string, args: string[], index: number, total: number): string {
  const platform = detectLinkPlatform(url);
  const hasCookies = args.includes("--cookies");
  const client = extractPlayerClient(args);
  if (platform === "YouTube" && client) {
    return `[${index + 1}/${total}] Trying YouTube client=${client} (${hasCookies ? "with cookies" : "cookieless"})...`;
  }
  const hasImpersonate = args.includes("--impersonate");
  return `[${index + 1}/${total}] Trying ${platform} yt-dlp${hasImpersonate ? " (--impersonate chrome)" : ""}${hasCookies ? " (with cookies)" : " (cookieless)"}...`;
}

export type ParsedYtDlpProgress = {
  percent: number;
  percentLabel: string;
  size: string | null;
  speed: string | null;
  eta: string | null;
  formatted: string;
};

export function parseYtDlpProgressLine(line: string): ParsedYtDlpProgress | null {
  const clean = line.trim();
  if (!clean.includes("[download]")) return null;
  const match = clean.match(
    /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(~\s*[^\s]+|[^\s]+)(?:\s+in\s+[^\s]+)?(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/i,
  );
  if (!match) return null;
  const pct = Number.parseFloat(match[1]!);
  if (!Number.isFinite(pct)) return null;
  const percentLabel = `${match[1]!}%`;
  const normalizedSize = match[2] ? match[2].replace(/^~\s+/, "~") : "";
  const size = normalizedSize && !/unknown/i.test(normalizedSize) ? normalizedSize : null;
  const speed = match[3] && !/unknown/i.test(match[3]) ? match[3] : null;
  const rawEta = match[4] && !/unknown/i.test(match[4]) ? match[4] : null;
  const eta = rawEta ?? (pct >= 100 ? "00:00" : null);

  const parts = [`Download ${percentLabel}${size ? ` of ${size}` : ""}`];
  if (speed) parts.push(speed);
  if (eta) parts.push(`ETA ${eta}`);
  return {
    percent: Math.min(100, Math.max(0, pct)),
    percentLabel,
    size,
    speed,
    eta,
    formatted: parts.join(" · "),
  };
}

export function parseYtDlpSpeedKibPerSec(speed: string | null | undefined): number | null {
  if (!speed) return null;
  const match = /^\s*~?\s*(\d+(?:\.\d+)?)\s*(B|Ki?B|Mi?B|Gi?B)\/s\s*$/i.exec(speed);
  if (!match) return null;
  const value = Number.parseFloat(match[1]!);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = match[2]!.toLowerCase();
  switch (unit) {
    case "b":
      return value / 1024;
    case "kb":
      return (value * 1000) / 1024;
    case "kib":
      return value;
    case "mb":
      return (value * 1000 * 1000) / 1024;
    case "mib":
      return value * 1024;
    case "gb":
      return (value * 1000 * 1000 * 1000) / 1024;
    case "gib":
      return value * 1024 * 1024;
    default:
      return null;
  }
}

export type YtDlpThrottleGuardOptions = {
  minSpeedKibPerSec: number;
  windowMs: number;
};

export function createYtDlpThrottleTracker(opts?: Partial<YtDlpThrottleGuardOptions>): {
  observe: (
    progress: Pick<ParsedYtDlpProgress, "percent" | "speed">,
    nowMs?: number,
  ) => {
    throttled: boolean;
    speedKibPerSec: number | null;
    lowSpeedElapsedMs: number;
    isLowSpeed: boolean;
  };
  reset: () => void;
} {
  const minSpeed = opts?.minSpeedKibPerSec ?? DEFAULT_YTDLP_THROTTLE_MIN_KIB_PER_SEC;
  const windowMs = opts?.windowMs ?? DEFAULT_YTDLP_THROTTLE_WINDOW_MS;
  let progressStarted = false;
  let lowSpeedSinceMs: number | null = null;

  return {
    observe(progress, nowMs = Date.now()) {
      if (progress.percent >= 100) {
        lowSpeedSinceMs = null;
        return { throttled: false, speedKibPerSec: null, lowSpeedElapsedMs: 0, isLowSpeed: false };
      }
      progressStarted = true;
      const speedKib = parseYtDlpSpeedKibPerSec(progress.speed);
      if (speedKib === null) {
        return {
          throttled: false,
          speedKibPerSec: null,
          lowSpeedElapsedMs: lowSpeedSinceMs === null ? 0 : Math.max(0, nowMs - lowSpeedSinceMs),
          isLowSpeed: lowSpeedSinceMs !== null,
        };
      }
      if (speedKib >= minSpeed) {
        lowSpeedSinceMs = null;
        return { throttled: false, speedKibPerSec: speedKib, lowSpeedElapsedMs: 0, isLowSpeed: false };
      }
      if (!progressStarted) {
        return { throttled: false, speedKibPerSec: speedKib, lowSpeedElapsedMs: 0, isLowSpeed: false };
      }
      if (lowSpeedSinceMs === null) {
        lowSpeedSinceMs = nowMs;
      }
      const elapsed = Math.max(0, nowMs - lowSpeedSinceMs);
      return {
        throttled: elapsed > windowMs,
        speedKibPerSec: speedKib,
        lowSpeedElapsedMs: elapsed,
        isLowSpeed: true,
      };
    },
    reset() {
      progressStarted = false;
      lowSpeedSinceMs = null;
    },
  };
}

export async function spawnYtDlpStreaming(
  file: string,
  args: string[],
  execOpts: {
    timeout: number;
    signal?: AbortSignal;
    throttleGuard?: YtDlpThrottleGuardOptions;
    onLog?: (entry: LinkDownloadLogEntry) => void;
    onProgress?: (progress: ParsedYtDlpProgress) => void;
  },
): Promise<void> {
  if (execOpts.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  return new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, {
      env: { ...process.env, ...buildYtDlpExecEnv() },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;
    let stderrTail = "";
    let stdoutPending = "";
    let stderrPending = "";
    let lastProgressEmitAt = 0;
    let lastEmittedPct = -1;
    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    let killEscalationTimer: ReturnType<typeof setTimeout> | null = null;
    const throttleTracker = execOpts.throttleGuard
      ? createYtDlpThrottleTracker(execOpts.throttleGuard)
      : null;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (throttleTimer) {
        clearTimeout(throttleTimer);
        throttleTimer = null;
      }
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = null;
      }
      execOpts.signal?.removeEventListener("abort", onAbort);
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const abortForThrottle = (reasonDetail: string) => {
      if (settled) return;
      const msg = `[ETHROTTLED] ${reasonDetail}`;
      stderrTail = (stderrTail + (stderrTail ? "\n" : "") + msg).slice(-64_000);
      emitDownloadLog(execOpts.onLog, "warn", "yt-dlp", reasonDetail);
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      killEscalationTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 400);
      killEscalationTimer.unref?.();
      const throttleErr = Object.assign(new Error(reasonDetail), {
        code: "ETHROTTLED",
        stderr: stderrTail,
      });
      fail(throttleErr);
    };

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      // Do not leave a child running if it ignores SIGTERM (common with stuck
      // network reads in yt-dlp). Escalate promptly and make the parent settle.
      killEscalationTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 400);
      killEscalationTimer.unref?.();
      fail(new DOMException("Aborted", "AbortError"));
    };

    execOpts.signal?.addEventListener("abort", onAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      const timeoutErr = Object.assign(new Error(`yt-dlp timed out after ${execOpts.timeout}ms`), {
        code: "ETIMEDOUT",
        stderr: stderrTail,
      });
      fail(timeoutErr);
    }, execOpts.timeout);

    const handleLine = (line: string) => {
      const parsed = parseYtDlpProgressLine(line);
      if (parsed) {
        const now = Date.now();
        if (throttleTracker && execOpts.throttleGuard) {
          const guardState = throttleTracker.observe(parsed, now);
          if (guardState.throttled) {
            const minKib = execOpts.throttleGuard.minSpeedKibPerSec;
            const winSec = Math.round(execOpts.throttleGuard.windowMs / 1000);
            abortForThrottle(
              `Aborted throttled yt-dlp attempt (speed ${parsed.speed ?? "unknown"} stayed below ${minKib} KiB/s for >${winSec}s).`,
            );
            return;
          }
          if (guardState.isLowSpeed && !throttleTimer) {
            const minKib = execOpts.throttleGuard.minSpeedKibPerSec;
            const winSec = Math.round(execOpts.throttleGuard.windowMs / 1000);
            throttleTimer = setTimeout(() => {
              throttleTimer = null;
              abortForThrottle(
                `Aborted stalled/throttled yt-dlp attempt (speed stayed below ${minKib} KiB/s for >${winSec}s).`,
              );
            }, execOpts.throttleGuard.windowMs + 50);
            throttleTimer.unref?.();
          } else if (!guardState.isLowSpeed && throttleTimer) {
            clearTimeout(throttleTimer);
            throttleTimer = null;
          }
        }
        const pctDelta = Math.abs(parsed.percent - lastEmittedPct);
        if (
          parsed.percent >= 100 ||
          lastEmittedPct < 0 ||
          now - lastProgressEmitAt >= 1200 ||
          pctDelta >= 5
        ) {
          lastProgressEmitAt = now;
          lastEmittedPct = parsed.percent;
          execOpts.onProgress?.(parsed);
          emitDownloadLog(execOpts.onLog, "info", "yt-dlp", parsed.formatted);
        }
        return;
      }
      if (/^\[Merger\]/i.test(line.trim())) {
        emitDownloadLog(execOpts.onLog, "info", "yt-dlp", "Merging video & audio streams into MP4…");
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutPending += chunk.toString("utf8");
      const lines = stdoutPending.split(/\r?\n|\r/);
      stdoutPending = lines.pop() ?? "";
      for (const l of lines) {
        if (l.trim()) handleLine(l);
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderrTail = (stderrTail + text).slice(-64_000);
      stderrPending += text;
      const lines = stderrPending.split(/\r?\n|\r/);
      stderrPending = lines.pop() ?? "";
      for (const l of lines) {
        if (l.trim()) handleLine(l);
      }
    });

    child.on("error", (err) => {
      const wrapped = Object.assign(err, { stderr: stderrTail });
      fail(wrapped);
    });

    child.on("close", (code) => {
      if (stdoutPending.trim()) handleLine(stdoutPending);
      if (stderrPending.trim()) handleLine(stderrPending);
      if (settled) return;
      if (code === 0) {
        succeed();
        return;
      }
      const exitErr = Object.assign(
        new Error(`yt-dlp exited with code ${code ?? "null"}`),
        { code: code ?? 1, stderr: stderrTail },
      );
      fail(exitErr);
    });
  });
}

export async function executeYtDlpWithCookieFallback(opts: {
  url: string;
  outAbsPath: string;
  includeVideo?: boolean;
  cookiesPath?: string | null;
  proxy?: string | null;
  remoteComponents?: boolean;
  throttleGuard?: YtDlpThrottleGuardOptions;
  signal?: AbortSignal;
  onLog?: (entry: LinkDownloadLogEntry) => void;
  onProgress?: (progress: ParsedYtDlpProgress) => void;
  execImpl?: (
    file: string,
    args: string[],
    execOpts: { timeout: number; signal?: AbortSignal; throttleGuard?: YtDlpThrottleGuardOptions },
  ) => Promise<unknown>;
}): Promise<{
  downloaded: boolean;
  usedCookielessFallback: boolean;
  stderrParts: string[];
  lastErr: unknown;
}> {
  const platform = detectLinkPlatform(opts.url);
  const throttleGuard =
    opts.throttleGuard ??
    (platform === "TikTok"
      ? {
          minSpeedKibPerSec: DEFAULT_YTDLP_THROTTLE_MIN_KIB_PER_SEC,
          windowMs: DEFAULT_YTDLP_THROTTLE_WINDOW_MS,
        }
      : undefined);
  const ytDlpBin = opts.execImpl ? "yt-dlp" : resolveYtDlpBinary();
  const execFn =
    opts.execImpl ??
    ((
      file: string,
      args: string[],
      execOpts: { timeout: number; signal?: AbortSignal; throttleGuard?: YtDlpThrottleGuardOptions },
    ) =>
      spawnYtDlpStreaming(file, args, {
        ...execOpts,
        throttleGuard: execOpts.throttleGuard ?? throttleGuard,
        onLog: opts.onLog,
        onProgress: opts.onProgress,
      }));

  const stderrParts: string[] = [];
  const diagnosticParts: string[] = [];
  let lastErr: unknown = null;
  let downloaded = false;
  let usedCookielessFallback = false;
  let sawEnoent = false;
  let sawThrottled = false;
  let remoteComponentsDisabled = false;

  const primaryAttempts = buildYtDlpAttempts({
    url: opts.url,
    outAbsPath: opts.outAbsPath,
    includeVideo: opts.includeVideo,
    cookiesPath: opts.cookiesPath,
    proxy: opts.proxy,
    remoteComponents: opts.remoteComponents,
  });

  for (let i = 0; i < primaryAttempts.length; i += 1) {
    const initialArgs = primaryAttempts[i]!;
    let currentArgs = remoteComponentsDisabled
      ? (stripRemoteComponentsArgs(initialArgs) ?? initialArgs)
      : initialArgs;
    let retriedWithoutRemote = false;
    let retriedRelaxedFormat = false;

    emitDownloadLog(
      opts.onLog,
      "info",
      "yt-dlp",
      describeYtDlpAttempt(opts.url, currentArgs, i, primaryAttempts.length),
    );

    while (true) {
      try {
        await execFn(ytDlpBin, currentArgs, {
          timeout: 40_000,
          signal: opts.signal,
          throttleGuard,
        });
        downloaded = true;
        emitDownloadLog(
          opts.onLog,
          "ok",
          "yt-dlp",
          `Downloaded media stream on attempt ${i + 1}/${primaryAttempts.length}.`,
        );
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        lastErr = err;
        const stderrText =
          typeof err === "object" && err !== null && "stderr" in err
            ? String((err as { stderr?: string }).stderr ?? "")
            : "";
        if (stderrText) {
          stderrParts.push(stderrText);
          diagnosticParts.push(stderrText);
        }
        if (err instanceof Error && err.message) {
          diagnosticParts.push(err.message);
        }
        const errIsEnoent = isEnoent(err);
        const errCode =
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { code?: unknown }).code ?? "")
            : "";
        const errIsThrottled = errCode === "ETHROTTLED";
        const diag = stderrText || (err instanceof Error ? err.message : "");
        if (/max-filesize|file is larger than.*size|maximum file size/i.test(diag)) {
          const limitMiB = Math.ceil(maxLinkDownloadBytes() / (1024 * 1024));
          throw new ApiError(
            "UPLOAD_SIZE_EXCEEDED",
            `This video exceeds the ${limitMiB} MiB server download limit. Choose a lower-resolution link or upload a smaller file.`,
          );
        }
        const reason = classifyLinkErrorReason(diag, errIsEnoent);
        const lastLine =
          stderrText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-1)[0] ||
          (err instanceof Error ? err.message : "yt-dlp attempt failed");
        emitDownloadLog(
          opts.onLog,
          "warn",
          "yt-dlp",
          `Attempt ${i + 1}/${primaryAttempts.length} failed (${reason}): ${lastLine}`,
        );
        if (errIsEnoent) {
          sawEnoent = true;
          break;
        }
        if (errIsThrottled) {
          sawThrottled = true;
          break;
        }

        if (!retriedWithoutRemote && isRemoteComponentsFailure(diag)) {
          const stripped = stripRemoteComponentsArgs(currentArgs);
          if (stripped) {
            retriedWithoutRemote = true;
            remoteComponentsDisabled = true;
            currentArgs = stripped;
            emitDownloadLog(
              opts.onLog,
              "warn",
              "yt-dlp",
              `[${i + 1}/${primaryAttempts.length}] Remote EJS solver unavailable — retrying cleanly without --remote-components (keeping --js-runtimes node)...`,
            );
            continue;
          }
        }

        if (
          platform === "YouTube" &&
          !retriedRelaxedFormat &&
          isRestrictedYouTubeClient(currentArgs) &&
          isFormatUnavailableDiagnostic(diag)
        ) {
          const relaxed = replaceYtDlpFormatSelector(
            currentArgs,
            YOUTUBE_RELAXED_FORMAT_SELECTOR,
          );
          if (relaxed) {
            retriedRelaxedFormat = true;
            currentArgs = relaxed;
            const clientLabel = extractPlayerClient(currentArgs) || "restricted";
            emitDownloadLog(
              opts.onLog,
              "info",
              "yt-dlp",
              `[${i + 1}/${primaryAttempts.length}] YouTube client=${clientLabel} hit Requested format is not available — retrying same tier with -f "${YOUTUBE_RELAXED_FORMAT_SELECTOR}"...`,
            );
            continue;
          }
        }

        break;
      }
    }

    if (downloaded || sawEnoent || sawThrottled) {
      break;
    }
  }

  if (
    !downloaded &&
    !sawThrottled &&
    shouldRetryCookielessPublic({
      url: opts.url,
      stderr: diagnosticParts.join("\n"),
      hasCookies: Boolean(opts.cookiesPath?.trim()),
      isEnoentErr: sawEnoent,
    })
  ) {
    const publicAttempts = buildYtDlpAttempts({
      url: opts.url,
      outAbsPath: opts.outAbsPath,
      includeVideo: opts.includeVideo,
      cookiesPath: null,
      proxy: opts.proxy,
      remoteComponents: opts.remoteComponents,
    });
    for (let i = 0; i < publicAttempts.length; i += 1) {
      const args = publicAttempts[i]!;
      emitDownloadLog(
        opts.onLog,
        "info",
        "yt-dlp-public",
        describeYtDlpAttempt(opts.url, args, i, publicAttempts.length),
      );
      try {
        await execFn(ytDlpBin, args, {
          timeout: 40_000,
          signal: opts.signal,
          throttleGuard,
        });
        downloaded = true;
        usedCookielessFallback = true;
        emitDownloadLog(opts.onLog, "ok", "yt-dlp-public", "Cookieless fallback download succeeded.");
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        lastErr = err;
        const stderrText =
          typeof err === "object" && err !== null && "stderr" in err
            ? String((err as { stderr?: string }).stderr ?? "")
            : "";
        if (stderrText) {
          stderrParts.push(stderrText);
        }
        const errIsEnoent = isEnoent(err);
        const errCode =
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { code?: unknown }).code ?? "")
            : "";
        if (errCode === "ETHROTTLED") {
          break;
        }
        const reason = classifyLinkErrorReason(stderrText, errIsEnoent);
        const lastLine =
          stderrText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-1)[0] ||
          (err instanceof Error ? err.message : "yt-dlp cookieless fallback failed");
        emitDownloadLog(
          opts.onLog,
          "warn",
          "yt-dlp-public",
          `Cookieless attempt ${i + 1}/${publicAttempts.length} failed (${reason}): ${lastLine}`,
        );
        if (errIsEnoent) break;
      }
    }
  }

  return { downloaded, usedCookielessFallback, stderrParts, lastErr };
}

export function isAllowedTikTokStreamUrl(
  rawUrl: string,
  extraAllowedHosts: string[] = [],
): boolean {
  if (!isSafeExternalHttpUrl(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "");
    if (!host || isPrivateOrReservedHost(host)) return false;
    if (TIKTOK_STREAM_ALLOWED_ROOTS.some((root) => host === root || host.endsWith(`.${root}`))) {
      return true;
    }
    return extraAllowedHosts.some((allowed) => {
      const clean = allowed.trim().toLowerCase().replace(/\.$/, "");
      return Boolean(clean) && (host === clean || host.endsWith(`.${clean}`));
    });
  } catch {
    return false;
  }
}

function unescapeTikTokJsonUrl(raw: string): string {
  return raw
    .replace(/\\u002F/gi, "/")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u003D/gi, "=")
    .replace(/\\\//g, "/")
    .trim();
}

function findTikTokAddrInJson(node: unknown, depth = 0): string | null {
  if (depth > 14 || !node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findTikTokAddrInJson(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  for (const key of ["playAddr", "downloadAddr"]) {
    const val = obj[key];
    if (typeof val === "string" && /^https?:\/\//i.test(val)) {
      return val;
    }
  }
  for (const val of Object.values(obj)) {
    const found = findTikTokAddrInJson(val, depth + 1);
    if (found) return found;
  }
  return null;
}

function extractTikTokStreamFromRehydrationHtml(html: string): string | null {
  const scriptMatch =
    /<script[^>]+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i.exec(
      html,
    ) ?? /<script[^>]+id=["']SIGI_STATE["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);

  const payload = scriptMatch?.[1] ?? html;
  if (scriptMatch?.[1]) {
    try {
      const parsed = JSON.parse(scriptMatch[1]) as unknown;
      const fromJson = findTikTokAddrInJson(parsed);
      if (fromJson) return fromJson;
    } catch {
      // fall through to regex
    }
  }
  const addrMatch = /"(?:playAddr|downloadAddr)"\s*:\s*"(https?:(?:\\?\/\\?\/|\\u002[fF]\\u002[fF]|\/\/)[^"]+)"/i.exec(
    payload,
  );
  if (!addrMatch?.[1]) return null;
  return unescapeTikTokJsonUrl(addrMatch[1]);
}

function parseContentRangeHeader(header: string | null): {
  start: number;
  end: number | null;
  total: number | null;
} | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+|\*)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] === "*" ? null : Number(match[2]);
  const total = match[3] === "*" ? null : Number(match[3]);
  if (!Number.isFinite(start)) return null;
  return {
    start,
    end: end !== null && Number.isFinite(end) ? end : null,
    total: total !== null && Number.isFinite(total) ? total : null,
  };
}

async function verifyDownloadedStreamWithFfprobe(
  absPath: string,
  includeVideo: boolean | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "error", "-threads", "1", "-print_format", "json", "-show_format", "-show_streams", absPath],
      { timeout: 20_000, signal },
    );
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string; format_name?: string };
      streams?: Array<{ codec_type?: string }>;
    };
    const streams = parsed.streams ?? [];
    const hasAudio = streams.some((s) => s.codec_type === "audio");
    const hasVideo = streams.some((s) => s.codec_type === "video");
    const dur = Number(parsed.format?.duration);
    if (!Number.isFinite(dur) || dur <= 0) return false;
    if (includeVideo !== false && !hasVideo && !hasAudio) return false;
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return false;
  }
}

export type StreamDownloadResumeOptions = {
  streamUrl: string;
  outAbsPath: string;
  headers: Record<string, string>;
  includeVideo?: boolean;
  maxBytes?: number;
  maxAttempts?: number;
  stallTimeoutMs?: number;
  streamTimeoutMs?: number;
  label?: string;
  validateStreamUrl: (targetUrl: string) => boolean;
  unsafeMessage?: string;
  proxyUrl?: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<string[]>;
  onLog?: (entry: LinkDownloadLogEntry) => void;
  verifyWithFfprobe?: boolean;
  probeImpl?: (absPath: string, signal?: AbortSignal) => Promise<boolean>;
};

export async function downloadStreamWithRangeResume(
  opts: StreamDownloadResumeOptions,
): Promise<boolean> {
  const shouldCheckDns = !opts.fetchImpl || Boolean(opts.lookupImpl);
  const maxBytes = opts.maxBytes ?? MAX_TIKTOK_FALLBACK_BYTES;
  const maxAttempts = Math.max(1, Math.min(5, opts.maxAttempts ?? 3));
  const stallTimeoutMs = Math.max(250, Math.min(60_000, opts.stallTimeoutMs ?? 15_000));
  const streamTimeoutMs = Math.max(2_000, Math.min(180_000, opts.streamTimeoutMs ?? 60_000));
  const label = opts.label ?? "CDN stream";

  let currentStreamUrl = opts.streamUrl;
  const partPath = `${opts.outAbsPath}.part-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await fs.mkdir(path.dirname(opts.outAbsPath), { recursive: true });

  let receivedBytes = 0;
  let expectedTotalBytes: number | null = null;
  let lastLoggedPct = -25;

  const overallAbort = AbortSignal.timeout(streamTimeoutMs);
  const overallSignal = opts.signal
    ? AbortSignal.any([opts.signal, overallAbort])
    : overallAbort;

  try {
    let fh = await fs.open(partPath, "w+");
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (overallSignal.aborted) {
          throw overallSignal.reason ?? new DOMException("Aborted", "AbortError");
        }

        let res: Response | null = null;
        let attemptAbortController = new AbortController();
        let attemptSignal = AbortSignal.any([overallSignal, attemptAbortController.signal]);

        for (let hop = 0; hop <= 3; hop += 1) {
          await assertSafeResolvedHostname(currentStreamUrl, opts.lookupImpl, shouldCheckDns);
          if (!opts.validateStreamUrl(currentStreamUrl)) {
            throw new ApiError("LINK_UNREACHABLE", opts.unsafeMessage ?? "Blocked unsafe media stream URL.");
          }

          const reqHeaders: Record<string, string> = {
            Accept: "*/*",
            "Accept-Language": "en-US,en;q=0.9",
            ...opts.headers,
          };
          if (receivedBytes > 0) {
            reqHeaders.Range = `bytes=${receivedBytes}-`;
            emitDownloadLog(
              opts.onLog,
              "info",
              "stream-resume",
              `Resuming ${label} at ${receivedBytes} bytes via HTTP Range (attempt ${attempt}/${maxAttempts})...`,
            );
          } else {
            emitDownloadLog(
              opts.onLog,
              "info",
              "stream",
              `Downloading ${label} (attempt ${attempt}/${maxAttempts})...`,
            );
          }

          res = await fetchWithOptionalProxy(
            currentStreamUrl,
            {
              method: "GET",
              redirect: "manual",
              headers: reqHeaders,
              signal: attemptSignal,
            },
            { proxyUrl: opts.proxyUrl, fetchImpl: opts.fetchImpl },
          );

          if (REDIRECT_STATUS_CODES.has(res.status)) {
            await res.body?.cancel?.().catch(() => {});
            const loc = res.headers.get("location")?.trim();
            if (!loc) return false;
            currentStreamUrl = new URL(loc, currentStreamUrl).toString();
            res = null;
            continue;
          }
          break;
        }

        if (!res) return false;

        if (res.status === 416 && receivedBytes > 1024) {
          await res.body?.cancel?.().catch(() => {});
          if (expectedTotalBytes !== null && receivedBytes >= expectedTotalBytes) {
            break;
          }
          receivedBytes = 0;
          await fh.truncate(0);
          continue;
        }

        if (!res.ok) {
          const status = res.status;
          await res.body?.cancel?.().catch(() => {});
          const retriable = status === 408 || status === 429 || status >= 500;
          emitDownloadLog(opts.onLog, "warn", "stream", `${label} HTTP ${status} on attempt ${attempt}/${maxAttempts}`);
          if (retriable && attempt < maxAttempts) {
            continue;
          }
          return false;
        }

        if (res.status === 206) {
          const cr = parseContentRangeHeader(res.headers.get("content-range"));
          if (cr?.total !== null && cr?.total !== undefined) {
            expectedTotalBytes = cr.total;
          }
          if (cr && cr.start !== receivedBytes) {
            receivedBytes = 0;
            await fh.truncate(0);
          }
        } else {
          // 200 OK (either initial attempt or server ignored Range)
          if (receivedBytes > 0) {
            receivedBytes = 0;
            await fh.truncate(0);
          }
          const clHeader = res.headers.get("content-length");
          if (clHeader) {
            const cl = Number(clHeader);
            if (Number.isFinite(cl) && cl > 0) {
              expectedTotalBytes = cl;
            }
          }
        }

        if (expectedTotalBytes !== null && expectedTotalBytes > maxBytes) {
          await res.body?.cancel?.().catch(() => {});
          throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Fallback video stream exceeds size limit.");
        }

        let attemptStalledOrFailed = false;
        let stallTimer: ReturnType<typeof setTimeout> | null = null;
        const armStallWatchdog = () => {
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            attemptAbortController.abort(new Error("STREAM_STALL_TIMEOUT"));
          }, stallTimeoutMs);
        };

        try {
          if (res.body && typeof res.body.getReader === "function") {
            const reader = res.body.getReader();
            try {
              while (true) {
                armStallWatchdog();
                const { done, value } = await reader.read();
                if (stallTimer) {
                  clearTimeout(stallTimer);
                  stallTimer = null;
                }
                if (done) break;
                if (!value || value.byteLength === 0) continue;

                const buf = Buffer.from(value);
                if (receivedBytes + buf.byteLength > maxBytes) {
                  await reader.cancel().catch(() => {});
                  throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Fallback video stream exceeds size limit.");
                }
                await fh.write(buf, 0, buf.byteLength, receivedBytes);
                receivedBytes += buf.byteLength;

                if (expectedTotalBytes && expectedTotalBytes > 0) {
                  const pct = Math.min(100, Math.round((receivedBytes / expectedTotalBytes) * 100));
                  if (pct - lastLoggedPct >= 25 || pct === 100) {
                    lastLoggedPct = pct;
                    emitDownloadLog(
                      opts.onLog,
                      "info",
                      "stream",
                      `${label} ${pct}% (${(receivedBytes / (1024 * 1024)).toFixed(1)} MB)...`,
                    );
                  }
                }
              }
            } finally {
              if (stallTimer) {
                clearTimeout(stallTimer);
                stallTimer = null;
              }
            }
          } else {
            const buf = Buffer.from(await res.arrayBuffer());
            if (receivedBytes + buf.byteLength > maxBytes) {
              throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Fallback video stream exceeds size limit.");
            }
            if (buf.byteLength > 0) {
              await fh.write(buf, 0, buf.byteLength, receivedBytes);
              receivedBytes += buf.byteLength;
            }
          }
        } catch (err) {
          if (err instanceof ApiError) throw err;
          if (opts.signal?.aborted) throw err;
          attemptStalledOrFailed = true;
          const msg = err instanceof Error ? err.message : String(err);
          emitDownloadLog(
            opts.onLog,
            "warn",
            "stream",
            `${label} interrupted at ${receivedBytes} bytes (${msg})`,
          );
        }

        if (
          !attemptStalledOrFailed &&
          receivedBytes > 1024 &&
          (expectedTotalBytes === null || receivedBytes >= expectedTotalBytes)
        ) {
          break;
        }

        if (attempt < maxAttempts) {
          if (!attemptStalledOrFailed && expectedTotalBytes !== null && receivedBytes < expectedTotalBytes) {
            emitDownloadLog(
              opts.onLog,
              "warn",
              "stream",
              `${label} truncated at ${receivedBytes}/${expectedTotalBytes} bytes — resuming with Range`,
            );
          }
          continue;
        }

        if (attemptStalledOrFailed || receivedBytes <= 1024 || (expectedTotalBytes !== null && receivedBytes < expectedTotalBytes)) {
          return false;
        }
      }
    } finally {
      await fh.close().catch(() => {});
    }

    const stat = await fs.stat(partPath).catch(() => null);
    if (!stat || stat.size <= 1024) {
      return false;
    }

    const head = Buffer.alloc(64);
    const checkFh = await fs.open(partPath, "r");
    let headBytes = 0;
    try {
      ({ bytesRead: headBytes } = await checkFh.read(head, 0, 64, 0));
    } finally {
      await checkFh.close();
    }

    const mediaKind = opts.includeVideo === false ? "AUDIO" : "VIDEO";
    const detected = detectMediaFormat(head.subarray(0, headBytes), mediaKind);
    if (!detected) {
      emitDownloadLog(opts.onLog, "warn", "stream-verify", `${label} failed container header validation (missing ftyp/media magic bytes).`);
      return false;
    }

    if (opts.probeImpl) {
      const ok = await opts.probeImpl(partPath, opts.signal);
      if (!ok) {
        emitDownloadLog(opts.onLog, "warn", "stream-verify", `${label} failed ffprobe integrity check.`);
        return false;
      }
    } else if (opts.verifyWithFfprobe) {
      const ok = await verifyDownloadedStreamWithFfprobe(partPath, opts.includeVideo, opts.signal);
      if (!ok) {
        emitDownloadLog(opts.onLog, "warn", "stream-verify", `${label} failed ffprobe duration/stream check.`);
        return false;
      }
    }

    await fs.rename(partPath, opts.outAbsPath);
    emitDownloadLog(
      opts.onLog,
      "ok",
      "stream",
      `${label} complete (${(stat.size / (1024 * 1024)).toFixed(2)} MB · ${detected})`,
    );
    return true;
  } finally {
    await fs.rm(partPath, { force: true }).catch(() => {});
  }
}

export async function tryTikTokFallbackDownload(opts: {
  url: string;
  outAbsPath: string;
  includeVideo?: boolean;
  cookiesText?: string | null;
  proxyUrl?: string | null;
  fallbackApiUrl?: string | null;
  timeoutMs?: number;
  stallTimeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<string[]>;
  onLog?: (entry: LinkDownloadLogEntry) => void;
  verifyWithFfprobe?: boolean;
  probeImpl?: (absPath: string, signal?: AbortSignal) => Promise<boolean>;
}): Promise<boolean> {
  const rawApiBase = (
    opts.fallbackApiUrl ??
    process.env.TIKTOK_FALLBACK_API_URL ??
    DEFAULT_TIKTOK_FALLBACK_API_URL
  ).trim();
  const shouldCheckDns = !opts.fetchImpl || Boolean(opts.lookupImpl);
  const proxyUrl = opts.fetchImpl ? null : opts.proxyUrl ?? resolvePlatformProxyUrl(opts.url);
  const maxBytes = opts.maxBytes ?? MAX_TIKTOK_FALLBACK_BYTES;
  const apiTimeoutMs = Math.min(20_000, Math.max(1000, opts.timeoutMs ?? 15_000));
  const streamTimeoutMs = Math.min(180_000, Math.max(2000, opts.timeoutMs ?? 60_000));
  const extraAllowedHosts: string[] = [];

  let candidateStreamUrl: string | null = null;

  if (rawApiBase && isSafeExternalHttpUrl(rawApiBase)) {
    try {
      emitDownloadLog(opts.onLog, "info", "tiktok-fallback", "Querying TikTok fallback resolver...");
      await assertSafeResolvedHostname(rawApiBase, opts.lookupImpl, shouldCheckDns);
      extraAllowedHosts.push(new URL(rawApiBase).hostname.toLowerCase());

      const apiAbort = AbortSignal.timeout(apiTimeoutMs);
      const combinedSignal = opts.signal
        ? AbortSignal.any([opts.signal, apiAbort])
        : apiAbort;

      const apiRes = await fetchWithOptionalProxy(
        rawApiBase,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": DEFAULT_BROWSER_USER_AGENT,
            Referer: "https://www.tiktok.com/",
            Origin: "https://www.tiktok.com",
          },
          body: `url=${encodeURIComponent(opts.url)}&hd=1`,
          signal: combinedSignal,
        },
        { proxyUrl, fetchImpl: opts.fetchImpl },
      );

      if (apiRes.ok) {
        const json = (await apiRes.json().catch(() => null)) as {
          code?: number;
          data?: {
            hdplay?: string;
            play?: string;
            wmplay?: string;
            music?: string;
          };
        } | null;

        const rawCandidate = opts.includeVideo === false
          ? json?.data?.music || json?.data?.hdplay || json?.data?.play
          : json?.data?.hdplay || json?.data?.play || json?.data?.wmplay;

        if (typeof rawCandidate === "string" && rawCandidate.trim()) {
          candidateStreamUrl = new URL(rawCandidate.trim(), rawApiBase).toString();
          emitDownloadLog(opts.onLog, "ok", "tiktok-fallback", "TikTok fallback resolver returned media stream URL.");
        } else {
          emitDownloadLog(opts.onLog, "warn", "tiktok-fallback", "TikTok fallback resolver returned no stream URL; trying HTML rehydration...");
        }
      } else {
        emitDownloadLog(
          opts.onLog,
          "warn",
          "tiktok-fallback",
          `TikTok fallback resolver returned HTTP ${apiRes.status}; trying HTML rehydration...`,
        );
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      emitDownloadLog(
        opts.onLog,
        "warn",
        "tiktok-fallback",
        `TikTok fallback resolver failed (${err instanceof Error ? sanitizeDiagnosticText(err.message) : "timeout"}); trying HTML rehydration...`,
      );
    }
  }

  // Fallback B: public TikTok page rehydration extraction
  if (!candidateStreamUrl) {
    try {
      emitDownloadLog(opts.onLog, "info", "tiktok-fallback", "Extracting TikTok stream via HTML rehydration...");
      let pageUrl = opts.url;
      const cookieHeader = buildCookieHeaderFromText(opts.cookiesText);
      const pageAbort = AbortSignal.timeout(apiTimeoutMs);
      const combinedSignal = opts.signal
        ? AbortSignal.any([opts.signal, pageAbort])
        : pageAbort;

      for (let hop = 0; hop <= 3; hop += 1) {
        await assertSafeResolvedHostname(pageUrl, opts.lookupImpl, shouldCheckDns);
        const pageRes = await fetchWithOptionalProxy(
          pageUrl,
          {
            method: "GET",
            redirect: "manual",
            headers: {
              "User-Agent": DEFAULT_BROWSER_USER_AGENT,
              "Accept-Language": "en-US,en;q=0.9",
              Referer: "https://www.tiktok.com/",
              Origin: "https://www.tiktok.com",
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            signal: combinedSignal,
          },
          { proxyUrl, fetchImpl: opts.fetchImpl },
        );

        if (REDIRECT_STATUS_CODES.has(pageRes.status)) {
          await pageRes.body?.cancel?.().catch(() => {});
          const loc = pageRes.headers.get("location")?.trim();
          if (!loc) break;
          const nextUrl = new URL(loc, pageUrl).toString();
          await assertSafeResolvedHostname(nextUrl, opts.lookupImpl, shouldCheckDns);
          if (!isAllowedSourceUrl(nextUrl)) break;
          pageUrl = nextUrl;
          continue;
        }

        if (pageRes.ok) {
          const html = (await pageRes.text()).slice(0, 1_500_000);
          const extracted = extractTikTokStreamFromRehydrationHtml(html);
          if (extracted) {
            candidateStreamUrl = extracted;
            emitDownloadLog(opts.onLog, "ok", "tiktok-fallback", "Extracted TikTok stream URL from HTML rehydration.");
          }
        }
        break;
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      emitDownloadLog(
        opts.onLog,
        "warn",
        "tiktok-fallback",
        `TikTok HTML rehydration failed (${err instanceof Error ? sanitizeDiagnosticText(err.message) : "timeout"}).`,
      );
    }
  }

  if (!candidateStreamUrl) {
    return false;
  }

  if (!isAllowedTikTokStreamUrl(candidateStreamUrl, extraAllowedHosts)) {
    throw new ApiError("LINK_UNREACHABLE", "Blocked unsafe TikTok stream URL.");
  }

  return downloadStreamWithRangeResume({
    streamUrl: candidateStreamUrl,
    outAbsPath: opts.outAbsPath,
    headers: {
      "User-Agent": DEFAULT_BROWSER_USER_AGENT,
      Referer: "https://www.tiktok.com/",
      Origin: "https://www.tiktok.com",
      Accept: "*/*",
    },
    includeVideo: opts.includeVideo,
    maxBytes,
    maxAttempts: 3,
    stallTimeoutMs: opts.stallTimeoutMs ?? 15_000,
    streamTimeoutMs,
    label: "TikTok CDN stream",
    validateStreamUrl: (u) => isAllowedTikTokStreamUrl(u, extraAllowedHosts),
    unsafeMessage: "Blocked unsafe TikTok stream redirect.",
    proxyUrl,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
    lookupImpl: opts.lookupImpl,
    onLog: opts.onLog,
    verifyWithFfprobe: opts.verifyWithFfprobe,
    probeImpl: opts.probeImpl,
  });
}

export function isAllowedRedNoteStreamUrl(rawUrl: string): boolean {
  if (!isSafeExternalHttpUrl(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "");
    if (!host || isPrivateOrReservedHost(host)) return false;
    return REDNOTE_STREAM_ALLOWED_ROOTS.some((root) => host === root || host.endsWith(`.${root}`));
  } catch {
    return false;
  }
}

function normalizeExtractedMediaUrl(raw: string): string {
  const unescaped = unescapeTikTokJsonUrl(raw);
  if (unescaped.startsWith("//")) return `https:${unescaped}`;
  if (unescaped.startsWith("http://")) return `https://${unescaped.slice("http://".length)}`;
  return unescaped;
}

function findRedNoteStreamInState(node: unknown, depth = 0): {
  streamUrl: string | null;
  originVideoKey: string | null;
} {
  if (depth > 14 || !node || typeof node !== "object") {
    return { streamUrl: null, originVideoKey: null };
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findRedNoteStreamInState(item, depth + 1);
      if (found.streamUrl || found.originVideoKey) return found;
    }
    return { streamUrl: null, originVideoKey: null };
  }
  const obj = node as Record<string, unknown>;

  // Check video.media.stream.h264 / h265
  const h264 = obj.h264;
  if (Array.isArray(h264)) {
    for (const entry of h264) {
      if (entry && typeof entry === "object") {
        const rec = entry as Record<string, unknown>;
        if (typeof rec.masterUrl === "string" && rec.masterUrl.trim()) {
          return { streamUrl: normalizeExtractedMediaUrl(rec.masterUrl), originVideoKey: null };
        }
        if (Array.isArray(rec.backupUrls) && typeof rec.backupUrls[0] === "string") {
          return { streamUrl: normalizeExtractedMediaUrl(rec.backupUrls[0]), originVideoKey: null };
        }
      }
    }
  }

  if (typeof obj.originVideoKey === "string" && obj.originVideoKey.trim()) {
    const cleanKey = unescapeTikTokJsonUrl(obj.originVideoKey).replace(/^\/+/, "");
    return {
      streamUrl: `https://sns-video-bd.xhscdn.com/${cleanKey}`,
      originVideoKey: cleanKey,
    };
  }

  for (const val of Object.values(obj)) {
    const found = findRedNoteStreamInState(val, depth + 1);
    if (found.streamUrl || found.originVideoKey) return found;
  }
  return { streamUrl: null, originVideoKey: null };
}

export function extractRedNoteStreamFromHtml(html: string): {
  streamUrl: string | null;
  originVideoKey: string | null;
} {
  const stateMatch =
    /window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i.exec(html);

  const payload = stateMatch?.[1] ?? html;
  if (stateMatch?.[1]) {
    try {
      const sanitizedJson = stateMatch[1].replace(/:\s*undefined\b/g, ": null");
      const parsed = JSON.parse(sanitizedJson) as unknown;
      const fromJson = findRedNoteStreamInState(parsed);
      if (fromJson.streamUrl) return fromJson;
    } catch {
      // fall through to regex extraction
    }
  }

  const masterMatch = /"masterUrl"\s*:\s*"(https?:(?:\\?\/\\?\/|\\u002[fF]\\u002[fF]|\/\/)[^"]+)"/i.exec(
    payload,
  );
  if (masterMatch?.[1]) {
    return {
      streamUrl: normalizeExtractedMediaUrl(masterMatch[1]),
      originVideoKey: null,
    };
  }

  const keyMatch = /"originVideoKey"\s*:\s*"([^"]+)"/i.exec(payload);
  if (keyMatch?.[1]) {
    const cleanKey = unescapeTikTokJsonUrl(keyMatch[1]).replace(/^\/+/, "");
    return {
      streamUrl: `https://sns-video-bd.xhscdn.com/${cleanKey}`,
      originVideoKey: cleanKey,
    };
  }

  return { streamUrl: null, originVideoKey: null };
}

export async function tryRedNoteFallbackDownload(opts: {
  url: string;
  outAbsPath: string;
  includeVideo?: boolean;
  cookiesText?: string | null;
  proxyUrl?: string | null;
  timeoutMs?: number;
  stallTimeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<string[]>;
  onLog?: (entry: LinkDownloadLogEntry) => void;
  verifyWithFfprobe?: boolean;
  probeImpl?: (absPath: string, signal?: AbortSignal) => Promise<boolean>;
}): Promise<boolean> {
  const shouldCheckDns = !opts.fetchImpl || Boolean(opts.lookupImpl);
  const proxyUrl = opts.fetchImpl ? null : opts.proxyUrl ?? resolvePlatformProxyUrl(opts.url);
  const maxBytes = opts.maxBytes ?? MAX_TIKTOK_FALLBACK_BYTES;
  const pageTimeoutMs = Math.min(20_000, Math.max(1000, opts.timeoutMs ?? 15_000));
  const streamTimeoutMs = Math.min(180_000, Math.max(2000, opts.timeoutMs ?? 60_000));
  const cookieHeader = buildCookieHeaderFromText(opts.cookiesText);

  emitDownloadLog(
    opts.onLog,
    "info",
    "rednote-fallback",
    "Fetching RedNote HTML to rehydrate window.__INITIAL_STATE__...",
  );

  let candidateStreamUrl: string | null = null;
  try {
    let pageUrl = opts.url;
    const pageAbort = AbortSignal.timeout(pageTimeoutMs);
    const combinedSignal = opts.signal
      ? AbortSignal.any([opts.signal, pageAbort])
      : pageAbort;

    for (let hop = 0; hop <= 4; hop += 1) {
      await assertSafeResolvedHostname(pageUrl, opts.lookupImpl, shouldCheckDns);
      const pageRes = await fetchWithOptionalProxy(
        pageUrl,
        {
          method: "GET",
          redirect: "manual",
          headers: {
            "User-Agent": DEFAULT_BROWSER_USER_AGENT,
            Referer: "https://www.xiaohongshu.com/",
            Origin: "https://www.xiaohongshu.com",
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          signal: combinedSignal,
        },
        { proxyUrl, fetchImpl: opts.fetchImpl },
      );

      if (REDIRECT_STATUS_CODES.has(pageRes.status)) {
        await pageRes.body?.cancel?.().catch(() => {});
        const loc = pageRes.headers.get("location")?.trim();
        if (!loc) break;
        const nextUrl = new URL(loc, pageUrl).toString();
        await assertSafeResolvedHostname(nextUrl, opts.lookupImpl, shouldCheckDns);
        if (!isAllowedSourceUrl(nextUrl)) break;
        pageUrl = nextUrl;
        continue;
      }

      if (pageRes.ok) {
        const html = (await pageRes.text()).slice(0, 2_000_000);
        const extracted = extractRedNoteStreamFromHtml(html);
        if (extracted.streamUrl) {
          candidateStreamUrl = extracted.streamUrl;
          emitDownloadLog(
            opts.onLog,
            "ok",
            "rednote-fallback",
            extracted.originVideoKey
              ? `Extracted RedNote originVideoKey -> ${new URL(candidateStreamUrl).hostname}`
              : `Extracted RedNote h264 stream -> ${new URL(candidateStreamUrl).hostname}`,
          );
        }
      }
      break;
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (opts.signal?.aborted) throw err;
  }

  if (!candidateStreamUrl) {
    emitDownloadLog(opts.onLog, "warn", "rednote-fallback", "No MP4 stream found in RedNote HTML __INITIAL_STATE__.");
    return false;
  }

  if (!isAllowedRedNoteStreamUrl(candidateStreamUrl)) {
    throw new ApiError("LINK_UNREACHABLE", "Blocked unsafe RedNote stream URL.");
  }

  return downloadStreamWithRangeResume({
    streamUrl: candidateStreamUrl,
    outAbsPath: opts.outAbsPath,
    headers: {
      "User-Agent": DEFAULT_BROWSER_USER_AGENT,
      Referer: "https://www.xiaohongshu.com/",
      Origin: "https://www.xiaohongshu.com",
      Accept: "*/*",
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    includeVideo: opts.includeVideo,
    maxBytes,
    maxAttempts: 3,
    stallTimeoutMs: opts.stallTimeoutMs ?? 15_000,
    streamTimeoutMs,
    label: "RedNote CDN stream",
    validateStreamUrl: isAllowedRedNoteStreamUrl,
    unsafeMessage: "Blocked unsafe RedNote stream redirect.",
    proxyUrl,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
    lookupImpl: opts.lookupImpl,
    onLog: opts.onLog,
    verifyWithFfprobe: opts.verifyWithFfprobe,
    probeImpl: opts.probeImpl,
  });
}

export const defaultMediaTools: MediaTools = {
  async probe({ absPath, sourceKind, durationHintSec, maxLenMin, aiMock, signal }) {
    const head = Buffer.alloc(1024 * 1024);
    const fh = await fs.open(absPath, "r").catch(() => null);
    if (!fh) {
      const metadataDuration =
        typeof durationHintSec === "number" && Number.isFinite(durationHintSec) && durationHintSec > 0
          ? durationHintSec
          : null;
      if (isCloudflareWorkerRuntime() && metadataDuration) {
        return {
          durationSeconds: metadataDuration,
          hasAudio: true,
          hasVideo: sourceKind === "VIDEO",
          format: formatFromPath(absPath, sourceKind),
        };
      }
      throw new ApiError(
        "UPLOAD_INCOMPLETE",
        "Uploaded media file was not found on server — please re-upload.",
      );
    }
    let bytesRead = 0;
    let totalBytes = 0;
    try {
      totalBytes = (await fh.stat()).size;
      ({ bytesRead } = await fh.read(head, 0, head.length, 0));
    } finally {
      await fh.close();
    }

    const detected = detectMediaFormat(head.subarray(0, bytesRead), sourceKind);
    if (!detected) {
      throw new ApiError(
        "SOURCE_UNSUPPORTED",
        "This file type is not supported. Use MP4, MOV, MKV or WebM.",
      );
    }

    if (aiMock) {
      const durationSeconds =
        typeof durationHintSec === "number" && durationHintSec > 0 ? durationHintSec : 120;
      if (durationSeconds > maxLenMin * 60) {
        throw new ApiError("SOURCE_TOO_LONG", `Video exceeds ${maxLenMin} minute limit.`, {
          max: maxLenMin,
        });
      }
      return {
        durationSeconds,
        hasAudio: true,
        hasVideo: sourceKind === "VIDEO",
        format: detected,
      };
    }

    try {
      const { stdout } = await execFileAsync(
        "ffprobe",
        [
          "-v",
          "quiet",
          "-threads",
          "1",
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          absPath,
        ],
        { timeout: 20_000, killSignal: "SIGKILL", signal },
      );

      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string; format_name?: string };
        streams?: Array<{ codec_type?: string }>;
      };
      const streams = parsed.streams ?? [];
      const hasAudio = streams.some((s) => s.codec_type === "audio");
      const hasVideo = streams.some((s) => s.codec_type === "video");
      if (!hasAudio) {
        throw new ApiError("SOURCE_NO_AUDIO", "This video has no audio to transcribe.");
      }

      const rawDur = Number(parsed.format?.duration ?? durationHintSec ?? 30);
      const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 30;
      if (durationSeconds > maxLenMin * 60) {
        throw new ApiError("SOURCE_TOO_LONG", `Video exceeds ${maxLenMin} minute limit.`, {
          max: maxLenMin,
        });
      }

      return {
        durationSeconds,
        hasAudio: true,
        hasVideo,
        format: parsed.format?.format_name ?? detected,
      };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      if ((err as NodeJS.ErrnoException | null)?.code === "ETIMEDOUT") {
        throw new ApiError("INTERNAL", "ffprobe timed out after 20 seconds.");
      }

      if (aiMock || isEnoent(err) || isCloudflareWorkerRuntime()) {
        const portable = inspectMediaHeader(
          head.subarray(0, bytesRead),
          sourceKind,
          durationHintSec,
          totalBytes,
        );
        const durationSeconds =
          portable?.durationSeconds ??
          (typeof durationHintSec === "number" && durationHintSec > 0 ? durationHintSec : aiMock ? 120 : 0);
        if (!durationSeconds) {
          throw new ApiError("INTERNAL", "ffprobe is unavailable and media duration could not be inferred.");
        }
        if (portable?.hasAudio === false) {
          throw new ApiError("SOURCE_NO_AUDIO", "This video has no audio to transcribe.");
        }
        if (durationSeconds > maxLenMin * 60) {
          throw new ApiError("SOURCE_TOO_LONG", `Video exceeds ${maxLenMin} minute limit.`, {
            max: maxLenMin,
          });
        }
        return {
          durationSeconds,
          hasAudio: portable?.hasAudio ?? true,
          hasVideo: portable?.hasVideo ?? (sourceKind === "VIDEO"),
          format: portable?.format ?? detected,
        };
      }

      throw new ApiError("SOURCE_UNSUPPORTED", "Could not inspect media file.");
    }
  },

  async downloadLink({
    url,
    outAbsPath,
    maxLenMin,
    includeVideo,
    cookiesText,
    dbCookiesText,
    aiMock,
    signal,
    onLog,
    onProgress,
  }) {
    if (!isAllowedSourceUrl(url)) {
      emitDownloadLog(onLog, "error", "validate", "Rejected disallowed source URL.");
      throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
    }

    await fs.mkdir(path.dirname(outAbsPath), { recursive: true });

    if (aiMock) {
      if (/ip-blocked|blocked\.test|forbidden/i.test(url)) {
        emitDownloadLog(onLog, "error", "mock", "Simulated server IP block for test URL.");
        throw new ApiError(
          "LINK_IP_BLOCKED",
          "This site blocks our server from downloading it. Please upload the file.",
        );
      }
      emitDownloadLog(onLog, "ok", "mock", "Mock mode: generated silent WAV preview stub (60s).");
      const stub = buildSilentWavStub(60);
      await fs.writeFile(outAbsPath, stub);
      return { durationSeconds: 60, hasAudio: true, hasVideo: Boolean(includeVideo), format: "wav" };
    }

    let tempCookieFile: string | null = null;
    const stderrParts: string[] = [];
    let effectiveUrl = url;
    let resolvedCookiesPath: string | null = null;
    try {
      const resolvedCookies = resolveEffectiveMediaCookies({
        url,
        requestCookiesText: cookiesText,
        dbCookiesText,
      });

      emitDownloadLog(
        onLog,
        "info",
        "cookies",
        resolvedCookies.source === "none"
          ? "No platform cookies configured (cookieless mode)."
          : `Cookie source active: ${resolvedCookies.source}.`,
      );

      if (resolvedCookies.cookiesText) {
        tempCookieFile = path.join(
          os.tmpdir(),
          `alice-yt-cookies-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`,
        );
        await fs.writeFile(tempCookieFile, resolvedCookies.cookiesText, {
          encoding: "utf8",
          mode: 0o600,
        });
        resolvedCookiesPath = tempCookieFile;
      } else if (resolvedCookies.cookiesPath) {
        resolvedCookiesPath = resolvedCookies.cookiesPath;
      }

      const proxyUrl = resolvePlatformProxyUrl(url);

      effectiveUrl = await resolveShortMediaUrl(url, {
        cookiesText: resolvedCookies.cookiesText,
        proxyUrl,
        aiMock,
        signal,
        onLog,
      });

      const effectiveProxyUrl = resolvePlatformProxyUrl(effectiveUrl) ?? proxyUrl;
      if (effectiveProxyUrl) {
        emitDownloadLog(onLog, "info", "proxy", `Using configured platform proxy (${sanitizeDiagnosticText(effectiveProxyUrl)}).`);
      }

      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      const platform = detectLinkPlatform(effectiveUrl);

      const ytResult = await executeYtDlpWithCookieFallback({
        url: effectiveUrl,
        outAbsPath,
        includeVideo,
        cookiesPath: resolvedCookiesPath,
        proxy: effectiveProxyUrl,
        signal,
        onLog,
        onProgress,
      });
      stderrParts.push(...ytResult.stderrParts);
      const lastErr: unknown = ytResult.lastErr;
      let downloaded = ytResult.downloaded;

      // TikTok datacenter-IP bypass fallback (tikwm / configurable TIKTOK_FALLBACK_API_URL / mobile page rehydration + Range resume)
      if (!downloaded && platform === "TikTok") {
        if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
        downloaded = await tryTikTokFallbackDownload({
          url: effectiveUrl,
          outAbsPath,
          includeVideo,
          maxBytes: maxLinkDownloadBytes(),
          cookiesText: resolvedCookies.cookiesText,
          proxyUrl: effectiveProxyUrl,
          signal,
          onLog,
          verifyWithFfprobe: true,
        }).catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          if (err instanceof ApiError && err.code === "UPLOAD_SIZE_EXCEEDED") throw err;
          return false;
        });
      }

      // RedNote (Xiaohongshu) server-side HTML/JSON __INITIAL_STATE__ rehydration fallback
      if (!downloaded && platform === "RedNote") {
        if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
        downloaded = await tryRedNoteFallbackDownload({
          url: effectiveUrl,
          outAbsPath,
          includeVideo,
          maxBytes: maxLinkDownloadBytes(),
          cookiesText: resolvedCookies.cookiesText,
          proxyUrl: effectiveProxyUrl,
          signal,
          onLog,
          verifyWithFfprobe: true,
        }).catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          if (err instanceof ApiError && err.code === "UPLOAD_SIZE_EXCEEDED") throw err;
          return false;
        });
      }

      // Step 5 optional Cobalt API fallback when datacenter IP is bot-checked by YouTube/TikTok/FB
      if (!downloaded && process.env.COBALT_API_URL?.trim()) {
        if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
        try {
          const cobaltBase = process.env.COBALT_API_URL.trim().replace(/\/$/, "");
          if (isSafeCobaltHttpsUrl(cobaltBase)) {
            emitDownloadLog(onLog, "info", "cobalt", `Trying Cobalt API fallback (${new URL(cobaltBase).hostname})...`);
            const cobaltAbort = AbortSignal.timeout(45_000);
            const cobaltSignal = signal ? AbortSignal.any([signal, cobaltAbort]) : cobaltAbort;
            const cRes = await fetchWithPublicDnsPinning(
              cobaltBase,
              {
                method: "POST",
                headers: {
                  Accept: "application/json",
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  url: effectiveUrl,
                  videoQuality: "720",
                  downloadMode: includeVideo ? "auto" : "audio",
                }),
                redirect: "error",
                signal: cobaltSignal,
              },
              { maxResponseBytes: 1024 * 1024 },
            );
            if (cRes.ok) {
              const cData = (await cRes.json()) as { status?: unknown; url?: unknown };
              if (typeof cData.url === "string" && isSafeCobaltHttpsUrl(cData.url)) {
                downloaded = await downloadStreamWithRangeResume({
                  streamUrl: cData.url,
                  outAbsPath,
                  headers: {
                    "User-Agent": DEFAULT_BROWSER_USER_AGENT,
                    Accept: "*/*",
                  },
                  includeVideo,
                  maxBytes: maxLinkDownloadBytes(),
                  maxAttempts: 3,
                  label: "Cobalt stream",
                  validateStreamUrl: isSafeCobaltHttpsUrl,
                  fetchImpl: fetchPinnedCobaltStream,
                  signal,
                  onLog,
                  verifyWithFfprobe: true,
                });
              }
            }
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          if (err instanceof ApiError && err.code === "UPLOAD_SIZE_EXCEEDED") throw err;
          emitDownloadLog(
            onLog,
            "warn",
            "cobalt",
            `Cobalt fallback failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (!downloaded) {
        throw lastErr ?? new Error("yt-dlp failed");
      }

      // Normalize yt-dlp output suffix if merged to .mp4 / .mkv / .webm
      const existsDirect = await fs.stat(outAbsPath).catch(() => null);
      if (!existsDirect) {
        for (const ext of [".mp4", ".mkv", ".webm", ".m4a", ".opus"]) {
          const candidate = `${outAbsPath}${ext}`;
          if (await fs.stat(candidate).catch(() => null)) {
            await fs.rename(candidate, outAbsPath);
            break;
          }
        }
      }

      const downloadedStat = await fs.stat(outAbsPath).catch(() => null);
      if (downloadedStat && downloadedStat.size > maxLinkDownloadBytes()) {
        await fs.rm(outAbsPath, { force: true }).catch(() => {});
        const limitMiB = Math.ceil(maxLinkDownloadBytes() / (1024 * 1024));
        throw new ApiError(
          "UPLOAD_SIZE_EXCEEDED",
          `This video exceeds the ${limitMiB} MiB server download limit. Choose a lower-resolution link or upload a smaller file.`,
        );
      }

      emitDownloadLog(onLog, "info", "probe", "Verifying downloaded container, audio track, and duration via ffprobe...");
      const probeResult = await defaultMediaTools.probe({
        absPath: outAbsPath,
        sourceKind: includeVideo ? "VIDEO" : "AUDIO",
        maxLenMin,
        aiMock,
        signal,
      });
      emitDownloadLog(
        onLog,
        "ok",
        "probe",
        `Verified media ready: ${Math.round(probeResult.durationSeconds)}s (${probeResult.format}).`,
      );
      return probeResult;
    } catch (err) {
      if (err instanceof ApiError) {
        emitDownloadLog(onLog, "error", "error", err.message);
        throw err;
      }
      if (err instanceof DOMException && err.name === "AbortError") throw err;

      const combinedStderr = [
        ...stderrParts,
        typeof err === "object" && err !== null && "stderr" in err
          ? String((err as { stderr?: string }).stderr ?? "")
          : "",
      ].join("\n");

      if (aiMock && isEnoent(err)) {
        if (/ip-blocked|blocked\.test|forbidden/i.test(effectiveUrl)) {
          throw new ApiError(
            "LINK_IP_BLOCKED",
            "This site blocks our server from downloading it. Please upload the file.",
          );
        }
        const stub = buildSilentWavStub(60);
        await fs.writeFile(outAbsPath, stub);
        return { durationSeconds: 60, hasAudio: true, hasVideo: Boolean(includeVideo), format: "wav" };
      }

      const classified = classifyLinkDownloadError({
        url: effectiveUrl,
        stderr: combinedStderr,
        hasCookies: Boolean(resolvedCookiesPath),
        isEnoentErr: isEnoent(err),
      });
      const reason = String((classified.details as { reason?: string } | undefined)?.reason ?? "UNKNOWN");
      emitDownloadLog(onLog, "error", "error", `[${reason}] ${classified.message}`);
      throw classified;
    } finally {
      if (tempCookieFile) {
        await fs.rm(tempCookieFile, { force: true }).catch(() => {});
      }
    }
  },

  async extractAudio({ sourceAbsPath, outAudioAbsPath, sourceKind, aiMock, signal }) {
    await fs.mkdir(path.dirname(outAudioAbsPath), { recursive: true });

    if (sourceKind === "AUDIO") {
      // Native audio containers are already accepted by STT providers; don't re-encode them.
      await fs.copyFile(sourceAbsPath, outAudioAbsPath);
      return;
    }

    if (aiMock) {
      await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
      return;
    }

    try {
      // Compact 16 kHz mono MP3 (32 kbps) keeps 15-min movies ~3.6 MB (well under Groq 25MB & Gemini 15MB inline caps)
      await execFileAsync(
        serverFfmpegBinary(),
        [
          "-y",
          "-threads",
          "1",
          "-filter_threads",
          "1",
          "-i",
          sourceAbsPath,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "32k",
          "-f",
          "mp3",
          outAudioAbsPath,
        ],
        { timeout: 120_000, signal },
      ).catch(async () => {
        await execFileAsync(
          serverFfmpegBinary(),
          [
            "-y",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-i",
            sourceAbsPath,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            outAudioAbsPath,
          ],
          { timeout: 120_000, signal },
        );
      });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;

      if (aiMock) {
        await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
        return;
      }

      if (isEnoent(err) || isCloudflareWorkerRuntime()) {
        try {
          const sourceHead = Buffer.alloc(64);
          const sourceHandle = await fs.open(sourceAbsPath, "r");
          let sourceBytes = 0;
          try {
            ({ bytesRead: sourceBytes } = await sourceHandle.read(sourceHead, 0, sourceHead.length, 0));
          } finally {
            await sourceHandle.close();
          }
          const nativeAudioFormat = detectMediaFormat(sourceHead.subarray(0, sourceBytes), "AUDIO");
          const isAudioOnlyContainer =
            ["wav", "mp3", "ogg", "aac", "webm"].includes(nativeAudioFormat ?? "") ||
            path.extname(sourceAbsPath).toLowerCase() === ".m4a";
          if (isAudioOnlyContainer) {
            await fs.copyFile(sourceAbsPath, outAudioAbsPath);
            return;
          }
        } catch {
          // A Worker may not expose a local filesystem; uploaded browser audio is handled by source prep.
        }
        throw new ApiError(
          "INTERNAL",
          "Server FFmpeg is unavailable. Upload a browser-extracted audio track or an audio-only media file.",
        );
      }

      throw new ApiError("INTERNAL", "Audio extraction failed.");
    }
  },

  async extractKeyframes({ sourceAbsPath, durationSeconds, maxFrames = 14, aiMock, signal }) {
    if (aiMock || !sourceAbsPath || durationSeconds <= 0) {
      return [];
    }

    const count = Math.max(4, Math.min(maxFrames, Math.floor(durationSeconds / 2) || 4));
    const timestamps: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const ratio = (i + 0.5) / count;
      const ts = Math.max(0.2, Math.min(durationSeconds - 0.2, ratio * durationSeconds));
      timestamps.push(Number(ts.toFixed(2)));
    }

    const frames: ExtractedKeyframe[] = [];
    // Render runs in 512 MB containers; keep keyframe FFmpeg invocations strictly serial.
    const batchSize = 1;

    for (let i = 0; i < timestamps.length; i += batchSize) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const batch = timestamps.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map(async (ts): Promise<ExtractedKeyframe | null> => {
          try {
            const { stdout } = await execFileAsync(
              serverFfmpegBinary(),
              [
                "-v",
                "error",
                "-ss",
                String(ts),
                "-i",
                sourceAbsPath,
                "-frames:v",
                "1",
                "-vf",
                "scale=512:-2",
                "-q:v",
                "6",
                "-f",
                "image2pipe",
                "-vcodec",
                "mjpeg",
                "pipe:1",
              ],
              {
                timeout: 15_000,
                maxBuffer: 2 * 1024 * 1024,
                encoding: "buffer",
                signal,
              },
            );
            const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
            if (buf.byteLength < 500) return null;
            return {
              timestampSec: ts,
              mimeType: "image/jpeg",
              dataBase64: buf.toString("base64"),
            };
          } catch (err) {
            if (err instanceof DOMException && err.name === "AbortError") throw err;
            return null;
          }
        }),
      );
      for (const item of results) {
        if (item) frames.push(item);
      }
    }

    return frames;
  },

  async syncBeatAudioClips({ beats, outWavAbsPath, aiMock, signal }) {
    if (beats.length === 0) {
      return { beatDurationsSec: [], totalSeconds: 0 };
    }

    await fs.mkdir(path.dirname(outWavAbsPath), { recursive: true });

    if (aiMock) {
      const durations = beats.map((b) =>
        Number(Math.max(b.minDurationSec, b.estimatedSec + 0.35).toFixed(2)),
      );
      await fs.writeFile(outWavAbsPath, beats[0]!.audio);
      return {
        beatDurationsSec: durations,
        totalSeconds: Number(durations.reduce((a, b) => a + b, 0).toFixed(2)),
      };
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-beats-"));
    try {
      const filePaths: string[] = [];
      const rawDurations: number[] = [];

      for (let i = 0; i < beats.length; i += 1) {
        const p = path.join(tmpDir, `beat_${String(i).padStart(3, "0")}.bin`);
        await fs.writeFile(p, beats[i]!.audio);
        filePaths.push(p);
        const dur = await probeMediaDurationSeconds(p, beats[i]!.estimatedSec, signal);
        rawDurations.push(dur);
      }

      const targetDurations = beats.map((b, i) =>
        Number(Math.max(b.minDurationSec, rawDurations[i]! + 0.35).toFixed(2)),
      );

      const inputs: string[] = ["-y"];
      const filterParts: string[] = [];
      const concatRefs: string[] = [];

      for (let i = 0; i < filePaths.length; i += 1) {
        inputs.push("-i", filePaths[i]!);
        const targetDur = targetDurations[i]!;
        filterParts.push(
          `[${i}:a]aresample=44100,aformat=sample_fmts=s16:channel_layouts=mono,apad=whole_dur=${targetDur.toFixed(3)},atrim=0:${targetDur.toFixed(3)}[a${i}]`,
        );
        concatRefs.push(`[a${i}]`);
      }

      const filterComplex = `${filterParts.join(";")};${concatRefs.join("")}concat=n=${filePaths.length}:v=0:a=1[ao_cat];[ao_cat]${buildNarrationMasteringFilter()}[ao]`;
      await execFileAsync(
        serverFfmpegBinary(),
        [
          ...inputs,
          "-filter_complex",
          filterComplex,
          "-map",
          "[ao]",
          "-c:a",
          "pcm_s16le",
          "-ar",
          "44100",
          "-ac",
          "1",
          outWavAbsPath,
        ],
        { timeout: 180_000, signal },
      );

      return {
        beatDurationsSec: targetDurations,
        totalSeconds: Number(targetDurations.reduce((a, b) => a + b, 0).toFixed(2)),
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  },

  async alignDubbingAudioClips({ cues, totalDurationSec, mode = "dubbing", outWavAbsPath, aiMock, signal }) {
    await fs.mkdir(path.dirname(outWavAbsPath), { recursive: true });
    if (cues.length === 0) {
      await fs.writeFile(outWavAbsPath, buildSilentWavStub(totalDurationSec ?? 5));
      return { placedCues: [], totalSeconds: Number((totalDurationSec ?? 0).toFixed(2)) };
    }

    if (aiMock) {
      const aligner =
        mode === "narration" ? computeSequentialNarrationAlignment : computeDubbingCueAlignment;
      const plan = aligner(
        cues.map((c) => ({
          index: c.index,
          start: c.start,
          end: c.end,
          rawDurationSec: Math.max(0.3, c.estimatedSec),
        })),
        totalDurationSec,
      );
      await fs.writeFile(outWavAbsPath, cues[0]!.audio);
      return plan;
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-dubbing-"));
    try {
      const sortedInput = [...cues].sort((a, b) => a.start - b.start || a.index - b.index);
      const filePaths: string[] = [];
      const probed: Array<{ index: number; start: number; end: number; rawDurationSec: number }> = [];

      for (let i = 0; i < sortedInput.length; i += 1) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const cue = sortedInput[i]!;
        const p = path.join(tmpDir, `cue_${String(i).padStart(4, "0")}.bin`);
        await fs.writeFile(p, cue.audio);
        filePaths.push(p);
        const dur = await probeMediaDurationSeconds(p, cue.estimatedSec, signal);
        probed.push({
          index: cue.index,
          start: cue.start,
          end: cue.end,
          rawDurationSec: dur,
        });
      }

      const aligner =
        mode === "narration" ? computeSequentialNarrationAlignment : computeDubbingCueAlignment;
      const plan = aligner(probed, totalDurationSec);
      const inputs: string[] = ["-y"];
      const filterParts: string[] = [];
      const concatRefs: string[] = [];
      let cursor = 0;
      let segCount = 0;

      for (let i = 0; i < plan.placedCues.length; i += 1) {
        const cuePlan = plan.placedCues[i]!;
        inputs.push("-i", filePaths[i]!);

        const gap = Number((cuePlan.placedStart - cursor).toFixed(3));
        if (gap >= 0.015) {
          const gapLabel = `g${segCount++}`;
          filterParts.push(
            `aevalsrc=0:channel_layout=mono:sample_rate=44100:d=${gap.toFixed(3)},aformat=sample_fmts=s16:channel_layouts=mono[${gapLabel}]`,
          );
          concatRefs.push(`[${gapLabel}]`);
        }

        const chain: string[] = [
          "aresample=44100",
          "aformat=sample_fmts=s16:channel_layouts=mono",
        ];
        if (cuePlan.atempo > 1.01) {
          chain.push(`atempo=${cuePlan.atempo.toFixed(3)}`);
        }
        chain.push(`atrim=0:${cuePlan.playDurationSec.toFixed(3)}`);
        if (cuePlan.trimmed && cuePlan.playDurationSec > 0.12) {
          const fadeStart = Math.max(0.05, cuePlan.playDurationSec - 0.03);
          chain.push(`afade=t=out:st=${fadeStart.toFixed(3)}:d=0.03`);
        }

        const cueLabel = `c${segCount++}`;
        filterParts.push(`[${i}:a]${chain.join(",")}[${cueLabel}]`);
        concatRefs.push(`[${cueLabel}]`);
        cursor = cuePlan.placedEnd;
      }

      const tailGap = Number((plan.totalSeconds - cursor).toFixed(3));
      if (tailGap >= 0.02) {
        const tailLabel = `t${segCount++}`;
        filterParts.push(
          `aevalsrc=0:channel_layout=mono:sample_rate=44100:d=${tailGap.toFixed(3)},aformat=sample_fmts=s16:channel_layouts=mono[${tailLabel}]`,
        );
        concatRefs.push(`[${tailLabel}]`);
      }

      const filterComplex = `${filterParts.join(";")};${concatRefs.join("")}concat=n=${concatRefs.length}:v=0:a=1[ao_cat];[ao_cat]${buildNarrationMasteringFilter()}[ao]`;
      await execFileAsync(
        serverFfmpegBinary(),
        [
          ...inputs,
          "-filter_complex",
          filterComplex,
          "-map",
          "[ao]",
          "-c:a",
          "pcm_s16le",
          "-ar",
          "44100",
          "-ac",
          "1",
          outWavAbsPath,
        ],
        { timeout: 300_000, signal },
      );

      return plan;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  },

  async masterNarrationAudio({ audio, outWavAbsPath, estimatedSec = 5, aiMock, signal }) {
    await fs.mkdir(path.dirname(outWavAbsPath), { recursive: true });
    if (aiMock) {
      await fs.writeFile(outWavAbsPath, audio);
      return { totalSeconds: estimatedSec };
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-nar-master-"));
    try {
      const inPath = path.join(tmpDir, "raw_tts.bin");
      await fs.writeFile(inPath, audio);
      try {
        await execFileAsync(
          serverFfmpegBinary(),
          [
            "-y",
            "-i",
            inPath,
            "-af",
            buildNarrationMasteringFilter(),
            "-c:a",
            "pcm_s16le",
            "-ar",
            "44100",
            "-ac",
            "1",
            outWavAbsPath,
          ],
          { timeout: 120_000, signal },
        );
        const dur = await probeMediaDurationSeconds(outWavAbsPath, estimatedSec, signal);
        return { totalSeconds: dur };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        await fs.writeFile(outWavAbsPath, audio);
        return { totalSeconds: estimatedSec };
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  },
};

export type LinkMeta = {
  platform: "YouTube" | "TikTok" | "Facebook" | "Instagram" | "Bilibili" | "RedNote" | "Other";
  title: string | null;
  durationSeconds: number | null;
};

export function detectLinkPlatform(url: string): LinkMeta["platform"] {
  if (/(?:youtube\.com|youtu\.be)/i.test(url)) return "YouTube";
  if (/tiktok\.com/i.test(url)) return "TikTok";
  if (/(?:facebook\.com|fb\.watch|fb\.com)/i.test(url)) return "Facebook";
  if (/instagram\.com/i.test(url)) return "Instagram";
  if (/(?:bilibili\.com|b23\.tv|bili2233\.cn)/i.test(url)) return "Bilibili";
  if (/(?:xiaohongshu\.com|xhslink\.com|xhs\.cn)/i.test(url)) return "RedNote";
  return "Other";
}

export async function probeLinkMeta(opts: {
  url: string;
  cookiesText?: string | null;
  aiMock?: boolean;
  signal?: AbortSignal;
  onLog?: (entry: LinkDownloadLogEntry) => void;
}): Promise<LinkMeta> {
  const effectiveUrl = await resolveShortMediaUrl(opts.url, {
    cookiesText: opts.cookiesText,
    aiMock: opts.aiMock,
    signal: opts.signal,
    onLog: opts.onLog,
  }).catch(() => opts.url);
  const platform = detectLinkPlatform(effectiveUrl);
  emitDownloadLog(opts.onLog, "info", "inspect", `Probing ${platform} link metadata...`);

  if (opts.aiMock) {
    emitDownloadLog(opts.onLog, "ok", "inspect", `Detected ${platform} Video (mock metadata).`);
    return {
      platform,
      title: `${platform} Video`,
      durationSeconds: 60,
    };
  }

  // Fast non-blocking oEmbed / lightweight page title check
  try {
    if (platform === "YouTube") {
      const res = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(effectiveUrl)}&format=json`,
        { signal: AbortSignal.timeout(4000) },
      );
      if (res.ok) {
        const json = (await res.json()) as { title?: string };
        const title = typeof json.title === "string" && json.title.trim() ? json.title.trim() : null;
        if (title) emitDownloadLog(opts.onLog, "ok", "inspect", `Resolved YouTube title: ${title}`);
        return {
          platform,
          title,
          durationSeconds: null,
        };
      }
    } else if (platform === "TikTok") {
      const res = await fetch(
        `https://www.tiktok.com/oembed?url=${encodeURIComponent(effectiveUrl)}`,
        { signal: AbortSignal.timeout(4000) },
      );
      if (res.ok) {
        const json = (await res.json()) as { title?: string };
        const title = typeof json.title === "string" && json.title.trim() ? json.title.trim() : null;
        if (title) emitDownloadLog(opts.onLog, "ok", "inspect", `Resolved TikTok title: ${title}`);
        return {
          platform,
          title,
          durationSeconds: null,
        };
      }
    } else if (platform === "Bilibili" || platform === "RedNote") {
      const linkHeaders = resolveLinkHeaders(effectiveUrl);
      const cookieHeader = buildCookieHeaderFromText(opts.cookiesText);
      const res = await fetch(effectiveUrl, {
        headers: {
          ...(linkHeaders.referer ? { Referer: linkHeaders.referer } : {}),
          ...(linkHeaders.origin ? { Origin: linkHeaders.origin } : {}),
          ...(linkHeaders.userAgent ? { "User-Agent": linkHeaders.userAgent } : {}),
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const html = (await res.text()).slice(0, 64_000);
        const ogMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ??
          html.match(/<title>([^<]+)<\/title>/i);
        const title = ogMatch?.[1]?.replace(/_哔哩哔哩.*|_bilibili.*|\s*-\s*小红书/i, "").trim();
        if (title) {
          emitDownloadLog(opts.onLog, "ok", "inspect", `Resolved ${platform} title: ${title}`);
          return { platform, title, durationSeconds: null };
        }
      }
    }
  } catch {
    // ignore oEmbed / title probe failure
  }

  return {
    platform,
    title: null,
    durationSeconds: null,
  };
}

