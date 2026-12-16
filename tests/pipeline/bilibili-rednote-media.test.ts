import { describe, expect, it } from "vitest";
import { ApiError, ERROR_STATUS } from "@alice/core/errors";
import { DEFAULT_LOOK } from "@alice/core/look";
import { detectImageUploadFormat } from "@alice/core/payments";
import { buildFinalConcatFfmpegArgs, buildServerFfmpegFilter } from "@alice/core/render";
import {
  canonicalizeMediaUrl,
  isAllowedSourceUrl,
  isPrivateOrReservedHost,
  isSafeExternalHttpUrl,
  isShortMediaUrl,
} from "@alice/core/upload";
import {
  buildYtDlpAttempts,
  classifyLinkDownloadError,
  detectLinkPlatform,
  normalizeCookiesToNetscape,
  resolveLinkHeaders,
  resolveShortMediaUrl,
} from "../../packages/pipeline/src/media";

describe("Bilibili & RedNote URL detection, headers, cookies, and 9:16 background FFmpeg filters", () => {
  it("allows Bilibili and RedNote links on the SSRF host allowlist and detects platforms", () => {
    const bili = "https://www.bilibili.com/video/BV1xx411c7mD";
    const b23 = "https://b23.tv/abc123";
    const xhs = "https://www.xiaohongshu.com/explore/65a1b2c3d4";
    const xhsShort = "https://xhslink.com/a/xyz987";

    expect(isAllowedSourceUrl(bili)).toBe(true);
    expect(isAllowedSourceUrl(b23)).toBe(true);
    expect(isAllowedSourceUrl(xhs)).toBe(true);
    expect(isAllowedSourceUrl(xhsShort)).toBe(true);

    expect(detectLinkPlatform(bili)).toBe("Bilibili");
    expect(detectLinkPlatform(b23)).toBe("Bilibili");
    expect(detectLinkPlatform(xhs)).toBe("RedNote");
    expect(detectLinkPlatform(xhsShort)).toBe("RedNote");

    expect(isAllowedSourceUrl("https://evil-bilibili.com/video")).toBe(false);
    expect(isAllowedSourceUrl("http://127.0.0.1/bilibili")).toBe(false);
  });

  it("applies Bilibili/RedNote Referer + browser User-Agent and converts cookies + builds --cookies yt-dlp args", () => {
    const biliHeaders = resolveLinkHeaders("https://www.bilibili.com/video/BV1xx411c7mD");
    expect(biliHeaders.referer).toBe("https://www.bilibili.com/");
    expect(biliHeaders.userAgent).toContain("Mozilla/5.0");

    const xhsHeaders = resolveLinkHeaders("https://www.xiaohongshu.com/explore/123");
    expect(xhsHeaders.referer).toBe("https://www.xiaohongshu.com/");
    expect(xhsHeaders.userAgent).toContain("Chrome/");

    const netscapeFromHeader = normalizeCookiesToNetscape(
      "Cookie: SESSDATA=secret_sess; bili_jct=csrf_tok",
      "https://www.bilibili.com/video/BV1xx411c7mD",
    );
    expect(netscapeFromHeader).toContain("# Netscape HTTP Cookie File");
    expect(netscapeFromHeader).toContain(".bilibili.com\tTRUE\t/\tTRUE\t");
    expect(netscapeFromHeader).toContain("\tSESSDATA\tsecret_sess");
    expect(netscapeFromHeader).toContain("\tbili_jct\tcsrf_tok");

    const passthroughNetscape = normalizeCookiesToNetscape(
      "# Netscape HTTP Cookie File\n.xiaohongshu.com\tTRUE\t/\tTRUE\t1999999999\ta1\tval123",
      "https://www.xiaohongshu.com/explore/123",
    );
    expect(passthroughNetscape).toContain(".xiaohongshu.com\tTRUE\t/\tTRUE\t1999999999\ta1\tval123");

    const attempts = buildYtDlpAttempts({
      url: "https://www.xiaohongshu.com/explore/123",
      outAbsPath: "/tmp/out.mp4",
      includeVideo: true,
      cookiesPath: "/tmp/user-cookies.txt",
    });
    expect(attempts.length).toBeGreaterThanOrEqual(1);
    for (const args of attempts) {
      expect(args).toContain("--cookies");
      expect(args).toContain("/tmp/user-cookies.txt");
      expect(args).toContain("--referer");
      expect(args).toContain("https://www.xiaohongshu.com/");
      expect(args).toContain("--user-agent");
      expect(args).toContain(xhsHeaders.userAgent);
    }
  });

  it("detects JPG, PNG, and WebP magic bytes and rejects non-images", () => {
    expect(detectImageUploadFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(
      detectImageUploadFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("png");
    expect(detectImageUploadFormat(Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 "))).toBe("webp");
    expect(detectImageUploadFormat(Buffer.from("%PDF-1.7"))).toBeNull();
  });

  it("composites custom uploaded images and AI cover images into FFmpeg 9:16 poster filters", () => {
    for (const bgMode of ["poster_image", "ai_cover"] as const) {
      const look = {
        ...DEFAULT_LOOK,
        ratio: "9:16" as const,
        layout: "fb_poster_bg" as const,
        fbPoster: {
          ...DEFAULT_LOOK.fbPoster,
          bgMode,
          bgImagePath: "posters/u1/cover_abc.png",
          titleTag: "The Room Below",
          hookLine1: "တံခါးနောက်ကွယ်က လျှို့ဝှက်ချက်",
          hookLine2: "နောက်ဆုံးအခန်းကို မထင်မှတ်ထားဘူး!",
        },
      };

      const singlePass = buildServerFfmpegFilter({
        look,
        dims: { width: 720, height: 1280 },
        assPathEscaped: "/tmp/captions.ass",
        hasNarration: true,
        hasSourceAudio: true,
        bgmInputIndex: null,
        posterInputIndex: 2,
      });
      expect(singlePass.videoFilter).toContain("[2:v]");
      expect(singlePass.videoFilter).toContain("overlay=(W-w)/2:(H-h)/2");

      const concatArgs = buildFinalConcatFfmpegArgs({
        concatListAbsPath: "/tmp/concat.txt",
        narrationAbsPath: "/tmp/narr.wav",
        assPathEscaped: "/tmp/captions.ass",
        outVideoAbsPath: "/tmp/out.mp4",
        look,
        dims: { width: 720, height: 1280 },
        posterBgAbsPath: "/tmp/cover_abc.png",
        hasConcatAudio: true,
      });
      const posterLoopIdx = concatArgs.indexOf("/tmp/cover_abc.png");
      expect(posterLoopIdx).toBeGreaterThan(0);
      expect(concatArgs[posterLoopIdx - 1]).toBe("-i");
      const filterStr = concatArgs[concatArgs.indexOf("-filter_complex") + 1] ?? "";
      expect(filterStr).toContain("[2:v]");
    }
  });
});

function mkRedirectResp(status: number, location: string): Response {
  return {
    status,
    headers: new Headers({ location }),
    body: null,
  } as unknown as Response;
}

function mkTextResp(status: number, text = "<html></html>"): Response {
  return new Response(text, { status, headers: { "content-type": "text/html" } });
}

describe("Short-link SSRF-safe resolver, canonicalization, and 422 actionable errors", () => {
  it("detects short hosts and private/reserved IPv4 & IPv6 hosts accurately", () => {
    expect(isShortMediaUrl("https://vt.tiktok.com/ZSNx123/")).toBe(true);
    expect(isShortMediaUrl("https://vm.tiktok.com/ZSNx123/")).toBe(true);
    expect(isShortMediaUrl("https://www.tiktok.com/t/ZTNabc123/")).toBe(true);
    expect(isShortMediaUrl("https://xhslink.com/a/xyz987")).toBe(true);
    expect(isShortMediaUrl("https://b23.tv/BV1xx411c7mD")).toBe(true);
    expect(isShortMediaUrl("https://fb.watch/abc123/")).toBe(true);
    expect(isShortMediaUrl("https://youtu.be/dQw4w9WgXcQ")).toBe(true);
    expect(isShortMediaUrl("https://www.tiktok.com/@creator/video/74000001")).toBe(false);

    expect(isPrivateOrReservedHost("localhost")).toBe(true);
    expect(isPrivateOrReservedHost("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedHost("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedHost("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedHost("172.16.10.1")).toBe(true);
    expect(isPrivateOrReservedHost("192.168.1.42")).toBe(true);
    expect(isPrivateOrReservedHost("[::1]")).toBe(true);
    expect(isPrivateOrReservedHost("[fe80::1]")).toBe(true);
    expect(isPrivateOrReservedHost("2130706433")).toBe(true);
    expect(isSafeExternalHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalHttpUrl("http://user:pass@www.tiktok.com/")).toBe(false);
    expect(isSafeExternalHttpUrl("https://www.tiktok.com/@user/video/1")).toBe(true);
  });

  it("expands vt.tiktok.com redirects manually with browser headers and strips noisy query params", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({ url, init });
      if (url === "https://vt.tiktok.com/ZSNx999/") {
        return mkRedirectResp(
          302,
          "https://www.tiktok.com/@alice_creator/video/7399111222333?_t=8xyz&_r=1&is_from_webapp=1&sender_device=pc",
        );
      }
      return mkTextResp(200);
    }) as typeof fetch;

    const resolved = await resolveShortMediaUrl("https://vt.tiktok.com/ZSNx999/", { fetchImpl });
    expect(resolved).toBe("https://www.tiktok.com/@alice_creator/video/7399111222333");
    expect(calls[0]?.init?.redirect).toBe("manual");
    const hdrs = calls[0]?.init?.headers as Record<string, string>;
    expect(hdrs["User-Agent"]).toContain("Mozilla/5.0");
    expect(hdrs["Accept-Language"]).toContain("en-US");
    expect(hdrs.Referer).toBe("https://www.tiktok.com/");

    expect(
      canonicalizeMediaUrl("https://m.tiktok.com/@creator/photo/7399888777666?refer=embed&_r=1"),
    ).toBe("https://www.tiktok.com/@creator/photo/7399888777666");
  });

  it("expands xhslink.com to /explore/<id>, preserves xsec_token & xsec_source, and forwards RedNote cookies", async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      if (url.startsWith("https://xhslink.com/")) {
        return mkRedirectResp(
          301,
          "https://www.xiaohongshu.com/discovery/item/65a1b2c3d4e5?xsec_token=AB12_secret&xsec_source=pc_feed&xhsshare=CopyLink&appuid=999",
        );
      }
      return mkTextResp(200);
    }) as typeof fetch;

    const resolved = await resolveShortMediaUrl("https://xhslink.com/a/abc123", {
      cookieHeader: "a1=session_val; web_session=ws_123",
      fetchImpl,
    });
    expect(resolved).toBe(
      "https://www.xiaohongshu.com/explore/65a1b2c3d4e5?xsec_token=AB12_secret&xsec_source=pc_feed",
    );
    expect(seenHeaders[0]?.Cookie).toBe("a1=session_val; web_session=ws_123");
    expect(seenHeaders[0]?.Referer).toBe("https://www.xiaohongshu.com/");
  });

  it("expands b23.tv redirects and canonicalizes to www.bilibili.com/video/BV... while preserving ?p=", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://b23.tv/short123") {
        return mkRedirectResp(307, "https://m.bilibili.com/video/BV1xx411c7mD?p=3&spm_id_from=333");
      }
      return mkTextResp(200);
    }) as typeof fetch;

    const resolved = await resolveShortMediaUrl("https://b23.tv/short123", { fetchImpl });
    expect(resolved).toBe("https://www.bilibili.com/video/BV1xx411c7mD?p=3");
  });

  it("enforces max 5 redirect hops and allows 5-hop chains while stopping >5 hops cleanly", async () => {
    let hopCount5 = 0;
    const fiveHopFetch = (async (input: string | URL | Request) => {
      hopCount5 += 1;
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://b23.tv/h0") return mkRedirectResp(302, "https://b23.tv/h1");
      if (url === "https://b23.tv/h1") return mkRedirectResp(302, "https://b23.tv/h2");
      if (url === "https://b23.tv/h2") return mkRedirectResp(303, "https://b23.tv/h3");
      if (url === "https://b23.tv/h3") return mkRedirectResp(307, "https://b23.tv/h4");
      if (url === "https://b23.tv/h4") {
        return mkRedirectResp(308, "https://www.bilibili.com/video/BV1abcDEF123?p=1&from=app");
      }
      return mkTextResp(200);
    }) as typeof fetch;

    const ok5 = await resolveShortMediaUrl("https://b23.tv/h0", { fetchImpl: fiveHopFetch });
    expect(ok5).toBe("https://www.bilibili.com/video/BV1abcDEF123?p=1");
    expect(hopCount5).toBe(6);

    let hopCountTooMany = 0;
    const sevenHopFetch = (async (input: string | URL | Request) => {
      hopCountTooMany += 1;
      const url = typeof input === "string" ? input : input.toString();
      const m = /\/h(\d+)$/.exec(url);
      const n = m ? Number(m[1]) : 0;
      if (n < 7) {
        return mkRedirectResp(302, `https://vt.tiktok.com/h${n + 1}`);
      }
      return mkRedirectResp(302, "https://www.tiktok.com/@creator/video/999");
    }) as typeof fetch;

    const fallbackUrl = await resolveShortMediaUrl("https://vt.tiktok.com/h0", {
      fetchImpl: sevenHopFetch,
    });
    expect(fallbackUrl).toBe("https://vt.tiktok.com/h0");
    expect(hopCountTooMany).toBe(6);
  });

  it("blocks SSRF redirect targets (private IPs, localhost, link-local, DNS rebinding, non-http, disallowed hosts)", async () => {
    const ssrfTargets = [
      "http://127.0.0.1/admin",
      "http://localhost:3000/internal",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/secret",
      "http://172.16.0.5/secret",
      "http://192.168.1.10/router",
      "http://[::1]/loopback",
      "file:///etc/passwd",
      "https://evil.example.com/phishing",
    ];

    for (const target of ssrfTargets) {
      const fetchImpl = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("https://vt.tiktok.com/")) {
          return mkRedirectResp(302, target);
        }
        return mkTextResp(200);
      }) as typeof fetch;

      await expect(
        resolveShortMediaUrl("https://vt.tiktok.com/ZSNssrf/", { fetchImpl }),
      ).rejects.toBeInstanceOf(ApiError);
    }

    const dnsRebindFetch = (async () =>
      mkRedirectResp(302, "https://www.tiktok.com/@u/video/123")) as typeof fetch;
    await expect(
      resolveShortMediaUrl("https://vt.tiktok.com/ZSNdns/", {
        fetchImpl: dnsRebindFetch,
        lookupImpl: async (host) => (host === "www.tiktok.com" ? ["127.0.0.1"] : ["93.184.216.34"]),
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("falls back gracefully to original URL on timeout or non-redirect challenge page", async () => {
    const slowFetch = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "TimeoutError")),
          { once: true },
        );
      })) as typeof fetch;

    const timedOut = await resolveShortMediaUrl("https://vt.tiktok.com/ZSNslow/", {
      timeoutMs: 250,
      fetchImpl: slowFetch,
    });
    expect(timedOut).toBe("https://vt.tiktok.com/ZSNslow/");

    const challengeFetch = (async () => mkTextResp(200, "<html>Just a moment...</html>")) as typeof fetch;
    const challengeFallback = await resolveShortMediaUrl("https://xhslink.com/a/chal1", {
      fetchImpl: challengeFetch,
    });
    expect(challengeFallback).toBe("https://xhslink.com/a/chal1");
  });

  it("classifies RedNote & TikTok extraction/bot-block failures into actionable HTTP 422 errors", () => {
    const xhsNoCookies = classifyLinkDownloadError({
      url: "https://www.xiaohongshu.com/explore/65a1b2c3d4",
      stderr: "ERROR: Unable to extract web page; please report this issue",
      hasCookies: false,
    });
    expect(xhsNoCookies.status).toBe(422);
    expect(ERROR_STATUS[xhsNoCookies.code]).toBe(422);
    expect(xhsNoCookies.message).toBe(
      "RedNote requires session cookies — open 'Browse & Login / Cookies' above and paste your Cookie header or upload cookies.txt.",
    );

    const xhsBlockedWithCookies = classifyLinkDownloadError({
      url: "https://www.xiaohongshu.com/explore/65a1b2c3d4",
      stderr: "HTTP Error 403: Forbidden",
      hasCookies: true,
    });
    expect(xhsBlockedWithCookies.status).toBe(422);
    expect(xhsBlockedWithCookies.message).toMatch(/Upload file/i);

    const tiktokBlocked = classifyLinkDownloadError({
      url: "https://www.tiktok.com/@creator/video/7399111222333",
      stderr: "HTTP Error 403: Forbidden / blocked by anti-bot",
      hasCookies: false,
    });
    expect(tiktokBlocked.status).toBe(422);
    expect(tiktokBlocked.code).toBe("LINK_IP_BLOCKED");
    expect(tiktokBlocked.message).toMatch(/Upload file/i);

    const ytUnsupported = classifyLinkDownloadError({
      url: "https://www.youtube.com/watch?v=invalid",
      stderr: "ERROR: Unsupported URL",
      hasCookies: false,
    });
    expect(ytUnsupported.status).toBe(422);
    expect(ytUnsupported.message).toMatch(/Upload file/i);
  });
});

