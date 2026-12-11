import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiRegistry } from "@alice/ai";
import { buildEdgeTtsArgs } from "../../packages/ai/src/tts/edge";
import {
  applyModeLookDefaults,
  DEFAULT_LOOK,
  defaultBlurSourceSubsForMode,
  lookSchema,
  resolveLookSplitSeconds,
} from "@alice/core/look";
import {
  buildAudioMixFilter,
  buildFinalConcatFfmpegArgs,
  buildNarrationMasteringFilter,
  buildServerFfmpegFilter,
  buildSourceSubsBlurGraph,
  DEFAULT_SOURCE_DUCK_VOLUME,
  resolveAudioMixPlan,
  segmentsToAss,
  shapeTtsTextForProsody,
} from "@alice/core/render";
import {
  computeSequentialNarrationAlignment,
  defaultMediaTools,
  formatSplitPartDurationLabel,
  notifyTelegramJobStage,
  resolveExportSplitSeconds,
  splitVideoIntoParts,
  synthesizeJobNarration,
  type JobScriptData,
  type MediaTools,
  type StorageAdapter,
} from "@alice/pipeline";
import { createLocalSoloJob, deleteLocalSoloJob } from "@/lib/local-solo-jobs";

vi.mock("@alice/db", () => ({
  prisma: {},
  getRuntimeEnvValue: async (name: string) => process.env[name],
}));

describe("Audio Narration, Subtitle Readability, Bottom Blur, 3-Min Split & Local Solo Fix", () => {
  const createdLocalSoloCleanup: Array<{ userId: string; jobId: string }> = [];

  afterEach(async () => {
    for (const item of createdLocalSoloCleanup.splice(0)) {
      await deleteLocalSoloJob(item.userId, item.jobId).catch(() => {});
    }
  });

  it("shapes Burmese storytelling text for natural prosody while clamping Edge TTS Burmese pitch to 0", () => {
    const longLine =
      "အဓိကဇာတ်ကောင်သည် မိုးသည်းထန်စွာရွာနေသော ညတစ်ညတွင် အိမ်ဟောင်းကြီးထဲသို့ တစ်ယောက်တည်း ဝင်ရောက်သွားခဲ့ပါသည်";
    const shaped = shapeTtsTextForProsody(longLine, "my");
    expect(shaped.endsWith("။")).toBe(true);
    expect(shaped).toContain("၊");
    expect(shaped).not.toMatch(/<[^>]+>/);

    const built = buildEdgeTtsArgs({
      voiceId: "my-nilar",
      text: longLine,
      outPath: "/tmp/voice.mp3",
      rate: 1.0,
      pitch: 12,
    });
    expect(built.edgeVoice).toBe("my-MM-NilarNeural");
    expect(built.pitchHz).toBe(0);
    expect(built.args).toContain("--pitch=+0Hz");
    expect(built.shapedText).toContain("၊");
  });

  it("masters narrator voiceover and suppresses source vocal bands with sidechain ducking and normalize=0", () => {
    const masterFilter = buildNarrationMasteringFilter();
    expect(masterFilter).toContain("highpass=f=85");
    expect(masterFilter).toContain("acompressor=");
    expect(masterFilter).toContain("alimiter=limit=0.95");

    const plan = resolveAudioMixPlan({
      mode: "AI",
      look: { ...DEFAULT_LOOK, originalAudio: "duck" },
      hasSourceAudio: true,
      hasNarration: true,
    });
    expect(plan.originalAudioMode).toBe("duck");
    expect(plan.sourceGain).toBe(0.06);
    expect(plan.sourceDuckVolume).toBe(DEFAULT_SOURCE_DUCK_VOLUME);

    const filter = buildAudioMixFilter({
      look: { ...DEFAULT_LOOK, originalAudio: "duck" },
      hasSourceAudio: true,
      narrationInputIdx: 1,
      bgmInputIdx: null,
    });
    expect(filter).toContain(`volume=${DEFAULT_SOURCE_DUCK_VOLUME}`);
    expect(filter).toContain("equalizer=f=1000");
    expect(filter).toContain("equalizer=f=2400");
    expect(filter).toContain("sidechaincompress=");
    expect(filter).toContain("normalize=0,alimiter=limit=0.96");
  });

  it("aligns AI narration cues sequentially without overlaps or sentence truncation and syncs subtitle timings", async () => {
    const seq = computeSequentialNarrationAlignment([
      { index: 0, start: 0, end: 2.0, rawDurationSec: 3.1 },
      { index: 1, start: 2.2, end: 4.5, rawDurationSec: 2.8 },
      { index: 2, start: 4.8, end: 7.0, rawDurationSec: 2.0 },
    ]);
    expect(seq.placedCues).toHaveLength(3);
    expect(seq.placedCues.every((c) => c.trimmed === false)).toBe(true);
    expect(seq.placedCues[1]!.placedStart).toBeGreaterThan(seq.placedCues[0]!.placedEnd);
    expect(seq.placedCues[2]!.placedStart).toBeGreaterThan(seq.placedCues[1]!.placedEnd);

    const written = new Map<string, Buffer>();
    const mockStore = {
      driver: "local" as const,
      async writeFile(rel: string, data: Buffer | string) {
        written.set(rel, Buffer.isBuffer(data) ? data : Buffer.from(data));
      },
      async writeFileFromPath() {},
      async readFile(rel: string) {
        return written.get(rel) ?? Buffer.alloc(0);
      },
      async stat(rel: string) {
        const b = written.get(rel);
        return b ? { size: b.byteLength, mtimeMs: Date.now() } : null;
      },
      async copy() {},
      async remove() {},
      async removePrefix() {
        return 0;
      },
      async removeJobDir() {},
      async list() {
        return [];
      },
      async ensureLocalReadPath() {
        return "";
      },
      async getSignedDownloadUrl() {
        return null;
      },
      async createReadStream() {
        throw new Error("unused");
      },
    } as unknown as StorageAdapter;

    const ai = createAiRegistry({ aiMock: true });
    const synthSpy = vi.spyOn(ai, "synthesizeTts");
    const alignSpy = vi.fn(defaultMediaTools.alignDubbingAudioClips!);
    const mediaSpy: MediaTools = {
      ...defaultMediaTools,
      alignDubbingAudioClips: alignSpy,
    };

    const initialScript: JobScriptData = {
      segments: [
        { start: 0, end: 2, text: "First line", translated: "ပထမစာကြောင်း။" },
        { start: 4.5, end: 6.5, text: "Second line", translated: "ဒုတိယစာကြောင်း။" },
        { start: 9.0, end: 11.5, text: "Third line", translated: "တတိယစာကြောင်း။" },
      ],
    };

    const out = await synthesizeJobNarration({
      jobId: "job_ai_seq_test",
      mode: "AI",
      lang: "my",
      voiceId: "my-thiha",
      look: DEFAULT_LOOK,
      script: initialScript,
      ai,
      media: mediaSpy,
      store: mockStore,
      aiMock: true,
    });

    expect(synthSpy).toHaveBeenCalledTimes(3);
    expect(alignSpy).toHaveBeenCalledTimes(1);
    expect(alignSpy.mock.calls[0]?.[0]?.mode).toBe("narration");
    const segs = out.script.segments ?? [];
    expect(segs).toHaveLength(3);
    expect(segs[1]!.start).toBeGreaterThanOrEqual(segs[0]!.end);
    expect(segs[2]!.start).toBeGreaterThanOrEqual(segs[1]!.end);
  });

  it("outputs bold crisp box-free ASS subtitles and bottom-band 0.78/0.18 source blur", () => {
    expect(DEFAULT_LOOK.captionStyle.boxBg).toBe(false);
    expect(DEFAULT_LOOK.captionStyle.strokeWidth).toBe(4);
    expect(DEFAULT_LOOK.blurSourceSubs).toBe(false);

    const ass = segmentsToAss(
      [{ start: 0, end: 3, text: "Hello", translated: "မင်္ဂလာပါ" }],
      DEFAULT_LOOK,
      "my",
      { width: 720, height: 1280 },
      10,
    );
    expect(ass).toContain(",46,&H00FFFFFF,");
    expect(ass).toContain(",1,0,0,0,100,100,0,0,1,4,2,2,36,36,109,1");

    const blurGraph = buildSourceSubsBlurGraph("v0", "vo", 720);
    expect(blurGraph).toContain("crop=iw:ih*0.18:0:ih*0.78,boxblur=24:4");
    expect(blurGraph).toContain("drawbox=x=0:y=0:w=iw:h=ih:color=black@0.42:t=fill");
    expect(blurGraph).toContain("overlay=0:H*0.78");

    const srvFilter = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, blurSourceSubs: true },
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasNarration: true,
    });
    expect(srvFilter.videoFilter).toContain("overlay=0:H*0.78");
    expect(srvFilter.videoFilter.indexOf("boxblur=24:4")).toBeLessThan(
      srvFilter.videoFilter.indexOf("ass='/tmp/captions.ass'"),
    );

    expect(defaultBlurSourceSubsForMode("AI")).toBe(true);
    expect(defaultBlurSourceSubsForMode("PRO")).toBe(true);
    expect(defaultBlurSourceSubsForMode("DUBBING")).toBe(true);
    expect(defaultBlurSourceSubsForMode("SUBTITLE")).toBe(false);
    expect(defaultBlurSourceSubsForMode("MANUAL")).toBe(false);
    expect(applyModeLookDefaults("AI", DEFAULT_LOOK).blurSourceSubs).toBe(true);
    expect(
      applyModeLookDefaults("AI", { ...DEFAULT_LOOK, blurSourceSubs: false }, true).blurSourceSubs,
    ).toBe(false);
  });

  it("defaults video chunk splitting to OFF (0) and splits cleanly at 3-minute (180s) boundaries when requested", async () => {
    expect(DEFAULT_LOOK.splitMode).toBe("none");
    expect(DEFAULT_LOOK.chunkSeconds).toBe(0);
    expect(resolveLookSplitSeconds(DEFAULT_LOOK)).toBe(0);
    expect(resolveExportSplitSeconds(DEFAULT_LOOK)).toBe(0);
    expect(resolveLookSplitSeconds({ splitMode: "3min" })).toBe(180);
    expect(lookSchema.parse({ splitMode: "3min" }).splitMode).toBe("3min");

    expect(formatSplitPartDurationLabel(180)).toBe("3m");
    expect(formatSplitPartDurationLabel(45)).toBe("45s");

    const noSplitConcat = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "/tmp/concat.txt",
      narrationAbsPath: "/tmp/n.wav",
      assPathEscaped: "/tmp/c.ass",
      outVideoAbsPath: "/tmp/out.mp4",
      look: DEFAULT_LOOK,
      hasConcatAudio: true,
      enableKeyframeSplit: true,
    });
    expect(noSplitConcat).not.toContain("-force_key_frames");

    const split3MinConcat = buildFinalConcatFfmpegArgs({
      concatListAbsPath: "/tmp/concat.txt",
      narrationAbsPath: "/tmp/n.wav",
      assPathEscaped: "/tmp/c.ass",
      outVideoAbsPath: "/tmp/out.mp4",
      look: { ...DEFAULT_LOOK, splitMode: "3min" },
      hasConcatAudio: true,
      enableKeyframeSplit: true,
    });
    expect(split3MinConcat).toContain("expr:gte(t,n_forced*180)");

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-split-test-"));
    try {
      const dummyIn = path.join(tmpRoot, "out.mp4");
      await fs.writeFile(dummyIn, Buffer.from("fake-mp4"));

      const noneParts = await splitVideoIntoParts({
        inputAbsPath: dummyIn,
        outDirAbsPath: path.join(tmpRoot, "parts-off"),
        relDir: "jobs/t1/parts",
        durationSeconds: 390,
        segmentSeconds: resolveLookSplitSeconds(DEFAULT_LOOK),
        aiMock: true,
      });
      expect(noneParts).toEqual([]);

      const parts3Min = await splitVideoIntoParts({
        inputAbsPath: dummyIn,
        outDirAbsPath: path.join(tmpRoot, "parts-3min"),
        relDir: "jobs/t2/parts",
        durationSeconds: 390,
        segmentSeconds: resolveLookSplitSeconds({ splitMode: "3min" }),
        aiMock: true,
      });
      expect(parts3Min).toHaveLength(3);
      expect(parts3Min[0]?.seconds).toBe(180);
      expect(parts3Min[1]?.seconds).toBe(180);
      expect(parts3Min[2]?.seconds).toBe(30);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }

    const sentPayloads: string[] = [];
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sentPayloads.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    await notifyTelegramJobStage({
      jobId: "job_tg_split",
      mode: "AI",
      sourceName: "Movie.mp4",
      creditsHeld: 2,
      status: "DONE",
      outputSeconds: 390,
      splitParts: [
        { index: 1, path: "jobs/x/parts/part_001.mp4", seconds: 180, bytes: 100 },
        { index: 2, path: "jobs/x/parts/part_002.mp4", seconds: 180, bytes: 100 },
      ],
      telegram: { chatId: "12345" },
      botToken: "test-token",
      fetchImpl: mockFetch,
    });
    expect(sentPayloads[0]).toContain("Split Video Parts");
    expect(sentPayloads[0]).not.toContain("1-Min");
  });

  it("applies mode-aware blurSourceSubs and default splitMode=none in Local Solo job creation", async () => {
    const aiJob = await createLocalSoloJob({
      userId: "user_local_test",
      mode: "AI",
      sourceKind: "VIDEO",
      sourceName: "test-ai.mp4",
    });
    createdLocalSoloCleanup.push({ userId: "user_local_test", jobId: aiJob.id });
    const aiLook = lookSchema.parse(aiJob.look);
    expect(aiLook.blurSourceSubs).toBe(true);
    expect(aiLook.splitMode).toBe("none");

    const subJob = await createLocalSoloJob({
      userId: "user_local_test",
      mode: "SUBTITLE",
      sourceKind: "VIDEO",
      sourceName: "test-sub.mp4",
    });
    createdLocalSoloCleanup.push({ userId: "user_local_test", jobId: subJob.id });
    const subLook = lookSchema.parse(subJob.look);
    expect(subLook.blurSourceSubs).toBe(false);

    const explicitFalseAiJob = await createLocalSoloJob({
      userId: "user_local_test",
      mode: "AI",
      sourceKind: "VIDEO",
      sourceName: "test-ai-explicit.mp4",
      look: { ...DEFAULT_LOOK, blurSourceSubs: false, splitMode: "3min" },
    });
    createdLocalSoloCleanup.push({ userId: "user_local_test", jobId: explicitFalseAiJob.id });
    const explicitLook = lookSchema.parse(explicitFalseAiJob.look);
    expect(explicitLook.blurSourceSubs).toBe(false);
    expect(explicitLook.splitMode).toBe("3min");
  });
});
