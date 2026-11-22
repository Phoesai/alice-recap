import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import {
  FONTS_CATALOG,
  VOICES_CATALOG,
  buildAudioMixFilter,
  buildBgmLavfiSpec,
  buildClipExtractFfmpegArgs,
  buildFinalConcatFfmpegArgs,
  buildSegmentSplitFfmpegArgs,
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

  it("builds FFmpeg clip extraction and concat arguments for PRO clip cutting", () => {
    const clipArgs = buildClipExtractFfmpegArgs({
      sourceAbsPath: "/tmp/source.mp4",
      outClipAbsPath: "/tmp/clip_000.mp4",
      startSec: 120.5,
      endSec: 130.5,
      targetSeconds: 18,
      look: { ...DEFAULT_LOOK, mirror: true, watermark: true },
      dims: { width: 720, height: 1280 },
      includeSourceAudio: true,
      hasSourceVideo: true,
    });

    // Fast seek (-ss) must precede -i
    const ssIdx = clipArgs.indexOf("-ss");
    const iIdx = clipArgs.indexOf("-i");
    expect(ssIdx).toBeGreaterThanOrEqual(0);
    expect(iIdx).toBeGreaterThan(ssIdx);

    const vfIdx = clipArgs.indexOf("-vf");
    expect(vfIdx).toBeGreaterThan(-1);
    const vfVal = clipArgs[vfIdx + 1]!;
    expect(vfVal).toContain("setpts=1.3500*PTS");
    expect(vfVal).toContain("tpad=stop_mode=clone");
    expect(vfVal).toContain("scale=720:1280");
    expect(vfVal).toContain("hflip");

    const concatArgs = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "/tmp/concat.txt",
      narrationAbsPath: "/tmp/narration.wav",
      assPathEscaped: "/tmp/captions.ass",
      outVideoAbsPath: "/tmp/output.mp4",
      look: { ...DEFAULT_LOOK, originalAudio: "duck" },
      hasConcatAudio: true,
      preset: "veryfast",
      skipSpeedScale: true,
    });
    expect(concatArgs).toContain("-f");
    expect(concatArgs).toContain("concat");
    const fcIdx = concatArgs.indexOf("-filter_complex");
    const fc = concatArgs[fcIdx + 1]!;
    expect(fc).toContain("ass='/tmp/captions.ass'");
    expect(fc).toContain("volume=0.2");
    expect(fc).toContain("amix=inputs=2:duration=first");
    expect(concatArgs).toContain("+faststart");

    // Silent source fallback avoids referencing missing [0:a]
    const silentSourceFilter = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, originalAudio: "duck" },
      dims: { width: 720, height: 1280 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
      hasSourceAudio: false,
    });
    expect(silentSourceFilter.audioFilter).toBe("[1:a]aresample=44100[ao]");
  });

  it("wires LookEditor bgm, logo/watermark, outroText, randCropPx, and 60s segment splitter in FFmpeg", () => {
    expect(buildBgmLavfiSpec("none")).toBeNull();
    expect(buildBgmLavfiSpec("calm")).toContain("aevalsrc=");
    expect(buildBgmLavfiSpec("emotional")).toContain("220.00");
    expect(buildBgmLavfiSpec("suspense")).toContain("65.41");

    const ass = segmentsToAss(
      [{ start: 0, end: 5, text: "Main line", translated: "ပင်မစာသား" }],
      {
        ...DEFAULT_LOOK,
        logo: {
          enabled: true,
          text: "@ALICE_CHANNEL",
          corner: "tr",
          opacity: 0.7,
          imageKey: null,
        },
        outroText: "Follow for Part 2",
      },
      "my",
      { width: 720, height: 1280 },
      30,
    );
    expect(ass).toContain("Style: Logo,");
    expect(ass).toContain(",9,24,24,24,1"); // top-right ASS alignment 9
    expect(ass).toContain("@ALICE_CHANNEL");
    expect(ass).toContain("0:00:26.50,0:00:30.00,Default");
    expect(ass).toContain("Follow for Part 2");

    const fullFilter = buildServerFfmpegFilter({
      look: {
        ...DEFAULT_LOOK,
        randCropPx: 6,
        originalAudio: "duck",
        bgm: { preset: "emotional", volume: 0.2 },
      },
      dims: { width: 720, height: 1280 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
      hasSourceAudio: true,
      bgmInputIndex: 2,
    });
    expect(fullFilter.videoFilter).toContain("crop=720:1280:4:3");
    expect(fullFilter.audioFilter).toContain("[2:a]volume=0.20");
    expect(fullFilter.audioFilter).toContain("amix=inputs=3:duration=first");

    const splitArgs = buildSegmentSplitFfmpegArgs({
      inputAbsPath: "/tmp/output.mp4",
      outputPatternAbsPath: "/tmp/parts/part_%03d.mp4",
      segmentSeconds: 60,
    });
    expect(splitArgs).toContain("-f");
    expect(splitArgs).toContain("segment");
    expect(splitArgs).toContain("60");
    expect(splitArgs).toContain("-reset_timestamps");
    expect(splitArgs).toContain("1");

    expect(
      buildAudioMixFilter({
        look: { ...DEFAULT_LOOK, originalAudio: "mute", bgm: { preset: "calm", volume: 0.25 } },
        hasSourceAudio: false,
        narrationInputIdx: null,
        bgmInputIdx: 1,
      }),
    ).toBe("[1:a]volume=0.25,lowpass=f=1200,aresample=44100[ao]");
  });
});
