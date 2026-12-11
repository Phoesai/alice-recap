import fs from "node:fs/promises";
import path from "node:path";
import { ApiError } from "@alice/core/errors";
import {
  detectMediaFormat,
  isSafeExternalHttpUrl,
  sanitizeDiagnosticText,
  type LinkDownloadLogEntry,
} from "@alice/core/upload";
import type { ParsedYtDlpProgress } from "@alice/pipeline";

const DEFAULT_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const DEFAULT_RESOLVE_TIMEOUT_MS = 10_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 75_000;
const MAX_RESOLVED_STREAM_BYTES = 500 * 1024 * 1024;

export type PureHttpResolvedStream = {
  streamUrl: string;
  title: string | null;
  durationSeconds: number | null;
  source: "relay" | "youtube-innertube" | "cobalt";
  headers: Record<string, string>;
};

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
    if (host === "youtu.be") {
      const candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
      return YOUTUBE_VIDEO_ID_RE.test(candidate) ? candidate : null;
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtube-nocookie.com") {
      const vParam = parsed.searchParams.get("v") ?? "";
      if (YOUTUBE_VIDEO_ID_RE.test(vParam)) return vParam;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0]!)) {
        const candidate = parts[1]!;
        if (YOUTUBE_VIDEO_ID_RE.test(candidate)) return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function cookiesToHttpHeader(
  rawCookies: string | null | undefined,
  domainFilter = "youtube.com",
): string | null {
  if (!rawCookies) return null;
  const trimmed = rawCookies.replace(/\0/g, "").trim();
  if (!trimmed) return null;

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const pairs: string[] = [];
  const seenNames = new Set<string>();

  for (const line of lines) {
    if (line.startsWith("#") && !line.startsWith("#HttpOnly_")) continue;
    const normalizedLine = line.startsWith("#HttpOnly_") ? line.slice("#HttpOnly_".length) : line;
    const cols = normalizedLine.split("\t");
    if (cols.length >= 7) {
      const domain = cols[0]!.toLowerCase().replace(/^\./, "");
      const name = cols[5]!.trim();
      const value = cols[6]!.trim();
      if (
        name &&
        (!domainFilter ||
          domain === domainFilter ||
          domain.endsWith(`.${domainFilter}`) ||
          domain.includes("google"))
      ) {
        if (!seenNames.has(name)) {
          seenNames.add(name);
          pairs.push(`${name}=${value}`);
        }
      }
      continue;
    }

    const stripped = line.replace(/^cookie:\s*/i, "");
    for (const seg of stripped.split(";")) {
      const eq = seg.indexOf("=");
      if (eq <= 0) continue;
      const k = seg.slice(0, eq).trim();
      const v = seg.slice(eq + 1).trim();
      if (!k || /^(path|domain|expires|max-age|secure|httponly|samesite)$/i.test(k)) continue;
      if (!seenNames.has(k)) {
        seenNames.add(k);
        pairs.push(`${k}=${v}`);
      }
    }
  }

  return pairs.length > 0 ? pairs.join("; ") : null;
}

function isAllowedResolvedStreamUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if ((host === "localhost" || host === "127.0.0.1") && process.env.NODE_ENV !== "production") {
    return true;
  }
  return isSafeExternalHttpUrl(rawUrl);
}

export function parseRelayResponsePayload(payload: unknown): {
  streamUrl: string | null;
  title: string | null;
  durationSeconds: number | null;
  errorMessage?: string | null;
} {
  if (!payload || typeof payload !== "object") {
    return { streamUrl: null, title: null, durationSeconds: null };
  }
  const obj = payload as Record<string, unknown>;

  if (obj.status === "error" || obj.ok === false) {
    const nestedErr =
      typeof obj.error === "string"
        ? obj.error
        : obj.error && typeof obj.error === "object" && typeof (obj.error as { code?: unknown }).code === "string"
          ? String((obj.error as { code?: unknown }).code)
          : typeof obj.text === "string"
            ? obj.text
            : null;
    return {
      streamUrl: null,
      title: null,
      durationSeconds: null,
      errorMessage: nestedErr,
    };
  }

  let candidateUrl: string | null = null;
  if (typeof obj.url === "string" && obj.url.trim()) {
    candidateUrl = obj.url.trim();
  } else if (typeof obj.streamUrl === "string" && obj.streamUrl.trim()) {
    candidateUrl = obj.streamUrl.trim();
  } else if (Array.isArray(obj.picker) && obj.picker.length > 0) {
    const videoPick =
      obj.picker.find(
        (item) =>
          item &&
          typeof item === "object" &&
          ((item as { type?: unknown }).type === "video" || !(item as { type?: unknown }).type) &&
          typeof (item as { url?: unknown }).url === "string",
      ) ?? obj.picker[0];
    if (videoPick && typeof videoPick === "object" && typeof (videoPick as { url?: unknown }).url === "string") {
      candidateUrl = ((videoPick as { url: string }).url || "").trim() || null;
    }
  } else if (obj.data && typeof obj.data === "object") {
    const dataObj = obj.data as Record<string, unknown>;
    if (typeof dataObj.url === "string" && dataObj.url.trim()) {
      candidateUrl = dataObj.url.trim();
    } else if (typeof dataObj.hdplay === "string" && dataObj.hdplay.trim()) {
      candidateUrl = dataObj.hdplay.trim();
    } else if (typeof dataObj.play === "string" && dataObj.play.trim()) {
      candidateUrl = dataObj.play.trim();
    }
  }

  const rawTitle =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim()
      : typeof obj.filename === "string" && obj.filename.trim()
        ? obj.filename.trim().replace(/\.[a-z0-9]{2,5}$/i, "")
        : null;

  const rawDur = Number(obj.durationSeconds ?? obj.duration);
  const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : null;

  return {
    streamUrl: candidateUrl,
    title: rawTitle,
    durationSeconds,
  };
}

export async function resolveViaStreamRelay(opts: {
  url: string;
  resolverUrl: string;
  relaySecret?: string | null;
  videoQuality?: string;
  audioFormat?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onLog?: (entry: LinkDownloadLogEntry) => void;
}): Promise<PureHttpResolvedStream | null> {
  const endpoint = opts.resolverUrl.trim();
  if (!endpoint || !isAllowedResolvedStreamUrl(endpoint)) {
    return null;
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = Math.max(1_000, Math.min(20_000, opts.timeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS));
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;

  const hostLabel = (() => {
    try {
      return new URL(endpoint).hostname;
    } catch {
      return "relay";
    }
  })();

  opts.onLog?.({
    ts: new Date().toISOString(),
    level: "info",
    step: "relay",
    detail: `Resolving direct stream via Custom Relay (${hostLabel})...`,
  });

  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": DEFAULT_BROWSER_USER_AGENT,
    };
    if (opts.relaySecret?.trim()) {
      headers["X-Relay-Secret"] = opts.relaySecret.trim();
    }

    const res = await fetchFn(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        url: opts.url,
        videoQuality: opts.videoQuality ?? "720",
        audioFormat: opts.audioFormat ?? "mp3",
      }),
      signal: combinedSignal,
    });

    if (!res.ok) {
      opts.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: "relay",
        detail: `Stream relay returned HTTP ${res.status}; continuing to fallback.`,
      });
      return null;
    }

    const json = await res.json().catch(() => null);
    const parsed = parseRelayResponsePayload(json);
    if (!parsed.streamUrl || !isAllowedResolvedStreamUrl(parsed.streamUrl)) {
      opts.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: "relay",
        detail: parsed.errorMessage
          ? `Stream relay reported: ${sanitizeDiagnosticText(parsed.errorMessage)}`
          : "Stream relay returned no safe playable stream URL.",
      });
      return null;
    }

    opts.onLog?.({
      ts: new Date().toISOString(),
      level: "ok",
      step: "relay",
      detail: `Resolved direct MP4 stream via ${hostLabel}.`,
    });

    return {
      streamUrl: parsed.streamUrl,
      title: parsed.title,
      durationSeconds: parsed.durationSeconds,
      source: "relay",
      headers: {
        "User-Agent": DEFAULT_BROWSER_USER_AGENT,
        Accept: "*/*",
      },
    };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    opts.onLog?.({
      ts: new Date().toISOString(),
      level: "warn",
      step: "relay",
      detail: `Stream relay unreachable (${err instanceof Error ? sanitizeDiagnosticText(err.message) : "timeout"}); continuing to fallback.`,
    });
    return null;
  }
}

type InnerTubeFormatCandidate = {
  itag?: number;
  url?: string;
  mimeType?: string;
  qualityLabel?: string;
  height?: number;
  width?: number;
  audioQuality?: string;
  audioChannels?: number;
  contentLength?: string;
};

type InnerTubePlayerPayload = {
  playabilityStatus?: {
    status?: string;
    reason?: string;
  };
  videoDetails?: {
    videoId?: string;
    title?: string;
    lengthSeconds?: string;
  };
  streamingData?: {
    formats?: InnerTubeFormatCandidate[];
    adaptiveFormats?: InnerTubeFormatCandidate[];
  };
};

function selectBestPlayableYouTubeFormat(
  player: InnerTubePlayerPayload | null,
): {
  url: string;
  title: string | null;
  durationSeconds: number | null;
} | null {
  if (!player || player.playabilityStatus?.status !== "OK") {
    return null;
  }
  const muxed = (player.streamingData?.formats ?? []).filter(
    (f): f is InnerTubeFormatCandidate & { url: string } =>
      typeof f?.url === "string" &&
      f.url.startsWith("http") &&
      isAllowedResolvedStreamUrl(f.url),
  );
  const adaptiveWithAudioOrMuxed = (player.streamingData?.adaptiveFormats ?? []).filter(
    (f): f is InnerTubeFormatCandidate & { url: string } =>
      typeof f?.url === "string" &&
      f.url.startsWith("http") &&
      isAllowedResolvedStreamUrl(f.url) &&
      typeof f.mimeType === "string" &&
      f.mimeType.toLowerCase().includes("video/mp4") &&
      Boolean(f.audioQuality || (f.audioChannels && f.audioChannels > 0)),
  );

  const candidates = [...muxed, ...adaptiveWithAudioOrMuxed];
  if (candidates.length === 0) return null;

  const scoreFormat = (f: InnerTubeFormatCandidate): number => {
    const mime = (f.mimeType ?? "").toLowerCase();
    const isMp4 = mime.includes("mp4") ? 1000 : mime.includes("webm") ? 400 : 100;
    const h = typeof f.height === "number" ? f.height : f.itag === 22 ? 720 : f.itag === 18 ? 360 : 240;
    // Prefer <= 720p muxed MP4 on 512MB cloud containers
    const heightScore = h <= 720 ? h : Math.max(100, 1080 - (h - 720));
    return isMp4 + heightScore;
  };

  candidates.sort((a, b) => scoreFormat(b) - scoreFormat(a));
  const best = candidates[0]!;
  const title =
    typeof player.videoDetails?.title === "string" && player.videoDetails.title.trim()
      ? player.videoDetails.title.trim()
      : null;
  const rawDur = Number(player.videoDetails?.lengthSeconds);
  const durationSeconds = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : null;

  return {
    url: best.url,
    title,
    durationSeconds,
  };
}

export function extractYtInitialPlayerResponseFromHtml(html: string): InnerTubePlayerPayload | null {
  const marker = "ytInitialPlayerResponse";
  const startIdx = html.indexOf(marker);
  if (startIdx < 0) return null;
  const braceStart = html.indexOf("{", startIdx);
  if (braceStart < 0) return null;

  let depth = 0;
  let inStr = false;
  let escaped = false;
  const maxEnd = Math.min(html.length, braceStart + 750_000);

  for (let i = braceStart; i < maxEnd; i += 1) {
    const ch = html[i]!;
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(braceStart, i + 1)) as InnerTubePlayerPayload;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

const INNERTUBE_CLIENTS = [
  {
    label: "ANDROID_VR",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    clientId: "28",
    context: {
      client: {
        clientName: "ANDROID_VR",
        clientVersion: "1.60.19",
        deviceMake: "Oculus",
        deviceModel: "Quest 3",
        androidSdkVersion: 32,
        osName: "Android",
        osVersion: "12L",
        hl: "en",
        gl: "US",
      },
    },
  },
  {
    label: "IOS",
    userAgent: "com.google.ios.youtube/19.45.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)",
    clientId: "5",
    context: {
      client: {
        clientName: "IOS",
        clientVersion: "19.45.4",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        osName: "iPhone",
        osVersion: "18.1.0.22B83",
        hl: "en",
        gl: "US",
      },
    },
  },
] as const;

export async function resolveYouTubeInnerTubeDirect(opts: {
  url: string;
  youtubeCookies?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onLog?: (entry: LinkDownloadLogEntry) => void;
}): Promise<PureHttpResolvedStream | null> {
  const videoId = extractYouTubeVideoId(opts.url);
  if (!videoId) return null;

  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutMs = Math.max(1_000, Math.min(14_000, opts.timeoutMs ?? 9_000));
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;

  const cookieHeader = cookiesToHttpHeader(opts.youtubeCookies, "youtube.com");

  opts.onLog?.({
    ts: new Date().toISOString(),
    level: "info",
    step: "innertube",
    detail: `Resolving YouTube stream via pure-HTTP InnerTube (${videoId}${cookieHeader ? ", with cookies" : ""})...`,
  });

  for (const profile of INNERTUBE_CLIENTS) {
    if (combinedSignal.aborted) break;
    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": profile.userAgent,
        "X-YouTube-Client-Name": profile.clientId,
        "X-YouTube-Client-Version": profile.context.client.clientVersion,
        Origin: "https://www.youtube.com",
      };
      if (cookieHeader) {
        headers.Cookie = cookieHeader;
      }

      const res = await fetchFn("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers,
        body: JSON.stringify({
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
          context: profile.context,
        }),
        signal: combinedSignal,
      });

      if (!res.ok) continue;
      const json = (await res.json().catch(() => null)) as InnerTubePlayerPayload | null;
      const picked = selectBestPlayableYouTubeFormat(json);
      if (picked) {
        opts.onLog?.({
          ts: new Date().toISOString(),
          level: "ok",
          step: "innertube",
          detail: `Resolved direct YouTube MP4 stream via InnerTube (${profile.label}).`,
        });
        return {
          streamUrl: picked.url,
          title: picked.title,
          durationSeconds: picked.durationSeconds,
          source: "youtube-innertube",
          headers: {
            "User-Agent": profile.userAgent,
            Accept: "*/*",
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
        };
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
    }
  }

  // Web watch-page player response fallback (especially effective when YOUTUBE_COOKIES are supplied)
  if (!combinedSignal.aborted) {
    try {
      const watchHeaders: Record<string, string> = {
        "User-Agent": DEFAULT_BROWSER_USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      };
      if (cookieHeader) {
        watchHeaders.Cookie = cookieHeader;
      }
      const watchRes = await fetchFn(
        `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&bpctr=9999999999&has_verified=1`,
        {
          method: "GET",
          headers: watchHeaders,
          signal: combinedSignal,
        },
      );
      if (watchRes.ok) {
        const html = await watchRes.text();
        const player = extractYtInitialPlayerResponseFromHtml(html);
        const picked = selectBestPlayableYouTubeFormat(player);
        if (picked) {
          opts.onLog?.({
            ts: new Date().toISOString(),
            level: "ok",
            step: "innertube",
            detail: "Resolved direct YouTube MP4 stream via Web Player response.",
          });
          return {
            streamUrl: picked.url,
            title: picked.title,
            durationSeconds: picked.durationSeconds,
            source: "youtube-innertube",
            headers: {
              "User-Agent": DEFAULT_BROWSER_USER_AGENT,
              Referer: "https://www.youtube.com/",
              Accept: "*/*",
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
          };
        }
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
    }
  }

  opts.onLog?.({
    ts: new Date().toISOString(),
    level: "warn",
    step: "innertube",
    detail: "Pure-HTTP YouTube player returned no unencrypted direct stream; falling back to yt-dlp.",
  });
  return null;
}

export async function resolveViaCobalt(opts: {
  url: string;
  apiUrl?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onLog?: (entry: LinkDownloadLogEntry) => void;
}): Promise<PureHttpResolvedStream | null> {
  const endpoint = (opts.apiUrl?.trim() || process.env.COBALT_API_URL?.trim() || "").replace(/\/$/, "");
  if (!endpoint || !isSafeExternalHttpUrl(endpoint)) return null;
  const fetchFn = opts.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(Math.max(1_000, Math.min(20_000, opts.timeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS)));
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
  let host = "Cobalt";
  try {
    host = new URL(endpoint).hostname;
    opts.onLog?.({
      ts: new Date().toISOString(),
      level: "info",
      step: "cobalt",
      detail: `Trying Cobalt pure-HTTP resolver (${host})...`,
    });
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ url: opts.url, videoQuality: "720", downloadMode: "auto", audioFormat: "mp3" }),
      signal,
    });
    if (!response.ok) {
      opts.onLog?.({ ts: new Date().toISOString(), level: "warn", step: "cobalt", detail: `Cobalt returned HTTP ${response.status}.` });
      return null;
    }
    const parsed = parseRelayResponsePayload(await response.json().catch(() => null));
    if (!parsed.streamUrl || !isAllowedResolvedStreamUrl(parsed.streamUrl)) {
      opts.onLog?.({
        ts: new Date().toISOString(), level: "warn", step: "cobalt",
        detail: parsed.errorMessage ? `Cobalt reported: ${sanitizeDiagnosticText(parsed.errorMessage)}` : "Cobalt returned no safe direct stream URL.",
      });
      return null;
    }
    opts.onLog?.({ ts: new Date().toISOString(), level: "ok", step: "cobalt", detail: "Resolved a direct stream with Cobalt." });
    return {
      streamUrl: parsed.streamUrl,
      title: parsed.title,
      durationSeconds: parsed.durationSeconds,
      source: "cobalt",
      headers: { "User-Agent": DEFAULT_BROWSER_USER_AGENT, Accept: "*/*" },
    };
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    opts.onLog?.({
      ts: new Date().toISOString(), level: "warn", step: "cobalt",
      detail: `Cobalt resolver request failed at ${host}; checking remaining resolver options.`,
    });
    return null;
  }
}

export async function resolvePureHttpStream(opts: {
  url: string;
  platform?: string;
  resolverUrl?: string | null;
  relaySecret?: string | null;
  youtubeCookies?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onLog?: (entry: LinkDownloadLogEntry) => void;
}): Promise<PureHttpResolvedStream | null> {
  const cleanResolverUrl = opts.resolverUrl?.trim() || process.env.STREAM_RESOLVER_URL?.trim() || "";
  const cleanSecret =
    opts.relaySecret?.trim() ||
    process.env.STREAM_RELAY_SECRET?.trim() ||
    process.env.RELAY_SECRET?.trim() ||
    null;

  if (cleanResolverUrl) {
    const viaRelay = await resolveViaStreamRelay({
      url: opts.url,
      resolverUrl: cleanResolverUrl,
      relaySecret: cleanSecret,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      fetchImpl: opts.fetchImpl,
      onLog: opts.onLog,
    });
    if (viaRelay) return viaRelay;
  }

  const viaCobalt = await resolveViaCobalt({
    url: opts.url,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    fetchImpl: opts.fetchImpl,
    onLog: opts.onLog,
  });
  if (viaCobalt) return viaCobalt;

  const isYouTube =
    opts.platform === "YouTube" || Boolean(extractYouTubeVideoId(opts.url));
  if (isYouTube && !cleanResolverUrl) {
    return resolveYouTubeInnerTubeDirect({
      url: opts.url,
      youtubeCookies: opts.youtubeCookies ?? process.env.YOUTUBE_COOKIES ?? null,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      fetchImpl: opts.fetchImpl,
      onLog: opts.onLog,
    });
  }

  // Also try InnerTube if relay failed on a YouTube URL
  if (isYouTube && cleanResolverUrl) {
    return resolveYouTubeInnerTubeDirect({
      url: opts.url,
      youtubeCookies: opts.youtubeCookies ?? process.env.YOUTUBE_COOKIES ?? null,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      fetchImpl: opts.fetchImpl,
      onLog: opts.onLog,
    });
  }

  return null;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0.0KiB/s";
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(2)}MiB/s`;
  }
  return `${(bytesPerSec / 1024).toFixed(1)}KiB/s`;
}

function formatEta(remainingSec: number): string {
  if (!Number.isFinite(remainingSec) || remainingSec <= 0) return "00:00";
  const total = Math.min(359_999, Math.ceil(remainingSec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export async function downloadPureHttpStream(opts: {
  resolved: PureHttpResolvedStream;
  outAbsPath: string;
  writeBytes?: (bytes: Uint8Array, contentType: string) => Promise<void>;
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onLog?: (entry: LinkDownloadLogEntry) => void;
  onProgress?: (progress: ParsedYtDlpProgress) => void;
}): Promise<{ ok: boolean; bytes: number; format: string | null }> {
  const { resolved } = opts;
  if (!isAllowedResolvedStreamUrl(resolved.streamUrl)) {
    return { ok: false, bytes: 0, format: null };
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? MAX_RESOLVED_STREAM_BYTES;
  const timeoutMs = Math.max(5_000, Math.min(180_000, opts.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS));
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = opts.signal
    ? AbortSignal.any([opts.signal, timeoutSignal])
    : timeoutSignal;

  if (!opts.writeBytes) await fs.mkdir(path.dirname(opts.outAbsPath), { recursive: true });
  const partPath = opts.writeBytes ? null : `${opts.outAbsPath}.http-part-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const chunks: Uint8Array[] = [];

  const startedAtMs = Date.now();
  let receivedBytes = 0;
  let totalBytes: number | null = null;
  let lastEmitMs = 0;

  const emitProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastEmitMs < 200) return;
    lastEmitMs = now;
    const elapsedSec = Math.max(0.05, (now - startedAtMs) / 1000);
    const bps = receivedBytes / elapsedSec;
    const pct =
      totalBytes && totalBytes > 0
        ? Math.min(100, Math.round((receivedBytes / totalBytes) * 1000) / 10)
        : force
          ? 100
          : Math.min(95, Math.round((receivedBytes / (5 * 1024 * 1024)) * 1000) / 10);
    const speed = formatSpeed(bps);
    const eta =
      totalBytes && totalBytes > receivedBytes && bps > 0
        ? formatEta((totalBytes - receivedBytes) / bps)
        : force
          ? "00:00"
          : null;
    const sizeLabel =
      totalBytes && totalBytes > 0 ? `${(totalBytes / (1024 * 1024)).toFixed(1)}MiB` : null;
    const percentLabel = Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
    const formatted = [
      `Download ${percentLabel}${sizeLabel ? ` of ${sizeLabel}` : ""}`,
      speed,
      ...(eta ? [`ETA ${eta}`] : []),
    ].join(" · ");

    opts.onProgress?.({
      percent: pct,
      percentLabel,
      size: sizeLabel,
      speed,
      eta,
      formatted,
    });
  };

  try {
    const res = await fetchFn(resolved.streamUrl, {
      method: "GET",
      redirect: "follow",
      headers: resolved.headers,
      signal: combinedSignal,
    });

    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      opts.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: resolved.source,
        detail: `Direct stream returned HTTP ${res.status}; falling back to yt-dlp.`,
      });
      return { ok: false, bytes: 0, format: null };
    }

    const cl = Number(res.headers.get("content-length"));
    if (Number.isFinite(cl) && cl > 0) {
      totalBytes = cl;
      if (totalBytes > maxBytes) {
        await res.body?.cancel?.().catch(() => {});
        throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Video stream exceeds maximum size limit.");
      }
    }

    const fh = partPath ? await fs.open(partPath, "w") : null;
    let headSample = Buffer.alloc(0);
    try {
      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          if (receivedBytes + value.byteLength > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Video stream exceeds maximum size limit.");
          }
          const chunkBuf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          if (headSample.length < 64) {
            headSample = Buffer.concat([
              headSample,
              chunkBuf.subarray(0, 64 - headSample.length),
            ]);
          }
          if (fh) await fh.write(chunkBuf, 0, chunkBuf.length, receivedBytes);
          else chunks.push(new Uint8Array(value));
          receivedBytes += chunkBuf.length;
          emitProgress(false);
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > maxBytes) {
          throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Video stream exceeds maximum size limit.");
        }
        headSample = buf.subarray(0, Math.min(64, buf.byteLength));
        if (buf.byteLength > 0) {
          if (fh) await fh.write(buf, 0, buf.byteLength, 0);
          else chunks.push(new Uint8Array(buf));
          receivedBytes += buf.byteLength;
          emitProgress(false);
        }
      }
    } finally {
      await fh?.close().catch(() => {});
    }

    if (receivedBytes <= 512) {
      return { ok: false, bytes: 0, format: null };
    }

    const format =
      detectMediaFormat(headSample, "VIDEO") ?? detectMediaFormat(headSample, "AUDIO");
    if (!format) {
      opts.onLog?.({
        ts: new Date().toISOString(),
        level: "warn",
        step: resolved.source,
        detail: "Direct HTTP stream failed media container header check; falling back to yt-dlp.",
      });
      return { ok: false, bytes: 0, format: null };
    }

    emitProgress(true);
    if (opts.writeBytes) {
      const bytes = new Uint8Array(receivedBytes);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      await opts.writeBytes(bytes, `video/${format}`);
    } else if (partPath) {
      await fs.rename(partPath, opts.outAbsPath);
    }
    return {
      ok: true,
      bytes: receivedBytes,
      format,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (opts.signal?.aborted) throw err;
    opts.onLog?.({
      ts: new Date().toISOString(),
      level: "warn",
      step: resolved.source,
      detail: `Pure-HTTP stream download failed (${err instanceof Error ? sanitizeDiagnosticText(err.message) : "error"}); falling back to yt-dlp.`,
    });
    return { ok: false, bytes: 0, format: null };
  } finally {
    if (partPath) await fs.rm(partPath, { force: true }).catch(() => {});
  }
}
