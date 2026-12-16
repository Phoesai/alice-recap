import { describe, expect, it } from "vitest";
import {
  generateTextWithFailover,
  normalizeAiEnginePreference,
  normalizeOpenAiCompatBaseUrl,
  resolveAiProviderOrder,
  sanitizeEnvValue,
  sanitizeGeminiRequestBody,
} from "../src/ai-gateway.js";

describe("shared AI gateway preference and payload sanitation", () => {
  it("normalizes provider preferences and reuses the canonical failover order", () => {
    expect(normalizeAiEnginePreference("  'openai-compat'  ")).toBe("openai");
    expect(normalizeAiEnginePreference("invalid-provider")).toBe("auto");
    expect(resolveAiProviderOrder({ providerPreference: "groq", envMap: {} })).toEqual([
      "groq",
      "gemini",
      "deepseek",
      "openrouter",
      "openai-compat",
    ]);
  });

  it("sanitizes wrapped keys and strips unsupported Gemini config and schema keywords", () => {
    expect(sanitizeEnvValue('  " example-api-key "  ')).toBe("example-api-key");
    const clean = sanitizeGeminiRequestBody({
      systemInstruction: { parts: [{ text: "  " }] },
      contents: [{ role: "user", parts: [{ text: "" }, { text: "Hello" }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: " application/json ",
        responseJsonSchema: {
          type: "OBJECT",
          properties: { ok: { type: "BOOLEAN", default: false, examples: [true] } },
          additionalProperties: false,
        },
        unsupportedConfigFlag: true,
        candidateCount: Number.NaN,
      },
    });

    expect(clean.systemInstruction).toBeUndefined();
    expect(clean.contents).toEqual([{ role: "user", parts: [{ text: "Hello" }] }]);
    expect(clean.generationConfig).toEqual({
      temperature: 0.4,
      responseMimeType: "application/json",
      responseJsonSchema: {
        type: "OBJECT",
        properties: { ok: { type: "BOOLEAN" } },
      },
    });
  });

  it("passes sampled keyframes to Gemini vision requests as inline image data", async () => {
    const payloads: Array<Record<string, unknown>> = [];
    await generateTextWithFailover({
      systemPrompt: "Return JSON.",
      userPrompt: "Describe the sampled video frame.",
      userImages: [{ mimeType: "image/jpeg", dataBase64: "aGVsbG8=" }],
      keys: { geminiKey: "test-gemini-key" },
      responseMimeType: "application/json",
      fetchImpl: async (_input, init) => {
        payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const contents = payloads[0]?.contents as Array<{ parts: Array<Record<string, unknown>> }>;
    expect(contents[0]?.parts).toContainEqual({ text: "Describe the sampled video frame." });
    expect(contents[0]?.parts).toContainEqual({
      inlineData: { mimeType: "image/jpeg", data: "aGVsbG8=" },
    });
  });

  it("passes sampled keyframes to OpenAI-compatible vision requests as data URLs", async () => {
    const payloads: Array<Record<string, unknown>> = [];
    await generateTextWithFailover({
      userPrompt: "Describe the sampled video frame.",
      userImages: [{ mimeType: "image/png", dataBase64: "aGVsbG8=" }],
      keys: {
        openaiCompatKey: "test-openai-key",
        openaiCompatBaseUrl: "https://openai.example/v1",
      },
      providerOrder: ["openai-compat"],
      fetchImpl: async (_input, init) => {
        payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "{}" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const messages = payloads[0]?.messages as Array<{
      role: string;
      content: Array<{ type: string; text?: string; image_url?: { url: string } }>;
    }>;
    expect(messages[0]?.content[0]).toEqual({ type: "text", text: "Describe the sampled video frame." });
    expect(messages[0]?.content[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,aGVsbG8=" },
    });
  });

  it.each([
    "https://127.0.0.1/v1",
    "https://127.255.255.255/v1",
    "https://168.63.129.16/v1",
    "https://169.254.169.254/v1",
    "https://10.0.0.1/v1",
    "https://172.16.0.1/v1",
    "https://192.168.1.10/v1",
    "https://[::1]/v1",
    "https://[fd00::1]/v1",
    "https://[fe80::1]/v1",
    "https://[fec0::1]/v1",
    "https://[2001:db8::1]/v1",
    "https://[2001::1]/v1",
    "https://[3fff::1]/v1",
    "https://[2002:7f00:1::1]/v1",
    "https://[64:ff9b::a9fe:a9fe]/v1",
    "https://metadata.google.internal/v1",
    "https://instance-data/v1",
  ])("rejects private or reserved OpenAI-compatible targets: %s", (url) => {
    expect(() => normalizeOpenAiCompatBaseUrl(url, { nodeEnv: "production" })).toThrow();
  });

  it("requires HTTPS except for explicit non-production localhost", () => {
    expect(normalizeOpenAiCompatBaseUrl("https://api.example.com/v1", { nodeEnv: "production" })).toBe(
      "https://api.example.com/v1",
    );
    expect(normalizeOpenAiCompatBaseUrl("http://localhost:8080/v1", { nodeEnv: "development" })).toBe(
      "http://localhost:8080/v1",
    );
    expect(() => normalizeOpenAiCompatBaseUrl("http://localhost:8080/v1", { nodeEnv: "production" })).toThrow(
      /HTTPS/,
    );
    expect(() => normalizeOpenAiCompatBaseUrl("http://8.8.8.8/v1", { nodeEnv: "development" })).toThrow(
      /HTTPS/,
    );
  });

  it("never sends process.env OpenAI keys to a caller-supplied compatible URL", async () => {
    const envKeys = ["OPENAI_API_KEY", "OPENAI_API_KEYS", "OPENAI_API_KEY_1", "OPENAI_BASE_URL"] as const;
    const previous = new Map(envKeys.map((key) => [key, process.env[key]]));
    process.env.OPENAI_API_KEY = "server-secret";
    process.env.OPENAI_API_KEYS = "server-list-secret,server-backup-secret";
    process.env.OPENAI_API_KEY_1 = "server-numbered-secret";
    process.env.OPENAI_BASE_URL = "https://server-provider.example/v1";

    try {
      const calls: Array<{ url: string; authorization: string | null; redirect: RequestRedirect | undefined }> = [];
      const result = await generateTextWithFailover({
        userPrompt: "Return a short greeting.",
        providerPreference: "openai",
        keys: {
          openaiCompatKey: "user-byok-secret",
          openaiCompatBaseUrl: "https://user-provider.example/v1",
        },
        fetchImpl: async (input, init) => {
          const headers = new Headers(init?.headers);
          calls.push({
            url: String(input),
            authorization: headers.get("authorization"),
            redirect: init?.redirect,
          });
          return new Response(JSON.stringify({ choices: [{ message: { content: "Hello." } }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      });

      expect(result.providerUsed).toBe("openai-compat");
      expect(calls).toEqual([
        {
          url: "https://user-provider.example/v1/chat/completions",
          authorization: "Bearer user-byok-secret",
          redirect: "error",
        },
      ]);
      expect(JSON.stringify(calls)).not.toContain("server-secret");
      expect(JSON.stringify(calls)).not.toContain("server-list-secret");
      expect(JSON.stringify(calls)).not.toContain("server-numbered-secret");
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("does not contact a caller-supplied URL without that user's own key", async () => {
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "server-secret";
    let calls = 0;
    try {
      await expect(
        generateTextWithFailover({
          userPrompt: "Do not send this request.",
          providerPreference: "openai",
          keys: { openaiCompatBaseUrl: "https://user-provider.example/v1" },
          fetchImpl: async () => {
            calls += 1;
            return new Response("unexpected", { status: 200 });
          },
        }),
      ).rejects.toMatchObject({ code: "GEMINI_KEY_NEEDED" });
      expect(calls).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });
});
