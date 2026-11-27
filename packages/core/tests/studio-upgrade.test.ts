import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK, lookSchema, normalizeBgmPreset } from "../src/look";
import {
  analyzeDurationMismatch,
  buildSubtitleSegmentsForLook,
  computeTargetRecapDuration,
  hasTargetLanguageScript,
  isGenericMediaTitle,
  looksLikeRawFilename,
  sanitizeMovieTitle,
} from "../src/pipeline";
import {
  buildBgmLavfiSpec,
  buildFinalConcatFfmpegArgs,
  buildServerFfmpegFilter,
  resolveEncodeCrf,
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

  it("defaults to 720p CRF 26 compact encode preset and computes 3–5 min target lengths", () => {
    expect(DEFAULT_LOOK.quality).toBe("720p");
    expect(DEFAULT_LOOK.targetLength).toBe("standard");
    expect(resolveEncodeCrf("720p")).toBe("26");
    expect(resolveEncodeCrf("1080p", false)).toBe("23");
    expect(resolveEncodeCrf("1080p", true)).toBe("26");

    const args720 = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "/tmp/concat.txt",
      narrationAbsPath: "/tmp/narration.wav",
      assPathEscaped: "/tmp/captions.ass",
      outVideoAbsPath: "/tmp/out.mp4",
      look: DEFAULT_LOOK,
      hasConcatAudio: true,
      preset: "veryfast",
    });
    expect(args720[args720.indexOf("-crf") + 1]).toBe("26");
    expect(args720[args720.indexOf("-preset") + 1]).toBe("veryfast");
    expect(args720[args720.indexOf("-b:a") + 1]).toBe("128k");

    const std = computeTargetRecapDuration(1500, "standard");
    expect(std.minSec).toBe(180);
    expect(std.maxSec).toBe(300);
    const short = computeTargetRecapDuration(1500, "short");
    expect(short.minSec).toBe(120);
    expect(short.maxSec).toBe(180);
    const extended = computeTargetRecapDuration(1500, "extended");
    expect(extended.minSec).toBe(360);
    expect(extended.maxSec).toBe(480);
  });

  it("forces +0Hz pitch for Burmese voices while preserving genre rate adjustment", () => {
    for (const genre of ["horror", "romance", "action", "mystery"] as const) {
      const byLang = resolveVoiceProsody({
        voiceGenre: genre,
        speechRate: 1,
        lang: "my",
      });
      expect(byLang.pitchHz).toBe(0);

      const byThiha = resolveVoiceProsody({
        voiceGenre: genre,
        speechRate: 1,
        voiceId: "my-MM-ThihaNeural",
      });
      expect(byThiha.pitchHz).toBe(0);

      const byNilar = resolveVoiceProsody({
        voiceGenre: genre,
        speechRate: 1,
        voiceId: "my-nilar",
      });
      expect(byNilar.pitchHz).toBe(0);
    }

    const myAction = resolveVoiceProsody({
      voiceGenre: "action",
      speechRate: 1,
      lang: "my",
      voiceId: "my-thiha",
    });
    expect(myAction.pitchHz).toBe(0);
    expect(myAction.effectiveRate).toBe(1.12);

    const enHorror = resolveVoiceProsody({
      voiceGenre: "horror",
      speechRate: 1,
      lang: "en",
      voiceId: "en-jenny",
    });
    expect(enHorror.pitchHz).toBe(-8);
    expect(enHorror.effectiveRate).toBe(0.92);
  });
});
