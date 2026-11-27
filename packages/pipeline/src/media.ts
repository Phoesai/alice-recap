import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import {
  canonicalizeMediaUrl,
  detectMediaFormat,
  isAllowedResolvedMediaHost,
  isAllowedSourceUrl,
  isPrivateOrReservedHost,
  isSafeExternalHttpUrl,
  isShortMediaUrl,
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
  timeoutMs?: number;
  aiMock?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  lookupImpl?: (hostname: string) => Promise<string[]>;
};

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

      const res = await fetchFn(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers,
        signal: timeoutController.signal,
      });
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
  const trimmed = rawCookies.replace(/\r\n/g, "\n").trim();
  if (!trimmed) return "";

  const lines = trimmed
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const hasNetscapeRows =
    lines.some((l) => /^#\s*(?:Netscape\s+)?HTTP Cookie File/i.test(l)) ||
    lines.some((l) => !l.startsWith("#") && l.split("\t").length >= 7);

  if (hasNetscapeRows) {
    const body = lines.filter((l) => !/^#\s*(?:Netscape\s+)?HTTP Cookie File/i.test(l));
    return ["# Netscape HTTP Cookie File", "# Generated by Alice Recap", ...body, ""].join("\n");
  }

  let domain = ".bilibili.com";
  const platform = detectLinkPlatform(url);
  if (platform === "RedNote") {
    domain = ".xiaohongshu.com";
  } else if (platform === "YouTube") {
    domain = ".youtube.com";
  } else if (platform === "TikTok") {
    domain = ".tiktok.com";
  } else if (platform === "Facebook") {
    domain = ".facebook.com";
  } else {
    try {
      const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
      if (host) domain = `.${host}`;
    } catch {
      // keep default
    }
  }

  const singleLine = trimmed
    .replace(/^cookie:\s*/i, "")
    .replace(/[\r\n]+/g, "; ");
  const outLines = ["# Netscape HTTP Cookie File", "# Generated by Alice Recap"];
  const expiry = String(Math.floor(Date.now() / 1000) + 30 * 24 * 3600);

  for (const part of singleLine.split(";")) {
    const item = part.trim();
    const eq = item.indexOf("=");
    if (eq <= 0) continue;
    const name = item.slice(0, eq).replace(/[\t\r\n]/g, "").trim();
    const value = item.slice(eq + 1).replace(/[\t\r\n]/g, "").trim();
    if (!name || !value) continue;
    outLines.push(`${domain}\tTRUE\t/\tTRUE\t${expiry}\t${name}\t${value}`);
  }

  return outLines.length > 2 ? `${outLines.join("\n")}\n` : "";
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

  const isYouTube = detectLinkPlatform(opts.url) === "YouTube";
  const commonTail = ["--max-filesize", "1G", "-o", opts.outAbsPath, "--", opts.url];

  if (isYouTube) {
    return [
      [
        "--force-ipv4",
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

  return [
    [
      "--force-ipv4",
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
      "--no-playlist",
      "--geo-bypass",
      ...extraAuthArgs,
      ...baseFormatArgs,
      ...commonTail,
    ],
  ];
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

  async downloadLink({ url, outAbsPath, maxLenMin, includeVideo, cookiesText, aiMock, signal }) {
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
      const inlineCookies = cookiesText?.trim() ? normalizeCookiesToNetscape(cookiesText, url) : "";
      const envCookiesPath = process.env.YTDLP_COOKIES_PATH?.trim();
      const envCookiesB64 = process.env.YTDLP_COOKIES_B64?.trim();

      if (inlineCookies) {
        tempCookieFile = path.join(
          os.tmpdir(),
          `alice-yt-cookies-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`,
        );
        await fs.writeFile(tempCookieFile, inlineCookies, { encoding: "utf8", mode: 0o600 });
        resolvedCookiesPath = tempCookieFile;
      } else if (envCookiesPath) {
        resolvedCookiesPath = envCookiesPath;
      } else if (envCookiesB64) {
        tempCookieFile = path.join(os.tmpdir(), `alice-yt-cookies-${Date.now()}.txt`);
        await fs.writeFile(tempCookieFile, Buffer.from(envCookiesB64, "base64"), { mode: 0o600 });
        resolvedCookiesPath = tempCookieFile;
      }

      effectiveUrl = await resolveShortMediaUrl(url, {
        cookiesText,
        aiMock,
        signal,
      });

      const attempts = buildYtDlpAttempts({
        url: effectiveUrl,
        outAbsPath,
        includeVideo,
        cookiesPath: resolvedCookiesPath,
        proxy: process.env.YTDLP_PROXY?.trim() || null,
      });

      let lastErr: unknown = null;
      let downloaded = false;

      for (const args of attempts) {
        try {
          await execFileAsync("yt-dlp", args, { timeout: 600_000, signal });
          downloaded = true;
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

      // Optional Cobalt API fallback when datacenter IP is bot-checked by YouTube/TikTok/FB
      if (!downloaded && process.env.COBALT_API_URL?.trim()) {
        try {
          const cobaltBase = process.env.COBALT_API_URL.trim().replace(/\/$/, "");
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
              const dl = await fetch(cData.url, { signal });
              if (dl.ok && dl.body) {
                const buf = Buffer.from(await dl.arrayBuffer());
                if (buf.byteLength > 1024) {
                  await fs.writeFile(outAbsPath, buf);
                  downloaded = true;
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

