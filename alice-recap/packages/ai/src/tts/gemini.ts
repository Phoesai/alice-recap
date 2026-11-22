import { ApiError } from "@alice/core/errors";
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
  const fetchFn = opts.fetchImpl ?? fetch;
  const model = opts.model ?? DEFAULT_TTS_MODEL;

  return {
    id: "gemini",
    async synthesize(input, callOpts) {
      if (!opts.apiKey) {
        throw new ApiError("TTS_FAILED", "Gemini API key missing for TTS fallback");
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model,
      )}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;

      const res = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: input.text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: input.voiceId.includes("male") ? "Charon" : "Kore",
                },
              },
            },
          },
        }),
        signal: callOpts?.signal,
      });

      if (res.status === 429) {
        const retryAfter = Number.parseInt(res.headers.get("retry-after") ?? "20", 10);
        throw new ApiError("RATE_LIMITED_PROVIDER", "Gemini TTS rate limited", {
          provider: "gemini",
          retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : 20,
        });
      }

      if (!res.ok) {
        throw new ApiError("TTS_FAILED", `Gemini TTS HTTP ${res.status}`);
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
      return { audio, seconds: estSeconds };
    },
  };
}
