import { normalizeOpenAiCompatBaseUrl } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import type { TranslateAdapter } from "../types";
import { buildTranslationSystemPrompt, runBatchedTranslateWithRetry } from "./common";

const DEFAULT_MODEL = "gpt-4o-mini";

export function createOpenAiTranslateAdapter(opts: {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  id?: "openai" | "user-openai";
  fetchImpl?: typeof fetch;
}): TranslateAdapter {
  const fetchFn = opts.fetchImpl ?? fetch;
  const model = opts.model ?? DEFAULT_MODEL;
  const baseUrl = normalizeOpenAiCompatBaseUrl(opts.baseUrl);

  return {
    id: opts.id ?? "openai",
    async translate(input, callOpts) {
      if (!opts.apiKey && !opts.baseUrl) {
        throw new ApiError("TRANSLATE_UNREACHABLE", "OpenAI API key missing for translate");
      }

      const systemPrompt = buildTranslationSystemPrompt(
        input.to,
        input.style ?? "literal",
        input.movieContext,
        input.keepNames,
      );

      const segments = await runBatchedTranslateWithRetry(input.segments, async (chunk) => {
        const res = await fetchFn(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.apiKey || "local-compat"}`,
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
          throw new ApiError("RATE_LIMITED_PROVIDER", "OpenAI translate rate limit", {
            provider: "openai",
            retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : 15,
          });
        }

        if (!res.ok) {
          throw new ApiError("TRANSLATE_UNREACHABLE", `OpenAI translate HTTP ${res.status}`);
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content ?? "";
        if (!text) throw new Error("Empty OpenAI translation choice");
        return text;
      });

      return { segments };
    },

    async healthCheck(keyOverride?: string) {
      const key = keyOverride ?? opts.apiKey;
      if (!key && !opts.baseUrl) return { ok: false, message: "Missing key" };
      const res = await fetchFn(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key || "local-compat"}` },
      }).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
