import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetGeminiModelCache,
  callGeminiGenerateContent,
  CircuitBreaker,
  classifyProviderError,
  createAiRegistry,
  createGeminiTranslateAdapter,
  createOpenRouterTranslateAdapter,
  isGoogleApiKeyFormat,
  redactSecrets,
  resolveKeysFromEnv,
  sanitizeApiKeyValue,
  type AiProviderDiagnosticEvent,
  type SttAdapter,
  type TranslateAdapter,
} from "@alice/ai";
import {
  AI_FAILOVER_PROVIDERS,
  generateTextWithFailover,
  normalizeGeminiModelId,
  resolveAiProviderOrder,
  sanitizeEnvValue,
} from "@alice/core/ai-gateway";
import { hashPassword } from "@alice/core/passwords";
import { runStage } from "@alice/pipeline";
import { createMockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

const ENV_BACKUP = { ...process.env };

function restoreEnv() {
  for (const k of Object.keys(process.env)) {
    if (!(k in ENV_BACKUP)) {
      delete process.env[k];
    }
  }
  Object.assign(process.env, ENV_BACKUP);
}

describe("AI Failover, AQ/Quoted Key Support & Pipeline Telemetry (Parts 1–2)", () => {
  afterEach(() => {
    __resetGeminiModelCache();
    vi.restoreAllMocks();
    restoreEnv();
  });

  describe("Part 1: Key sanitization, AQ. format, model normalization & Gemini HTTP 400 fallback", () => {
    it("strips quotes/CR/Bearer and accepts both AIza and AQ. Google API keys", () => {
      expect(sanitizeEnvValue('  "AQ.Ab8RN6TestKey1234567890" \r\n')).toBe(
        "AQ.Ab8RN6TestKey1234567890",
      );
      expect(sanitizeApiKeyValue(" 'Bearer AIzaSyTestKey123456789012345' ")).toBe(
        "AIzaSyTestKey123456789012345",
      );
      expect(isGoogleApiKeyFormat("AIzaSyTestKey123456789012345")).toBe(true);
      expect(isGoogleApiKeyFormat('"AQ.Ab8RN6TestKey1234567890"')).toBe(true);
      expect(isGoogleApiKeyFormat("short")).toBe(false);

      const commaResolved = resolveKeysFromEnv({
        GEMINI_API_KEYS: "AIzaSyComma11111111111, 'AQ.Ab8RN6Primary00001'",
      });
      expect(commaResolved.map((k) => k.rawKey)).toEqual([
        "AIzaSyComma11111111111",
        "AQ.Ab8RN6Primary00001",
      ]);

      const googleFallbackResolved = resolveKeysFromEnv({
        GOOGLE_API_KEY: ' "AQ.Ab8RN6GoogleFallback111" ',
      });
      expect(googleFallbackResolved.map((k) => k.rawKey)).toEqual([
        "AQ.Ab8RN6GoogleFallback111",
      ]);
    });

    it("upgrades deprecated Gemini models to gemini-2.5-flash and preserves 2.5+", () => {
      expect(normalizeGeminiModelId(undefined)).toBe("gemini-2.5-flash");
      expect(normalizeGeminiModelId("gemini-1.5-flash")).toBe("gemini-2.5-flash");
      expect(normalizeGeminiModelId("gemini-1.5-pro")).toBe("gemini-2.5-flash");
      expect(normalizeGeminiModelId("gemini-2.0-flash-exp")).toBe("gemini-2.5-flash");
      expect(normalizeGeminiModelId('"gemini-2.5-pro"')).toBe("gemini-2.5-pro");
      expect(normalizeGeminiModelId("models/gemini-2.5-flash")).toBe("gemini-2.5-flash");
    });

    it("retries Gemini generateContent cleanly without systemInstruction/responseSchema on HTTP 400 invalid argument", async () => {
      const seenBodies: Array<Record<string, unknown>> = [];
      const mockFetch: typeof fetch = async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        seenBodies.push(parsed);
        if (seenBodies.length === 1) {
          return new Response(
            JSON.stringify({
              error: {
                code: 400,
                message: 'Invalid JSON payload received. Unknown name "systemInstruction"',
              },
            }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "ok-plain" }] } }],
          }),
          { status: 200 },
        );
      };

      const out = await callGeminiGenerateContent({
        fetchFn: mockFetch,
        apiKey: '"AQ.Ab8RN6TestKey1234567890"',
        tier: "flash",
        body: {
          systemInstruction: { parts: [{ text: "Be concise." }] },
          contents: [{ role: "user", parts: [{ text: "Hello" }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json",
            responseSchema: { type: "OBJECT", additionalProperties: false },
          },
        },
      });

      expect(out.res.status).toBe(200);
      expect(seenBodies).toHaveLength(2);
      expect(seenBodies[0]?.systemInstruction).toBeDefined();
      expect(seenBodies[1]?.systemInstruction).toBeUndefined();
      expect(
        (seenBodies[1]?.generationConfig as Record<string, unknown> | undefined)?.responseSchema,
      ).toBeUndefined();
      expect(JSON.stringify(seenBodies[1]?.contents ?? [])).toContain("Be concise.");
    });

    it("classifies SERVICE_DISABLED & invalid key errors as invalid_key while keeping un-statused payload errors fatal", () => {
      expect(
        classifyProviderError(
          Object.assign(new Error("SERVICE_DISABLED: API has not been used"), { status: 403 }),
        ).category,
      ).toBe("invalid_key");
      expect(
        classifyProviderError(
          Object.assign(new Error("API key not valid. Please pass a valid API key."), {
            status: 400,
          }),
        ).category,
      ).toBe("invalid_key");
      expect(classifyProviderError(new Error("Invalid JSON payload")).category).toBe("fatal");
    });

    it("falls back to minimal generateContent probe when Gemini /models healthCheck returns 403/404", async () => {
      const adapter = createGeminiTranslateAdapter({
        apiKey: '"AQ.Ab8RN6HealthKey00001"',
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes("/models?")) {
            return new Response(JSON.stringify({ error: { message: "Forbidden" } }), { status: 403 });
          }
          if (u.includes(":generateContent")) {
            return new Response(
              JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }),
              { status: 200 },
            );
          }
          return new Response("Not Found", { status: 404 });
        },
      });
      await expect(adapter.healthCheck()).resolves.toEqual({ ok: true });
    });

    it("uses google/gemini-2.0-flash-001 on OpenRouter and marks 401/403 as TRANSLATE_UNREACHABLE", async () => {
      let sentModel = "";
      const adapter = createOpenRouterTranslateAdapter({
        apiKey: "sk-or-test-key-00001",
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
          sentModel = body.model ?? "";
          return new Response(JSON.stringify({ error: { message: "Auth rejected" } }), {
            status: 401,
          });
        },
      });
      await expect(
        adapter.translate({
          segments: [{ start: 0, end: 2, text: "Hello" }],
          from: "en",
          to: "my",
          style: "recap",
        }),
      ).rejects.toMatchObject({ code: "TRANSLATE_UNREACHABLE" });
      expect(sentModel).toBe("google/gemini-2.0-flash-001");
    });
  });

  describe("Part 2: Multi-provider failover order, redaction, registry diagnostics & runner JobEvent", () => {
    it("defaults failover order to gemini,deepseek,groq,openrouter,openai-compat and prioritizes providerPreference", () => {
      expect(AI_FAILOVER_PROVIDERS).toEqual([
        "gemini",
        "deepseek",
        "groq",
        "openrouter",
        "openai-compat",
      ]);
      expect(resolveAiProviderOrder({ envMap: {} })).toEqual([
        "gemini",
        "deepseek",
        "groq",
        "openrouter",
        "openai-compat",
      ]);
      expect(
        resolveAiProviderOrder({
          providerPreference: "openrouter",
          envMap: { AI_PROVIDER_ORDER: "gemini,groq,openrouter,openai" },
        }),
      ).toEqual(["openrouter", "gemini", "groq", "openai-compat", "deepseek"]);
    });

    it("fails over on HTTP 400 & invalid JSON and redacts AQ./AIza/sk-/gsk_ keys", async () => {
      const geminiSecret = "AQ.Ab8RN6SuperSecret9999";
      const groqSecret = "gsk_supersecretgroq99999999";
      const res = await generateTextWithFailover({
        systemPrompt: "Return JSON",
        userPrompt: "Test",
        validateJson: true,
        envMap: {},
        keys: {
          geminiKey: geminiSecret,
          groqKey: groqSecret,
          openrouterKey: "sk-or-v1-backup00000000111",
        },
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes("googleapis.com")) {
            return new Response(`Bad payload with ${geminiSecret}`, { status: 400 });
          }
          if (u.includes("api.groq.com")) {
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: "not valid json {" } }],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: '{"ok":true}' } }],
            }),
            { status: 200 },
          );
        },
      });

      expect(res.providerUsed).toBe("openrouter");
      expect(res.failoverUsed).toBe(true);
      expect(res.attempts[0]?.reason).toBe("bad_request");
      expect(res.attempts[1]?.reason).toBe("invalid_json");
      expect(JSON.stringify(res.attempts)).not.toContain(geminiSecret);
      expect(redactSecrets(`Key=${geminiSecret} ${groqSecret}`)).not.toContain(geminiSecret);
    });

    it("fails over across Gemini -> Groq -> OpenRouter in @alice/ai planRecap, movieContext, hooks & emits redacted telemetry", async () => {
      process.env.GEMINI_API_KEY = "AQ.Ab8RN6LeakGuardTest001";
      process.env.GROQ_API_KEY = "gsk_leakguardgroq00000001";
      process.env.OPENROUTER_API_KEY = "sk-or-v1-leakguardor00001";

      const events: AiProviderDiagnosticEvent[] = [];
      const mockFetch: typeof fetch = async (url, init) => {
        const u = String(url);
        if (u.includes("googleapis.com")) {
          return new Response(`Quota exceeded for AQ.Ab8RN6LeakGuardTest001`, { status: 429 });
        }
        if (u.includes("api.groq.com")) {
          const bodyText = String(init?.body ?? "");
          if (bodyText.includes("genres") || bodyText.includes("Inception")) {
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        title: "Inception",
                        synopsis: "Dream heist thriller",
                        characters: [],
                        suggestedTone: "thriller",
                        suggestedBgm: "dark-synth",
                        genre: "Sci-Fi",
                      }),
                    },
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response("Groq 503", { status: 503 });
        }
        if (u.includes("openrouter.ai")) {
          const bodyText = String(init?.body ?? "");
          if (bodyText.includes("hookLine1")) {
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        titleTag: "Test",
                        hookLine1: "Hook 1",
                        hookLine2: "Hook 2",
                      }),
                    },
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      title: "Recap",
                      hook: "Wait until you see this",
                      keep: [{ start: 0, end: 5, reason: "key scene", narration: "မြန်မာစာ" }],
                      order: [0],
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Unexpected", { status: 500 });
      };

      const originalFetch = globalThis.fetch;
      vi.stubGlobal("fetch", mockFetch);
      try {
        const registry = createAiRegistry({
          aiMock: false,
          breaker: new CircuitBreaker(),
          fetchImpl: mockFetch,
          onProviderEvent: (ev) => events.push(ev),
        });

        const recap = await registry.planRecap(
          {
            segments: [{ start: 0, end: 6, text: "He enters the room." }],
            durationSeconds: 12,
            mode: "PRO",
            lang: "my",
          },
          { providerPreference: "auto" },
        );
        expect(recap.provider).toBe("openrouter");
        expect(recap.keep[0]?.narration).toBe("မြန်မာစာ");

        const groqRegistry = createAiRegistry({
          aiMock: false,
          breaker: new CircuitBreaker(),
          fetchImpl: mockFetch,
          onProviderEvent: (ev) => events.push(ev),
        });
        const ctx = await groqRegistry.lookupMovieContext(
          { title: "Inception" },
          { providerPreference: "groq" },
        );
        expect(ctx.source).toBe("ai");
        expect(
          events.some(
            (e) =>
              e.operation === "movie-context" &&
              e.status === "success" &&
              e.provider === "groq",
          ),
        ).toBe(true);

        const hooks = await registry.generateHooks(
          { title: "Inception", lang: "en" },
          { providerPreference: "openrouter" },
        );
        expect(hooks.hookLine1).toBe("Hook 1");
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }

      expect(events.some((e) => e.status === "failover" && e.provider === "gemini")).toBe(true);
      expect(events.some((e) => e.status === "success" && e.provider === "openrouter")).toBe(true);
      expect(JSON.stringify(events)).not.toContain("AQ.Ab8RN6LeakGuardTest001");
      expect(JSON.stringify(events)).not.toContain("gsk_leakguardgroq00000001");
    });

    it("writes redacted failover JobEvents in pipeline runStage when Gemini fails over to Groq", async () => {
      process.env.GEMINI_API_KEY = "AQ.Ab8RN6RunnerLeakCheck01";
      process.env.GROQ_API_KEY = "gsk_runnerfailover000001";
      delete process.env.OPENROUTER_API_KEY;

      const mockDb = createMockPrisma();
      const user = await mockDb.user.create({
        data: {
          email: "runner-failover@example.com",
          passwordHash: await hashPassword("Password123!"),
          planId: "pro",
          credits: 50,
        },
      });
      const job = await mockDb.job.create({
        data: {
          userId: user.id,
          mode: "SUBTITLE",
          status: "RUNNING",
          stage: "translate",
          sourceKind: "VIDEO",
          sourceName: "sample.mp4",
          lang: "my",
          sourceLang: "en",
          script: {
            aiProvider: "gemini",
            segments: [{ start: 0, end: 3, text: "Hello friend" }],
          },
        },
      });

      const originalFetch = globalThis.fetch;
      const mockFetch: typeof fetch = async (url) => {
        const u = String(url);
        if (u.includes("googleapis.com")) {
          return new Response("Rate limit AQ.Ab8RN6RunnerLeakCheck01", { status: 429 });
        }
        if (u.includes("api.groq.com")) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      segments: [{ i: 0, text: "မင်္ဂလာပါ သူငယ်ချင်း" }],
                    }),
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("Unexpected", { status: 500 });
      };
      vi.stubGlobal("fetch", mockFetch);

      try {
        const stageOut = await runStage("translate", job.id, {
          deps: {
            db: mockDb as never,
            aiMock: false,
            ai: createAiRegistry({ aiMock: false, fetchImpl: mockFetch }),
          },
          heartbeatIntervalMs: 0,
        });
        expect(stageOut.nextStage).toBe("captions");
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }

      const jobEvents = await mockDb.jobEvent.findMany({ where: { jobId: job.id } });
      expect(jobEvents.some((e) => e.level === "warn" && String(e.message).includes("gemini"))).toBe(
        true,
      );
      expect(JSON.stringify(jobEvents)).not.toContain("AQ.Ab8RN6RunnerLeakCheck01");
      expect(JSON.stringify(jobEvents)).not.toContain("gsk_runnerfailover000001");
    });

    it("defers MANUAL BYOK transcribe throw until backup STT adapters have tried", async () => {
      const failingGroq: SttAdapter = {
        id: "groq",
        async transcribe() {
          throw new Error("Groq key rejected");
        },
        async healthCheck() {
          return { ok: false };
        },
      };
      const workingAai: SttAdapter = {
        id: "assemblyai",
        async transcribe() {
          return {
            language: "en",
            segments: [{ start: 0, end: 3, text: "Recovered via AssemblyAI" }],
          };
        },
        async healthCheck() {
          return { ok: true };
        },
      };
      const fakeTranslate: TranslateAdapter = {
        id: "gemini",
        async translate(req) {
          return {
            segments: req.segments.map((s) => ({ ...s, translated: s.text })),
          };
        },
        async healthCheck() {
          return { ok: true };
        },
      };
      const reg = createAiRegistry({
        aiMock: false,
        sttAdapters: [failingGroq, workingAai],
        translateAdapters: [fakeTranslate],
      });

      const out = await reg.transcribe(
        { audio: Buffer.from("RIFF") },
        { mode: "MANUAL", userKeys: { groq: "gsk_bad", assemblyai: "aai_good" } },
      );
      expect(out.provider).toBe("assemblyai");
      expect(out.segments[0]?.text).toBe("Recovered via AssemblyAI");
    });
  });
});
