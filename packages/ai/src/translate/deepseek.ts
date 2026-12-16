import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { redactSecrets } from "../key-pool";
import { classifyTerminalProviderFailure, describeProviderFailure } from "../provider-failure";
import type { TranslateAdapter } from "../types";
import { buildTranslationSystemPrompt, runBatchedTranslateWithRetry } from "./common";

const DEFAULT_MODEL = "deepseek-chat";

export function createDeepSeekTranslateAdapter(opts: {
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): TranslateAdapter {
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";
  const model = sanitizeEnvValue(opts.model) ?? DEFAULT_MODEL;

  return {
    id: "deepseek",
    async translate(input, callOpts) {
      if (!apiKey) {
        throw new ApiError("TRANSLATE_UNREACHABLE", "DeepSeek API key missing for translate");
      }

      const systemPrompt = buildTranslationSystemPrompt(
        input.to,
        input.style ?? "literal",
        input.movieContext,
        input.keepNames,
      );

      const segments = await runBatchedTranslateWithRetry(input.segments, async (chunk) => {
        const res = await fetchFn("https://api.deepseek.com/chat/completions", {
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

        if (res.status === 429) {
          const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
          const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "15", 10);
          throw new ApiError("RATE_LIMITED_PROVIDER", "DeepSeek translate rate limit", {
            provider: "deepseek",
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
            // 402 insufficient_balance_error (and geo/key/model equivalents) can
            // never succeed on retry — mark non-retryable for immediate failover.
            throw new ApiError(
              "TRANSLATE_UNREACHABLE",
              `DeepSeek ${describeProviderFailure(terminalKind, res.status)}`,
              {
                provider: "deepseek",
                httpStatus: res.status,
                detail,
                nonRetryable: true,
                failureKind: terminalKind,
              },
            );
          }
          throw new ApiError("TRANSLATE_UNREACHABLE", `DeepSeek translate HTTP ${res.status}`, {
            provider: "deepseek",
            httpStatus: res.status,
            detail,
          });
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content ?? "";
        if (!text) throw new Error("Empty DeepSeek translation choice");
        return text;
      });

      return { segments };
    },

    async healthCheck(keyOverride?: string) {
      const key = sanitizeEnvValue(keyOverride) ?? apiKey;
      if (!key) return { ok: false, message: "Missing key" };
      const res = await fetchFn("https://api.deepseek.com/models", {
        headers: { Authorization: `Bearer ${key}` },
      }).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
