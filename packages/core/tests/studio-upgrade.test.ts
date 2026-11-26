import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK, lookSchema, normalizeBgmPreset } from "../src/look";
import {
  analyzeDurationMismatch,
  buildSubtitleSegmentsForLook,
  hasTargetLanguageScript,
  isGenericMediaTitle,
  looksLikeRawFilename,
  sanitizeMovieTitle,
} from "../src/pipeline";
import {
  buildBgmLavfiSpec,
  buildServerFfmpegFilter,
  resolveVoiceProsody,
  segmentsToAss,
} from "../src/render";

describe("Studio upgrade core helpers", () => {
  it("sanitizes filenames and SEO noise into clean movie titles", () => {
    expect(sanitizeMovieTitle("The.Room.Below.2026.1080p.WEB-DL.x264.mp4")).toBe(
      "The Room Below 2026",
    );
    expect(sanitizeMovieTitle("Inception.(2010).mp4")).toBe("Inception (2010)");
    expect(
      sanitizeMovieTitle("Train to Busan | Horror Thriller Movie Recap [dQw4w9WgXcQ].mkv"),
    ).toBe("Train to Busan");
    expect(isGenericMediaTitle("video_1234.mp4")).toBe(true);
    expect(isGenericMediaTitle("Inception (2010).mp4")).toBe(false);
    expect(looksLikeRawFilename("movie-clip.mp4")).toBe(true);
    expect(looksLikeRawFilename("Inception")).toBe(false);
    expect(hasTargetLanguageScript("မင်္ဂလာပါ", "my")).toBe(true);
    expect(hasTargetLanguageScript("Hello world", "my")).toBe(false);
    expect(hasTargetLanguageScript("Hello world", "en")).toBe(true);
  });

  it("analyzes narration vs source video duration mismatches (>10%)", () => {
    const ok = analyzeDurationMismatch({
      sourceDurationSec: 60,
      narrationDurationSec: 63,
      currentSpeechRate: 1,
      lang: "my",
    });
    expect(ok.exceedsThreshold).toBe(false);

    const over = analyzeDurationMismatch({
      sourceDurationSec: 60,
      narrationDurationSec: 84,
      currentSpeechRate: 1,
      lang: "my",
    });
    expect(over.exceedsThreshold).toBe(true);
    expect(over.excessPercent).toBe(40);
    expect(over.recommendedSpeechRate).toBeGreaterThanOrEqual(1.3);
    expect(over.targetScriptChars).toBeGreaterThan(40);
  });

  it("builds subtitle display segments for none, same, dual, and cross-language modes", () => {
    const segs = [
      { start: 0, end: 3, text: "Run out of the basement!", translated: "မြေအောက်ခန်းထဲက ပြေးထွက်!" },
    ];

    expect(
      buildSubtitleSegmentsForLook(segs, { voiceLang: "my", subtitleLang: "none" }),
    ).toEqual([]);

    const dual = buildSubtitleSegmentsForLook(segs, { voiceLang: "my", subtitleLang: "dual" });
    expect(dual[0]?.translated).toContain("မြေအောက်ခန်းထဲက ပြေးထွက်!");
    expect(dual[0]?.translated).toContain("Run out of the basement!");

    const enOnly = buildSubtitleSegmentsForLook(segs, { voiceLang: "my", subtitleLang: "en" });
    expect(enOnly[0]?.translated).toBe("Run out of the basement!");

    const assNone = segmentsToAss([], { ...DEFAULT_LOOK, subtitleLang: "none" }, "my", {
      width: 1280,
      height: 720,
    });
    expect(assNone).not.toContain("Dialogue:");
  });

  it("resolves distinct genre voice prosody and FFmpeg auto-duck / extend-video filters", () => {
    const horror = resolveVoiceProsody({ voiceGenre: "horror", speechRate: 1 });
    const action = resolveVoiceProsody({ voiceGenre: "action", speechRate: 1 });
    expect(horror.pitchHz).toBeLessThan(0);
    expect(action.effectiveRate).toBeGreaterThan(horror.effectiveRate);

    const parsedLook = lookSchema.parse({
      ...DEFAULT_LOOK,
      bgm: { preset: "horror-ambient", volume: 0.25, autoDuck: true },
      durationFitMode: "extend_video",
    });
    expect(parsedLook.bgm.preset).toBe("horror-ambient");
    expect(normalizeBgmPreset("suspense")).toBe("horror-ambient");
    expect(normalizeBgmPreset("emotional")).toBe("romance-piano");
    expect(normalizeBgmPreset("calm")).toBe("mystery-pad");
    expect(buildBgmLavfiSpec("horror-ambient", 30)).toContain("aevalsrc=");

    const withDuck = buildServerFfmpegFilter({
      look: parsedLook,
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
      hasSourceAudio: true,
      bgmInputIndex: 2,
      extendSlowFactor: 1.2,
      extendPadSec: 5.5,
    });
    expect(withDuck.audioFilter).toContain("sidechaincompress");
    expect(withDuck.videoFilter).toContain("tpad=stop_mode=clone:stop_duration=5.50");

    const noDuck = buildServerFfmpegFilter({
      look: {
        ...parsedLook,
        bgm: { preset: "romance-piano", volume: 0.25, autoDuck: false },
      },
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
      hasSourceAudio: false,
      bgmInputIndex: 2,
    });
    expect(noDuck.audioFilter).not.toContain("sidechaincompress");
    expect(noDuck.audioFilter).toContain("amix=inputs=2");
  });
});
