import { describe, expect, it } from "vitest";
import { classifyTerminalProviderFailure } from "@alice/ai";
import { createGeminiTtsAdapter } from "../src/tts/gemini";

describe("Gemini TTS deterministic HTTP failures", () => {
  it.each([401, 403])("classifies HTTP %i as terminal authorization failure", async (status) => {
    let calls = 0;
    const adapter = createGeminiTtsAdapter({
      apiKey: "AIzaTestKey123456789012345",
      fetchImpl: (async () => {
        calls += 1;
        return new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status });
      }) as typeof fetch,
    });

    let failure: unknown;
    try {
      await adapter.synthesize({ text: "Hello", voiceId: "Kore" });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ details: { provider: "gemini", httpStatus: status } });
    expect(
      classifyTerminalProviderFailure({
        httpStatus: status,
        detail: (failure as { details?: { detail?: string } }).details?.detail,
      }),
    ).toBe("unauthorized");
    expect(calls).toBe(1);
  });
});
