import { describe, expect, it } from "vitest";
import { buildYtDlpAttempts, isTikTokUrl } from "../src/media";

const TIKTOK_URL = "https://www.tiktok.com/@alice/video/1234567890123456789";
const TIKTOK_API_HOSTS =
  "tiktok:api_hostname=api22-normal-c-useast2a.tiktokv.com,api16-normal-c-useast1a.tiktokv.com";

function optionValue(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx < 0 ? undefined : args[idx + 1];
}

describe("TikTok yt-dlp options", () => {
  it("recognizes TikTok subdomains without matching unrelated URL text", () => {
    expect(isTikTokUrl(TIKTOK_URL)).toBe(true);
    expect(isTikTokUrl("https://vm.tiktok.com/ZMabc123/")).toBe(true);
    expect(isTikTokUrl("https://example.com/watch?tiktok.com/video/123")).toBe(false);
    expect(isTikTokUrl("https://tiktok.com.example.org/@alice/video/123")).toBe(false);
    expect(isTikTokUrl("https://unknown.tiktok.com/@alice/video/123")).toBe(false);
  });

  it("applies the donor network, extractor, header, format, and Chrome impersonation flags to TikTok only", () => {
    const attempts = buildYtDlpAttempts({
      url: TIKTOK_URL,
      outAbsPath: "/tmp/tiktok-source.mp4",
      includeVideo: true,
      extraAuthArgs: ["--cookies", "/tmp/cookies.txt", "--proxy", "http://proxy.example"],
    });
    const [primary, fallback] = attempts;

    expect(attempts).toHaveLength(2);
    expect(primary).toBeDefined();
    expect(fallback).toBeDefined();
    expect(optionValue(primary!, "--retries")).toBe("20");
    expect(optionValue(primary!, "--fragment-retries")).toBe("20");
    expect(optionValue(primary!, "--socket-timeout")).toBe("30");
    expect(optionValue(primary!, "--source-address")).toBe("0.0.0.0");
    expect(optionValue(primary!, "--extractor-args")).toBe(TIKTOK_API_HOSTS);
    expect(primary).toContain("--no-warnings");
    expect(primary).toContain("--impersonate");
    expect(optionValue(primary!, "--impersonate")).toBe("chrome");
    expect(primary).toContain("Referer:https://www.tiktok.com/");
    expect(primary).toContain("Accept-Language:en-US,en;q=0.9");
    expect(primary).toContain("best[ext=mp4]/best");
    expect(primary).toContain("--cookies");
    expect(primary).toContain("--proxy");
    expect(primary?.slice(-2)).toEqual(["--", TIKTOK_URL]);

    // This second pass is safe on older yt-dlp versions or installations without curl_cffi.
    expect(fallback).not.toContain("--impersonate");
    expect(optionValue(fallback!, "--extractor-args")).toBe(TIKTOK_API_HOSTS);
    expect(optionValue(fallback!, "--retries")).toBe("20");
    expect(fallback).toContain("Accept-Language:en-US,en;q=0.9");

    const otherAttempts = buildYtDlpAttempts({
      url: "https://www.youtube.com/watch?v=abcdefghijk",
      outAbsPath: "/tmp/youtube-source.mp4",
      includeVideo: true,
    });
    for (const args of otherAttempts) {
      expect(args).not.toContain("--retries");
      expect(args).not.toContain("--add-headers");
      expect(args.some((arg) => arg.startsWith("tiktok:"))).toBe(false);
    }
  });

  it("keeps audio-only TikTok requests on the existing audio format fallback", () => {
    const [primary] = buildYtDlpAttempts({
      url: TIKTOK_URL,
      outAbsPath: "/tmp/tiktok-audio.mp4",
    });
    expect(optionValue(primary!, "-f")).toBe("bestaudio/best");
    expect(optionValue(primary!, "--extractor-args")).toBe(TIKTOK_API_HOSTS);
  });
});
