import { describe, expect, it } from "vitest";
import {
  generateTextWithFailover,
  normalizeAiEnginePreference,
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
});
