import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decryptCookieSecret, encryptCookieSecret } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import {
  detectCookiePlatformForUrl,
  detectCookiePlatformFromText,
  sanitizeDiagnosticText,
  splitCookiesByPlatform,
  type LinkDownloadLogEntry,
} from "@alice/core/upload";
import {
  buildYtDlpAttempts,
  buildYtDlpExecEnv,
  classifyLinkDownloadError,
  classifyLinkErrorReason,
  createYtDlpThrottleTracker,
  decodeEnvCookiesB64,
  executeYtDlpWithCookieFallback,
  getEnvCookiesSummary,
  hasAria2cBinary,
  isAllowedRedNoteStreamUrl,
  isAllowedTikTokStreamUrl,
  isRemoteComponentsFailure,
  isRestrictedYouTubeClient,
  maxLinkDownloadBytes,
  parseYtDlpSpeedKibPerSec,
  replaceYtDlpFormatSelector,
  resolveEffectiveMediaCookies,
  resolvePlatformEnvCookies,
  resolvePlatformProxyUrl,
  resolveYtDlpBinary,
  shouldRetryCookielessPublic,
  spawnYtDlpStreaming,
  stripRemoteComponentsArgs,
  TIKTOK_VIDEO_FORMAT_SELECTOR,
  tryRedNoteFallbackDownload,
  tryTikTokFallbackDownload,
  YOUTUBE_RELAXED_FORMAT_SELECTOR,
  YOUTUBE_VIDEO_FORMAT_CASCADE,
} from "../../packages/pipeline/src/media";

function fakeMp4Buffer(size = 2048): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x6d, 0x70, 0x34, 0x32, // mp42
    0x00, 0x00, 0x00, 0x00,
    0x6d, 0x70, 0x34, 0x32,
    0x69, 0x73, 0x6f, 0x6d,
  ]);
  return Buffer.concat([header, Buffer.alloc(Math.max(1024, size - header.length), 0xaa)]);
}

describe("Multi-platform cookie detection, Base64 env decoding, precedence & TikTok bypass", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("auto-detects YouTube, TikTok, Bilibili, and RedNote cookies from headers & Netscape files", () => {
    expect(detectCookiePlatformFromText("SID=abc; SAPISID=xyz123")).toBe("youtube");
    expect(detectCookiePlatformFromText("sessionid=tt_999; tt_webid=12345")).toBe("tiktok");
    expect(detectCookiePlatformFromText("SESSDATA=bili_sess; bili_jct=csrf")).toBe("bilibili");
    expect(detectCookiePlatformFromText("a1=red_a1; web_session=ws_99")).toBe("rednote");
    expect(detectCookiePlatformFromText("foo=bar")).toBe("general");
    expect(detectCookiePlatformFromText("foo=bar", "https://www.tiktok.com/@u/video/1")).toBe("tiktok");

    const combinedNetscape = [
      "# Netscape HTTP Cookie File",
      ".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSAPISID\tyt_secret",
      ".tiktok.com\tTRUE\t/\tTRUE\t1999999999\tsessionid\ttt_secret",
      ".bilibili.com\tTRUE\t/\tTRUE\t1999999999\tSESSDATA\tbili_secret",
      ".xiaohongshu.com\tTRUE\t/\tTRUE\t1999999999\ta1\txhs_secret",
    ].join("\n");

    const split = splitCookiesByPlatform(combinedNetscape);
    expect(split.youtube).toContain("SAPISID\tyt_secret");
    expect(split.youtube).not.toContain("tt_secret");
    expect(split.tiktok).toContain("sessionid\ttt_secret");
    expect(split.bilibili).toContain("SESSDATA\tbili_secret");
    expect(split.rednote).toContain("a1\txhs_secret");

    expect(detectCookiePlatformForUrl("https://youtu.be/dQw4w9WgXcQ")).toBe("youtube");
    expect(detectCookiePlatformForUrl("https://vt.tiktok.com/ZSN123/")).toBe("tiktok");
    expect(detectCookiePlatformForUrl("https://b23.tv/BV1xx411c7mD")).toBe("bilibili");
    expect(detectCookiePlatformForUrl("https://xhslink.com/a/xyz")).toBe("rednote");
  });

  it("encrypts and decrypts cookie payloads with AES-256-GCM derived from SESSION_SECRET", () => {
    const secretA = "super-secret-session-material-0123456789";
    const secretB = "different-session-secret-material-987654";
    const plain = "# Netscape HTTP Cookie File\n.tiktok.com\tTRUE\t/\tTRUE\t1999999999\tsessionid\ttop_secret_tok\n";

    const encrypted = encryptCookieSecret(plain, secretA);
    expect(encrypted.startsWith("v1:")).toBe(true);
    expect(encrypted).not.toContain("top_secret_tok");
    expect(decryptCookieSecret(encrypted, secretA)).toBe(plain.trim());
    expect(() => decryptCookieSecret(encrypted, secretB)).toThrow();
  });

  it("decodes Base64 *_COOKIES_B64 env vars, summarizes configured platforms, and selects proxies", () => {
    const ytB64 = Buffer.from(
      "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1999999999\tSAPISID\tyt_env\n",
      "utf8",
    ).toString("base64");
    const ttB64 = Buffer.from("sessionid=tt_env_tok; tt_webid=ttw_1", "utf8").toString("base64");

    const envMap: Record<string, string | undefined> = {
      YOUTUBE_COOKIES_B64: ytB64,
      TIKTOK_COOKIES_B64: ttB64,
      TIKTOK_PROXY_URL: "http://user:pass@proxy-tt.example.com:8080",
      YOUTUBE_PROXY_URL: "http://proxy-yt.example.com:8080",
      MEDIA_PROXY_URL: "http://proxy-global.example.com:8080",
    };

    expect(getEnvCookiesSummary(envMap)).toEqual({
      youtube: true,
      tiktok: true,
      bilibili: false,
      rednote: false,
    });

    const ytDecoded = decodeEnvCookiesB64(ytB64, "https://www.youtube.com/watch?v=abc");
    expect(ytDecoded).toContain(".youtube.com\tTRUE\t/\tTRUE\t1999999999\tSAPISID\tyt_env");

    const ttEnv = resolvePlatformEnvCookies("https://www.tiktok.com/@u/video/123", envMap);
    expect(ttEnv.cookiesText).toContain(".tiktok.com\tTRUE\t/\tTRUE\t");
    expect(ttEnv.cookiesText).toContain("\tsessionid\ttt_env_tok");

    expect(resolvePlatformProxyUrl("https://www.tiktok.com/@u/video/123", envMap)).toBe(
      "http://user:pass@proxy-tt.example.com:8080",
    );
    expect(resolvePlatformProxyUrl("https://www.youtube.com/watch?v=abc", envMap)).toBe(
      "http://proxy-yt.example.com:8080",
    );
    expect(resolvePlatformProxyUrl("https://www.bilibili.com/video/BV1", envMap)).toBe(
      "http://proxy-global.example.com:8080",
    );
  });

  it("enforces resolution precedence: (1) Step 1 request -> (2) DB cookie -> (3) env var", () => {
    const ttEnvB64 = Buffer.from("sessionid=env_tt_val", "utf8").toString("base64");
    const envMap = {
      TIKTOK_COOKIES_B64: ttEnvB64,
      MEDIA_COOKIES_B64: Buffer.from("sessionid=global_fallback", "utf8").toString("base64"),
    };
    const url = "https://www.tiktok.com/@creator/video/7400001";

    const fromRequest = resolveEffectiveMediaCookies({
      url,
      requestCookiesText: "sessionid=req_tt_val",
      dbCookiesText: "sessionid=db_tt_val",
      envMap,
    });
    expect(fromRequest.source).toBe("request");
    expect(fromRequest.cookiesText).toContain("req_tt_val");
    expect(fromRequest.cookiesText).not.toContain("db_tt_val");

    const fromDb = resolveEffectiveMediaCookies({
      url,
      requestCookiesText: null,
      dbCookiesText: "sessionid=db_tt_val",
      envMap,
    });
    expect(fromDb.source).toBe("db");
    expect(fromDb.cookiesText).toContain("db_tt_val");
    expect(fromDb.cookiesText).not.toContain("env_tt_val");

    const fromEnv = resolveEffectiveMediaCookies({
      url,
      requestCookiesText: null,
      dbCookiesText: null,
      envMap,
    });
    expect(fromEnv.source).toBe("env");
    expect(fromEnv.cookiesText).toContain("env_tt_val");
  });

  it("defaults link downloads to a configurable 180 MiB cap and bounds yt-dlp video selection to 720p", () => {
    expect(maxLinkDownloadBytes({})).toBe(180 * 1024 * 1024);
    expect(maxLinkDownloadBytes({ MAX_LINK_DOWNLOAD_BYTES: "12345" })).toBe(12345);
    expect(maxLinkDownloadBytes({ MAX_LINK_DOWNLOAD_BYTES: "not-a-number" })).toBe(180 * 1024 * 1024);

    const attempts = buildYtDlpAttempts({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      outAbsPath: "/tmp/yt-bounded.mp4",
      includeVideo: true,
    });
    for (const args of attempts) {
      expect(args).toContain("--max-filesize");
      expect(args[args.indexOf("--max-filesize") + 1]).toBe(`${180 * 1024 * 1024}B`);
      const selector = args[args.indexOf("-f") + 1]!;
      expect(selector).toContain("height<=720");
      expect(selector).not.toContain("bv*+ba/b");
    }
    expect(YOUTUBE_RELAXED_FORMAT_SELECTOR).toContain("height<=720");
  });

  it("builds TikTok yt-dlp attempts with --impersonate chrome, mobile API hostnames, --cookies & --proxy", () => {
    const attempts = buildYtDlpAttempts({
      url: "https://www.tiktok.com/@creator/video/7400001",
      outAbsPath: "/tmp/tt-out.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/tt-cookies.txt",
      proxy: "http://proxy.example.com:8080",
    });

    expect(attempts.length).toBeGreaterThanOrEqual(2);
    const primary = attempts[0]!;
    expect(primary).toContain("--impersonate");
    expect(primary).toContain("chrome");
    expect(primary).toContain("--extractor-args");
    expect(primary).toContain(
      "tiktok:api_hostname=api22-normal-c-useast2a.tiktokv.com,api16-normal-c-useast1a.tiktokv.com",
    );
    expect(primary).toContain("--cookies");
    expect(primary).toContain("/tmp/tt-cookies.txt");
    expect(primary).toContain("--proxy");
    expect(primary).toContain("http://proxy.example.com:8080");
  });

  it("extracts watermark-free TikTok MP4 via TIKTOK_FALLBACK_API_URL when yt-dlp fails, with SSRF & magic-byte guards", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-tt-fb-"));
    tempDirs.push(tmpDir);
    const outPath = path.join(tmpDir, "video.mp4");
    const mp4 = fakeMp4Buffer(4096);

    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://www.tikwm.com/api/") {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              hdplay: "https://v16-webapp-prime.tiktokcdn.com/video/tos/no-wm.mp4",
              play: "https://v16-webapp-prime.tiktokcdn.com/video/tos/sd.mp4",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://v16-webapp-prime.tiktokcdn.com/video/tos/no-wm.mp4") {
        return new Response(new Uint8Array(mp4), {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "content-length": String(mp4.byteLength),
          },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const ok = await tryTikTokFallbackDownload({
      url: "https://www.tiktok.com/@creator/video/7400001",
      outAbsPath: outPath,
      includeVideo: true,
      fetchImpl,
    });
    expect(ok).toBe(true);
    const written = await fs.readFile(outPath);
    expect(written.equals(mp4)).toBe(true);

    // Strategy B fallback: mobile page __UNIVERSAL_DATA_FOR_REHYDRATION__ when fallback API fails
    const outPathRehydrate = path.join(tmpDir, "rehydrate.mp4");
    const rehydrateFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://www.tikwm.com/api/") {
        return new Response(JSON.stringify({ code: -1 }), { status: 502 });
      }
      if (url === "https://www.tiktok.com/@creator/video/7400002") {
        return new Response(
          `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"itemInfo":{"itemStruct":{"video":{"playAddr":"https:\\u002F\\u002Fv19.tiktokcdn-us.com\\u002Fplay.mp4"}}}}</script></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://v19.tiktokcdn-us.com/play.mp4") {
        return new Response(new Uint8Array(mp4), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const okRehydrate = await tryTikTokFallbackDownload({
      url: "https://www.tiktok.com/@creator/video/7400002",
      outAbsPath: outPathRehydrate,
      includeVideo: true,
      fetchImpl: rehydrateFetch,
    });
    expect(okRehydrate).toBe(true);
    expect((await fs.readFile(outPathRehydrate)).byteLength).toBe(mp4.byteLength);

    // SSRF guard rejects private IP & untrusted stream host
    expect(isAllowedTikTokStreamUrl("http://127.0.0.1/video.mp4")).toBe(false);
    expect(isAllowedTikTokStreamUrl("https://evil.example.com/payload.mp4")).toBe(false);
    expect(isAllowedTikTokStreamUrl("https://v16.tiktokcdn.com/video.mp4")).toBe(true);

    const ssrfFetch = (async () =>
      new Response(
        JSON.stringify({ code: 0, data: { play: "http://169.254.169.254/latest/meta-data" } }),
        { status: 200 },
      )) as typeof fetch;

    await expect(
      tryTikTokFallbackDownload({
        url: "https://www.tiktok.com/@creator/video/7400003",
        outAbsPath: path.join(tmpDir, "ssrf.mp4"),
        includeVideo: true,
        fetchImpl: ssrfFetch,
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("enforces YouTube tv_embedded -> ios,android_vr -> cookies cascade and robust flags across yt-dlp attempts", async () => {
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.tiktok.com/@creator/video/7400004",
      "https://www.facebook.com/watch/?v=123456",
    ]) {
      const attempts = buildYtDlpAttempts({
        url,
        outAbsPath: "/tmp/out.mp4",
        includeVideo: true,
        cookiesPath: "/tmp/user-cookies.txt",
      });
      for (const args of attempts) {
        expect(args).toContain("--force-ipv4");
        expect(args).toContain("--no-check-certificates");
        expect(args).toContain("--geo-bypass");
        const timeoutIdx = args.indexOf("--socket-timeout");
        expect(timeoutIdx).toBeGreaterThan(-1);
        expect(args[timeoutIdx + 1]).toBe("30");
        const retriesIdx = args.indexOf("--retries");
        expect(retriesIdx).toBeGreaterThan(-1);
        expect(args[retriesIdx + 1]).toBe("10");
        const fragRetriesIdx = args.indexOf("--fragment-retries");
        expect(fragRetriesIdx).toBeGreaterThan(-1);
        expect(args[fragRetriesIdx + 1]).toBe("10");
      }
    }

    // Cookieless retry on TikTok 403 with stale cookies
    const ttCalls: string[][] = [];
    const ttResult = await executeYtDlpWithCookieFallback({
      url: "https://www.tiktok.com/@creator/video/7400005",
      outAbsPath: "/tmp/tt-403.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/stale-tt-cookies.txt",
      execImpl: async (_file, args) => {
        ttCalls.push(args);
        if (args.includes("--cookies")) {
          const err = new Error("yt-dlp failed") as Error & { stderr?: string };
          err.stderr = "ERROR: [TikTok] 7400005: HTTP Error 403: Forbidden";
          throw err;
        }
      },
    });
    expect(ttResult.downloaded).toBe(true);
    expect(ttResult.usedCookielessFallback).toBe(true);
    expect(ttCalls.length).toBe(4); // 3 cookie attempts + 1st cookieless attempt succeeded
    expect(ttCalls[0]).toContain("--cookies");
    const winningTikTokArgs = ttCalls[ttCalls.length - 1]!;
    expect(winningTikTokArgs).not.toContain("--cookies");
    expect(winningTikTokArgs).toContain("--force-ipv4");
    expect(winningTikTokArgs).toContain("--socket-timeout");
    expect(winningTikTokArgs).toContain("--impersonate");
    expect(winningTikTokArgs).toContain(
      "tiktok:api_hostname=api22-normal-c-useast2a.tiktokv.com,api16-normal-c-useast1a.tiktokv.com",
    );

    // YouTube waterfall: (1) cookieless tv_embedded -> (2) cookieless ios,android_vr -> (3) cookie mweb,tv_embedded -> (4) cookie web
    const ytAttemptsWithCookies = buildYtDlpAttempts({
      url: "https://www.youtube.com/watch?v=abc123",
      outAbsPath: "/tmp/yt-cascade.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/yt-cookies.txt",
    });
    expect(ytAttemptsWithCookies.length).toBe(4);
    expect(ytAttemptsWithCookies[0]).toContain("youtube:player_client=tv_embedded");
    expect(ytAttemptsWithCookies[0]).not.toContain("--cookies");
    expect(ytAttemptsWithCookies[1]).toContain("youtube:player_client=ios,android_vr");
    expect(ytAttemptsWithCookies[1]).not.toContain("--cookies");
    expect(ytAttemptsWithCookies[2]).toContain("youtube:player_client=mweb,tv_embedded");
    expect(ytAttemptsWithCookies[2]).toContain("--cookies");
    expect(ytAttemptsWithCookies[3]).toContain("youtube:player_client=web");
    expect(ytAttemptsWithCookies[3]).toContain("--cookies");

    const ytCalls: string[][] = [];
    const ytLogs: LinkDownloadLogEntry[] = [];
    const ytResult = await executeYtDlpWithCookieFallback({
      url: "https://www.youtube.com/watch?v=abc123",
      outAbsPath: "/tmp/yt-bot.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/yt-cookies.txt",
      onLog: (entry) => ytLogs.push(entry),
      execImpl: async (_file, args) => {
        ytCalls.push(args);
        if (!args.includes("--cookies")) {
          const err = new Error("po token required") as Error & { stderr?: string };
          err.stderr = "WARNING: [youtube] GVS PO Token required for tv_embedded/ios";
          throw err;
        }
      },
    });
    expect(ytResult.downloaded).toBe(true);
    expect(ytCalls.length).toBe(3); // tv_embedded -> ios,android_vr -> mweb,tv_embedded (cookies)
    expect(ytCalls[0]).toContain("youtube:player_client=tv_embedded");
    expect(ytCalls[1]).toContain("youtube:player_client=ios,android_vr");
    expect(ytCalls[2]).toContain("youtube:player_client=mweb,tv_embedded");
    expect(ytCalls[2]).toContain("--cookies");
    expect(ytLogs.some((l) => l.detail.includes("tv_embedded") && l.detail.includes("cookieless"))).toBe(true);
    expect(ytLogs.some((l) => l.detail.includes("PO_TOKEN_REQUIRED"))).toBe(true);

    // Do not retry cookieless if yt-dlp binary itself is missing (ENOENT) or no cookies were used
    expect(
      shouldRetryCookielessPublic({
        url: "https://www.tiktok.com/@u/video/1",
        stderr: "HTTP Error 403",
        hasCookies: false,
        isEnoentErr: false,
      }),
    ).toBe(false);
    expect(
      shouldRetryCookielessPublic({
        url: "https://www.tiktok.com/@u/video/1",
        stderr: "spawn yt-dlp ENOENT",
        hasCookies: true,
        isEnoentErr: true,
      }),
    ).toBe(false);
  });

  it("classifies exact yt-dlp stderr failures without collapsing to one generic IP-block message", () => {
    const cases: Array<{ stderr: string; reason: string; code: string }> = [
      {
        stderr: "ERROR: [youtube] Sign in to confirm you're not a bot",
        reason: "BOT_CHECK",
        code: "LINK_IP_BLOCKED",
      },
      {
        stderr: "WARNING: [youtube] GVS PO Token required for ios client",
        reason: "PO_TOKEN_REQUIRED",
        code: "LINK_IP_BLOCKED",
      },
      {
        stderr: "ERROR: [youtube] Sign in to confirm your age. This video may be inappropriate for some users.",
        reason: "AGE_RESTRICTED",
        code: "LINK_IP_BLOCKED",
      },
      {
        stderr: "ERROR: Requested format is not available. Only images are available.",
        reason: "FORMAT_UNAVAILABLE",
        code: "LINK_UNREACHABLE",
      },
      {
        stderr: "ERROR: Video unavailable. The uploader has not made this video available in your country.",
        reason: "GEO_BLOCKED",
        code: "LINK_IP_BLOCKED",
      },
      {
        stderr: "ERROR: Unable to download webpage: The read operation timed out (ETIMEDOUT)",
        reason: "NETWORK_TIMEOUT",
        code: "LINK_UNREACHABLE",
      },
    ];

    const seenMessages = new Set<string>();
    for (const c of cases) {
      expect(classifyLinkErrorReason(c.stderr)).toBe(c.reason);
      const apiErr = classifyLinkDownloadError({
        url: "https://www.youtube.com/watch?v=test123",
        stderr: c.stderr,
        hasCookies: false,
      });
      expect(apiErr.code).toBe(c.code);
      expect((apiErr.details as { reason?: string }).reason).toBe(c.reason);
      seenMessages.add(apiErr.message);
    }
    expect(seenMessages.size).toBe(cases.length);
  });

  it("resumes stalled/truncated TikTok streams via HTTP Range with Referer/Origin/Chrome headers and ffprobe verification", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-tt-resume-"));
    tempDirs.push(tmpDir);
    const outPath = path.join(tmpDir, "resumed.mp4");
    const fullMp4 = fakeMp4Buffer(4096);
    const firstHalf = fullMp4.subarray(0, 2048);
    const secondHalf = fullMp4.subarray(2048);

    const streamRequests: Array<{ headers: Record<string, string> }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://www.tikwm.com/api/") {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { hdplay: "https://v16.tiktokcdn.com/video/stalled.mp4" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://v16.tiktokcdn.com/video/stalled.mp4") {
        const hdrs: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => {
          hdrs[k.toLowerCase()] = v;
        });
        streamRequests.push({ headers: hdrs });

        const range = hdrs["range"];
        if (!range) {
          // Simulate premature stream drop after delivering first 2048 bytes of 4096
          return new Response(new Uint8Array(firstHalf), {
            status: 200,
            headers: {
              "content-type": "video/mp4",
              "content-length": String(fullMp4.byteLength),
            },
          });
        }
        expect(range).toBe("bytes=2048-");
        return new Response(new Uint8Array(secondHalf), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-range": `bytes 2048-4095/${fullMp4.byteLength}`,
            "content-length": String(secondHalf.byteLength),
          },
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    let probeCalled = false;
    const ok = await tryTikTokFallbackDownload({
      url: "https://www.tiktok.com/@creator/video/7400099",
      outAbsPath: outPath,
      includeVideo: true,
      fetchImpl,
      probeImpl: async (absPath) => {
        probeCalled = true;
        const buf = await fs.readFile(absPath);
        return buf.subarray(4, 8).toString("ascii") === "ftyp" && buf.byteLength === fullMp4.byteLength;
      },
    });

    expect(ok).toBe(true);
    expect(probeCalled).toBe(true);
    expect(streamRequests.length).toBe(2);
    expect(streamRequests[0]!.headers["referer"]).toBe("https://www.tiktok.com/");
    expect(streamRequests[0]!.headers["origin"]).toBe("https://www.tiktok.com");
    expect(streamRequests[0]!.headers["user-agent"]).toContain("Chrome/");
    expect(streamRequests[0]!.headers["accept"]).toBe("*/*");
    expect((await fs.readFile(outPath)).equals(fullMp4)).toBe(true);

    // Reject corrupt MP4 if ffprobe integrity check returns false
    const corruptOut = path.join(tmpDir, "corrupt.mp4");
    const okCorrupt = await tryTikTokFallbackDownload({
      url: "https://www.tiktok.com/@creator/video/7400100",
      outAbsPath: corruptOut,
      includeVideo: true,
      fetchImpl: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://www.tikwm.com/api/") {
          return new Response(
            JSON.stringify({ code: 0, data: { hdplay: "https://v16.tiktokcdn.com/video/bad.mp4" } }),
            { status: 200 },
          );
        }
        return new Response(new Uint8Array(fullMp4), { status: 200 });
      }) as typeof fetch,
      probeImpl: async () => false,
    });
    expect(okCorrupt).toBe(false);
  });

  it("builds Bilibili yt-dlp args with Referer header, 720p MP4 merge, and SESSDATA cookies", () => {
    const attempts = buildYtDlpAttempts({
      url: "https://www.bilibili.com/video/BV1xx411c7mD",
      outAbsPath: "/tmp/bili.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/bili-sessdata.txt",
    });
    expect(attempts.length).toBeGreaterThanOrEqual(1);
    const args = attempts[0]!;
    expect(args).toContain("--add-header");
    expect(args).toContain("Referer:https://www.bilibili.com/");
    expect(args).toContain("--referer");
    expect(args).toContain("https://www.bilibili.com/");
    expect(args).toContain("--user-agent");
    expect(args).toContain("--cookies");
    expect(args).toContain("/tmp/bili-sessdata.txt");
    const fmtIdx = args.indexOf("-f");
    expect(fmtIdx).toBeGreaterThan(-1);
    expect(args[fmtIdx + 1]).toBe("bv*[height<=720]+ba/b[height<=720]");
    expect(args).toContain("--merge-output-format");
    expect(args).toContain("mp4");
  });

  it("extracts RedNote MP4 via window.__INITIAL_STATE__ (originVideoKey & h264) fallback with Referer headers", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-xhs-fb-"));
    tempDirs.push(tmpDir);
    const mp4 = fakeMp4Buffer(3072);

    // Case A: originVideoKey with JS undefined tokens
    const outKey = path.join(tmpDir, "xhs-key.mp4");
    const cdnHeadersSeen: Record<string, string> = {};
    const okKey = await tryRedNoteFallbackDownload({
      url: "https://www.xiaohongshu.com/explore/66abc123",
      outAbsPath: outKey,
      cookiesText: "a1=xhs_a1_val; web_session=xhs_ws_val",
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://www.xiaohongshu.com/explore/66abc123") {
          return new Response(
            `<html><script>window.__INITIAL_STATE__={"note":{"video":{"consumer":{"originVideoKey":"sns/2026/demo.mp4"}}},"extra":undefined};</script></html>`,
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        if (url === "https://sns-video-bd.xhscdn.com/sns/2026/demo.mp4") {
          new Headers(init?.headers).forEach((v, k) => {
            cdnHeadersSeen[k.toLowerCase()] = v;
          });
          return new Response(new Uint8Array(mp4), {
            status: 200,
            headers: { "content-length": String(mp4.byteLength) },
          });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
    });
    expect(okKey).toBe(true);
    expect(cdnHeadersSeen["referer"]).toBe("https://www.xiaohongshu.com/");
    expect(cdnHeadersSeen["origin"]).toBe("https://www.xiaohongshu.com");
    expect(cdnHeadersSeen["cookie"]).toContain("a1=xhs_a1_val");
    expect((await fs.readFile(outKey)).equals(mp4)).toBe(true);

    // Case B: h264 masterUrl extraction
    const outH264 = path.join(tmpDir, "xhs-h264.mp4");
    const okH264 = await tryRedNoteFallbackDownload({
      url: "https://www.xiaohongshu.com/explore/66def456",
      outAbsPath: outH264,
      fetchImpl: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "https://www.xiaohongshu.com/explore/66def456") {
          return new Response(
            `<html><script>window.__INITIAL_STATE__={"note":{"video":{"media":{"stream":{"h264":[{"masterUrl":"http:\\u002F\\u002Fsns-video-hw.xhscdn.com\\u002Fstream\\u002Fclip.mp4"}]}}}}};</script></html>`,
            { status: 200 },
          );
        }
        if (url === "https://sns-video-hw.xhscdn.com/stream/clip.mp4") {
          return new Response(new Uint8Array(mp4), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
    });
    expect(okH264).toBe(true);

    // SSRF guard blocks private/untrusted RedNote stream URLs
    expect(isAllowedRedNoteStreamUrl("http://127.0.0.1/video.mp4")).toBe(false);
    expect(isAllowedRedNoteStreamUrl("https://evil.example.com/clip.mp4")).toBe(false);
    expect(isAllowedRedNoteStreamUrl("https://sns-video-bd.xhscdn.com/a/b.mp4")).toBe(true);
  });

  it("redacts proxy credentials, cookie headers, cookie tokens, and temp cookie paths in logs", async () => {
    const raw =
      "Proxy http://alice:super_secret_pw@proxy.example.com:8080 failed with --cookies /tmp/alice-yt-cookies-999.txt " +
      "Cookie: SESSDATA=secret_bili; a1=secret_xhs; web_session=secret_ws Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret";

    const clean = sanitizeDiagnosticText(raw);
    expect(clean).not.toContain("super_secret_pw");
    expect(clean).not.toContain("alice:super_secret_pw");
    expect(clean).not.toContain("secret_bili");
    expect(clean).not.toContain("secret_xhs");
    expect(clean).not.toContain("secret_ws");
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9.secret");
    expect(clean).not.toContain("alice-yt-cookies-999.txt");
    expect(clean).toContain("[REDACTED]");
    expect(clean).toContain("[cookies-file]");

    const emitted: LinkDownloadLogEntry[] = [];
    await executeYtDlpWithCookieFallback({
      url: "https://www.bilibili.com/video/BV1xx411c7mD",
      outAbsPath: "/tmp/bili-log-test.mp4",
      cookiesPath: "/tmp/alice-yt-cookies-secret123.txt",
      onLog: (entry) => emitted.push(entry),
      execImpl: async () => {
        const err = new Error("fail") as Error & { stderr?: string };
        err.stderr =
          "ERROR: http://user:topsecret99@proxy.test:8080 returned 403 for SESSDATA=raw_sess_token";
        throw err;
      },
    });
    const serialized = JSON.stringify(emitted);
    expect(serialized).not.toContain("topsecret99");
    expect(serialized).not.toContain("raw_sess_token");
    expect(serialized).not.toContain("alice-yt-cookies-secret123.txt");
  });

  it("passes --js-runtimes node, --remote-components ejs:github, and flexible 720p cascade on all YouTube attempts", () => {
    const attempts = buildYtDlpAttempts({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      outAbsPath: "/tmp/yt-cascade-test.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/yt-cookies.txt",
    });

    expect(attempts).toHaveLength(4);
    for (const args of attempts) {
      const jsIdx = args.indexOf("--js-runtimes");
      expect(jsIdx).toBeGreaterThan(-1);
      expect(args[jsIdx + 1]).toBe("node");

      const rcIdx = args.indexOf("--remote-components");
      expect(rcIdx).toBeGreaterThan(-1);
      expect(args[rcIdx + 1]).toBe("ejs:github");

      const fmtIdx = args.indexOf("-f");
      expect(fmtIdx).toBeGreaterThan(-1);
      expect(args[fmtIdx + 1]).toBe(YOUTUBE_VIDEO_FORMAT_CASCADE);
      expect(args[fmtIdx + 1]).not.toContain("[ext=mp4]");

      const mergeIdx = args.indexOf("--merge-output-format");
      expect(mergeIdx).toBeGreaterThan(-1);
      expect(args[mergeIdx + 1]).toBe("mp4");
    }

    const noRemote = buildYtDlpAttempts({
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      outAbsPath: "/tmp/yt-no-remote.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/yt-cookies.txt",
      remoteComponents: false,
    });
    for (const args of noRemote) {
      expect(args).toContain("--js-runtimes");
      expect(args).not.toContain("--remote-components");
    }

    expect(isRestrictedYouTubeClient(attempts[0]!)).toBe(true); // tv_embedded
    expect(isRestrictedYouTubeClient(attempts[1]!)).toBe(false); // ios,android_vr
    expect(isRestrictedYouTubeClient(attempts[2]!)).toBe(true); // mweb,tv_embedded
    expect(isRestrictedYouTubeClient(attempts[3]!)).toBe(false); // web

    expect(stripRemoteComponentsArgs(attempts[0]!)?.includes("--remote-components")).toBe(false);
    expect(replaceYtDlpFormatSelector(attempts[0]!, YOUTUBE_RELAXED_FORMAT_SELECTOR)).toContain(
      YOUTUBE_RELAXED_FORMAT_SELECTOR,
    );
  });

  it("falls back cleanly when --remote-components ejs:github fails offline or on older yt-dlp", async () => {
    expect(isRemoteComponentsFailure("yt-dlp: error: no such option: --remote-components")).toBe(
      true,
    );
    expect(
      isRemoteComponentsFailure("WARNING: [youtube] Failed to download remote component ejs:github: timed out"),
    ).toBe(true);
    expect(isRemoteComponentsFailure("ERROR: Sign in to confirm you're not a bot")).toBe(false);

    const calls: string[][] = [];
    const logs: LinkDownloadLogEntry[] = [];
    const result = await executeYtDlpWithCookieFallback({
      url: "https://www.youtube.com/watch?v=offlineEjs1",
      outAbsPath: "/tmp/yt-offline-ejs.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/yt-cookies.txt",
      onLog: (entry) => logs.push(entry),
      execImpl: async (_file, args) => {
        calls.push(args);
        if (args.includes("--remote-components")) {
          const err = new Error("remote failed") as Error & { stderr?: string };
          err.stderr =
            "ERROR: [youtube] Failed to download remote component ejs:github (github.com timed out)";
          throw err;
        }
        // Fail tv_embedded even without remote components, succeed on ios,android_vr
        const ea = args[args.indexOf("--extractor-args") + 1] ?? "";
        if (ea.includes("tv_embedded")) {
          const err = new Error("po token") as Error & { stderr?: string };
          err.stderr = "WARNING: [youtube] GVS PO Token required";
          throw err;
        }
      },
    });

    expect(result.downloaded).toBe(true);
    // Call 1: tv_embedded with --remote-components -> fails
    // Call 2: tv_embedded without --remote-components -> fails PO token
    // Call 3: ios,android_vr already omits --remote-components cleanly -> succeeds
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("--remote-components");
    expect(calls[1]).not.toContain("--remote-components");
    expect(calls[1]).toContain("--js-runtimes");
    expect(calls[2]).not.toContain("--remote-components");
    expect(calls[2]).toContain("youtube:player_client=ios,android_vr");
    expect(logs.some((l) => l.detail.includes("without --remote-components"))).toBe(true);
  });

  it("retries same cookie/client tier with -f 'bv*+ba/b' on Requested format is not available for tv_embedded and mweb", async () => {
    // Case A: cookieless tv_embedded hits Requested format is not available -> immediate same-tier retry with -f bv*+ba/b
    const tvCalls: string[][] = [];
    const tvRes = await executeYtDlpWithCookieFallback({
      url: "https://www.youtube.com/watch?v=tvFormat1",
      outAbsPath: "/tmp/yt-tv-format.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/yt-cookies.txt",
      execImpl: async (_file, args) => {
        tvCalls.push(args);
        const fmt = args[args.indexOf("-f") + 1];
        if (fmt !== YOUTUBE_RELAXED_FORMAT_SELECTOR) {
          const err = new Error("Requested format is not available") as Error & { stderr?: string };
          err.stderr = "ERROR: [youtube] tvFormat1: Requested format is not available.";
          throw err;
        }
      },
    });

    expect(tvRes.downloaded).toBe(true);
    expect(tvCalls).toHaveLength(2);
    expect(tvCalls[0]).toContain("youtube:player_client=tv_embedded");
    expect(tvCalls[0]![tvCalls[0]!.indexOf("-f") + 1]).toBe(YOUTUBE_VIDEO_FORMAT_CASCADE);
    expect(tvCalls[1]).toContain("youtube:player_client=tv_embedded");
    expect(tvCalls[1]).not.toContain("--cookies");
    expect(tvCalls[1]![tvCalls[1]!.indexOf("-f") + 1]).toBe(YOUTUBE_RELAXED_FORMAT_SELECTOR);

    // Case B: tv_embedded & ios,android_vr fail with PO_TOKEN_REQUIRED -> mweb,tv_embedded (with cookies)
    // hits Requested format is not available -> retries mweb,tv_embedded (same cookies) with -f bv*+ba/b before web
    const mwebCalls: string[][] = [];
    const mwebLogs: LinkDownloadLogEntry[] = [];
    const mwebRes = await executeYtDlpWithCookieFallback({
      url: "https://www.youtube.com/watch?v=mwebFormat2",
      outAbsPath: "/tmp/yt-mweb-format.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/yt-cookies.txt",
      onLog: (entry) => mwebLogs.push(entry),
      execImpl: async (_file, args) => {
        mwebCalls.push(args);
        const ea = args[args.indexOf("--extractor-args") + 1] ?? "";
        const fmt = args[args.indexOf("-f") + 1];
        if (!args.includes("--cookies")) {
          const err = new Error("po token") as Error & { stderr?: string };
          err.stderr = "WARNING: [youtube] GVS PO Token required";
          throw err;
        }
        if (ea.includes("mweb,tv_embedded") && fmt !== YOUTUBE_RELAXED_FORMAT_SELECTOR) {
          const err = new Error("format unavailable") as Error & { stderr?: string };
          err.stderr =
            "ERROR: [youtube] mwebFormat2: Requested format is not available. Use --list-formats";
          throw err;
        }
      },
    });

    expect(mwebRes.downloaded).toBe(true);
    expect(mwebCalls).toHaveLength(4);
    expect(mwebCalls[0]).toContain("youtube:player_client=tv_embedded");
    expect(mwebCalls[1]).toContain("youtube:player_client=ios,android_vr");
    expect(mwebCalls[2]).toContain("youtube:player_client=mweb,tv_embedded");
    expect(mwebCalls[2]).toContain("--cookies");
    expect(mwebCalls[2]![mwebCalls[2]!.indexOf("-f") + 1]).toBe(YOUTUBE_VIDEO_FORMAT_CASCADE);
    expect(mwebCalls[3]).toContain("youtube:player_client=mweb,tv_embedded");
    expect(mwebCalls[3]).toContain("--cookies");
    expect(mwebCalls[3]![mwebCalls[3]!.indexOf("-f") + 1]).toBe(YOUTUBE_RELAXED_FORMAT_SELECTOR);
    expect(mwebLogs.some((l) => l.detail.includes(`with -f "${YOUTUBE_RELAXED_FORMAT_SELECTOR}"`))).toBe(true);
  });

  it("resolves local ./bin/yt-dlp or ~/.local/bin/yt-dlp and prepends bin + node dirs to PATH", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-ytdlp-bin-"));
    tempDirs.push(tmpRoot);
    const localBinDir = path.join(tmpRoot, "bin");
    const homeBinDir = path.join(tmpRoot, "home", ".local", "bin");
    await fs.mkdir(localBinDir, { recursive: true });
    await fs.mkdir(homeBinDir, { recursive: true });

    const binName = process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp";
    const repoYtDlp = path.join(localBinDir, binName);
    const homeYtDlp = path.join(homeBinDir, binName);
    await fs.writeFile(homeYtDlp, "home-bin", "utf8");

    expect(resolveYtDlpBinary({}, tmpRoot, path.join(tmpRoot, "home"))).toBe(homeYtDlp);

    await fs.writeFile(repoYtDlp, "repo-bin", "utf8");
    expect(resolveYtDlpBinary({}, tmpRoot, path.join(tmpRoot, "home"))).toBe(repoYtDlp);

    const execEnv = buildYtDlpExecEnv({ PATH: "/usr/bin:/bin" }, tmpRoot, path.join(tmpRoot, "home"));
    const pathParts = (execEnv.PATH ?? "").split(path.delimiter);
    expect(pathParts[0]).toBe(localBinDir);
    expect(pathParts).toContain(homeBinDir);
    expect(pathParts).toContain(path.dirname(process.execPath));
  });

  it("render-build.mjs installs standalone yt-dlp into ./bin/yt-dlp, prepends PATH, and keeps existing binary offline", async () => {
    const {
      installOrUpdateYtDlp,
      prependPathDirs,
      resolveYtDlpAssetName,
    } = await import("../../scripts/render-build.mjs");

    expect(resolveYtDlpAssetName("linux", "x64")).toBe("yt-dlp_linux");
    expect(resolveYtDlpAssetName("linux", "arm64")).toBe("yt-dlp_linux_aarch64");
    expect(resolveYtDlpAssetName("darwin", "arm64")).toBe("yt-dlp_macos");
    expect(resolveYtDlpAssetName("win32", "x64")).toBe("yt-dlp.exe");

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-render-build-"));
    tempDirs.push(tmpRoot);
    const fakeHome = path.join(tmpRoot, "home");
    await fs.mkdir(fakeHome, { recursive: true });

    const envMap: Record<string, string | undefined> = { PATH: "/usr/bin:/bin" };
    prependPathDirs(envMap, [path.join(tmpRoot, "bin")]);
    expect(envMap.PATH?.split(path.delimiter)[0]).toBe(path.join(tmpRoot, "bin"));

    const requestedUrls: string[] = [];
    const fakePayload = Buffer.from("#!/bin/sh\necho 2026.11.01\n", "utf8");
    const installed = await installOrUpdateYtDlp({
      repoRoot: tmpRoot,
      homeDir: fakeHome,
      env: envMap,
      platform: "linux",
      arch: "x64",
      minBytes: 10,
      fetchImpl: (async (input: string | URL | Request) => {
        requestedUrls.push(typeof input === "string" ? input : input.toString());
        return new Response(new Uint8Array(fakePayload), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }) as typeof fetch,
      spawnSyncImpl: ((binPath: string, args: string[]) => {
        expect(args).toEqual(["--version"]);
        expect(binPath).toContain("yt-dlp");
        return { status: 0, stdout: "2026.11.01\n", stderr: "" };
      }) as never,
      logger: { log: () => {}, warn: () => {} },
    });

    expect(installed.ok).toBe(true);
    expect(installed.updated).toBe(true);
    expect(installed.version).toBe("2026.11.01");
    expect(installed.binPath).toBe(path.join(tmpRoot, "bin", "yt-dlp"));
    expect(requestedUrls[0]).toBe(
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux",
    );
    expect(installed.pathEnv?.split(path.delimiter)[0]).toBe(path.join(tmpRoot, "bin"));

    // Offline build keeps the previously installed ./bin/yt-dlp cleanly without throwing
    const offline = await installOrUpdateYtDlp({
      repoRoot: tmpRoot,
      homeDir: fakeHome,
      env: envMap,
      platform: "linux",
      arch: "x64",
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED offline");
      }) as typeof fetch,
      spawnSyncImpl: (() => ({ status: 0, stdout: "2026.11.01\n", stderr: "" })) as never,
      logger: { log: () => {}, warn: () => {} },
    });

    expect(offline.ok).toBe(true);
    expect(offline.updated).toBe(false);
    expect(offline.version).toBe("2026.11.01");
    expect(offline.binPath).toBe(path.join(tmpRoot, "bin", "yt-dlp"));
  });

  it("uses compact H.264 selector, auto aria2c when on PATH, and aborts throttled <35 KiB/s >15s yt-dlp runs", async () => {
    expect(TIKTOK_VIDEO_FORMAT_SELECTOR).toBe("b[ext=mp4][vcodec^=avc1][height<=720]/b[ext=mp4][height<=720]/b[height<=720]");

    const withoutAria = buildYtDlpAttempts({
      url: "https://www.tiktok.com/@creator/video/7400999",
      outAbsPath: "/tmp/tt-compact.mp4",
      includeVideo: true,
      aria2cAvailable: false,
    });
    for (const args of withoutAria) {
      expect(args[args.indexOf("-f") + 1]).toBe(TIKTOK_VIDEO_FORMAT_SELECTOR);
      expect(args).not.toContain("--downloader");
    }

    const withAria = buildYtDlpAttempts({
      url: "https://www.tiktok.com/@creator/video/7400999",
      outAbsPath: "/tmp/tt-aria.mp4",
      includeVideo: true,
      aria2cAvailable: true,
    });
    for (const args of withAria) {
      expect(args[args.indexOf("--downloader") + 1]).toBe("aria2c");
      expect(args[args.indexOf("--downloader-args") + 1]).toBe("aria2c:-x 16 -s 16 -k 1M");
    }

    const tmpBin = await fs.mkdtemp(path.join(os.tmpdir(), "alice-aria2c-"));
    tempDirs.push(tmpBin);
    expect(hasAria2cBinary(tmpBin)).toBe(false);
    const ariaName = process.platform === "win32" ? "aria2c.exe" : "aria2c";
    await fs.writeFile(path.join(tmpBin, ariaName), "#!/bin/sh\n", "utf8");
    expect(hasAria2cBinary(tmpBin)).toBe(true);

    // Speed parser + 15s consecutive low-speed watchdog tracker
    expect(parseYtDlpSpeedKibPerSec("10.2KiB/s")).toBeCloseTo(10.2, 1);
    expect(parseYtDlpSpeedKibPerSec("2.0MiB/s")).toBeCloseTo(2048, 0);

    const tracker = createYtDlpThrottleTracker({ minSpeedKibPerSec: 35, windowMs: 15_000 });
    expect(tracker.observe({ percent: 3.7, speed: "10.2KiB/s" }, 1_000).throttled).toBe(false);
    expect(tracker.observe({ percent: 3.8, speed: "12.0KiB/s" }, 15_500).throttled).toBe(false);
    // Recovery >=35 KiB/s resets consecutive slow timer
    expect(tracker.observe({ percent: 4.5, speed: "120.0KiB/s" }, 16_000).throttled).toBe(false);
    expect(tracker.observe({ percent: 4.6, speed: "10.0KiB/s" }, 20_000).throttled).toBe(false);
    // Remaining <35 KiB/s for >15s consecutively triggers abort
    const tripped = tracker.observe({ percent: 4.8, speed: "10.2KiB/s" }, 35_500);
    expect(tripped.throttled).toBe(true);
    expect(tripped.lowSpeedElapsedMs).toBeGreaterThan(15_000);

    // Real process abort test via spawnYtDlpStreaming with tight 250ms test window
    await expect(
      spawnYtDlpStreaming(
        process.execPath,
        [
          "-e",
          "console.log('[download]   3.7% of ~ 28.4MiB at  10.2KiB/s ETA 46:00'); setInterval(() => console.log('[download]   3.8% of ~ 28.4MiB at  10.2KiB/s ETA 45:55'), 80);",
        ],
        {
          timeout: 10_000,
          throttleGuard: { minSpeedKibPerSec: 35, windowMs: 250 },
        },
      ),
    ).rejects.toMatchObject({ code: "ETHROTTLED" });
  });
});
