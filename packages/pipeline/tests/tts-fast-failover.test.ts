import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@alice/core/errors";
import { createAiRegistry } from "@alice/ai";
import { EDGE_TTS_TIMEOUT_MS } from "../../ai/src/tts/edge";
import type { TtsAdapter } from "../../ai/src/types";

vi.mock("@alice/db", () => ({ prisma: {} }));

describe("fast TTS failover", () => {
  it("limits Edge TTS to 15 seconds and falls through to the HTTP adapter after a timeout", async () => {
    const edge = {
      id: "edge",
      synthesize: vi.fn().mockRejectedValue(new ApiError("TTS_FAILED", "Edge TTS timed out after 15s")),
    } as unknown as TtsAdapter;
    const http = {
      id: "http",
      synthesize: vi.fn().mockResolvedValue({ audio: Buffer.from("http-audio"), seconds: 1 }),
    } as unknown as TtsAdapter;
    const ai = createAiRegistry({ aiMock: false, ttsAdapters: [edge, http] });

    expect(EDGE_TTS_TIMEOUT_MS).toBe(15_000);
    const result = await ai.synthesizeTts({ text: "A Burmese recap line.", voiceId: "my-MM-ThihaNeural", lang: "my" });

    expect(edge.synthesize).toHaveBeenCalledOnce();
    expect(http.synthesize).toHaveBeenCalledOnce();
    expect(result.provider).toBe("http");
    expect(result.fallback).toMatchObject({ from: "edge", to: "http" });
  });
});
