import { describe, expect, it } from "vitest";
import { ApiError } from "@alice/core/errors";
import { createElevenLabsTtsProvider, createTtsProviderRegistry } from "../src/tts/provider";

describe("ElevenLabs existing voice support", () => {
  it("uses a validated existing Voice ID override and the language-appropriate model", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return new Response(Buffer.from("mp3-audio"), { status: 200 });
    };
    const provider = createElevenLabsTtsProvider({ apiKey: "eleven-test-key", fetchImpl });
    await provider.synthesize({ text: "A short spoken sample.", voiceId: "legacy-voice", voiceIdOverride: "Voice_ID_123456", lang: "my" });
    expect(requests[0]?.url).toContain("/text-to-speech/Voice_ID_123456");
    expect(requests[0]?.body.model_id).toBe("eleven_v3");

    await provider.synthesize({ text: "Hello.", voiceId: "legacy-voice", voiceIdOverride: "Voice_ID_123456", lang: "en" });
    expect(requests[1]?.body.model_id).toBe("eleven_multilingual_v2");
    await expect(provider.synthesize({ text: "Hello", voiceId: "short", voiceIdOverride: "bad" })).rejects.toMatchObject({ code: "TTS_FAILED" });
  });

  it.each([
    { status: 401, body: "Unauthorized" },
    { status: 402, body: "Insufficient balance" },
    { status: 403, body: "Forbidden" },
  ])("classifies ElevenLabs HTTP $status as terminal and tries a configured backup", async ({ status, body }) => {
    const calls: string[] = [];
    const provider = createElevenLabsTtsProvider({
      apiKey: "eleven-test-key",
      fetchImpl: async () => new Response(body, { status }),
    });
    try {
      await provider.synthesize({ text: "Hello", voiceId: "Voice_ID_123456" });
      throw new Error("Expected ElevenLabs request to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({
        details: {
          provider: "elevenlabs",
          httpStatus: status,
          nonRetryable: true,
          failureKind: status === 402 ? "insufficient_balance" : "unauthorized",
        },
      });
    }

    const registry = createTtsProviderRegistry({ providers: [
      provider,
      {
        id: "edge",
        async synthesize() {
          calls.push("backup");
          return { audio: Buffer.from("backup-mp3"), seconds: 1, provider: "edge" };
        },
      },
    ] });
    const result = await registry.synthesize({ provider: "elevenlabs", text: "Hello", voiceId: "Voice_ID_123456" });
    expect(calls).toEqual(["backup"]);
    expect(result.provider).toBe("edge");
  });
});
