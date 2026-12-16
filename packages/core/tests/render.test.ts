import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import {
  FONTS_CATALOG,
  VOICES_CATALOG,
  buildAudioMixFilter,
  buildBgmLavfiSpec,
  buildBrowserFfmpegWasmArgs,
  buildClipExtractFfmpegArgs,
  buildFinalConcatFfmpegArgs,
  buildSegmentSplitFfmpegArgs,
  buildServerFfmpegFilter,
  buildSourceSubsBlurGraph,
  generatePostKit,
  mapOutputTimeToSourceTime,
  resolveAudioMixPlan,
  resolveClipExtractDimensions,
  resolveEffectiveRenderDimensions,
  resolveFontFamily,
  resolveRecapTimelinePlan,
  resolveRenderDimensions,
  resolveVoiceConfig,
  segmentsToAss,
  shouldUseBrowserRender,
} from "@alice/core/render";

describe("@alice/core/render", () => {
  it("serializes solid source-subtitle cover mode into the render graph", () => {
    const look = JSON.parse(JSON.stringify({
      ...DEFAULT_LOOK,
      blurSourceSubs: true,
      blurSourceSubsStyle: "solid",
      blurBandY: 76,
      blurBandHeight: 12,
    }));
    const graph = buildSourceSubsBlurGraph("source", "covered", 1080, undefined, look.blurBandY, look.blurBandHeight, look.blurSourceSubsStyle);
    expect(graph).toContain("color=0x10131d@0.92");
    expect(graph).not.toContain("boxblur=");
  });

  it("adds independently styled editor hook overlays to ASS output for standard video layouts", () => {
    const ass = segmentsToAss([], DEFAULT_LOOK, "my", { width: 720, height: 1280 }, 12, {
      line1: { text: "Hook one", enabled: true, color: "#FACC15", size: 28, yPercent: 12, backdrop: true },
      line2: { text: "Hook two", enabled: true, color: "#EF4444", size: 26, yPercent: 24, backdrop: false },
    });
    expect(ass).toContain("Style: EditorHook1");
    expect(ass).toContain("Style: EditorHook2");
    expect(ass).toContain("EditorHook1,,0,0,0,,{\\an8\\pos(360,154)}Hook one");
    expect(ass).toContain("EditorHook2,,0,0,0,,{\\an8\\pos(360,307)}Hook two");
    const disabled = segmentsToAss([], DEFAULT_LOOK, "my", { width: 720, height: 1280 }, 12, {
      line1: { text: "hidden", enabled: false, color: "#FFFFFF", size: 20, yPercent: 10, backdrop: false },
      line2: { text: "", enabled: false, color: "#FFFFFF", size: 20, yPercent: 20, backdrop: false },
    });
    expect(disabled).not.toContain("EditorHook1,,0,0,0");
    expect(disabled).not.toContain("EditorHook2,,0,0,0");
  });

  it("only pins subtitle-over-blur captions to the blur band when source subtitle blur is enabled", () => {
    const base = {
      ...DEFAULT_LOOK,
      blurBandY: 60,
      blurBandHeight: 20,
      captionStyle: { ...DEFAULT_LOOK.captionStyle, subOverBlur: true, verticalPct: 20 },
    };
    const segment = [{ start: 0, end: 1, text: "A line" }];
    const dims = { width: 720, height: 1280 };
    const on = segmentsToAss(segment, { ...base, blurSourceSubs: true }, "en", dims, 4);
    const off = segmentsToAss(segment, { ...base, blurSourceSubs: false }, "en", dims, 4);
    expect(on).toContain("\\pos(360,896)");
    expect(off).toContain("\\pos(360,256)");
  });

  it("renders original, circular, and square logo masks in ASS output", () => {
    const dims = { width: 720, height: 1280 };
    for (const mask of ["original", "circle", "square"] as const) {
      const look = { ...DEFAULT_LOOK, logo: { ...DEFAULT_LOOK.logo, enabled: true, text: "ALICE", mask } };
      const ass = segmentsToAss([], look, "en", dims, 4);
      expect(ass).toContain("ALICE");
      expect(ass.includes("\\clip")).toBe(mask !== "original");
    }
  });

  it("builds 3-stack collage, frame border, custom font, and subtitle-over-blur graph features", () => {
    const look = {
      ...DEFAULT_LOOK,
      layout: "collage_3stack" as const,
      customFontFamily: "AliceCustom_Myanmar",
      blurSourceSubs: true,
      captionStyle: { ...DEFAULT_LOOK.captionStyle, subOverBlur: true },
      fbPoster: { ...DEFAULT_LOOK.fbPoster, hookLine1: "A surprise ending", hookLine2: "Wait for it", accentColor: "#22D3EE", collageClipStyle: "warm_film" as const, seriesTitle: "Episode One" },
      frameBorder: { enabled: true, color: "#FACC15", width: 6, inset: 12 },
    };
    const dims = resolveEffectiveRenderDimensions(look);
    const graph = buildServerFfmpegFilter({ look, dims, assPathEscaped: "/tmp/captions.ass", hasNarration: false, hasSourceAudio: false });
    expect(dims).toEqual({ width: 720, height: 1280 });
    expect(graph.videoFilter).toContain("[stack_mid]");
    expect(graph.videoFilter).toContain("colorbalance=rs=.08");
    expect(graph.videoFilter).toContain("drawbox=x=12:y=12");
    const ass = segmentsToAss([], look, "en", dims, 4);
    expect(ass).toContain("AliceCustom_Myanmar");
    expect(ass).toContain("Episode One");
    expect(ass).toContain("\\pos(360,");
    const wasmArgs = buildBrowserFfmpegWasmArgs({ inputName: "src.mp4", assName: "captions.ass", fontsDirName: ".", outputName: "out.mp4", look, dims, durationSeconds: 4, includeSubtitles: true });
    expect(wasmArgs.join(" ")).toContain("wasm_mid");
    expect(wasmArgs.join(" ")).toContain("fontsdir=.");
    expect(wasmArgs.join(" ")).toContain("drawbox=x=12:y=12");
  });
  it("copies video without building filters when an explicit browser export needs no video transform", () => {
    const args = buildBrowserFfmpegWasmArgs({
      inputName: "src.mp4",
      outputName: "out.mp4",
      look: DEFAULT_LOOK,
      dims: { width: 1280, height: 720 },
      durationSeconds: 4,
      hasSourceAudio: true,
      sourceAudioGain: 1,
      includeSubtitles: false,
      copyVideo: true,
    });
    expect(args).toContain("-c:v");
    expect(args).toContain("copy");
    expect(args).not.toContain("-filter_complex");
    expect(args).toContain("0:v:0");
    expect(args).toContain("0:a?");
  });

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
    expect(resolveFontFamily("missing-font")).toBe("PT16_Burmese");
    expect(resolveFontFamily("noto-sans-myanmar")).toBe("PT16_Burmese");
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
    expect(ass).toContain("Style: Default,PT16_Burmese,");
    expect(ass).toContain("Dialogue: 0,0:00:00.50,0:00:02.75,Default,,0,0,0,,မင်္ဂလာပါ Alice");
  });

  it("builds Facebook 9:16 Poster-Background Composite ASS layers and FFmpeg filtergraphs", () => {
    const fbLook = {
      ...DEFAULT_LOOK,
      layout: "fb_poster_bg" as const,
      quality: "1080p" as const,
      ratio: "16:9" as const,
      fbPoster: {
        ...DEFAULT_LOOK.fbPoster,
        hookLine1: "ဆုမဲပေါက်လို့ ပျော်ရွှင်နေတဲ့",
        hookLine2: "ကောင်မလေး",
        hookLine1Size: 40,
        hookLine1YPercent: 12,
        hookLine1Color: "#123456",
        hookLine1Backdrop: false,
        hookLine2Size: 24,
        hookLine2YPercent: 65,
        hookLine2Color: "#ABCDEF",
        hookLine2Backdrop: true,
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
    expect(ass).toMatch(/Style: HookTop,[^,]+,60,/);
    expect(ass).toMatch(/Style: HookPunch,[^,]+,36,/);
    expect(ass).toContain("\\pos(540,230)");
    expect(ass).toContain("\\pos(540,1248)");
    expect(ass).toContain("Style: TitleTag,");
    expect(ass).toContain("Lucky Strike (2026)");

    const cleanLook = {
      ...fbLook,
      fbPoster: {
        ...fbLook.fbPoster,
        hookLinesEnabled: false,
        titleTagEnabled: false,
      },
    };
    const cleanAss = segmentsToAss([], cleanLook, "my", dims, 30);
    expect(cleanAss).not.toContain("Style: HookTop,");
    expect(cleanAss).not.toContain("Style: HookPunch,");
    expect(cleanAss).not.toContain("Style: TitleTag,");
    expect(cleanAss).not.toContain("Lucky Strike (2026)");

    const hookLineOneDisabled = segmentsToAss([], {
      ...fbLook,
      fbPoster: { ...fbLook.fbPoster, hookLine1Enabled: false },
    }, "my", dims, 30);
    expect(hookLineOneDisabled).not.toContain("Style: HookTop,");
    expect(hookLineOneDisabled).toContain("Style: HookPunch,");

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
    expect(autoBlurFilter.videoFilter).toContain("scale=270:480");
    expect(autoBlurFilter.videoFilter).toContain("boxblur=6:1");
    expect(autoBlurFilter.videoFilter).toContain("scale=1080:1920:flags=bilinear");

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
    expect(concatArgs.slice(concatArgs.indexOf("-threads"), concatArgs.indexOf("-threads") + 2)).toEqual(["-threads", "1"]);
    expect(concatArgs.slice(concatArgs.indexOf("-preset"), concatArgs.indexOf("-preset") + 2)).toEqual(["-preset", "veryfast"]);
    expect(concatArgs.slice(concatArgs.indexOf("-crf"), concatArgs.indexOf("-crf") + 2)).toEqual(["-crf", "26"]);
    expect(concatArgs.slice(concatArgs.indexOf("-max_muxing_queue_size"), concatArgs.indexOf("-max_muxing_queue_size") + 2)).toEqual(["-max_muxing_queue_size", "512"]);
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
    expect(filters.audioFilter).toContain("volume=0.06");
    expect(filters.audioFilter).toContain("sidechaincompress");
    expect(filters.audioFilter).toContain("amix=inputs=2");
    expect(filters.audioFilter).toContain("normalize=0,alimiter=limit=0.96");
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
    expect(fc).toContain("volume=0.06");
    expect(fc).toContain("sidechaincompress");
    expect(fc).toContain("amix=inputs=2:duration=first");
    expect(fc).toContain("normalize=0,alimiter=limit=0.96");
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
          ...DEFAULT_LOOK.logo,
          enabled: true,
          mask: "circle",
          xPct: 50,
          yPct: 50,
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
    expect(ass).toContain("\\clip(m");
    expect(ass).toContain("{\\an5\\pos(");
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
    expect(ass).toContain("Style: Default,Padauk Book,");
    expect(ass).toContain(",&H66000000,0,0,0,0,100,100,0,0,3,");
    expect(ass).toContain("{\\an5\\pos(360,947)}");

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

  it("includes escaped :fontsdir when fontsDirEscaped is passed to filter and concat builders", () => {
    const winFonts = "C\\:/Projects/alice-recap/packages/core/assets/fonts";
    const single = buildServerFfmpegFilter({
      look: DEFAULT_LOOK,
      dims: { width: 720, height: 1280 },
      assPathEscaped: "C\\:/tmp/captions.ass",
      fontsDirEscaped: winFonts,
      hasNarration: true,
    });
    expect(single.videoFilter).toMatch(
      /ass='C\\:\/tmp\/captions\.ass':fontsdir='C\\:\/Projects\/alice-recap\/packages\/core\/assets\/fonts'/,
    );

    const concatArgs = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "C:\\tmp\\concat.txt",
      narrationAbsPath: "C:\\tmp\\narr.wav",
      assPathEscaped: "C\\:/tmp/captions.ass",
      fontsDirEscaped: winFonts,
      outVideoAbsPath: "C:\\tmp\\out.mp4",
      look: DEFAULT_LOOK,
      hasConcatAudio: true,
      preset: "veryfast",
    });
    const fc = concatArgs[concatArgs.indexOf("-filter_complex") + 1] ?? "";
    expect(fc).toMatch(/fontsdir='[^']*packages\/core\/assets\/fonts'/);
  });

  it("applies targeted bottom-band boxblur=24:4 before ASS subtitles only when blurSourceSubs is enabled", () => {
    const offFilter = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, blurSourceSubs: false },
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: false,
    });
    expect(offFilter.videoFilter).not.toContain("boxblur=24:4");

    const stdOn = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, blurSourceSubs: true },
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
    });
    expect(stdOn.videoFilter).toContain("crop=iw:ih*0.18:0:ih*0.78,boxblur=24:4");
    expect(stdOn.videoFilter).toContain("drawbox=x=0:y=0:w=iw:h=ih:color=black@0.42:t=fill");
    expect(stdOn.videoFilter).toContain("overlay=0:H*0.78");
    expect(stdOn.videoFilter.indexOf("boxblur=24:4")).toBeLessThan(
      stdOn.videoFilter.indexOf("ass='/tmp/captions.ass'"),
    );

    const blurFillOn = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, ratio: "9:16", frameBg: "blur_fill", blurSourceSubs: true },
      dims: { width: 720, height: 1280 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
    });
    expect(blurFillOn.videoFilter).toContain("crop=iw:ih*0.18:0:ih*0.78,boxblur=24:4");
    expect(blurFillOn.videoFilter).toContain("overlay=0:H*0.78");
    expect(blurFillOn.videoFilter.indexOf("boxblur=24:4")).toBeLessThan(
      blurFillOn.videoFilter.indexOf("ass='/tmp/captions.ass'"),
    );

    const posterOn = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, layout: "fb_poster_bg", ratio: "9:16", blurSourceSubs: true },
      dims: { width: 720, height: 1280 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
    });
    expect(posterOn.videoFilter).toContain("crop=iw:ih*0.18:0:ih*0.78,boxblur=24:4");
    expect(posterOn.videoFilter).toContain("overlay=0:H*0.78");
    expect(posterOn.videoFilter.indexOf("boxblur=24:4")).toBeLessThan(
      posterOn.videoFilter.indexOf("ass='/tmp/captions.ass'"),
    );

    const concatBlurArgs = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "/tmp/concat.txt",
      narrationAbsPath: "/tmp/narr.wav",
      assPathEscaped: "/tmp/captions.ass",
      outVideoAbsPath: "/tmp/out.mp4",
      look: { ...DEFAULT_LOOK, blurSourceSubs: true },
      dims: { width: 1280, height: 720 },
      hasConcatAudio: true,
      preset: "veryfast",
    });
    const concatFc = concatBlurArgs[concatBlurArgs.indexOf("-filter_complex") + 1] ?? "";
    expect(concatFc).toContain("crop=iw:ih*0.18:0:ih*0.78,boxblur=24:4");
    expect(concatFc).toContain("overlay=0:H*0.78");
    expect(concatFc.indexOf("boxblur=24:4")).toBeLessThan(
      concatFc.indexOf("ass='/tmp/captions.ass'"),
    );
  });

  it("moves the source-subtitle blur band from custom Look coordinates", () => {
    const filter = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, blurSourceSubs: true, blurBandY: 60, blurBandHeight: 25 },
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: false,
    });
    expect(filter.videoFilter).toContain("crop=iw:ih*0.25:0:ih*0.6,boxblur=24:4");
    expect(filter.videoFilter).toContain("overlay=0:H*0.6");
  });

  it("plans PRO recapClips timelines, DUBBING -24 dB audio mix, browser-first routing, and ffmpeg.wasm args", () => {
    const proPlan = resolveRecapTimelinePlan({
      mode: "PRO",
      durationSeconds: 18,
      sourceVideoSeconds: 90,
      look: DEFAULT_LOOK,
      recapClips: [
        { start: 10, end: 18, targetSeconds: 8, narration: "Opening" },
        { start: 50, end: 60, targetSeconds: 10, narration: "Climax" },
      ],
    });
    expect(proPlan.isClipped).toBe(true);
    expect(proPlan.totalDurationSec).toBe(18);
    expect(proPlan.clips).toHaveLength(2);
    expect(mapOutputTimeToSourceTime(proPlan, 4)).toEqual({ srcTimeSec: 14, clipIndex: 0 });
    expect(mapOutputTimeToSourceTime(proPlan, 12)).toEqual({ srcTimeSec: 54, clipIndex: 1 });

    const dubMix = resolveAudioMixPlan({
      mode: "DUBBING",
      look: {
        ...DEFAULT_LOOK,
        dubbingVoices: { ...DEFAULT_LOOK.dubbingVoices, duckOriginalAudio: true },
      },
      hasSourceAudio: true,
      hasNarration: true,
    });
    expect(dubMix.sourceGain).toBe(0.063);
    expect(dubMix.narrationGain).toBe(1);
    expect(dubMix.sourceDuckVolume).toBe("0.063");

    const dubMuteMix = resolveAudioMixPlan({
      mode: "DUBBING",
      look: {
        ...DEFAULT_LOOK,
        dubbingVoices: { ...DEFAULT_LOOK.dubbingVoices, duckOriginalAudio: false },
      },
      hasSourceAudio: true,
      hasNarration: true,
    });
    expect(dubMuteMix.sourceGain).toBe(0);
    expect(dubMuteMix.originalAudioMode).toBe("mute");

    for (const mode of ["SUBTITLE", "AI", "PRO", "MANUAL", "DUBBING"] as const) {
      const decision = shouldUseBrowserRender({
        mode,
        hasLocalFile: true,
        isLinkIngested: false,
      });
      expect(decision.browserFirst).toBe(true);
    }
    expect(
      shouldUseBrowserRender({
        mode: "PRO",
        isLinkIngested: true,
        hasLocalFile: false,
      }).reason,
    ).toBe("LINK_INGESTED_SERVER_DEFAULT");

    const proWasmArgs = buildBrowserFfmpegWasmArgs({
      inputName: "input.mp4",
      narrationName: "narration.wav",
      assName: "captions.ass",
      outputName: "output.mp4",
      mode: "PRO",
      look: { ...DEFAULT_LOOK, originalAudio: "duck", mirror: true },
      dims: { width: 720, height: 1280 },
      durationSeconds: 18,
      sourceVideoSeconds: 90,
      recapClips: [
        { start: 10, end: 18, targetSeconds: 8 },
        { start: 50, end: 60, targetSeconds: 10 },
      ],
    });
    const proFc = proWasmArgs[proWasmArgs.indexOf("-filter_complex") + 1] ?? "";
    expect(proFc).toContain("trim=start=10.000:end=18.000");
    expect(proFc).toContain("trim=start=50.000:end=60.000");
    expect(proFc).toContain("concat=n=2:v=1:a=1");
    expect(proFc).toContain("hflip");
    expect(proFc).toContain("ass=captions.ass");

    const dubWasmArgs = buildBrowserFfmpegWasmArgs({
      inputName: "input.mp4",
      narrationName: "narration.wav",
      assName: "captions.ass",
      outputName: "output.mp4",
      mode: "DUBBING",
      look: DEFAULT_LOOK,
      dims: { width: 720, height: 1280 },
      durationSeconds: 30,
      sourceVideoSeconds: 30,
    });
    const dubFc = dubWasmArgs[dubWasmArgs.indexOf("-filter_complex") + 1] ?? "";
    expect(dubFc).toContain("volume=0.063");
    expect(dubFc).toContain("[asrc][anar]amix=inputs=2");
  });

  it("uses photo inputs for configured collage panels across server, concat, and browser WASM graphs", () => {
    const look = {
      ...DEFAULT_LOOK,
      layout: "collage_3stack" as const,
      fbPoster: { ...DEFAULT_LOOK.fbPoster, topFill: "upload" as const, topImagePath: "posters/u/top.png", bottomFill: "upload" as const, bottomImagePath: "posters/u/bottom.webp" },
    };
    const dims = { width: 720, height: 1280 };
    const server = buildServerFfmpegFilter({ look, dims, assPathEscaped: "/tmp/captions.ass", hasNarration: false, collageTopInputIndex: 1, collageBottomInputIndex: 2 });
    expect(server.videoFilter).toContain("[1:v]scale=720:");
    expect(server.videoFilter).toContain("[2:v]scale=720:");
    expect(server.videoFilter).toContain("[stack_mid_src]scale=720:");
    expect(server.videoFilter).not.toContain("split=3[stack_mid_src][stack_top_src][stack_bottom_src]");
    const autoBlurServer = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, layout: "collage_3stack", fbPoster: { ...DEFAULT_LOOK.fbPoster, topFill: "blur_video", bottomFill: "blur_video" } },
      dims,
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: false,
    });
    expect(autoBlurServer.videoFilter).toContain("scale=180:90");
    expect(autoBlurServer.videoFilter.match(/boxblur=6:1/g)).toHaveLength(2);

    const finalArgs = buildFinalConcatFfmpegArgs({ concatListAbsPath: "/tmp/list.txt", narrationAbsPath: null, assPathEscaped: "/tmp/captions.ass", outVideoAbsPath: "/tmp/out.mp4", look, dims, collageTopAbsPath: "/tmp/top.png", collageBottomAbsPath: "/tmp/bottom.webp", hasConcatAudio: false, preset: "ultrafast" });
    expect(finalArgs).toContain("/tmp/top.png");
    expect(finalArgs).toContain("/tmp/bottom.webp");
    const finalFc = finalArgs[finalArgs.indexOf("-filter_complex") + 1] ?? "";
    expect(finalFc).toContain("[1:v]scale=720:");
    expect(finalFc).toContain("[2:v]scale=720:");

    const wasmArgs = buildBrowserFfmpegWasmArgs({ inputName: "src.mp4", outputName: "out.mp4", look, dims, durationSeconds: 4, collageTopImageName: "top.png", collageBottomImageName: "bottom.webp" });
    expect(wasmArgs).toContain("top.png");
    expect(wasmArgs).toContain("bottom.webp");
    const wasmFc = wasmArgs[wasmArgs.indexOf("-filter_complex") + 1] ?? "";
    expect(wasmFc).toContain("[1:v]scale=720:");
    expect(wasmFc).toContain("[2:v]scale=720:");
  });

  it("keeps WASM collage overlays, logo masks, border styling, and subtitle fonts in the final stack", () => {
    const look = {
      ...DEFAULT_LOOK,
      layout: "collage_3stack" as const,
      blurSourceSubs: true,
      captionStyle: { ...DEFAULT_LOOK.captionStyle, subOverBlur: true },
      fbPoster: {
        ...DEFAULT_LOOK.fbPoster,
        hookLine1: "A hook",
        hookLine2: "A punchline",
        seriesTitle: "Series",
        collageClipStyle: "bw_contrast" as const,
      },
      logo: {
        ...DEFAULT_LOOK.logo,
        enabled: true,
        mask: "circle" as const,
        sizePct: 18,
        xPct: 75,
        yPct: 12,
      },
      frameBorder: { enabled: true, color: "#11AAEE", width: 8, inset: 12 },
    };
    const ass = segmentsToAss([], look, "en", { width: 720, height: 1280 }, 8);
    const args = buildBrowserFfmpegWasmArgs({
      inputName: "src.mp4", assName: "captions.ass", fontsDirName: "fonts",
      outputName: "out.mp4", look, dims: { width: 720, height: 1280 }, durationSeconds: 8,
    });
    const fc = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(ass).toContain("\\clip(m ");
    expect(ass).toContain("\\pos(540,154)");
    expect(ass).toContain("\\pos(360,");
    expect(ass).toContain("HookTop");
    expect(ass).toContain("HookPunch");
    expect(ass).toContain("Series");
    expect(fc).toContain("hue=s=0,eq=contrast=1.2");
    expect(fc).toContain("[wasm_bottom_src]scale=");
    expect(fc).toContain("ass=captions.ass:fontsdir=fonts");
    expect(fc).toContain("drawbox=x=12:y=12");
  });

  it("tempo-matches PRO source audio and adds preset BGM with narration sidechain ducking in WASM", () => {
    const look = {
      ...DEFAULT_LOOK,
      originalAudio: "duck" as const,
      bgm: { ...DEFAULT_LOOK.bgm, preset: "calm" as const, volume: 0.2, autoDuck: true },
    };
    const args = buildBrowserFfmpegWasmArgs({
      inputName: "input.mp4", narrationName: "dub-cast.wav", outputName: "out.mp4",
      mode: "PRO", look, dims: { width: 720, height: 1280 }, durationSeconds: 5,
      sourceVideoSeconds: 8,
      recapClips: [{ start: 2, end: 8, targetSeconds: 5 }],
    });
    const fc = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(args).toContain("-f");
    expect(args.some((arg) => arg.startsWith("aevalsrc="))).toBe(true);
    expect(fc).toContain("atempo=1.2000");
    expect(fc).toContain("sidechaincompress=threshold=0.03:ratio=8");
    expect(fc).toContain("[wasm_mix]");
  });
});
