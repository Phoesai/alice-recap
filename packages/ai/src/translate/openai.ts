import { normalizeOpenAiCompatBaseUrl, sanitizeEnvValue } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { redactSecrets } from "../key-pool";
import { classifyTerminalProviderFailure, describeProviderFailure } from "../provider-failure";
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
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";
  const model =
    sanitizeEnvValue(opts.model) ??
    sanitizeEnvValue(process.env.OPENAI_MODEL) ??
    DEFAULT_MODEL;
  const baseUrl = normalizeOpenAiCompatBaseUrl(
    sanitizeEnvValue(opts.baseUrl) ?? sanitizeEnvValue(process.env.OPENAI_BASE_URL),
  );

  return {
    id: opts.id ?? "openai",
    async translate(input, callOpts) {
      if (!apiKey && !opts.baseUrl && !process.env.OPENAI_BASE_URL) {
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
            Authorization: `Bearer ${apiKey || "local-compat"}`,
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
          const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
          const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "15", 10);
          throw new ApiError("RATE_LIMITED_PROVIDER", "OpenAI translate rate limit", {
            provider: "openai",
            httpStatus: 429,
            retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : 15,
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
              `OpenAI ${describeProviderFailure(terminalKind, res.status)}`,
              {
                provider: "openai",
                httpStatus: res.status,
                detail,
                nonRetryable: true,
                failureKind: terminalKind,
              },
            );
          }
          throw new ApiError("TRANSLATE_UNREACHABLE", `OpenAI translate HTTP ${res.status}`, {
            provider: "openai",
            httpStatus: res.status,
            detail,
          });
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
      const key = sanitizeEnvValue(keyOverride) ?? apiKey;
      if (!key && !opts.baseUrl && !process.env.OPENAI_BASE_URL) {
        return { ok: false, message: "Missing key" };
      }
      const res = await fetchFn(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${key || "local-compat"}` },
      }).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
