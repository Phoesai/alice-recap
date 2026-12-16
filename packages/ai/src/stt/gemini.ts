import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import type { Readable } from "node:stream";
import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { z } from "zod";
import { ApiError } from "@alice/core/errors";
import { callGeminiGenerateContent } from "../gemini-models";
import { redactSecrets } from "../key-pool";
import { extractJsonObject } from "../translate/common";
import type { Segment, SttAdapter } from "../types";

const DEFAULT_STT_MODEL = "gemini-2.5-flash";
const INLINE_AUDIO_LIMIT_BYTES = 15 * 1024 * 1024;

const geminiTranscriptSchema = z.object({
  language: z.string().optional(),
  text: z.string().optional(),
  segments: z
    .array(
      z.object({
        start: z.coerce.number().optional(),
        end: z.coerce.number().optional(),
        text: z.string(),
      }),
    )
    .optional(),
});

async function toBuffer(input: Buffer | Readable): Promise<Buffer> {
  if (Buffer.isBuffer(input)) return input;
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function detectAudioMime(buf: Buffer): string {
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF") {
    return "audio/wav";
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return "audio/webm";
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "OggS") {
    return "audio/ogg";
  }
  if (
    (buf.length >= 3 && buf.subarray(0, 3).toString("ascii") === "ID3") ||
    (buf.length >= 2 && buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0)
  ) {
    return "audio/mp3";
  }
  if (buf.length >= 8 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
    return "audio/mp4";
  }
  return "audio/wav";
}

async function uploadAudioToGeminiFiles(opts: {
  fetchFn: typeof fetch;
  apiKey: string;
  audioBuf: Buffer;
  mimeType: string;
  signal?: AbortSignal;
}): Promise<string> {
  const startRes = await opts.fetchFn(
    "https://generativelanguage.googleapis.com/upload/v1beta/files",
    {
      method: "POST",
      headers: {
        "x-goog-api-key": opts.apiKey,
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(opts.audioBuf.byteLength),
        "X-Goog-Upload-Header-Content-Type": opts.mimeType,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: `alice-audio-${Date.now()}` } }),
      signal: opts.signal,
    },
  );

  if (startRes.status === 401 || startRes.status === 403) {
    const detail = redactSecrets((await startRes.text().catch(() => "")).slice(0, 400));
    throw new ApiError("STT_FAILED", "Gemini audio upload authentication failed", {
      provider: "gemini",
      httpStatus: startRes.status,
      detail,
    });
  }
  if (startRes.status === 429) {
    const detail = redactSecrets((await startRes.text().catch(() => "")).slice(0, 400));
    const retryHeaderRaw = startRes.headers.get("retry-after");
    const parsedRetry = retryHeaderRaw ? Number.parseInt(retryHeaderRaw, 10) : Number.NaN;
    const retryAfterHeaderSec = Number.isFinite(parsedRetry) ? parsedRetry : undefined;
    throw new ApiError("RATE_LIMITED_PROVIDER", "Gemini STT rate limit reached", {
      provider: "gemini",
      httpStatus: 429,
      retryAfterSec: retryAfterHeaderSec ?? 20,
      ...(retryAfterHeaderSec !== undefined ? { retryAfterHeaderSec } : {}),
      detail,
    });
  }
  if (!startRes.ok) {
    throw new ApiError("STT_FAILED", `Gemini file upload init HTTP ${startRes.status}`, {
      provider: "gemini",
      httpStatus: startRes.status,
    });
  }

  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new ApiError("STT_FAILED", "Gemini file upload missing upload URL");
  }

  const bodyBytes = new Uint8Array(opts.audioBuf.byteLength);
  bodyBytes.set(opts.audioBuf);

  const putRes = await opts.fetchFn(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(opts.audioBuf.byteLength),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: bodyBytes,
    signal: opts.signal,
  });

  if (!putRes.ok) {
    throw new ApiError("STT_FAILED", `Gemini file upload finalize HTTP ${putRes.status}`);
  }

  const uploaded = (await putRes.json()) as { file?: { uri?: string } };
  const fileUri = uploaded.file?.uri;
  if (!fileUri) {
    throw new ApiError("STT_FAILED", "Gemini file upload returned no file URI");
  }
  return fileUri;
}

export function createGeminiSttAdapter(opts: {
  apiKey: string;
  model?: string;
  id?: "gemini" | "user-gemini";
  fetchImpl?: typeof fetch;
}): SttAdapter {
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";

  return {
    id: opts.id ?? "gemini",
    async transcribe(input, callOpts) {
      if (!apiKey) {
        throw new ApiError(
          opts.id === "user-gemini" ? "GEMINI_KEY_NEEDED" : "STT_FAILED",
          "Gemini API key missing",
        );
      }

      const audioBuf = await toBuffer(input.audio);
      const mimeType = detectAudioMime(audioBuf);

      const audioPart =
        audioBuf.byteLength <= INLINE_AUDIO_LIMIT_BYTES
          ? {
              inlineData: {
                mimeType,
                data: audioBuf.toString("base64"),
              },
            }
          : {
              fileData: {
                mimeType,
                fileUri: await uploadAudioToGeminiFiles({
                  fetchFn,
                  apiKey,
                  audioBuf,
                  mimeType,
                  signal: callOpts?.signal,
                }),
              },
            };

      const langHint = input.languageCode
        ? `The primary spoken language is "${input.languageCode}".`
        : "Detect the spoken language automatically.";

      const prompt = [
        "Transcribe the spoken dialogue in this audio accurately with timestamps.",
        langHint,
        "Transcribe in the original spoken language without translating.",
        "Split into natural subtitle phrases roughly 2 to 6 seconds each.",
        'Return strict JSON only: { "language": "en", "segments": [ { "start": 0.0, "end": 3.5, "text": "..." } ] }.',
        'If there is no speech at all, return { "language": "und", "segments": [] }.',
      ].join(" ");

      const { res } = await callGeminiGenerateContent({
        fetchFn,
        apiKey,
        tier: "flash",
        preferredModel: opts.model,
        body: {
          contents: [
            {
              role: "user",
              parts: [audioPart, { text: prompt }],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
          },
        },
        signal: callOpts?.signal,
      });

      if (res.status === 401 || res.status === 403) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        throw new ApiError(
          opts.id === "user-gemini" ? "GEMINI_KEY_NEEDED" : "STT_FAILED",
          "Gemini authentication failed",
          { provider: "gemini", httpStatus: res.status, detail },
        );
      }

      if (res.status === 429) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        const retryHeaderRaw = res.headers.get("retry-after");
        const parsedRetry = retryHeaderRaw ? Number.parseInt(retryHeaderRaw, 10) : Number.NaN;
        const retryAfterHeaderSec = Number.isFinite(parsedRetry) ? parsedRetry : undefined;
        throw new ApiError("RATE_LIMITED_PROVIDER", "Gemini STT rate limit reached", {
          provider: "gemini",
          httpStatus: 429,
          retryAfterSec: retryAfterHeaderSec ?? 20,
          ...(retryAfterHeaderSec !== undefined ? { retryAfterHeaderSec } : {}),
          detail,
        });
      }

      if (!res.ok) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        throw new ApiError("STT_FAILED", `Gemini STT HTTP ${res.status}`, {
          provider: "gemini",
          httpStatus: res.status,
          detail,
        });
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      if (!rawText.trim()) {
        throw new ApiError("STT_FAILED", "Empty Gemini transcription response");
      }

      let parsed: z.infer<typeof geminiTranscriptSchema>;
      try {
        parsed = geminiTranscriptSchema.parse(extractJsonObject(rawText));
      } catch {
        throw new ApiError("STT_FAILED", "Invalid JSON returned by Gemini transcription");
      }

      const segments: Segment[] = [];
      let cursor = 0;
      for (const s of parsed.segments ?? []) {
        const text = s.text.trim();
        if (!text) continue;
        const start = Number.isFinite(s.start) ? Math.max(0, Number(s.start)) : cursor;
        const rawEnd = Number.isFinite(s.end) ? Number(s.end) : start + 3;
        const end = Math.max(start + 0.2, rawEnd);
        segments.push({
          start: Number(start.toFixed(2)),
          end: Number(end.toFixed(2)),
          text,
        });
        cursor = end;
      }

      if (segments.length === 0 && parsed.text?.trim()) {
        segments.push({
          start: 0,
          end: input.durationHintSec ?? 5,
          text: parsed.text.trim(),
        });
      }

      if (segments.length === 0) {
        throw new ApiError("SOURCE_NO_AUDIO", "No speech detected in audio");
      }

      return {
        segments,
        language: parsed.language?.trim() || input.languageCode || "en",
      };
    },

    async healthCheck(keyOverride?: string) {
      const key = sanitizeEnvValue(keyOverride) ?? apiKey;
      if (!key) return { ok: false, message: "Missing key" };
      const res = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
      ).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
