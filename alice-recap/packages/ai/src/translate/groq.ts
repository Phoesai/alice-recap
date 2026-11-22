import { ApiError } from "@alice/core/errors";
import type { TranslateAdapter } from "../types";
import { buildTranslationSystemPrompt, runBatchedTranslateWithRetry } from "./common";

const DEFAULT_MODEL = "llama-3.3-70b-versatile";

export function createGroqTranslateAdapter(opts: {
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): TranslateAdapter {
  const fetchFn = opts.fetchImpl ?? fetch;
  const model = opts.model ?? DEFAULT_MODEL;

  return {
    id: "groq",
    async translate(input, callOpts) {
      if (!opts.apiKey) {
        throw new ApiError("TRANSLATE_UNREACHABLE", "Groq API key missing for translate fallback");
      }

      const systemPrompt = buildTranslationSystemPrompt(input.to, input.style ?? "literal");

      const segments = await runBatchedTranslateWithRetry(input.segments, async (chunk) => {
        const res = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: JSON.stringify({ segments: chunk }) },
            ],
          }),
          signal: callOpts?.signal,
        });

        if (res.status === 429) {
          const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "15", 10);
          throw new ApiError("RATE_LIMITED_PROVIDER", "Groq translate rate limit", {
            provider: "groq",
            retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : 15,
          });
        }

        if (!res.ok) {
          throw new ApiError("TRANSLATE_UNREACHABLE", `Groq translate HTTP ${res.status}`);
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content ?? "";
        if (!text) throw new Error("Empty Groq translation choice");
        return text;
      });

      return { segments };
    },

    async healthCheck(keyOverride?: string) {
      const key = keyOverride ?? opts.apiKey;
      if (!key) return { ok: false, message: "Missing key" };
      const res = await fetchFn("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
      }).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
