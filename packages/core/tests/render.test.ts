import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import {
  FONTS_CATALOG,
  VOICES_CATALOG,
  buildServerFfmpegFilter,
  generatePostKit,
  resolveFontFamily,
  resolveRenderDimensions,
  resolveVoiceConfig,
  segmentsToAss,
} from "@alice/core/render";

describe("@alice/core/render", () => {
  it("resolves 720p/1080p dimensions across 9:16, 16:9, 1:1, 4:5 ratios", () => {
    expect(resolveRenderDimensions("9:16", "720p")).toEqual({ width: 720, height: 1280 });
    expect(resolveRenderDimensions("9:16", "1080p")).toEqual({ width: 1080, height: 1920 });
    expect(resolveRenderDimensions("16:9", "1080p")).toEqual({ width: 1920, height: 1080 });
    expect(resolveRenderDimensions("1:1", "720p")).toEqual({ width: 720, height: 720 });
    expect(resolveRenderDimensions("4:5", "1080p")).toEqual({ width: 1080, height: 1350 });
  });

  it("exposes 6 curated fonts and 20 voices across my/th/en", () => {
    expect(FONTS_CATALOG).toHaveLength(6);
    expect(VOICES_CATALOG).toHaveLength(20);
    expect(resolveFontFamily("missing-font")).toBe("Noto Sans Myanmar");
    expect(resolveFontFamily("pyidaungsu")).toBe("Pyidaungsu");
    expect(resolveVoiceConfig(null, "th").lang).toBe("th");
    expect(resolveVoiceConfig("my-nilar").edgeVoice).toBe("my-MM-NilarNeural");
  });

  it("generates ASS captions with PlayResX/Y, look styling, and Burmese/Thai lines", () => {
    const ass = segmentsToAss(
      [
        { start: 0.5, end: 2.75, text: "Hello", translated: "မင်္ဂလာပါ Alice" },
        { start: 3, end: 5, text: "Next line", translated: "နောက်တစ်ကြောင်း" },
      ],
      {
        ...DEFAULT_LOOK,
        ratio: "9:16",
        quality: "720p",
        fontId: "noto-sans-myanmar",
        captionStyle: { ...DEFAULT_LOOK.captionStyle, size: 120 },
      },
      "my",
      { width: 720, height: 1280 },
    );
    expect(ass).toContain("PlayResX: 720");
    expect(ass).toContain("PlayResY: 1280");
    expect(ass).toContain("Style: Default,Noto Sans Myanmar,");
    expect(ass).toContain("Dialogue: 0,0:00:00.50,0:00:02.75,Default,,0,0,0,,မင်္ဂလာပါ Alice");
  });

  it("builds FFmpeg video & audio ducking filter strings for server render", () => {
    const filters = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, originalAudio: "duck", mirror: true, watermark: true },
      dims: { width: 720, height: 1280 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
    });
    expect(filters.videoFilter).toContain("scale=720:1280");
    expect(filters.videoFilter).toContain("hflip");
    expect(filters.videoFilter).toContain("ass='/tmp/captions.ass'");
    expect(filters.audioFilter).toContain("volume=0.2");
    expect(filters.audioFilter).toContain("amix=inputs=2");
  });

  it("generates PostKit .txt with 3 titles, description, and 15 hashtags", () => {
    const kit = generatePostKit({
      title: "Midnight Cafe Story",
      hook: "Wait until the last 10 seconds!",
      segments: [{ start: 0, end: 4, text: "A quiet cafe transforms at midnight." }],
      lang: "en",
    });
    expect(kit).toContain("TITLES");
    expect(kit).toContain("1. Midnight Cafe Story");
    expect(kit).toContain("HASHTAGS");
    const hashtags = kit.split("HASHTAGS")[1]?.trim().split(/\s+/) ?? [];
    expect(hashtags).toHaveLength(15);
  });
});
