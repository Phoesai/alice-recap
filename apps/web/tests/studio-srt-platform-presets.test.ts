import { describe, expect, it } from "vitest";
import { creditsForJob, creditsForJobWithSubtitleSegments, estimateJobCreditBreakdown, sttCreditPortionForJob } from "@alice/core/credit";
import { DEFAULT_LOOK, resolveLookSplitSeconds } from "@alice/core/look";
import { parseSrtText } from "@/lib/studio/srt";
import {
  applyQuickPlatformPreset,
  matchQuickPlatformPreset,
  QUICK_PLATFORM_PRESETS,
} from "@/lib/studio/platform-presets";

describe("direct SRT upload and quick platform presets", () => {
  it("parses and previews provided subtitle cues and waives the STT credit allocation", () => {
    const parsed = parseSrtText(`1
00:00:01,200 --> 00:00:02,700
Opening line

2
00:00:03,000 --> 00:00:08,250
Second line
continues`);
    expect(parsed.segments).toHaveLength(2);
    expect(parsed.segments[0]).toEqual({ start: 1.2, end: 2.7, text: "Opening line" });
    expect(parsed.durationSeconds).toBe(8.25);

    const seconds = 600;
    expect(sttCreditPortionForJob(seconds, "AI")).toBe(2);
    expect(creditsForJobWithSubtitleSegments(seconds, "AI")).toBe(
      creditsForJob(seconds, "AI") - 2,
    );
    expect(estimateJobCreditBreakdown(seconds, "AI", true)).toEqual({ totalCredits: 8, sttCredits: 0 });
  });

  it("applies the three platform presets to framing, split duration, and preview safe-zone", () => {
    expect(QUICK_PLATFORM_PRESETS.map((preset) => preset.label)).toEqual([
      "YouTube 16:9",
      "TikTok 9:16 1-Min Series",
      "Facebook Reels",
    ]);

    const youtube = applyQuickPlatformPreset(DEFAULT_LOOK, "youtube");
    expect(youtube.look).toMatchObject({ ratio: "16:9", exportMode: "full_mp4", splitMode: "none", chunkSeconds: 0 });
    expect(youtube.safeZoneOverlay).toBe(true);
    expect(matchQuickPlatformPreset(youtube.look, youtube.safeZoneOverlay)).toBe("youtube");

    const tiktok = applyQuickPlatformPreset(DEFAULT_LOOK, "tiktok");
    expect(tiktok.look).toMatchObject({ ratio: "9:16", exportMode: "full_mp4", splitMode: "60s", chunkSeconds: 60 });
    expect(tiktok.safeZoneOverlay).toBe(true);
    expect(resolveLookSplitSeconds(tiktok.look)).toBe(60);
    expect(matchQuickPlatformPreset(tiktok.look, tiktok.safeZoneOverlay)).toBe("tiktok");

    const facebook = applyQuickPlatformPreset(DEFAULT_LOOK, "facebook-reels");
    expect(facebook.look).toMatchObject({ ratio: "9:16", exportMode: "full_mp4", splitMode: "none", chunkSeconds: 0 });
    expect(facebook.safeZoneOverlay).toBe(true);
    expect(matchQuickPlatformPreset(facebook.look, facebook.safeZoneOverlay)).toBe("facebook-reels");
    expect(matchQuickPlatformPreset(facebook.look, false)).toBeNull();
  });
});
