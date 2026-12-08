import { describe, expect, it } from "vitest";
import { ApiError } from "@alice/core/errors";
import {
  CircuitBreaker,
  MemoryTranslationCache,
  classifyTerminalProviderFailure,
  createAiRegistry,
  createDeepSeekTranslateAdapter,
  createGeminiTranslateAdapter,
  createGroqTranslateAdapter,
  createOpenRouterTranslateAdapter,
  summarizeProviderFailures,
} from "@alice/ai";

const SEGMENTS = [{ start: 0, end: 2, text: "Hello there" }];

function jsonBody(segments: Array<{ i: number; text: string }>) {
  return JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ segments }) }] } }],
  });
}

function openAiBody(segments: Array<{ i: number; text: string }>) {
  return JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ segments }) } }],
  });
}

describe("AI translate/recap non-retryable failover", () => {
  it("classifies geo-block 400 and insufficient-balance 402 as terminal", () => {
    expect(
      classifyTerminalProviderFailure({
        httpStatus: 400,
        detail: JSON.stringify({
          error: {
            code: 400,
            status: "FAILED_PRECONDITION",
            message: "User location is not supported for the API use.",
          },
        }),
      }),
    ).toBe("geo_blocked");

    expect(
      classifyTerminalProviderFailure({
        httpStatus: 402,
        detail: JSON.stringify({
          error: { type: "insufficient_balance_error", message: "Insufficient Balance" },
        }),
      }),
    ).toBe("insufficient_balance");

    // Transient shapes must stay retryable.
    expect(classifyTerminalProviderFailure({ httpStatus: 429 })).toBeNull();
    expect(classifyTerminalProviderFailure({ httpStatus: 503 })).toBeNull();
    expect(
      classifyTerminalProviderFailure({
        httpStatus: 500,
        detail: "upstream exploded",
      }),
    ).toBeNull();
  });

  it("gemini (400 geo) -> deepseek (402 balance) fails over to groq in the same request", async () => {
    const calls: string[] = [];
    const breaker = new CircuitBreaker();

    const fakeFetch = (async (url: unknown) => {
      const target = String(url);
      calls.push(target);

      if (target.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            error: {
              code: 400,
              status: "FAILED_PRECONDITION",
              message: "User location is not supported for the API use.",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }

      if (target.includes("api.deepseek.com")) {
        return new Response(
          JSON.stringify({
            error: {
              message: "Insufficient Balance",
              type: "insufficient_balance_error",
              code: "invalid_request_error",
            },
          }),
          { status: 402, headers: { "Content-Type": "application/json" } },
        );
      }

      if (target.includes("api.groq.com")) {
        return new Response(openAiBody([{ i: 0, text: "မင်္ဂလာပါ Groq" }]), { status: 200 });
      }

      return new Response("unexpected provider", { status: 500 });
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaGeoBlockedKey123456",
      deepseekApiKey: "sk-deepseek-broke-123456",
      groqApiKey: "gsk_groq_healthy_key_123456",
      providerOrder: ["gemini", "deepseek", "groq"],
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker,
    });

    const events: string[] = [];
    const out = await registry.translate(
      { segments: SEGMENTS, from: "en", to: "my" },
      {
        onProviderEvent: (ev) => events.push(`${ev.provider}:${ev.status}:${ev.reason}`),
      },
    );

    // Fell over within the SAME request — no retry loop, no timeout.
    expect(out.provider).toBe("groq");
    expect(out.segments[0]?.translated).toBe("မင်္ဂလာပါ Groq");
    expect(out.fallback).toMatchObject({ from: "gemini", to: "groq" });

    // Exactly one HTTP attempt per provider (gemini is never retried).
    expect(calls.filter((u) => u.includes("generativelanguage")).length).toBe(1);
    expect(calls.filter((u) => u.includes("api.deepseek.com")).length).toBe(1);

    // Breakers for both terminal providers are open immediately.
    expect(breaker.canRequest("gemini")).toBe(false);
    expect(breaker.canRequest("deepseek")).toBe(false);
    expect(breaker.canRequest("groq")).toBe(true);

    // Diagnostics name the real reasons.
    expect(events.some((e) => e.startsWith("gemini:failover:geo-blocked (400)"))).toBe(true);
    expect(events.some((e) => e.startsWith("deepseek:failover:insufficient balance (402)"))).toBe(
      true,
    );
  });

  it("skips an already-tripped provider without any HTTP call", async () => {
    const calls: string[] = [];
    const breaker = new CircuitBreaker();
    breaker.trip("gemini");

    const fakeFetch = (async (url: unknown) => {
      calls.push(String(url));
      return new Response(openAiBody([{ i: 0, text: "OpenRouter ပြန်" }]), { status: 200 });
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaGeoBlockedKey123456",
      openrouterApiKey: "sk-or-healthy-123456",
      providerOrder: ["gemini", "openrouter"],
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker,
    });

    const out = await registry.translate({ segments: SEGMENTS, from: "en", to: "my" });
    expect(out.provider).toBe("openrouter");
    expect(out.fallback).toMatchObject({ from: "gemini", to: "openrouter", reason: "circuit_open" });
    expect(calls.some((u) => u.includes("generativelanguage"))).toBe(false);
  });

  it("throws one concise summary listing each provider's short reason", async () => {
    const fakeFetch = (async (url: unknown) => {
      const target = String(url);
      if (target.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            error: { code: 400, status: "FAILED_PRECONDITION", message: "User location is not supported" },
          }),
          { status: 400 },
        );
      }
      if (target.includes("api.deepseek.com")) {
        return new Response(
          JSON.stringify({ error: { type: "insufficient_balance_error" } }),
          { status: 402 },
        );
      }
      return new Response("nope", { status: 500 });
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaGeoBlockedKey123456",
      deepseekApiKey: "sk-deepseek-broke-123456",
      providerOrder: ["gemini", "deepseek"],
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    let caught: unknown = null;
    try {
      await registry.translate({ segments: SEGMENTS, from: "en", to: "my" });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    const message = caught instanceof Error ? caught.message : String(caught);
    expect(message).toContain("gemini: geo-blocked (400)");
    expect(message).toContain("deepseek: insufficient balance (402)");
    // No secrets leaked into the summary.
    expect(message).not.toContain("AIzaGeoBlockedKey123456");
    expect(message).not.toContain("sk-deepseek-broke-123456");
  });

  it("summary helper renders provider: reason pairs", () => {
    expect(
      summarizeProviderFailures([
        { provider: "gemini", kind: "geo_blocked", httpStatus: 400 },
        { provider: "deepseek", kind: "insufficient_balance", httpStatus: 402 },
        { provider: "groq", kind: "missing_key" },
      ]),
    ).toBe("gemini: geo-blocked (400), deepseek: insufficient balance (402), groq: missing key");
  });

  it("adapters mark terminal HTTP failures non-retryable with a failureKind", async () => {
    const gemini = createGeminiTranslateAdapter({
      apiKey: "AIzaGeoBlockedKey123456",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 400,
              status: "FAILED_PRECONDITION",
              message: "User location is not supported for the API use.",
            },
          }),
          { status: 400 },
        )) as unknown as typeof fetch,
    });
    await expect(
      gemini.translate({ segments: SEGMENTS, from: "en", to: "my", style: "literal" }),
    ).rejects.toMatchObject({
      code: "TRANSLATE_UNREACHABLE",
      details: { httpStatus: 400, nonRetryable: true, failureKind: "geo_blocked" },
    });

    const deepseek = createDeepSeekTranslateAdapter({
      apiKey: "sk-deepseek-broke-123456",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: { type: "insufficient_balance_error" } }), {
          status: 402,
        })) as unknown as typeof fetch,
    });
    await expect(
      deepseek.translate({ segments: SEGMENTS, from: "en", to: "my", style: "literal" }),
    ).rejects.toMatchObject({
      details: { httpStatus: 402, nonRetryable: true, failureKind: "insufficient_balance" },
    });

    const groq = createGroqTranslateAdapter({
      apiKey: "gsk_groq_healthy_key_123456",
      fetchImpl: (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch,
    });
    await expect(
      groq.translate({ segments: SEGMENTS, from: "en", to: "my", style: "literal" }),
    ).rejects.toMatchObject({ details: { httpStatus: 500 } });

    const openrouter = createOpenRouterTranslateAdapter({
      apiKey: "sk-or-test-123456",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } }), {
          status: 402,
        })) as unknown as typeof fetch,
    });
    await expect(
      openrouter.translate({ segments: SEGMENTS, from: "en", to: "my", style: "literal" }),
    ).rejects.toMatchObject({ details: { failureKind: "insufficient_balance" } });
  });

  it("recap script falls over from a geo-blocked provider instead of retrying", async () => {
    const breaker = new CircuitBreaker();
    const calls: string[] = [];
    const fakeFetch = (async (url: unknown) => {
      const target = String(url);
      calls.push(target);
      if (target.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            error: { code: 400, status: "FAILED_PRECONDITION", message: "User location is not supported" },
          }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  keep: [{ start: 0, end: 2 }],
                  order: [0],
                  title: "Groq Recap",
                  hook: "Hook",
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const registry = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaGeoBlockedKey123456",
      groqApiKey: "gsk_groq_healthy_key_123456",
      providerOrder: ["gemini", "groq"],
      fetchImpl: fakeFetch,
      cache: new MemoryTranslationCache(),
      breaker,
    });

    const plan = await registry.planRecap({
      segments: SEGMENTS,
      durationSeconds: 30,
      mode: "AI",
      lang: "my",
    });

    expect(plan.provider).toBe("groq");
    expect(plan.title).toBe("Groq Recap");
    expect(breaker.canRequest("recap:gemini")).toBe(false);
    expect(calls.filter((u) => u.includes("generativelanguage")).length).toBe(1);
  });
});
