import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@alice/core/errors";
import { CircuitBreaker, createAiRegistry, MemoryTranslationCache, type AiProviderDiagnosticEvent } from "@alice/ai";
import type { SttAdapter, TranslateAdapter, TtsAdapter } from "../src/types";

const statuses = [
  { status: 400, body: { error: { code: 400, message: "User location is not supported" } } },
  { status: 401, body: { error: { message: "Unauthorized: invalid API key" } } },
  { status: 403, body: { error: { message: "Forbidden: invalid API key" } } },
  { status: 402, body: { error: { type: "insufficient_balance_error", message: "Insufficient balance" } } },
] as const;

const segment = { start: 0, end: 2, text: "A character enters the room." };

function createRegistry(status: number, events: AiProviderDiagnosticEvent[]) {
  let geminiAttempts = 0;
  const fetchImpl: typeof fetch = async (url) => {
    const target = String(url);
    if (target.includes("generativelanguage.googleapis.com")) {
      geminiAttempts += 1;
      if (geminiAttempts === 1) {
        const fixture = statuses.find((item) => item.status === status)!;
        return new Response(JSON.stringify(fixture.body), { status });
      }
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }), { status: 200 });
    }
    // Groq is the configured backup. Keep its successful response deliberately
    // minimal; operation-specific code may use its deterministic safe fallback.
    return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 });
  };

  const terminal = () => Promise.reject(new ApiError("TRANSLATE_UNREACHABLE", "provider rejected request", { httpStatus: status }));
  const sttAdapters: SttAdapter[] = [
    { id: "gemini", transcribe: terminal as SttAdapter["transcribe"], healthCheck: async () => ({ ok: true }) },
    { id: "groq", transcribe: async () => ({ segments: [segment], language: "en" }), healthCheck: async () => ({ ok: true }) },
  ];
  const translateAdapters: TranslateAdapter[] = [
    { id: "gemini", translate: terminal as TranslateAdapter["translate"], healthCheck: async () => ({ ok: true }) },
    { id: "groq", translate: async ({ segments }) => ({ segments: segments.map((item) => ({ ...item, translated: "Backup translation." })) }), healthCheck: async () => ({ ok: true }) },
  ];
  const ttsAdapters: TtsAdapter[] = [
    { id: "edge", synthesize: terminal as TtsAdapter["synthesize"] },
    { id: "gemini", synthesize: async () => ({ audio: Buffer.from("backup audio"), seconds: 1 }) },
  ];

  return createAiRegistry({
    aiMock: false,
    geminiApiKey: "AIzaTestKeyForFailover123456789",
    groqApiKey: "gsk_test_key_for_failover_123456789",
    providerOrder: ["gemini", "groq"],
    fetchImpl,
    cache: new MemoryTranslationCache(),
    breaker: new CircuitBreaker(),
    sttAdapters,
    translateAdapters,
    ttsAdapters,
    onProviderEvent: (event) => events.push(event),
  });
}

const operations = [
  ["stt", async (registry: ReturnType<typeof createRegistry>) => registry.transcribe({ audio: Buffer.from("fake audio") })],
  ["translate", async (registry: ReturnType<typeof createRegistry>) => registry.translate({ segments: [segment], from: "en", to: "my" })],
  ["recap-script", async (registry: ReturnType<typeof createRegistry>) => registry.planRecap({ segments: [segment], durationSeconds: 10, mode: "AI", lang: "en" })],
  ["condense", async (registry: ReturnType<typeof createRegistry>) => registry.condenseScript({ title: "Film", hook: "A hook", items: [{ index: 0, text: "A short recap sentence." }], targetSeconds: 10, lang: "en" })],
  ["movie-context", async (registry: ReturnType<typeof createRegistry>) => registry.lookupMovieContext({ title: "Example Film" })],
  ["hooks", async (registry: ReturnType<typeof createRegistry>) => registry.generateHooks({ title: "Example Film", lang: "en", variationSeed: 1 })],
  ["dubbing", async (registry: ReturnType<typeof createRegistry>) => registry.generateDubbingScript({ segments: [segment], targetLang: "my" })],
  ["tts", async (registry: ReturnType<typeof createRegistry>) => registry.synthesizeTts({ text: "Backup voice line", voiceId: "en-US-AriaNeural", provider: "edge" })],
] as const;

afterEach(() => vi.restoreAllMocks());

describe("terminal provider failures fail over immediately for every AI operation", () => {
  it.each(statuses)("HTTP $status geo/auth/billing failures switch providers across all operations", async ({ status }) => {
    for (const [operation, invoke] of operations) {
      const events: AiProviderDiagnosticEvent[] = [];
      const registry = createRegistry(status, events);
      const result = await invoke(registry);
      expect(result, `${operation} should recover on its backup`).toBeDefined();
      if (operation === "tts") {
        expect((result as { provider?: string }).provider).toBe("gemini");
        continue;
      }
      const failover = events.find((event) => event.operation === operation && event.status === "failover");
      expect(failover, `${operation} should emit failover for HTTP ${status}`).toMatchObject({
        provider: "gemini",
        nextProvider: "groq",
        status: "failover",
        httpStatus: status,
      });
      expect(events.indexOf(failover!)).toBeGreaterThanOrEqual(0);
    }
  });
});
