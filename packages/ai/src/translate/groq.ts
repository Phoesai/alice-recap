import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { redactSecrets } from "../key-pool";
import { classifyTerminalProviderFailure, describeProviderFailure } from "../provider-failure";
import type { TranslateAdapter } from "../types";
import { buildTranslationSystemPrompt, runBatchedTranslateWithRetry } from "./common";

const DEFAULT_MODEL = "llama-3.3-70b-versatile";

export function createGroqTranslateAdapter(opts: {
  apiKey: string;
  model?: string;
  id?: "groq" | "user-groq";
  fetchImpl?: typeof fetch;
}): TranslateAdapter {
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";
  const model =
    sanitizeEnvValue(opts.model) ??
    sanitizeEnvValue(process.env.GROQ_MODEL) ??
    DEFAULT_MODEL;

  return {
    id: opts.id ?? "groq",
    async translate(input, callOpts) {
      if (!apiKey) {
        throw new ApiError("TRANSLATE_UNREACHABLE", "Groq API key missing for translate fallback");
      }

      const systemPrompt = buildTranslationSystemPrompt(
        input.to,
        input.style ?? "literal",
        input.movieContext,
        input.keepNames,
      );

      const segments = await runBatchedTranslateWithRetry(input.segments, async (chunk) => {
        const res = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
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

        if (res.status === 401 || res.status === 403) {
          const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
          throw new ApiError("TRANSLATE_UNREACHABLE", "Groq translate key rejected", {
            provider: "groq",
            httpStatus: res.status,
            detail,
          });
        }

        if (res.status === 429) {
          const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
          const retryHeaderRaw = res.headers.get("retry-after");
          const parsedRetry = retryHeaderRaw ? Number.parseInt(retryHeaderRaw, 10) : Number.NaN;
          const retryAfterHeaderSec = Number.isFinite(parsedRetry) ? parsedRetry : undefined;
          throw new ApiError("RATE_LIMITED_PROVIDER", "Groq translate rate limit", {
            provider: "groq",
            httpStatus: 429,
            retryAfterSec: retryAfterHeaderSec ?? 15,
            ...(retryAfterHeaderSec !== undefined ? { retryAfterHeaderSec } : {}),
            detail,
          });
        }

        if (!res.ok) {
          const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
          const terminalKind = classifyTerminalProviderFailure({
            httpStatus: res.status,
            detail,
          });
          if (terminalKind) {
            throw new ApiError(
              "TRANSLATE_UNREACHABLE",
              `Groq ${describeProviderFailure(terminalKind, res.status)}`,
              {
                provider: "groq",
                httpStatus: res.status,
                detail,
                nonRetryable: true,
                failureKind: terminalKind,
              },
            );
          }
          throw new ApiError("TRANSLATE_UNREACHABLE", `Groq translate HTTP ${res.status}`, {
            provider: "groq",
            httpStatus: res.status,
            detail,
          });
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
      const key = sanitizeEnvValue(keyOverride) ?? apiKey;
      if (!key) return { ok: false, message: "Missing key" };
      const res = await fetchFn("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
      }).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
