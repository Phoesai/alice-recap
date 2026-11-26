import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import {
  ASS_FONTS_DIR,
  BURMESE_ASS_FONT_FAMILY,
  FONTS_CATALOG,
  VOICES_CATALOG,
  buildAssFilter,
  buildAudioMixFilter,
  buildBgmLavfiSpec,
  buildClipExtractFfmpegArgs,
  buildFinalConcatFfmpegArgs,
  buildSegmentSplitFfmpegArgs,
  buildServerFfmpegFilter,
  generatePostKit,
  resolveClipExtractDimensions,
  resolveEffectiveRenderDimensions,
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

  it("exposes 8 curated fonts and 17 voices strictly for Burmese (my) & English (en)", () => {
    expect(FONTS_CATALOG).toHaveLength(8);
    expect(VOICES_CATALOG).toHaveLength(17);
    expect(FONTS_CATALOG.every((f) => f.lang === "my" || f.lang === "en")).toBe(true);
    expect(VOICES_CATALOG.every((v) => v.lang === "my" || v.lang === "en")).toBe(true);
    expect(resolveFontFamily("missing-font")).toBe("Noto Sans Myanmar");
    expect(resolveFontFamily("pyidaungsu")).toBe("Pyidaungsu");
    expect(resolveFontFamily("liberation-serif")).toBe("Liberation Serif");
    expect(resolveVoiceConfig(null, "en").lang).toBe("en");
    expect(resolveVoiceConfig(null, "my").lang).toBe("my");
    expect(resolveVoiceConfig("my-nilar").edgeVoice).toBe("my-MM-NilarNeural");
  });

  it("generates ASS captions with PlayResX/Y, look styling, and Burmese lines", () => {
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
    expect(ass).toContain(`Style: Default,${BURMESE_ASS_FONT_FAMILY},`);
    expect(ass).toContain("Dialogue: 0,0:00:00.50,0:00:02.75,Default,,0,0,0,,မင်္ဂလာပါ Alice");
  });

  it("uses the bundled PT16 Burmese family and font directory in ASS filters", () => {
    const dims = { width: 720, height: 1280 };
    const myAss = segmentsToAss(
      [{ start: 0, end: 2, text: "Hello", translated: "မင်္ဂလာပါ" }],
      { ...DEFAULT_LOOK, fontId: "padauk-book" },
      "my",
      dims,
    );
    expect(myAss).toContain(`Style: Default,${BURMESE_ASS_FONT_FAMILY},`);

    const enAss = segmentsToAss(
      [{ start: 0, end: 2, text: "Hello" }],
      { ...DEFAULT_LOOK, fontId: "inter" },
      "en",
      dims,
    );
    expect(enAss).toContain("Style: Default,Inter,");

    const assPathEscaped = "/tmp/captions.ass";
    const assFilter = buildAssFilter(assPathEscaped);
    expect(assFilter).toBe(`ass='${assPathEscaped}':fontsdir='${ASS_FONTS_DIR}'`);

    const serverFilter = buildServerFfmpegFilter({
      look: DEFAULT_LOOK,
      dims,
      assPathEscaped,
      hasNarration: false,
    });
    expect(serverFilter.videoFilter).toContain(assFilter);

    const concatArgs = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "/tmp/concat.txt",
      narrationAbsPath: null,
      assPathEscaped,
      outVideoAbsPath: "/tmp/out.mp4",
      look: DEFAULT_LOOK,
      dims,
      hasConcatAudio: false,
      preset: "ultrafast",
    });
    const filterComplex = concatArgs[concatArgs.indexOf("-filter_complex") + 1]!;
    expect(filterComplex).toContain(assFilter);
  });

  it("builds Facebook 9:16 Poster-Background Composite ASS layers and FFmpeg filtergraphs", () => {
    const fbLook = {
      ...DEFAULT_LOOK,
      layout: "fb_poster_bg" as const,
      quality: "1080p" as const,
      ratio: "16:9" as const,
      fbPoster: {
        hookLine1: "ဆုမဲပေါက်လို့ ပျော်ရွှင်နေတဲ့",
        hookLine2: "ကောင်မလေး",
        titleTag: "Lucky Strike (2026)",
        bgMode: "poster_image" as const,
        bgImagePath: "posters/u1/poster.jpg",
        bgBlur: 10,
        bgDim: 0.4,
        clipGrade: "noir_bw" as const,
      },
    };
    const dims = resolveEffectiveRenderDimensions(fbLook, 1920, 1080);
    expect(dims).toEqual({ width: 1080, height: 1920 });
    expect(resolveClipExtractDimensions(fbLook, dims)).toEqual({ width: 1080, height: 606 });

    const ass = segmentsToAss(
      [{ start: 0, end: 4, text: "Scene 1", translated: "အခန်း ၁" }],
      fbLook,
      "my",
      dims,
      30,
    );
    expect(ass).toContain("Style: HookTop,");
    expect(ass).toContain("Style: HookPunch,");
    expect(ass).toContain("Style: TitleTag,");
    expect(ass).toContain("Lucky Strike (2026)");

    const posterFilter = buildServerFfmpegFilter({
      look: fbLook,
      dims,
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
      hasSourceAudio: true,
      posterInputIndex: 2,
    });
    expect(posterFilter.videoFilter).toContain("[2:v]scale=1080:1920");
    expect(posterFilter.videoFilter).toContain("hue=s=0");
    expect(posterFilter.videoFilter).toContain("overlay=(W-w)/2:(H-h)/2");

    const autoBlurFilter = buildServerFfmpegFilter({
      look: { ...fbLook, fbPoster: { ...fbLook.fbPoster, bgMode: "auto_blur", clipGrade: "natural" } },
      dims,
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: false,
      hasSourceAudio: false,
    });
    expect(autoBlurFilter.videoFilter).toContain("split=2[vsrc_bg][vsrc_fg]");
    expect(autoBlurFilter.videoFilter).toContain("gblur=sigma=10");

    const concatArgs = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "/tmp/concat.txt",
      narrationAbsPath: "/tmp/narration.wav",
      assPathEscaped: "/tmp/captions.ass",
      outVideoAbsPath: "/tmp/out.mp4",
      look: fbLook,
      dims,
      posterBgAbsPath: "/tmp/poster.jpg",
      hasConcatAudio: true,
      preset: "veryfast",
    });
    expect(concatArgs).toContain("/tmp/poster.jpg");
    const fc = concatArgs[concatArgs.indexOf("-filter_complex") + 1]!;
    expect(fc).toContain("overlay=(W-w)/2:(H-h)/2:shortest=1");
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
    expect(kit).toContain("1. 🔥 Midnight Cafe Story");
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
    expect(ass).toContain(",9,28,28,28,1");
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

  it("renders blur_fill cinema frame and custom caption Y position / boxBg / bold in ASS & FFmpeg", () => {
    const blurLook = {
      ...DEFAULT_LOOK,
      ratio: "9:16" as const,
      frameBg: "blur_fill" as const,
      blurStrength: 16,
      frameDim: 0.4,
      fontId: "padauk-book",
      captionStyle: {
        ...DEFAULT_LOOK.captionStyle,
        verticalPct: 74,
        bold: false,
        boxBg: true,
      },
    };
    const ass = segmentsToAss(
      [{ start: 0, end: 3, text: "Test", translated: "စမ်းသပ်စာတန်း" }],
      blurLook,
      "my",
      { width: 720, height: 1280 },
      10,
    );
    expect(ass).toContain(`Style: Default,${BURMESE_ASS_FONT_FAMILY},`);
    expect(ass).toContain(",&H78000000,0,0,0,0,100,100,0,0,3,");

    const blurFilter = buildServerFfmpegFilter({
      look: blurLook,
      dims: { width: 720, height: 1280 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: false,
    });
    expect(blurFilter.videoFilter).toContain("split=2[vsrc_bg][vsrc_fg]");
    expect(blurFilter.videoFilter).toContain("gblur=sigma=16");
    expect(blurFilter.videoFilter).toContain("force_original_aspect_ratio=decrease");

    // Verify PRO clip extraction with blur_fill + source audio never emits duplicate -map [vo]
    const blurClipArgs = buildClipExtractFfmpegArgs({
      sourceAbsPath: "/tmp/source.mp4",
      outClipAbsPath: "/tmp/clip_blur.mp4",
      startSec: 10,
      endSec: 20,
      targetSeconds: 10,
      look: blurLook,
      dims: { width: 720, height: 1280 },
      includeSourceAudio: true,
      hasSourceVideo: true,
    });
    expect(blurClipArgs.filter((a) => a === "[vo]")).toHaveLength(1);
    expect(blurClipArgs).toContain("-threads");
    expect(blurClipArgs).toContain("0:a?");
  });

  it("splits long Burmese dialogue in segmentsToAss into timed cues without dropping text", () => {
    const longBurmese =
      "ကျွန်တော်တို့ရဲ့ စနစ်တစ်ခုလုံးဟာ နှစ်ပေါင်းများစွာ ကြာအောင် ပျက်စီးနေခဲ့တာကို စုံစမ်းတွေ့ရှိခဲ့ပါတယ်။ " +
      "အဲဒီနောက်မှာတော့ မြို့ဟောင်းထဲက ထူးဆန်းတဲ့ တံခါးတစ်ချပ်ကို ဖွင့်ကြည့်ဖို့ ဆုံးဖြတ်ခဲ့ကြပါတယ်။";
    const ass = segmentsToAss(
      [{ start: 1, end: 7, text: "Long line", translated: longBurmese }],
      DEFAULT_LOOK,
      "my",
      { width: 720, height: 1280 },
    );

    const dialogueLines = ass
      .split("\n")
      .filter((line) => line.startsWith("Dialogue: 0,"));
    expect(dialogueLines.length).toBeGreaterThanOrEqual(2);
    const renderedBody = dialogueLines
      .map((l) => l.slice(l.lastIndexOf(",,") + 2).replace(/\\N/g, ""))
      .join("")
      .replace(/\s+/g, "");
    expect(renderedBody).toBe(longBurmese.replace(/\s+/g, ""));
  });
});
