import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { classifyTerminalProviderFailure } from "../provider-failure";
import { callGeminiGenerateContent } from "../gemini-models";
import { redactSecrets } from "../key-pool";
import { resolveVoiceConfig } from "@alice/core/render";
import type { TtsAdapter } from "../types";

const DEFAULT_TTS_MODEL = "gemini-2.5-flash-preview-tts";

function wrapPcm16ToWav(pcm: Buffer, sampleRate = 24_000): Buffer {
  const buf = Buffer.alloc(44 + pcm.byteLength);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + pcm.byteLength, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(pcm.byteLength, 40);
  pcm.copy(buf, 44);
  return buf;
}

export function createGeminiTtsAdapter(opts: {
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): TtsAdapter {
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";

  return {
    id: "gemini",
    async synthesize(input, callOpts) {
      if (!apiKey) {
        throw new ApiError("TTS_FAILED", "Gemini API key missing for TTS fallback");
      }

      const voiceName = resolveVoiceConfig(input.voiceId).gender === "male" ? "Charon" : "Kore";
      const { res, modelUsed } = await callGeminiGenerateContent({
        fetchFn,
        apiKey,
        tier: "tts",
        preferredModel: opts.model,
        body: {
          contents: [{ role: "user", parts: [{ text: input.text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            },
          },
        },
        signal: callOpts?.signal,
      });

      if (res.status === 401 || res.status === 403) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        const terminalKind = classifyTerminalProviderFailure({ httpStatus: res.status, detail });
        throw new ApiError("TTS_FAILED", "Gemini TTS authentication failed", {
          provider: "gemini",
          httpStatus: res.status,
          detail,
          ...(terminalKind ? { terminalKind } : {}),
        });
      }

      if (res.status === 429) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        const retryHeaderRaw = res.headers.get("retry-after");
        const parsedRetry = retryHeaderRaw ? Number.parseInt(retryHeaderRaw, 10) : Number.NaN;
        const retryAfterHeaderSec = Number.isFinite(parsedRetry) ? parsedRetry : undefined;
        throw new ApiError("RATE_LIMITED_PROVIDER", "Gemini TTS rate limited", {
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
          message: `Gemini TTS HTTP ${res.status}`,
        });
        throw new ApiError("TTS_FAILED", `Gemini TTS HTTP ${res.status}`, {
          provider: "gemini",
          httpStatus: res.status,
          detail,
          ...(terminalKind ? { terminalKind } : {}),
        });
      }

      const data = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> };
        }>;
      };
      const inline = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inline?.data) {
        throw new ApiError("TTS_FAILED", "Gemini TTS returned no audio data");
      }

      const raw = Buffer.from(inline.data, "base64");
      const isWav = raw.length >= 12 && raw.subarray(0, 4).toString("ascii") === "RIFF";
      const audio = isWav ? raw : wrapPcm16ToWav(raw, 24_000);
      const estSeconds = Math.max(1, Number((input.text.length / 13).toFixed(2)));
      console.info(`[tts:gemini] voice=${voiceName} model=${modelUsed}`);
      return { audio, seconds: estSeconds };
    },
  };
}
