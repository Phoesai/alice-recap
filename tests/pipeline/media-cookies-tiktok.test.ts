import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decryptCookieSecret, encryptCookieSecret } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import {
  detectCookiePlatformForUrl,
  detectCookiePlatformFromText,
  splitCookiesByPlatform,
} from "@alice/core/upload";
import {
  buildYtDlpAttempts,
  decodeEnvCookiesB64,
  executeYtDlpWithCookieFallback,
  getEnvCookiesSummary,
  isAllowedTikTokStreamUrl,
  resolveEffectiveMediaCookies,
  resolvePlatformEnvCookies,
  resolvePlatformProxyUrl,
  shouldRetryCookielessPublic,
  tryTikTokFallbackDownload,
} from "@alice/pipeline";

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

  it("includes --force-ipv4 and --socket-timeout 30 across all yt-dlp attempts and retries cookieless on 403", async () => {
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
        const timeoutIdx = args.indexOf("--socket-timeout");
        expect(timeoutIdx).toBeGreaterThan(-1);
        expect(args[timeoutIdx + 1]).toBe("30");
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

    // Cookieless retry on YouTube bot-check
    const ytCalls: string[][] = [];
    const ytResult = await executeYtDlpWithCookieFallback({
      url: "https://www.youtube.com/watch?v=abc123",
      outAbsPath: "/tmp/yt-bot.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/stale-yt-cookies.txt",
      execImpl: async (_file, args) => {
        ytCalls.push(args);
        if (args.includes("--cookies")) {
          const err = new Error("bot check") as Error & { stderr?: string };
          err.stderr = "ERROR: [youtube] Sign in to confirm you're not a bot (HTTP 403)";
          throw err;
        }
      },
    });
    expect(ytResult.downloaded).toBe(true);
    expect(ytResult.usedCookielessFallback).toBe(true);
    expect(ytCalls.length).toBe(3);
    expect(ytCalls[2]).not.toContain("--cookies");
    expect(ytCalls[2]).toContain("youtube:player_client=android_vr,android,ios,mweb");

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
});
