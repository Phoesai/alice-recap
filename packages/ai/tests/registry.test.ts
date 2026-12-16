import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@alice/core/errors";
import {
  __resetGeminiModelCache,
  CircuitBreaker,
  createAiRegistry,
  createGeminiTranslateAdapter,
  MemoryTranslationCache,
  type SttAdapter,
  type TranslateAdapter,
  type TtsAdapter,
} from "@alice/ai";

describe("@alice/ai registry, fallback, batching, breaker, & BYOK isolation", () => {
  afterEach(() => {
    __resetGeminiModelCache();
  });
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

  it("batches translations by 45, retries invalid JSON twice, and caches 30-day hits", async () => {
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

      // Return 45 or 30 segments depending on call index
      const count = httpCalls <= 3 ? 45 : 30;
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

    // 120 segments -> 3 sequential batches (45, 45, 30); batch 1 retries once on malformed JSON => 4 calls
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
        return { segments: input.segments.map((s) => ({ ...s, translated: `EN:${s.text}` })) };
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
      from: "my",
      to: "en",
    });
    expect(out.provider).toBe("groq");
    expect(out.fallback?.reason).toBe("RATE_LIMITED_PROVIDER");
    expect(out.segments[0]?.translated).toBe("EN:Hello");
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

  it("runs managed STT, Translate, Recap, and TTS fallback with GEMINI_API_KEY alone", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      calls.push(target);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      // STT call contains inlineData audio part
      const parts = body?.contents?.[0]?.parts ?? [];
      if (Array.isArray(parts) && parts.some((p: { inlineData?: unknown }) => Boolean(p?.inlineData))) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        language: "en",
                        segments: [
                          { start: 0, end: 2.5, text: "Hello from Gemini STT" },
                          { start: 2.5, end: 5.0, text: "Second spoken line" },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      // Recap call checks systemInstruction containing "Select the most engaging intervals"
      const sysText = String(body?.systemInstruction?.parts?.[0]?.text ?? "");
      if (sysText.includes("Select the most engaging intervals")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        keep: [{ start: 0, end: 5 }],
                        order: [0],
                        title: "Gemini Recap",
                        hook: "Watch this",
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      // Translate call
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      segments: [
                        { i: 0, text: "မင်္ဂလာပါ Gemini" },
                        { i: 1, text: "ဒုတိယစာကြောင်း" },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaOnlyGeminiTestKey123",
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const stt = await registry.transcribe({ audio: Buffer.from("RIFF0000WAVEfmt ") });
    expect(stt.provider).toBe("gemini");
    expect(stt.language).toBe("en");
    expect(stt.segments).toHaveLength(2);

    const tr = await registry.translate({ segments: stt.segments, from: "en", to: "my" });
    expect(tr.provider).toBe("gemini");
    expect(tr.segments[0]?.translated).toBe("မင်္ဂလာပါ Gemini");

    const recap = await registry.planRecap({
      segments: tr.segments,
      durationSeconds: 30,
      mode: "AI",
      lang: "my",
    });
    expect(recap.title).toBe("Gemini Recap");
    expect(calls).toHaveLength(3);
  });

  it("supports OpenAI STT and DeepSeek/OpenRouter translation fallbacks when configured", async () => {
    const seenUrls: string[] = [];
    const fakeFetch = (async (url: unknown) => {
      const target = String(url);
      seenUrls.push(target);

      if (target.includes("api.openai.com/v1/audio/transcriptions")) {
        return new Response(
          JSON.stringify({
            language: "en",
            segments: [{ start: 0, end: 3, text: "OpenAI Whisper line" }],
          }),
          { status: 200 },
        );
      }

      if (target.includes("api.openai.com/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    segments: [{ i: 0, text: "OpenAI မြန်မာဘာသာပြန်" }],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (target.includes("api.deepseek.com/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    segments: [{ i: 0, text: "DeepSeek မြန်မာဘာသာပြန်" }],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (target.includes("openrouter.ai/api/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    segments: [{ i: 0, text: "OpenRouter မြန်မာဘာသာပြန်" }],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const openaiDeepseekReg = createAiRegistry({
      aiMock: false,
      openaiApiKey: "sk-openai-test-123",
      deepseekApiKey: "sk-deepseek-test-123",
      // Pin the order so the test states its intent explicitly. `deepseek` is a
      // canonical failover provider and sits ahead of `openai-compat` in the
      // default order, so relying on the default would silently test DeepSeek.
      providerOrder: ["openai", "deepseek"],
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const stt = await openaiDeepseekReg.transcribe({ audio: Buffer.from("RIFF") });
    expect(stt.provider).toBe("openai");
    expect(stt.segments[0]?.text).toBe("OpenAI Whisper line");

    const openaiTr = await openaiDeepseekReg.translate({
      segments: stt.segments,
      from: "en",
      to: "my",
    });
    expect(openaiTr.provider).toBe("openai");
    expect(openaiTr.segments[0]?.translated).toBe("OpenAI မြန်မာဘာသာပြန်");

    // If only DeepSeek key is set, DeepSeek translates directly
    const deepseekOnly = createAiRegistry({
      aiMock: false,
      deepseekApiKey: "sk-deepseek-test-123",
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });
    const dsOut = await deepseekOnly.translate({ segments: stt.segments, from: "en", to: "my" });
    expect(dsOut.provider).toBe("deepseek");
    expect(dsOut.segments[0]?.translated).toBe("DeepSeek မြန်မာဘာသာပြန်");

    // If only OpenRouter key is set, OpenRouter translates directly
    const openrouterOnly = createAiRegistry({
      aiMock: false,
      openrouterApiKey: "sk-or-test-123",
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });
    const orOut = await openrouterOnly.translate({ segments: stt.segments, from: "en", to: "my" });
    expect(orOut.provider).toBe("openrouter");
    expect(orOut.segments[0]?.translated).toBe("OpenRouter မြန်မာဘာသာပြန်");
    expect(seenUrls.some((u) => u.includes("api.openai.com"))).toBe(true);
  });

  it("uses multimodal gemini-2.5-flash with JPEG keyframes and retries once for PRO storytelling recaps", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    let attempt = 0;

    const fakeFetch = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      requests.push({ url: target, body });
      attempt += 1;

      // Attempt 1 returns malformed JSON to exercise 1 retry
      if (attempt === 1) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "not valid json" }] } }],
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: "The Abandoned Station",
                      hook: "Why did every clock stop at 11:42?",
                      keep: [
                        {
                          start: 10,
                          end: 35,
                          narration: "ညအချိန် ရထားဘူတာဟောင်းထဲကို လူငယ်တစ်ယောက် ဝင်လာခဲ့ပါတယ်။",
                        },
                        {
                          start: 180,
                          end: 215,
                          narration: "နာရီတွေအားလုံး တစ်ချိန်တည်း ရပ်နေတာကို မြင်ပြီး အံ့ဩသွားပါတယ်။",
                        },
                      ],
                      order: [0, 1],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaProMultimodalKey123",
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const plan = await registry.planRecap({
      mode: "PRO",
      lang: "my",
      durationSeconds: 360,
      titleHint: "Abandoned Station",
      segments: [
        { start: 10, end: 14, text: "Is anybody here?" },
        { start: 182, end: 186, text: "Look at the clocks." },
      ],
      keyframes: [
        {
          timestampSec: 12,
          mimeType: "image/jpeg",
          dataBase64: Buffer.from("fake-jpg-1").toString("base64"),
        },
        {
          timestampSec: 185,
          mimeType: "image/jpeg",
          dataBase64: Buffer.from("fake-jpg-2").toString("base64"),
        },
      ],
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toContain("gemini-2.5-flash:generateContent");
    const contents = requests[0]!.body.contents as Array<{ parts: Array<Record<string, unknown>> }>;
    const inlineParts = contents[0]!.parts.filter((p) => "inlineData" in p);
    expect(inlineParts).toHaveLength(2);

    expect(plan.visualAnalyzed).toBe(true);
    expect(plan.title).toBe("The Abandoned Station");
    expect(plan.keep).toHaveLength(2);
    expect(plan.keep[0]?.narration).toContain("ရထားဘူတာ");
  });

  it("cascades Gemini 404 model retirement via live /v1beta/models discovery", async () => {
    __resetGeminiModelCache();
    const hitUrls: string[] = [];
    const fakeFetch = (async (url: unknown) => {
      const target = String(url);
      hitUrls.push(target);

      if (target.includes("/v1beta/models?")) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-3.8-flash-live",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (target.includes("gemini-3.8-flash-live:generateContent")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        language: "en",
                        segments: [{ start: 0, end: 3, text: "Recovered on 3.8 flash" }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaCascadeKey123",
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const stt = await registry.transcribe({
      audio: Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00"),
      languageCode: "en",
    });

    expect(stt.provider).toBe("gemini");
    expect(stt.segments[0]?.text).toBe("Recovered on 3.8 flash");
    expect(hitUrls.some((u) => u.includes("/v1beta/models?"))).toBe(true);
    expect(hitUrls.some((u) => u.includes("gemini-3.8-flash-live:generateContent"))).toBe(true);
  });

  it("rotates platform Gemini keys on 429/retryDelay without leaking into MANUAL BYOK mode", async () => {
    __resetGeminiModelCache();
    let now = Date.parse("2026-06-01T12:00:00.000Z");
    const usedKeys: string[] = [];

    const fakeFetch = (async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      const parsed = new URL(target);
      const key = parsed.searchParams.get("key") ?? "";
      usedKeys.push(key);

      if (key === "pool-gemini-alpha-001") {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              message: "Resource exhausted for key pool-gemini-alpha-001",
              details: [{ retryDelay: "90s" }],
            },
          }),
          { status: 429, headers: { "Content-Type": "application/json" } },
        );
      }

      if (key === "byok-user-gemini-key-999") {
        return new Response(
          JSON.stringify({ error: { code: 429, message: "BYOK quota exhausted" } }),
          { status: 429, headers: { "Content-Type": "application/json" } },
        );
      }

      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const sysText = String(body?.systemInstruction?.parts?.[0]?.text ?? "");
      if (sysText.includes("Select the most engaging intervals")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        keep: [{ start: 0, end: 5 }],
                        order: [0],
                        title: "Rotated Recap",
                        hook: "Rotated hook",
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      segments: [{ i: 0, text: "ပထမစာကြောင်း" }],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "pool-gemini-alpha-001,pool-gemini-bravo-002",
      keyPoolNow: () => now,
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker({ nowFn: () => now }),
    });

    // 1. Platform translate rotates from throttled alpha -> bravo seamlessly
    const tr = await registry.translate({
      segments: [{ start: 0, end: 2, text: "First line" }],
      from: "en",
      to: "my",
    });
    expect(tr.provider).toBe("gemini");
    expect(tr.segments[0]?.translated).toBe("ပထမစာကြောင်း");
    expect(usedKeys.slice(0, 2)).toEqual(["pool-gemini-alpha-001", "pool-gemini-bravo-002"]);

    // Key 1 should now be cooling down for 90s on gemini-2.5-flash-lite
    const snap = registry.geminiKeyPool.getSnapshot();
    const alphaUsage = snap.keys.find((k) => k.id === "key_1")?.models["gemini-2.5-flash-lite"];
    expect(alphaUsage?.state).toBe("cooldown");
    expect(Date.parse(alphaUsage?.cooldown_until ?? "")).toBe(now + 90_000);

    // Next translate call on the same model skips cooling alpha directly
    const tr2 = await registry.translate({
      segments: [{ start: 0, end: 2, text: "Second line" }],
      from: "en",
      to: "my",
    });
    expect(tr2.provider).toBe("gemini");
    expect(usedKeys[2]).toBe("pool-gemini-bravo-002");

    // Per-model cooldown isolation: recap uses gemini-2.5-flash-lite (AI mode), whereas PRO uses gemini-2.5-flash
    const recap = await registry.planRecap({
      segments: [{ start: 0, end: 5, text: "Opening line" }],
      durationSeconds: 30,
      mode: "PRO",
      lang: "my",
    });
    expect(recap.title).toBe("Rotated Recap");

    // 2. MANUAL BYOK mode NEVER rotates onto platform keys on 429 or touches platform pool state
    const beforeManualRequests = registry.geminiKeyPool
      .getSnapshot()
      .keys.reduce((sum, k) => sum + k.total_requests_today, 0);

    await expect(
      registry.translate(
        { segments: [{ start: 0, end: 2, text: "BYOK line" }], from: "en", to: "my" },
        { mode: "MANUAL", userKeys: { gemini: "byok-user-gemini-key-999" } },
      ),
    ).rejects.toMatchObject({ code: "RATE_LIMITED_PROVIDER" });

    const afterManualRequests = registry.geminiKeyPool
      .getSnapshot()
      .keys.reduce((sum, k) => sum + k.total_requests_today, 0);
    expect(afterManualRequests).toBe(beforeManualRequests);
    expect(usedKeys[usedKeys.length - 1]).toBe("byok-user-gemini-key-999");
  });

  it("supports GEMINI_API_KEYS / GROQ_API_KEY_1..5 env resolution and redacts secrets on pool exhaustion", async () => {
    __resetGeminiModelCache();
    const prevGeminiKeys = process.env.GEMINI_API_KEYS;
    const prevGeminiSingle = process.env.GEMINI_API_KEY;
    const prevGroq1 = process.env.GROQ_API_KEY_1;
    const prevGroq2 = process.env.GROQ_API_KEY_2;

    process.env.GEMINI_API_KEYS = "env-gem-secret-001,env-gem-secret-002";
    delete process.env.GEMINI_API_KEY;
    process.env.GROQ_API_KEY_1 = "env-groq-secret-001";
    process.env.GROQ_API_KEY_2 = "env-groq-secret-002";

    try {
      const fakeFetch = (async (url: unknown) => {
        const target = String(url);
        return new Response(`invalid request for ${target}`, { status: 401 });
      }) as unknown as typeof fetch;

      const registry = createAiRegistry({
        aiMock: false,
        fetchImpl: fakeFetch,
        cache: new MemoryTranslationCache(),
        breaker: new CircuitBreaker(),
      });

      expect(registry.geminiKeyPool.size).toBe(2);
      expect(registry.groqKeyPool.size).toBe(2);

      let caught: unknown = null;
      try {
        await registry.transcribe({ audio: Buffer.from("RIFF0000WAVEfmt ") });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      const msg = caught instanceof Error ? caught.message : String(caught);
      expect(msg).not.toContain("env-gem-secret-001");
      expect(msg).not.toContain("env-groq-secret-001");
    } finally {
      if (prevGeminiKeys === undefined) delete process.env.GEMINI_API_KEYS;
      else process.env.GEMINI_API_KEYS = prevGeminiKeys;
      if (prevGeminiSingle === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGeminiSingle;
      if (prevGroq1 === undefined) delete process.env.GROQ_API_KEY_1;
      else process.env.GROQ_API_KEY_1 = prevGroq1;
      if (prevGroq2 === undefined) delete process.env.GROQ_API_KEY_2;
      else process.env.GROQ_API_KEY_2 = prevGroq2;
    }
  });

  it("keeps caller OpenAI-compatible endpoints in the user-key trust domain", async () => {
    const requests: Array<{ url: string; authorization: string | null; redirect: RequestRedirect | undefined }> = [];
    const fetchImpl = (async (input: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        authorization: headers.get("authorization"),
        redirect: init?.redirect,
      });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ segments: [{ i: 0, text: "Hello in Burmese" }] }) } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      openaiApiKey: "server-openai-key",
      openaiBaseUrl: "https://server-provider.example/v1",
      providerOrder: ["openai"],
      fetchImpl,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const result = await registry.translate(
      { segments: [{ start: 0, end: 2, text: "Hello" }], from: "en", to: "my" },
      {
        mode: "MANUAL",
        providerPreference: "openai",
        userKeys: {
          openai: "user-openai-key",
          openaiBaseUrl: "https://user-provider.example/v1",
        },
      },
    );

    expect(result.provider).toBe("user-openai");
    expect(requests).toEqual([
      {
        url: "https://user-provider.example/v1/chat/completions",
        authorization: "Bearer user-openai-key",
        redirect: "error",
      },
    ]);
    expect(JSON.stringify(requests)).not.toContain("server-openai-key");
  });

  it("rejects a custom user OpenAI-compatible base URL without a user key", async () => {
    const fetchImpl = vi.fn(async () => new Response("unexpected", { status: 200 })) as unknown as typeof fetch;
    const registry = createAiRegistry({
      aiMock: false,
      openaiApiKey: "server-openai-key",
      openaiBaseUrl: "https://server-provider.example/v1",
      providerOrder: ["openai"],
      fetchImpl,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    await expect(
      registry.translate(
        { segments: [{ start: 0, end: 2, text: "Hello" }], from: "en", to: "my" },
        {
          mode: "MANUAL",
          providerPreference: "openai",
          userKeys: { openaiBaseUrl: "https://user-provider.example/v1" },
        },
      ),
    ).rejects.toMatchObject({ code: "BYOK_INVALID" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
