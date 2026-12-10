import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOOK } from "@alice/core/look";
import type { AiRegistry } from "@alice/ai";
import { resolveVoiceConfig } from "@alice/core/render";
import { storage } from "../src/storage";
import { synthesizeJobNarration, type JobScriptData } from "../src/runner";
import type { MediaTools } from "../src/media";

vi.mock("@alice/db", () => ({ prisma: {} }));

const jobIds: string[] = [];
afterEach(async () => {
  for (const jobId of jobIds.splice(0)) await storage.removeJobDir(jobId);
  vi.restoreAllMocks();
});

describe("incremental TTS segment disk caching", () => {
  it("does not use standalone translated subtitle arrays as a recap script", async () => {
    const ai = { synthesizeTts: vi.fn() } as unknown as AiRegistry;
    const voice = resolveVoiceConfig(null, "my");
    await expect(synthesizeJobNarration({
      jobId: "tts_missing_recap_script",
      mode: "AI",
      lang: "my",
      voiceId: voice.id,
      look: DEFAULT_LOOK,
      script: { translatedSegments: [{ text: "subtitle only", translated: "စာတန်းထိုးသာ" }] } as JobScriptData,
      ai,
      media: {} as MediaTools,
      store: storage,
      aiMock: true,
    })).rejects.toThrow("Approved recap narration is required");
    expect(ai.synthesizeTts).not.toHaveBeenCalled();
  });

  it("synthesizes only approved AI recap narration clips and reuses durable clips on retry", async () => {
    const jobId = `tts_segments_${randomUUID().replaceAll("-", "")}`;
    jobIds.push(jobId);
    let active = 0;
    let maxActive = 0;
    const synthesizeTts = vi.fn(async (_input: { text: string }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { audio: Buffer.from("mp3-sample"), seconds: 1, provider: "edge", cacheHit: false };
    });
    const ai = { synthesizeTts } as unknown as AiRegistry;
    const media = {
      syncBeatAudioClips: vi.fn(async ({ beats }: Parameters<NonNullable<MediaTools["syncBeatAudioClips"]>>[0]) => ({
        beatDurationsSec: beats.map((beat) => beat.minDurationSec),
        totalSeconds: beats.reduce((total, beat) => total + beat.minDurationSec, 0),
      })),
    } as unknown as MediaTools;
    const voice = resolveVoiceConfig(null, "my");
    const script = {
      segments: [{ start: 0, end: 4, text: "dialogue", translated: "RAW SUBTITLE SHOULD NOT BE SPOKEN" }],
      recap: {
        keep: [
          { start: 0, end: 2, narration: "ပထမ ဇာတ်ဝင်ခန်း" },
          { start: 4, end: 6, narration: "ဒုတိယ ဇာတ်ဝင်ခန်း" },
          { start: 8, end: 10, narration: "တတိယ ဇာတ်ဝင်ခန်း" },
        ],
        order: [0, 1, 2],
        title: "Test recap",
        hook: "",
      },
    } as JobScriptData;

    const run = () => synthesizeJobNarration({
      jobId,
      mode: "AI",
      lang: "my",
      voiceId: voice.id,
      look: DEFAULT_LOOK,
      script,
      ai,
      media,
      store: storage,
      aiMock: true,
    });

    await run();
    expect(synthesizeTts).toHaveBeenCalledTimes(3);
    expect(synthesizeTts.mock.calls.flatMap(([input]) => input.text)).not.toContain("RAW SUBTITLE SHOULD NOT BE SPOKEN");
    expect(maxActive).toBeLessThanOrEqual(2);
    const cachedClips = await storage.list(`jobs/${jobId}/tts-clips`);
    expect(cachedClips).toHaveLength(3);
    expect(cachedClips.every((clip) => clip.size > 0)).toBe(true);

    // A retry starts with the same deterministic segment keys and reads each
    // non-empty clip from storage rather than contacting the speech provider.
    await run();
    expect(synthesizeTts).toHaveBeenCalledTimes(3);
  });
});
