import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import type { Readable } from "node:stream";
import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import { redactSecrets } from "../key-pool";
import type { Segment, SttAdapter } from "../types";

async function toBuffer(input: Buffer | Readable): Promise<Buffer> {
  if (Buffer.isBuffer(input)) return input;
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function sniffUploadAudio(buf: Buffer): { mime: string; filename: string } {
  if (
    (buf.length >= 3 && buf.subarray(0, 3).toString("ascii") === "ID3") ||
    (buf.length >= 2 && buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0)
  ) {
    return { mime: "audio/mp3", filename: "audio.mp3" };
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { mime: "audio/webm", filename: "audio.webm" };
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "OggS") {
    return { mime: "audio/ogg", filename: "audio.ogg" };
  }
  if (buf.length >= 8 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
    return { mime: "audio/mp4", filename: "audio.m4a" };
  }
  return { mime: "audio/wav", filename: "audio.wav" };
}

export function createGroqSttAdapter(opts: {
  apiKey: string;
  id?: "groq" | "user-groq" | `user-groq-backup-${number}`;
  fetchImpl?: typeof fetch;
}): SttAdapter {
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";

  return {
    id: opts.id ?? "groq",
    async transcribe(input, callOpts) {
      if (!apiKey) {
        throw new ApiError(
          opts.id === "user-groq" ? "KEY_INVALID_GROQ" : "STT_FAILED",
          "Groq API key missing",
        );
      }

      const audioBuf = await toBuffer(input.audio);
      const { mime, filename } = sniffUploadAudio(audioBuf);
      const form = new FormData();
      const copy = new Uint8Array(audioBuf.byteLength);
      copy.set(audioBuf);
      form.append("file", new Blob([copy.buffer], { type: mime }), filename);
      form.append("model", "whisper-large-v3-turbo");
      form.append("response_format", "verbose_json");
      if (input.languageCode) form.append("language", input.languageCode);

      const res = await fetchFn("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: callOpts?.signal,
      });

      if (res.status === 401 || res.status === 403) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        throw new ApiError(
          opts.id === "user-groq" ? "KEY_INVALID_GROQ" : "STT_FAILED",
          "Groq authentication failed",
          { provider: "groq", httpStatus: res.status, detail },
        );
      }

      if (res.status === 429) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        const retryHeaderRaw = res.headers.get("retry-after");
        const parsedRetry = retryHeaderRaw ? Number.parseInt(retryHeaderRaw, 10) : Number.NaN;
        const retryAfterHeaderSec = Number.isFinite(parsedRetry) ? parsedRetry : undefined;
        throw new ApiError("RATE_LIMITED_PROVIDER", "Groq rate limit reached", {
          provider: "groq",
          httpStatus: 429,
          retryAfterSec: retryAfterHeaderSec ?? 15,
          ...(retryAfterHeaderSec !== undefined ? { retryAfterHeaderSec } : {}),
          detail,
        });
      }

      if (!res.ok) {
        const detail = redactSecrets((await res.text().catch(() => "")).slice(0, 400));
        throw new ApiError("STT_FAILED", `Groq STT HTTP ${res.status}`, {
          provider: "groq",
          httpStatus: res.status,
          detail,
        });
      }

      const data = (await res.json()) as {
        language?: string;
        text?: string;
        segments?: Array<{ start?: number; end?: number; text?: string }>;
      };

      const segments: Segment[] = (data.segments ?? [])
        .map((s) => ({
          start: Number(s.start ?? 0),
          end: Number(s.end ?? 0),
          text: String(s.text ?? "").trim(),
        }))
        .filter((s) => s.text.length > 0);

      if (segments.length === 0 && data.text?.trim()) {
        segments.push({ start: 0, end: input.durationHintSec ?? 5, text: data.text.trim() });
      }

      if (segments.length === 0) {
        throw new ApiError("SOURCE_NO_AUDIO", "No speech detected in audio");
      }

      return { segments, language: data.language ?? input.languageCode ?? "en" };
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
