import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { callGeminiGenerateContent } from "../gemini-models";
import { redactSecrets } from "../key-pool";
import { classifyTerminalProviderFailure, describeProviderFailure } from "../provider-failure";
import type { TranslateAdapter } from "../types";
import { buildTranslationSystemPrompt, runBatchedTranslateWithRetry } from "./common";

const DEFAULT_MODEL = "gemini-2.5-flash-lite";

export function createGeminiTranslateAdapter(opts: {
  apiKey: string;
  model?: string;
  id?: "gemini" | "user-gemini" | `user-gemini-backup-${number}`;
  fetchImpl?: typeof fetch;
}): TranslateAdapter {
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";

  return {
    id: opts.id ?? "gemini",
    async translate(input, callOpts) {
      if (!apiKey) {
        throw new ApiError(
          opts.id === "user-gemini" ? "GEMINI_KEY_NEEDED" : "TRANSLATE_UNREACHABLE",
          "Gemini API key missing",
        );
      }

      const systemPrompt = buildTranslationSystemPrompt(
        input.to,
        input.style ?? "literal",
        input.movieContext,
        input.keepNames,
      );

      const segments = await runBatchedTranslateWithRetry(input.segments, async (chunk) => {
        const { res } = await callGeminiGenerateContent({
          fetchFn,
          apiKey,
          tier: "lite",
          preferredModel: opts.model,
          body: {
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: "user", parts: [{ text: JSON.stringify({ segments: chunk }) }] }],
            generationConfig: {
              temperature: 0.2,
              responseMimeType: "application/json",
            },
          },
          signal: callOpts?.signal,
        });

        if (res.status === 401 || res.status === 403) {
          const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
          throw new ApiError(
            opts.id === "user-gemini" ? "GEMINI_KEY_NEEDED" : "TRANSLATE_UNREACHABLE",
            "Gemini key rejected",
            { provider: "gemini", httpStatus: res.status, detail },
          );
        }

        if (res.status === 429) {
          const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
          const retryHeaderRaw = res.headers.get("retry-after");
          const parsedRetry = retryHeaderRaw ? Number.parseInt(retryHeaderRaw, 10) : Number.NaN;
          const retryAfterHeaderSec = Number.isFinite(parsedRetry) ? parsedRetry : undefined;
          throw new ApiError("RATE_LIMITED_PROVIDER", "Gemini rate limit reached", {
            provider: "gemini",
            httpStatus: 429,
            retryAfterSec: retryAfterHeaderSec ?? 20,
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
            // Deterministic: geo-blocked 400 (FAILED_PRECONDITION / "User location
            // is not supported"), 402 billing, or a retired model. Surface it as a
            // non-retryable failure so the registry opens the breaker immediately.
            throw new ApiError(
              "TRANSLATE_UNREACHABLE",
              `Gemini ${describeProviderFailure(terminalKind, res.status)}`,
              {
                provider: "gemini",
                httpStatus: res.status,
                detail,
                nonRetryable: true,
                failureKind: terminalKind,
              },
            );
          }
          throw new ApiError("TRANSLATE_UNREACHABLE", `Gemini HTTP ${res.status}`, {
            provider: "gemini",
            httpStatus: res.status,
            detail,
          });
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
      const key = sanitizeEnvValue(keyOverride) ?? apiKey;
      if (!key) return { ok: false, message: "Missing key" };
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
      ).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      if (res.ok) return { ok: true };
      if (res.status === 400 || res.status === 403 || res.status === 404) {
        const probe = await callGeminiGenerateContent({
          fetchFn,
          apiKey: key,
          tier: "lite",
          body: {
            contents: [{ role: "user", parts: [{ text: "OK" }] }],
            generationConfig: { maxOutputTokens: 2 },
          },
        }).catch(() => null);
        if (probe?.res.ok) {
          return { ok: true };
        }
        if (probe) {
          return { ok: false, message: `HTTP ${probe.res.status}` };
        }
      }
      return { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
