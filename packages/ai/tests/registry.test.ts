import { describe, expect, it } from "vitest";
import { ApiError } from "@alice/core/errors";
import {
  CircuitBreaker,
  createAiRegistry,
  createGeminiTranslateAdapter,
  MemoryTranslationCache,
  type SttAdapter,
  type TranslateAdapter,
  type TtsAdapter,
} from "@alice/ai";

describe("@alice/ai registry, fallback, batching, breaker, & BYOK isolation", () => {
  it("falls back from primary STT to secondary on failure and logs fallback notice", async () => {
    const failingPrimary: SttAdapter = {
      id: "groq",
      async transcribe() {
        throw new ApiError("STT_FAILED", "Groq down");
      },
      async healthCheck() {
        return { ok: false };
      },
    };
    const healthyBackup: SttAdapter = {
      id: "assemblyai",
      async transcribe() {
        return {
          segments: [{ start: 0, end: 4, text: "Backup transcript works" }],
          language: "en",
        };
      },
      async healthCheck() {
        return { ok: true };
      },
    };

    const registry = createAiRegistry({
      aiMock: false,
      sttAdapters: [failingPrimary, healthyBackup],
      breaker: new CircuitBreaker(),
    });

    const out = await registry.transcribe({ audio: Buffer.from("RIFF") });
    expect(out.provider).toBe("assemblyai");
    expect(out.fallback).toEqual({
      from: "groq",
      to: "assemblyai",
      reason: "STT_FAILED",
    });
    expect(out.segments[0]?.text).toBe("Backup transcript works");
  });

  it("opens circuit breaker after 5 failures within 5 min and skips primary immediately", async () => {
    let now = 1_000_000;
    const breaker = new CircuitBreaker({ nowFn: () => now });
    let primaryCalls = 0;

    const flakyPrimary: SttAdapter = {
      id: "groq",
      async transcribe() {
        primaryCalls += 1;
        throw new ApiError("RATE_LIMITED_PROVIDER", "429");
      },
      async healthCheck() {
        return { ok: false };
      },
    };
    const backup: SttAdapter = {
      id: "assemblyai",
      async transcribe() {
        return { segments: [{ start: 0, end: 2, text: "ok" }], language: "en" };
      },
      async healthCheck() {
        return { ok: true };
      },
    };

    const registry = createAiRegistry({
      aiMock: false,
      sttAdapters: [flakyPrimary, backup],
      breaker,
    });

    for (let i = 0; i < 5; i += 1) {
      await registry.transcribe({ audio: Buffer.from("abc") });
      now += 1000;
    }
    expect(primaryCalls).toBe(5);
    expect(breaker.canRequest("groq")).toBe(false);

    // 6th call skips primary directly because circuit is OPEN
    const sixth = await registry.transcribe({ audio: Buffer.from("abc") });
    expect(primaryCalls).toBe(5);
    expect(sixth.fallback?.reason).toBe("circuit_open");
  });

  it("batches translations by 50, retries invalid JSON twice, and caches 30-day hits", async () => {
    let httpCalls = 0;
    let firstBatchBadJson = true;

    const fakeFetch = (async () => {
      httpCalls += 1;
      if (firstBatchBadJson) {
        firstBatchBadJson = false;
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "{bad json" }] } }],
          }),
          { status: 200 },
        );
      }

      // Return 50 or 20 segments depending on call index
      const count = httpCalls <= 3 ? 50 : 20;
      const segments = Array.from({ length: count }, (_, i) => ({
        i,
        text: `မြန်မာ_${i}`,
      }));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ segments }) }] } }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const cache = new MemoryTranslationCache();
    const gemini = createGeminiTranslateAdapter({ apiKey: "test-key", fetchImpl: fakeFetch });
    const registry = createAiRegistry({
      aiMock: false,
      translateAdapters: [gemini],
      cache,
      breaker: new CircuitBreaker(),
    });

    // 120 segments -> 3 batches (50, 50, 20); batch 1 retries once on malformed JSON => 4 calls
    const input = Array.from({ length: 120 }, (_, i) => ({
      start: i,
      end: i + 0.8,
      text: `Unique line ${i}`,
    }));

    const first = await registry.translate({ segments: input, from: "en", to: "my" });
    expect(first.segments).toHaveLength(120);
    expect(first.cacheHits).toBe(0);
    expect(httpCalls).toBe(4);

    // Second identical run -> 100% cache hit, 0 provider HTTP calls
    const second = await registry.translate({ segments: input, from: "en", to: "my" });
    expect(second.cacheHits).toBe(120);
    expect(second.provider).toBe("cache");
    expect(httpCalls).toBe(4);
  });

  it("falls back when primary translate returns 429 RATE_LIMITED_PROVIDER", async () => {
    const rateLimited: TranslateAdapter = {
      id: "gemini",
      async translate() {
        throw new ApiError("RATE_LIMITED_PROVIDER", "429", { retryAfterSec: 15 });
      },
      async healthCheck() {
        return { ok: false };
      },
    };
    const backup: TranslateAdapter = {
      id: "groq",
      async translate(input) {
        return { segments: input.segments.map((s) => ({ ...s, translated: `TH:${s.text}` })) };
      },
      async healthCheck() {
        return { ok: true };
      },
    };

    const registry = createAiRegistry({
      aiMock: false,
      translateAdapters: [rateLimited, backup],
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const out = await registry.translate({
      segments: [{ start: 0, end: 2, text: "Hello" }],
      from: "en",
      to: "th",
    });
    expect(out.provider).toBe("groq");
    expect(out.fallback?.reason).toBe("RATE_LIMITED_PROVIDER");
    expect(out.segments[0]?.translated).toBe("TH:Hello");
  });

  it("enforces BYOK isolation for MANUAL mode when AI_MOCK=false", async () => {
    const registry = createAiRegistry({
      aiMock: false,
      groqApiKey: "company-groq-key-do-not-use",
      geminiApiKey: "company-gemini-key-do-not-use",
      breaker: new CircuitBreaker(),
    });

    await expect(
      registry.transcribe({ audio: Buffer.from("wav") }, { mode: "MANUAL" }),
    ).rejects.toMatchObject({ code: "KEY_INVALID_GROQ" });

    await expect(
      registry.translate(
        { segments: [{ start: 0, end: 1, text: "hi" }], from: "en", to: "my" },
        { mode: "MANUAL" },
      ),
    ).rejects.toMatchObject({ code: "GEMINI_KEY_NEEDED" });
  });

  it("falls back from Edge TTS to Gemini TTS and caches sha256(voice+text)", async () => {
    let backupCalls = 0;
    const failingEdge: TtsAdapter = {
      id: "edge",
      async synthesize() {
        throw new ApiError("TTS_FAILED", "Edge websocket down");
      },
    };
    const workingGemini: TtsAdapter = {
      id: "gemini",
      async synthesize() {
        backupCalls += 1;
        return { audio: Buffer.from("RIFF0000WAVEfmt "), seconds: 4.5 };
      },
    };

    const registry = createAiRegistry({
      aiMock: false,
      ttsAdapters: [failingEdge, workingGemini],
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const first = await registry.synthesizeTts({
      text: "Hello Myanmar recap viewers",
      voiceId: "my-thilar-female",
      rate: 1.0,
    });
    expect(first.provider).toBe("gemini");
    expect(first.cacheHit).toBe(false);
    expect(first.fallback).toEqual({
      from: "edge",
      to: "gemini",
      reason: "TTS_FAILED",
    });
    expect(backupCalls).toBe(1);

    const second = await registry.synthesizeTts({
      text: "Hello Myanmar recap viewers",
      voiceId: "my-thilar-female",
      rate: 1.0,
    });
    expect(second.provider).toBe("cache");
    expect(second.cacheHit).toBe(true);
    expect(backupCalls).toBe(1);
  });
});
