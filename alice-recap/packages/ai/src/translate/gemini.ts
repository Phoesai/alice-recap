import { ApiError } from "@alice/core/errors";
import type { TranslateAdapter } from "../types";
import { buildTranslationSystemPrompt, runBatchedTranslateWithRetry } from "./common";

const DEFAULT_MODEL = "gemini-2.5-flash-lite";

export function createGeminiTranslateAdapter(opts: {
  apiKey: string;
  model?: string;
  id?: "gemini" | "user-gemini";
  fetchImpl?: typeof fetch;
}): TranslateAdapter {
  const fetchFn = opts.fetchImpl ?? fetch;
  const model = opts.model ?? DEFAULT_MODEL;

  return {
    id: opts.id ?? "gemini",
    async translate(input, callOpts) {
      if (!opts.apiKey) {
        throw new ApiError(
          opts.id === "user-gemini" ? "GEMINI_KEY_NEEDED" : "TRANSLATE_UNREACHABLE",
          "Gemini API key missing",
        );
      }

      const systemPrompt = buildTranslationSystemPrompt(input.to, input.style ?? "literal");

      const segments = await runBatchedTranslateWithRetry(input.segments, async (chunk) => {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model,
        )}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;

        const res = await fetchFn(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: "user", parts: [{ text: JSON.stringify({ segments: chunk }) }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: "application/json",
            },
          }),
          signal: callOpts?.signal,
        });

        if (res.status === 401 || res.status === 403) {
          throw new ApiError(
            opts.id === "user-gemini" ? "GEMINI_KEY_NEEDED" : "TRANSLATE_UNREACHABLE",
            "Gemini key rejected",
          );
        }

        if (res.status === 429) {
          const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "20", 10);
          throw new ApiError("RATE_LIMITED_PROVIDER", "Gemini rate limit reached", {
            provider: "gemini",
            retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : 20,
          });
        }

        if (!res.ok) {
          throw new ApiError("TRANSLATE_UNREACHABLE", `Gemini HTTP ${res.status}`);
        }

        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        if (!text) throw new Error("Empty Gemini translation candidate");
        return text;
      });

      return { segments };
    },

    async healthCheck(keyOverride?: string) {
      const key = keyOverride ?? opts.apiKey;
      if (!key) return { ok: false, message: "Missing key" };
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
      ).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
