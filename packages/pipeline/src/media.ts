import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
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
  type SpecificCookiePlatform,
} from "@alice/core/upload";

const execFileAsync = promisify(execFile);

export type ProbeResult = {
  durationSeconds: number;
  hasAudio: boolean;
  hasVideo?: boolean;
  format: string;
};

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
    outWavAbsPath: string;
    aiMock: boolean;
    signal?: AbortSignal;
  }): Promise<{ placedCues: AlignedDubbingCuePlan[]; totalSeconds: number }>;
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

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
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
      ["-v", "quiet", "-print_format", "json", "-show_format", absPath],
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

export function resolveLinkHeaders(url: string): { referer?: string; userAgent?: string } {
  const platform = detectLinkPlatform(url);
  if (platform === "Bilibili") {
    return {
      referer: "https://www.bilibili.com/",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "RedNote") {
    return {
      referer: "https://www.xiaohongshu.com/",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "TikTok") {
    return {
      referer: "https://www.tiktok.com/",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "Facebook") {
    return {
      referer: "https://www.facebook.com/",
      userAgent: DEFAULT_BROWSER_USER_AGENT,
    };
  }
  if (platform === "Instagram") {
    return {
      referer: "https://www.instagram.com/",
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
};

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

  const fetchFn = options.fetchImpl ?? fetch;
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
      return canonicalizeMediaUrl(currentUrl);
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

export function classifyLinkDownloadError(opts: {
  url: string;
  stderr: string;
  hasCookies: boolean;
  isEnoentErr?: boolean;
}): ApiError {
  const platform = detectLinkPlatform(opts.url);
  const stderr = opts.stderr ?? "";

  if (opts.isEnoentErr) {
    return new ApiError(
      "LINK_UNREACHABLE",
      "Video link downloader (yt-dlp) is unavailable on this server — please upload the MP4 file directly via 'Upload file'.",
    );
  }

  const isAuthOrBotBlock =
    /429|403|412|sign in|login required|cookies|bot|blocked|captcha|verify|security|anti-?bot|waf|access denied|http error 403/i.test(
      stderr,
    );
  const isUnsupportedOrExtractorFail =
    /unsupported url|no video formats|unable to extract|extractor error|video unavailable|not available/i.test(
      stderr,
    );

  if (platform === "RedNote") {
    if (!opts.hasCookies) {
      return new ApiError(
        isAuthOrBotBlock ? "LINK_IP_BLOCKED" : "LINK_UNREACHABLE",
        "RedNote requires session cookies — open 'Browse & Login / Cookies' above and paste your Cookie header or upload cookies.txt.",
      );
    }
    if (isAuthOrBotBlock) {
      return new ApiError(
        "LINK_IP_BLOCKED",
        "RedNote is blocking our server's datacenter IP — download the video on your device and upload the MP4 file directly via 'Upload file'.",
      );
    }
    return new ApiError(
      "LINK_UNREACHABLE",
      "Could not extract that RedNote video — refresh your RedNote cookies in 'Browse & Login / Cookies' or upload the MP4 file directly via 'Upload file'.",
    );
  }

  if (platform === "TikTok") {
    if (isAuthOrBotBlock || isUnsupportedOrExtractorFail || stderr.trim().length > 0) {
      return new ApiError(
        "LINK_IP_BLOCKED",
        "TikTok is blocking our server's cloud/datacenter IP — download the video on your device and upload the MP4 file directly via 'Upload file'.",
      );
    }
  }

  if (platform === "Bilibili") {
    if (!opts.hasCookies && isAuthOrBotBlock) {
      return new ApiError(
        "LINK_IP_BLOCKED",
        "Bilibili blocked this request or requires login — open 'Browse & Login / Cookies' above and paste your Cookie header, or upload the MP4 file directly via 'Upload file'.",
      );
    }
    if (isAuthOrBotBlock) {
      return new ApiError(
        "LINK_IP_BLOCKED",
        "Bilibili is blocking our server IP — download the video on your device and upload the MP4 file directly via 'Upload file'.",
      );
    }
  }

  if (isAuthOrBotBlock) {
    return new ApiError(
      "LINK_IP_BLOCKED",
      `${platform === "Other" ? "This site" : platform} blocked our server's IP or requires sign-in — add session cookies via 'Browse & Login / Cookies' or upload the MP4 file directly via 'Upload file'.`,
    );
  }

  if (isUnsupportedOrExtractorFail) {
    return new ApiError(
      "LINK_UNREACHABLE",
      `Could not extract video from this ${platform === "Other" ? "" : `${platform} `}link — paste the full canonical video URL or upload the MP4 file directly via 'Upload file'.`,
    );
  }

  return new ApiError(
    "LINK_UNREACHABLE",
    `Could not download that ${platform === "Other" ? "" : `${platform} `}link. Please upload the MP4 file directly via 'Upload file'.`,
  );
}

export function normalizeCookiesToNetscape(rawCookies: string, url: string): string {
  return normalizeCookiePayloadForPlatform(rawCookies, url);
}

export function buildYtDlpAttempts(opts: {
  url: string;
  outAbsPath: string;
  includeVideo?: boolean;
  cookiesPath?: string | null;
  proxy?: string | null;
}): string[][] {
  const baseFormatArgs = opts.includeVideo
    ? [
        "-f",
        "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[height<=1080]/best",
        "--merge-output-format",
        "mp4",
      ]
    : ["-f", "bestaudio/best"];

  const extraAuthArgs: string[] = [];
  if (opts.cookiesPath?.trim()) {
    extraAuthArgs.push("--cookies", opts.cookiesPath.trim());
  }
  if (opts.proxy?.trim()) {
    extraAuthArgs.push("--proxy", opts.proxy.trim());
  }

  const headers = resolveLinkHeaders(opts.url);
  if (headers.referer) {
    extraAuthArgs.push("--referer", headers.referer);
  }
  if (headers.userAgent) {
    extraAuthArgs.push("--user-agent", headers.userAgent);
  }

  const platform = detectLinkPlatform(opts.url);
  const commonTail = ["--max-filesize", "1G", "-o", opts.outAbsPath, "--", opts.url];

  if (platform === "YouTube") {
    return [
      [
        "--force-ipv4",
        "--socket-timeout",
        "30",
        "--no-playlist",
        "--geo-bypass",
        "--js-runtimes",
        "node",
        "--extractor-args",
        "youtube:player_client=android_vr,android,ios,mweb",
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
      [
        "--force-ipv4",
        "--socket-timeout",
        "30",
        "--no-playlist",
        "--geo-bypass",
        "--js-runtimes",
        "node",
        "--impersonate",
        "chrome",
        "--extractor-args",
        "youtube:player_client=tv_embedded,web_safari,web",
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
    ];
  }

  if (platform === "TikTok") {
    return [
      [
        "--force-ipv4",
        "--socket-timeout",
        "30",
        "--no-playlist",
        "--geo-bypass",
        "--impersonate",
        "chrome",
        "--extractor-args",
        "tiktok:api_hostname=api22-normal-c-useast2a.tiktokv.com,api16-normal-c-useast1a.tiktokv.com",
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
      [
        "--force-ipv4",
        "--socket-timeout",
        "30",
        "--no-playlist",
        "--geo-bypass",
        "--impersonate",
        "chrome",
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
      [
        "--force-ipv4",
        "--socket-timeout",
        "30",
        "--no-playlist",
        "--geo-bypass",
        ...extraAuthArgs,
        ...baseFormatArgs,
        ...commonTail,
      ],
    ];
  }

  return [
    [
      "--force-ipv4",
      "--socket-timeout",
      "30",
      "--no-playlist",
      "--geo-bypass",
      "--impersonate",
      "chrome",
      ...extraAuthArgs,
      ...baseFormatArgs,
      ...commonTail,
    ],
    [
      "--force-ipv4",
      "--socket-timeout",
      "30",
      "--no-playlist",
      "--geo-bypass",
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
  const msg = opts.stderr.toLowerCase();
  if (
    /403|forbidden|bot|not a bot|sign in|login|cookie|captcha|verify|blocked|unauthorized|invalid|expired|429|412|unable to extract/i.test(
      msg,
    )
  ) {
    return true;
  }
  const platform = detectLinkPlatform(opts.url);
  return platform === "TikTok" || platform === "YouTube";
}

export async function executeYtDlpWithCookieFallback(opts: {
  url: string;
  outAbsPath: string;
  includeVideo?: boolean;
  cookiesPath?: string | null;
  proxy?: string | null;
  signal?: AbortSignal;
  execImpl?: (
    file: string,
    args: string[],
    execOpts: { timeout: number; signal?: AbortSignal },
  ) => Promise<unknown>;
}): Promise<{
  downloaded: boolean;
  usedCookielessFallback: boolean;
  stderrParts: string[];
  lastErr: unknown;
}> {
  const execFn =
    opts.execImpl ??
    ((file: string, args: string[], execOpts: { timeout: number; signal?: AbortSignal }) =>
      execFileAsync(file, args, execOpts));

  const stderrParts: string[] = [];
  const diagnosticParts: string[] = [];
  let lastErr: unknown = null;
  let downloaded = false;
  let usedCookielessFallback = false;
  let sawEnoent = false;

  const primaryAttempts = buildYtDlpAttempts({
    url: opts.url,
    outAbsPath: opts.outAbsPath,
    includeVideo: opts.includeVideo,
    cookiesPath: opts.cookiesPath,
    proxy: opts.proxy,
  });

  for (const args of primaryAttempts) {
    try {
      await execFn("yt-dlp", args, { timeout: 600_000, signal: opts.signal });
      downloaded = true;
      break;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      lastErr = err;
      if (typeof err === "object" && err !== null && "stderr" in err) {
        const s = String((err as { stderr?: string }).stderr ?? "");
        stderrParts.push(s);
        diagnosticParts.push(s);
      }
      if (err instanceof Error && err.message) {
        diagnosticParts.push(err.message);
      }
      if (isEnoent(err)) {
        sawEnoent = true;
        break;
      }
    }
  }

  if (
    !downloaded &&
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
    });
    for (const args of publicAttempts) {
      try {
        await execFn("yt-dlp", args, { timeout: 600_000, signal: opts.signal });
        downloaded = true;
        usedCookielessFallback = true;
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        lastErr = err;
        if (typeof err === "object" && err !== null && "stderr" in err) {
          stderrParts.push(String((err as { stderr?: string }).stderr ?? ""));
        }
        if (isEnoent(err)) break;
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

export async function tryTikTokFallbackDownload(opts: {
  url: string;
  outAbsPath: string;
  includeVideo?: boolean;
  cookiesText?: string | null;
  proxyUrl?: string | null;
  fallbackApiUrl?: string | null;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<string[]>;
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
  const streamTimeoutMs = Math.min(120_000, Math.max(2000, opts.timeoutMs ?? 45_000));
  const extraAllowedHosts: string[] = [];

  let candidateStreamUrl: string | null = null;

  if (rawApiBase && isSafeExternalHttpUrl(rawApiBase)) {
    try {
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
        }
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
    }
  }

  // Fallback B: public TikTok page rehydration extraction
  if (!candidateStreamUrl) {
    try {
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
          }
        }
        break;
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
    }
  }

  if (!candidateStreamUrl) {
    return false;
  }

  if (!isAllowedTikTokStreamUrl(candidateStreamUrl, extraAllowedHosts)) {
    throw new ApiError("LINK_UNREACHABLE", "Blocked unsafe TikTok stream URL.");
  }

  let currentStreamUrl = candidateStreamUrl;
  const streamAbort = AbortSignal.timeout(streamTimeoutMs);
  const combinedSignal = opts.signal
    ? AbortSignal.any([opts.signal, streamAbort])
    : streamAbort;

  for (let hop = 0; hop <= 3; hop += 1) {
    await assertSafeResolvedHostname(currentStreamUrl, opts.lookupImpl, shouldCheckDns);
    if (!isAllowedTikTokStreamUrl(currentStreamUrl, extraAllowedHosts)) {
      throw new ApiError("LINK_UNREACHABLE", "Blocked unsafe TikTok stream redirect.");
    }

    const res = await fetchWithOptionalProxy(
      currentStreamUrl,
      {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": DEFAULT_BROWSER_USER_AGENT,
          Referer: "https://www.tiktok.com/",
        },
        signal: combinedSignal,
      },
      { proxyUrl, fetchImpl: opts.fetchImpl },
    );

    if (REDIRECT_STATUS_CODES.has(res.status)) {
      await res.body?.cancel?.().catch(() => {});
      const loc = res.headers.get("location")?.trim();
      if (!loc) return false;
      currentStreamUrl = new URL(loc, currentStreamUrl).toString();
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return false;
    }

    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const expectedLen = Number(contentLengthHeader);
      if (Number.isFinite(expectedLen) && expectedLen > maxBytes) {
        await res.body?.cancel?.().catch(() => {});
        throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Fallback video stream exceeds size limit.");
      }
    }

    let finalBuf: Buffer;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Fallback video stream exceeds size limit.");
        }
        chunks.push(Buffer.from(value));
      }
      finalBuf = Buffer.concat(chunks);
    } else {
      finalBuf = Buffer.from(await res.arrayBuffer());
      if (finalBuf.byteLength > maxBytes) {
        throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Fallback video stream exceeds size limit.");
      }
    }

    if (finalBuf.byteLength <= 1024) {
      return false;
    }

    const mediaKind = opts.includeVideo === false ? "AUDIO" : "VIDEO";
    const detected = detectMediaFormat(finalBuf.subarray(0, 64), mediaKind);
    if (!detected) {
      return false;
    }

    await fs.mkdir(path.dirname(opts.outAbsPath), { recursive: true });
    await fs.writeFile(opts.outAbsPath, finalBuf);
    return true;
  }

  return false;
}

export const defaultMediaTools: MediaTools = {
  async probe({ absPath, sourceKind, durationHintSec, maxLenMin, aiMock, signal }) {
    const head = Buffer.alloc(64);
    const fh = await fs.open(absPath, "r").catch(() => null);
    if (!fh) {
      throw new ApiError(
        "UPLOAD_INCOMPLETE",
        "Uploaded media file was not found on server — please re-upload.",
      );
    }
    let bytesRead = 0;
    try {
      ({ bytesRead } = await fh.read(head, 0, 64, 0));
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
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          absPath,
        ],
        { timeout: 30_000, signal },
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

      if (aiMock || isEnoent(err)) {
        if (!aiMock && isEnoent(err)) {
          throw new ApiError("INTERNAL", "ffprobe is not installed on this server.");
        }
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
  }) {
    if (!isAllowedSourceUrl(url)) {
      throw new ApiError("LINK_UNREACHABLE", "Could not read that link. Try uploading the file instead.");
    }

    await fs.mkdir(path.dirname(outAbsPath), { recursive: true });

    if (aiMock) {
      if (/ip-blocked|blocked\.test|forbidden/i.test(url)) {
        throw new ApiError(
          "LINK_IP_BLOCKED",
          "This site blocks our server from downloading it. Please upload the file.",
        );
      }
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
      });

      const effectiveProxyUrl = resolvePlatformProxyUrl(effectiveUrl) ?? proxyUrl;

      const ytResult = await executeYtDlpWithCookieFallback({
        url: effectiveUrl,
        outAbsPath,
        includeVideo,
        cookiesPath: resolvedCookiesPath,
        proxy: effectiveProxyUrl,
        signal,
      });
      stderrParts.push(...ytResult.stderrParts);
      const lastErr: unknown = ytResult.lastErr;
      let downloaded = ytResult.downloaded;

      // TikTok datacenter-IP bypass fallback (tikwm / configurable TIKTOK_FALLBACK_API_URL / mobile page rehydration)
      if (!downloaded && detectLinkPlatform(effectiveUrl) === "TikTok") {
        downloaded = await tryTikTokFallbackDownload({
          url: effectiveUrl,
          outAbsPath,
          includeVideo,
          cookiesText: resolvedCookies.cookiesText,
          proxyUrl: effectiveProxyUrl,
          signal,
        }).catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") throw err;
          return false;
        });
      }

      // Optional Cobalt API fallback when datacenter IP is bot-checked by YouTube/TikTok/FB
      if (!downloaded && process.env.COBALT_API_URL?.trim()) {
        try {
          const cobaltBase = process.env.COBALT_API_URL.trim().replace(/\/$/, "");
          if (isSafeExternalHttpUrl(cobaltBase)) {
            await assertSafeResolvedHostname(cobaltBase);
            const cRes = await fetch(cobaltBase, {
              method: "POST",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                url: effectiveUrl,
                videoQuality: "1080",
                downloadMode: includeVideo ? "auto" : "audio",
              }),
              signal: AbortSignal.timeout(45_000),
            });
            if (cRes.ok) {
              const cData = (await cRes.json()) as { status?: string; url?: string };
              if (cData.url && isSafeExternalHttpUrl(cData.url)) {
                await assertSafeResolvedHostname(cData.url);
                const dl = await fetch(cData.url, { signal });
                if (dl.ok && dl.body) {
                  const buf = Buffer.from(await dl.arrayBuffer());
                  if (buf.byteLength > 1024 && buf.byteLength <= MAX_TIKTOK_FALLBACK_BYTES) {
                    await fs.writeFile(outAbsPath, buf);
                    downloaded = true;
                  }
                }
              }
            }
          }
        } catch {
          // fall through to lastErr handling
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

      return await defaultMediaTools.probe({
        absPath: outAbsPath,
        sourceKind: includeVideo ? "VIDEO" : "AUDIO",
        maxLenMin,
        aiMock,
        signal,
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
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

      throw classifyLinkDownloadError({
        url: effectiveUrl,
        stderr: combinedStderr,
        hasCookies: Boolean(resolvedCookiesPath),
        isEnoentErr: isEnoent(err),
      });
    } finally {
      if (tempCookieFile) {
        await fs.rm(tempCookieFile, { force: true }).catch(() => {});
      }
    }
  },

  async extractAudio({ sourceAbsPath, outAudioAbsPath, sourceKind, aiMock, signal }) {
    await fs.mkdir(path.dirname(outAudioAbsPath), { recursive: true });

    if (aiMock) {
      if (sourceKind === "AUDIO") {
        await fs.copyFile(sourceAbsPath, outAudioAbsPath);
        return;
      }
      await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
      return;
    }

    try {
      // Compact 16 kHz mono MP3 (32 kbps) keeps 15-min movies ~3.6 MB (well under Groq 25MB & Gemini 15MB inline caps)
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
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
          "ffmpeg",
          [
            "-y",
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

      if (sourceKind === "AUDIO") {
        await fs.copyFile(sourceAbsPath, outAudioAbsPath);
        return;
      }

      if (aiMock && isEnoent(err)) {
        await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
        return;
      }

      if (aiMock) {
        await fs.writeFile(outAudioAbsPath, buildSilentWavStub(30));
        return;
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
    const batchSize = 4;

    for (let i = 0; i < timestamps.length; i += batchSize) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const batch = timestamps.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map(async (ts): Promise<ExtractedKeyframe | null> => {
          try {
            const { stdout } = await execFileAsync(
              "ffmpeg",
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

      const filterComplex = `${filterParts.join(";")};${concatRefs.join("")}concat=n=${filePaths.length}:v=0:a=1[ao]`;
      await execFileAsync(
        "ffmpeg",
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

  async alignDubbingAudioClips({ cues, totalDurationSec, outWavAbsPath, aiMock, signal }) {
    await fs.mkdir(path.dirname(outWavAbsPath), { recursive: true });
    if (cues.length === 0) {
      await fs.writeFile(outWavAbsPath, buildSilentWavStub(totalDurationSec ?? 5));
      return { placedCues: [], totalSeconds: Number((totalDurationSec ?? 0).toFixed(2)) };
    }

    if (aiMock) {
      const plan = computeDubbingCueAlignment(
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

      const plan = computeDubbingCueAlignment(probed, totalDurationSec);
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

      const filterComplex = `${filterParts.join(";")};${concatRefs.join("")}concat=n=${concatRefs.length}:v=0:a=1[ao]`;
      await execFileAsync(
        "ffmpeg",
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
}): Promise<LinkMeta> {
  const effectiveUrl = await resolveShortMediaUrl(opts.url, {
    cookiesText: opts.cookiesText,
    aiMock: opts.aiMock,
  }).catch(() => opts.url);
  const platform = detectLinkPlatform(effectiveUrl);

  if (opts.aiMock) {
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
        return {
          platform,
          title: typeof json.title === "string" && json.title.trim() ? json.title.trim() : null,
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
        return {
          platform,
          title: typeof json.title === "string" && json.title.trim() ? json.title.trim() : null,
          durationSeconds: null,
        };
      }
    } else if (platform === "Bilibili" || platform === "RedNote") {
      const linkHeaders = resolveLinkHeaders(effectiveUrl);
      const cookieHeader = buildCookieHeaderFromText(opts.cookiesText);
      const res = await fetch(effectiveUrl, {
        headers: {
          ...(linkHeaders.referer ? { Referer: linkHeaders.referer } : {}),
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

