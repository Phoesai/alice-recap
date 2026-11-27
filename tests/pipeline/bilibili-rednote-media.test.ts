import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import { detectImageUploadFormat } from "@alice/core/payments";
import { buildFinalConcatFfmpegArgs, buildServerFfmpegFilter } from "@alice/core/render";
import { isAllowedSourceUrl } from "@alice/core/upload";
import {
  buildYtDlpAttempts,
  detectLinkPlatform,
  normalizeCookiesToNetscape,
  resolveLinkHeaders,
} from "@alice/pipeline";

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
