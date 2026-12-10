import { afterEach, describe, expect, it } from "vitest";
import { CircuitBreaker, createAiRegistry, MemoryTranslationCache, __resetGeminiModelCache } from "@alice/ai";

const recapInput = { segments: [], durationSeconds: 600, mode: "AI" as const, lang: "my" };
const recapJson = JSON.stringify({
  keep: [{ start: 0, end: 40, narration: "တစ်ခုချင်း ဇာတ်ကွက်များ စတင်ပါသည်။" }],
  order: [0],
  title: "Long recap",
  hook: "ဇာတ်လမ်းတစ်ပုဒ်",
});

afterEach(() => __resetGeminiModelCache());

describe("recap script provider resilience", () => {
  it("retries Gemini 503 on the 2.0 Flash fallback model", async () => {
    const calledUrls: string[] = [];
    let calls = 0;
    const fetchImpl = (async (url: RequestInfo | URL) => {
      calledUrls.push(String(url));
      calls += 1;
      if (calls === 1) return new Response("temporarily unavailable", { status: 503 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: recapJson }] } }] }), { status: 200 });
    }) as typeof fetch;
    const ai = createAiRegistry({
      aiMock: false,
      geminiApiKey: "AIzaTestGeminiKey123456789",
      providerOrder: ["gemini"],
      fetchImpl,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const plan = await ai.planRecap(recapInput);
    expect(plan.provider).toBe("gemini");
    expect(calls).toBe(2);
    expect(calledUrls[0]).toContain("gemini-2.5-flash");
    expect(calledUrls[1]).toContain("gemini-2.0-flash");
  });

  it("tries the default OpenRouter Gemini model then the free Llama fallback", async () => {
    const requestedModels: string[] = [];
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      requestedModels.push(body.model);
      if (requestedModels.length === 1) return new Response("model not found", { status: 404 });
      return new Response(JSON.stringify({ choices: [{ message: { content: recapJson } }] }), { status: 200 });
    }) as typeof fetch;
    const ai = createAiRegistry({
      aiMock: false,
      openrouterApiKey: "or-test-key-1234567890",
      providerOrder: ["openrouter"],
      fetchImpl,
      cache: new MemoryTranslationCache(),
      breaker: new CircuitBreaker(),
    });

    const plan = await ai.planRecap(recapInput);
    expect(plan.provider).toBe("openrouter");
    expect(requestedModels).toEqual([
      "google/gemini-2.0-flash-001",
      "meta-llama/llama-3.3-70b-instruct:free",
    ]);
  });
});
