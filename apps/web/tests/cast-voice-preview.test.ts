import { describe, expect, it } from "vitest";
import { buildVoicePreviewPayload } from "../lib/voice-preview";

describe("cast voice preview prosody payload", () => {
  it("combines cast rate offsets and clamps pitch offsets for preview synthesis", () => {
    expect(buildVoicePreviewPayload({
      voiceId: "en-US-JennyNeural",
      lang: "en",
      text: "Hello there.",
      speechRate: 1,
      rateOffset: 0.08,
      pitchOffset: 3,
    })).toMatchObject({ speechRate: 1.08, pitchOffset: 3 });
    expect(buildVoicePreviewPayload({
      voiceId: "my-MM-NilarNeural",
      lang: "my",
      text: "မင်္ဂလာပါ",
      pitchOffset: 20,
    }).pitchOffset).toBe(8);
  });
});
