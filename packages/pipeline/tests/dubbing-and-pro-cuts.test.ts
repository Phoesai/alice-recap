import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_LOOK, type Look } from "@alice/core/look";
import { buildServerFfmpegFilter } from "@alice/core/render";
import {
  createAiRegistry,
  generateDubbingScript,
  resolveVoiceProfileTarget,
  type TtsSynthesisProvider,
} from "@alice/ai";
import { computeDubbingCueAlignment, type MediaTools } from "../src/media.js";
import { synthesizeJobNarration } from "../src/runner.js";
import type { AiRegistry } from "@alice/ai";
import { renderServerVideo, type ExecFfmpegFn } from "../src/render-server.js";

vi.mock("@alice/db", () => ({ prisma: {} }));

function makeWavBytes(tag = "stub"): Buffer {
  const payload = Buffer.from(tag, "utf8");
  const buf = Buffer.alloc(44 + payload.length);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + payload.length, 4);
  buf.write("WAVE", 8, "ascii");
  payload.copy(buf, 44);
  return buf;
}

describe("DUBBING alignment, diarized script, TTS providers, and PRO clip-cutting", () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tmpDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("aligns dubbing cues non-overlappingly, caps atempo <= 1.20x, and trims only when needed", () => {
    const plan = computeDubbingCueAlignment(
      [
        { index: 0, start: 0, end: 2.0, rawDurationSec: 2.3 }, // 2.3 / 2.0 = 1.15x <= 1.20x
        { index: 1, start: 2.5, end: 3.5, rawDurationSec: 2.5 }, // clamped at 1.20x -> ~2.08s > nextStart(3.8) - 2.5 -> trimmed!
        { index: 2, start: 3.8, end: 6.0, rawDurationSec: 1.5 }, // fits inside window naturally
      ],
      6.5,
    );

    expect(plan.placedCues).toHaveLength(3);
    expect(plan.placedCues[0]!.atempo).toBeCloseTo(1.15, 2);
    expect(plan.placedCues[0]!.trimmed).toBe(false);
    expect(plan.placedCues[1]!.atempo).toBe(1.2);
    expect(plan.placedCues[1]!.trimmed).toBe(true);
    expect(plan.placedCues[1]!.placedEnd).toBeLessThanOrEqual(plan.placedCues[2]!.placedStart);
    expect(plan.placedCues[2]!.atempo).toBe(1);
    expect(plan.placedCues[2]!.trimmed).toBe(false);
    expect(plan.totalSeconds).toBe(6.5);
  });

  it("generates deterministic MALE/FEMALE/NARRATOR dubbing cues matching segment indices", async () => {
    const segments = [
      { start: 0, end: 2.5, text: "Wait! Why did she leave so early?" },
      { start: 2.6, end: 5.0, text: "I told him the truth last night." },
      { start: 5.2, end: 8.0, text: "Meanwhile, the clock struck midnight." },
    ];

    const cues = await generateDubbingScript(segments, "my", undefined, { aiMock: true });

    expect(cues).toHaveLength(3);
    expect(cues.map((c) => c.index)).toEqual([0, 1, 2]);
    for (const c of cues) {
      expect(["MALE", "FEMALE", "NARRATOR"]).toContain(c.speaker);
      expect(c.speakerId).toMatch(/^speaker_\d+$/);
      expect(c.translatedText.trim().length).toBeGreaterThan(0);
    }
  });

  it("synthesizes each dubbing line with its selected cast voice and prosody offsets", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const ai = {
      synthesizeTts: vi.fn(async (input: Record<string, unknown>) => {
        calls.push(input);
        return { audio: makeWavBytes("cast"), seconds: 2.25, provider: "edge" };
      }),
    } as unknown as AiRegistry;
    const store = { driver: "local", writeFile: vi.fn(async () => undefined) } as never;
    const look: Look = {
      ...DEFAULT_LOOK,
      castVoices: DEFAULT_LOOK.castVoices.map((slot) => slot.id === "cast_02"
        ? { ...slot, enabled: true, voiceIdEn: "en-US-JennyNeural", pitchOffset: 3, rateOffset: 0.08 }
        : slot),
    };
    await synthesizeJobNarration({
      jobId: "job_cast_test",
      mode: "DUBBING",
      lang: "en",
      voiceId: null,
      look,
      script: { dubbingCues: [{ index: 0, start: 0, end: 3, speaker: "FEMALE", speakerId: "speaker_2", castVoiceId: "cast_02", originalText: "Hello", translatedText: "Hello there." }], segments: [] },
      ai,
      media: {} as MediaTools,
      store,
      aiMock: true,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ voiceId: "en-US-JennyNeural", lang: "en", pitch: 3 });
    expect(calls[0]?.rate).toBeGreaterThan(1);
  });

  it("routes custom UserVoiceProfile targets through TtsProviderRegistry and resolveVoiceProfileTarget", async () => {
    const resolved = resolveVoiceProfileTarget({
      voiceId: "vp_fish_1",
      userVoiceProfiles: [
        {
          id: "vp_fish_1",
          name: "Heroine Clone",
          gender: "FEMALE",
          provider: "custom",
          externalVoiceId: "fish_model_99",
        },
      ],
    });
    expect(resolved.provider).toBe("custom-clone");
    expect(resolved.voiceId).toBe("fish_model_99");

    const customSpy = vi.fn<TtsSynthesisProvider["synthesize"]>(async () => ({
      audio: makeWavBytes("cloned-heroine"),
      provider: "custom-clone",
      seconds: 2.4,
    }));
    const ai = createAiRegistry({
      aiMock: true,
      ttsProviders: [{ id: "custom-clone", synthesize: customSpy }],
    });
    const out = await ai.synthesizeTts({
      text: "မင်္ဂလာပါ",
      voiceId: "vp_fish_1",
      lang: "my",
      userVoiceProfiles: [
        {
          id: "vp_fish_1",
          name: "Heroine Clone",
          gender: "FEMALE",
          provider: "custom",
          externalVoiceId: "fish_model_99",
        },
      ],
    });

    expect(customSpy).toHaveBeenCalledTimes(1);
    expect(customSpy.mock.calls[0]?.[0]).toMatchObject({
      voiceId: "fish_model_99",
      lang: "my",
    });
    expect(out.provider).toBe("custom-clone");
  });

  it("cuts PRO recapClips via Path A and sets clipCutFallback only on clip-extraction errors", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-pro-cut-"));
    tmpDirs.push(dir);
    const srcPath = path.join(dir, "src.mp4");
    const narPath = path.join(dir, "nar.wav");
    const assPath = path.join(dir, "sub.ass");
    const outPath = path.join(dir, "out.mp4");
    await fs.writeFile(srcPath, Buffer.from("fake-mp4"));
    await fs.writeFile(narPath, makeWavBytes("nar"));
    await fs.writeFile(assPath, "[Script Info]\nTitle: Test\n");

    const invokedArgs: string[][] = [];
    const okExec: ExecFfmpegFn = async (file, args) => {
      invokedArgs.push([file, ...args]);
      if (file === "ffprobe") {
        return { stdout: "video\naudio\n", stderr: "" };
      }
      const targetOut = args[args.length - 1];
      if (targetOut && targetOut.endsWith(".mp4")) {
        await fs.writeFile(targetOut, Buffer.from(`rendered:${path.basename(targetOut)}`));
      }
      return { stdout: "", stderr: "" };
    };

    const okRes = await renderServerVideo({
      userId: "test-user",
      sourceAbsPath: srcPath,
      narrationAbsPath: narPath,
      assAbsPath: assPath,
      outVideoAbsPath: outPath,
      look: DEFAULT_LOOK,
      dims: { width: 1280, height: 720 },
      durationSeconds: 10,
      recapClips: [
        { start: 0, end: 4 },
        { start: 10, end: 16 },
      ],
      aiMock: false,
      execFn: okExec,
    });

    expect(okRes.clipCount).toBe(2);
    expect(okRes.clipCutFallback).toBeUndefined();
    // 1 ffprobe + 2 clip extracts + 1 concat/burn pass = 4 calls
    expect(invokedArgs.filter((c) => c[0] === "ffmpeg")).toHaveLength(3);

    // Now fail ONLY the first clip extraction -> Path B fallback should run & flag clipCutFallback
    let clipAttempts = 0;
    const failClipExec: ExecFfmpegFn = async (file, args) => {
      if (file === "ffprobe") return { stdout: "video\naudio\n", stderr: "" };
      const targetOut = args[args.length - 1]!;
      if (targetOut.includes("clip_000")) {
        clipAttempts += 1;
        throw new Error("corrupt seek frame");
      }
      await fs.writeFile(targetOut, Buffer.from("fallback-full"));
      return { stdout: "", stderr: "" };
    };

    const fallbackRes = await renderServerVideo({
      userId: "test-user",
      sourceAbsPath: srcPath,
      narrationAbsPath: narPath,
      assAbsPath: assPath,
      outVideoAbsPath: outPath,
      look: DEFAULT_LOOK,
      dims: { width: 1280, height: 720 },
      durationSeconds: 10,
      recapClips: [
        { start: 0, end: 4 },
        { start: 10, end: 16 },
      ],
      aiMock: false,
      execFn: failClipExec,
    });

    expect(clipAttempts).toBe(1);
    expect(fallbackRes.clipCutFallback).toBe(true);
  });

  it("uses -24 dB sourceDuckVolume (0.063) in server FFmpeg filter graph when provided", () => {
    const graph = buildServerFfmpegFilter({
      look: { ...DEFAULT_LOOK, originalAudio: "duck" },
      dims: { width: 1280, height: 720 },
      assPathEscaped: "/tmp/captions.ass",
      hasSourceAudio: true,
      hasNarration: true,
      sourceDuckVolume: "0.063",
    });

    expect(graph.audioFilter).toContain("volume=0.063");
    expect(graph.audioFilter).not.toContain("volume=0.25");
  });
});
