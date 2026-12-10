import fs from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@alice/core/errors";
import { createAiRegistry } from "@alice/ai";
import { EDGE_TTS_RETRIES, EDGE_TTS_TIMEOUT_MS, buildEdgeTtsArgs, createEdgeTtsAdapter, createOpenAiTtsAdapter } from "../../ai/src/tts/edge";
import { createGeminiTtsAdapter } from "../../ai/src/tts/gemini";
import type { TtsAdapter } from "../../ai/src/types";

vi.mock("@alice/db", () => ({ prisma: {} }));

describe("fast TTS failover", () => {
  it("retries an Edge neural voice twice before treating the adapter as unavailable", async () => {
    let calls = 0;
    const execImpl = vi.fn(async (_voice: string, _text: string, outPath: string) => {
      calls += 1;
      if (calls < 3) throw new Error("temporary websocket disconnect");
      await fs.writeFile(outPath, Buffer.from("neural-audio"));
    });
    const edge = createEdgeTtsAdapter({ execImpl });
    const result = await edge.synthesize({ text: "မြန်မာအသံ", voiceId: "my-thiha" });
    expect(execImpl).toHaveBeenCalledTimes(3);
    expect(result.audio).toEqual(Buffer.from("neural-audio"));
  });

  it("selects gender-matched Gemini and OpenAI neural voices before Google Translate fallback", async () => {
    const geminiBodies: Array<Record<string, any>> = [];
    const gemini = createGeminiTtsAdapter({
      apiKey: "AIzaTestKey123456789012345",
      fetchImpl: (async (_url, init) => {
        geminiBodies.push(JSON.parse(String(init?.body)) as Record<string, any>);
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { data: Buffer.from("pcm").toString("base64"), mimeType: "audio/pcm" } }] } }],
        }), { status: 200 });
      }) as typeof fetch,
    });
    await gemini.synthesize({ text: "A Burmese narration.", voiceId: "my-thiha" });
    expect(geminiBodies[0]?.generationConfig?.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe("Charon");
    await gemini.synthesize({ text: "A Burmese narration.", voiceId: "my-nilar" });
    expect(geminiBodies[1]?.generationConfig?.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName).toBe("Kore");

    let openAiBody: Record<string, unknown> | null = null;
    const openai = createOpenAiTtsAdapter((async (_url, init) => {
      openAiBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(Buffer.from("mp3"), { status: 200 });
    }) as typeof fetch, "sk-test-openai-key");
    await openai.synthesize({ text: "A Burmese narration.", voiceId: "my-nilar" });
    expect((openAiBody as Record<string, unknown> | null)?.voice).toBe("nova");
  });

  it("allows two 30-second Edge attempts before neural/HTTP provider failover", async () => {
    const edge = {
      id: "edge",
      synthesize: vi.fn().mockRejectedValue(new ApiError("TTS_FAILED", "Edge TTS timed out after 15s")),
    } as unknown as TtsAdapter;
    const http = {
      id: "http",
      synthesize: vi.fn().mockResolvedValue({ audio: Buffer.from("http-audio"), seconds: 1 }),
    } as unknown as TtsAdapter;
    const ai = createAiRegistry({ aiMock: false, ttsAdapters: [edge, http] });

    expect(EDGE_TTS_TIMEOUT_MS).toBe(30_000);
    expect(EDGE_TTS_RETRIES).toBe(2);
    expect(buildEdgeTtsArgs({ voiceId: "my-thiha", text: "male", outPath: "/tmp/m.mp3" }).edgeVoice).toBe("my-MM-ThihaNeural");
    expect(buildEdgeTtsArgs({ voiceId: "my-nilar", text: "female", outPath: "/tmp/f.mp3" }).edgeVoice).toBe("my-MM-NilarNeural");
    const result = await ai.synthesizeTts({ text: "A Burmese recap line.", voiceId: "my-MM-ThihaNeural", lang: "my" });

    expect(edge.synthesize).toHaveBeenCalledOnce();
    expect(http.synthesize).toHaveBeenCalledOnce();
    expect(result.provider).toBe("http");
    expect(result.fallback).toMatchObject({ from: "edge", to: "http" });
  });
});
