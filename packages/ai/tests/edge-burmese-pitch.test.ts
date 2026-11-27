import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { buildEdgeTtsArgs, createEdgeTtsAdapter } from "../src/tts/edge";

describe("Edge TTS Burmese +0Hz zero-pitch enforcement", () => {
  it("forces --pitch=+0Hz for Burmese Edge voices while applying rate adjustments", async () => {
    for (const voiceId of ["my-nilar", "my-thiha", "my-MM-NilarNeural", "my-MM-ThihaNeural"]) {
      const built = buildEdgeTtsArgs({
        voiceId,
        text: "မင်္ဂလာပါ",
        outPath: "/tmp/out.mp3",
        rate: 1.12,
        pitch: -8,
      });
      expect(built.pitchHz).toBe(0);
      expect(built.rateStr).toBe("+12%");
      expect(built.args).toContain("--pitch=+0Hz");
      expect(built.args).toContain("--rate=+12%");
    }

    // English voices keep non-zero pitch shifts
    const enBuilt = buildEdgeTtsArgs({
      voiceId: "en-jenny",
      text: "Hello world",
      outPath: "/tmp/en.mp3",
      rate: 0.92,
      pitch: -8,
    });
    expect(enBuilt.pitchHz).toBe(-8);
    expect(enBuilt.args).toContain("--pitch=-8Hz");
    expect(enBuilt.args).toContain("--rate=-8%");

    // Adapter execImpl receives pitch=0 for Burmese voices even when caller passes pitch=-8
    const calls: Array<{ voice: string; rate?: number; pitch?: number }> = [];
    const adapter = createEdgeTtsAdapter({
      execImpl: async (voice, _text, outPath, rate, pitch) => {
        calls.push({ voice, rate, pitch });
        await fs.writeFile(outPath, Buffer.from("ID3mock"));
      },
    });

    await adapter.synthesize({
      text: "ဇာတ်လမ်းအကျဉ်း",
      voiceId: "my-MM-ThihaNeural",
      rate: 0.92,
      pitch: -8,
      genre: "horror",
    });
    await adapter.synthesize({
      text: "Story summary",
      voiceId: "en-jenny",
      rate: 0.92,
      pitch: -8,
      genre: "horror",
    });

    expect(calls[0]).toEqual({ voice: "my-MM-ThihaNeural", rate: 0.92, pitch: 0 });
    expect(calls[1]).toEqual({ voice: "en-US-JennyNeural", rate: 0.92, pitch: -8 });
  });
});
