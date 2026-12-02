import { describe, expect, it } from "vitest";
import {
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
});
