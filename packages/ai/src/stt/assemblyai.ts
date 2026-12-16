import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import type { Readable } from "node:stream";
import { sanitizeEnvValue } from "@alice/core/ai-gateway";
import { ApiError } from "@alice/core/errors";
import type { Segment, SttAdapter } from "../types";

async function toBuffer(input: Buffer | Readable): Promise<Buffer> {
  if (Buffer.isBuffer(input)) return input;
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function createAssemblyAiSttAdapter(opts: {
  apiKey: string;
  id?: "assemblyai" | "user-assemblyai" | `user-assemblyai-backup-${number}`;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
}): SttAdapter {
  const fetchFn = opts.fetchImpl ?? fetchWithPublicDnsPinning;
  const apiKey = sanitizeEnvValue(opts.apiKey) ?? "";
  const pollMs = opts.pollIntervalMs ?? 2000;

  return {
    id: opts.id ?? "assemblyai",
    async transcribe(input, callOpts) {
      if (!apiKey) {
        throw new ApiError(
          opts.id === "user-assemblyai" ? "KEY_INVALID_ASSEMBLYAI" : "STT_FAILED",
          "AssemblyAI API key missing",
        );
      }

      const audioBuf = await toBuffer(input.audio);
      const bodyBytes = new Uint8Array(audioBuf.byteLength);
      bodyBytes.set(audioBuf);

      const uploadRes = await fetchFn("https://api.assemblyai.com/v2/upload", {
        method: "POST",
        headers: {
          authorization: apiKey,
          "content-type": "application/octet-stream",
        },
        body: bodyBytes,
        signal: callOpts?.signal,
      });

      if (uploadRes.status === 401 || uploadRes.status === 403) {
        throw new ApiError(
          opts.id === "user-assemblyai" ? "KEY_INVALID_ASSEMBLYAI" : "STT_FAILED",
          "AssemblyAI authentication failed",
        );
      }
      if (uploadRes.status === 429) {
        throw new ApiError("RATE_LIMITED_PROVIDER", "AssemblyAI rate limit reached", {
          provider: "assemblyai",
          retryAfterSec: 15,
        });
      }
      if (!uploadRes.ok) {
        throw new ApiError("STT_FAILED", `AssemblyAI upload HTTP ${uploadRes.status}`);
      }

      const { upload_url } = (await uploadRes.json()) as { upload_url: string };

      const createRes = await fetchFn("https://api.assemblyai.com/v2/transcript", {
        method: "POST",
        headers: {
          authorization: apiKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          audio_url: upload_url,
          ...(input.languageCode ? { language_code: input.languageCode } : { language_detection: true }),
        }),
        signal: callOpts?.signal,
      });
      if (!createRes.ok) {
        throw new ApiError("STT_FAILED", `AssemblyAI create HTTP ${createRes.status}`);
      }

      const created = (await createRes.json()) as { id: string };

      type AssemblyTranscript = {
        status: string;
        text?: string;
        language_code?: string;
        words?: Array<{ start: number; end: number; text: string }>;
        error?: string;
      };

      let transcriptData: AssemblyTranscript | null = null;

      for (let i = 0; i < 90; i += 1) {
        if (callOpts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const pollRes = await fetchFn(`https://api.assemblyai.com/v2/transcript/${created.id}`, {
          headers: { authorization: apiKey },
          signal: callOpts?.signal,
        });
        if (!pollRes.ok) throw new ApiError("STT_FAILED", `AssemblyAI poll HTTP ${pollRes.status}`);
        transcriptData = (await pollRes.json()) as AssemblyTranscript;
        if (transcriptData?.status === "completed") break;
        if (transcriptData?.status === "error") {
          throw new ApiError("STT_FAILED", transcriptData.error ?? "AssemblyAI transcription error");
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }

      if (!transcriptData || transcriptData.status !== "completed") {
        throw new ApiError("STT_FAILED", "AssemblyAI transcription timed out");
      }

      // Group words into ~8-word caption segments
      const words = transcriptData.words ?? [];
      const segments: Segment[] = [];
      for (let i = 0; i < words.length; i += 8) {
        const slice = words.slice(i, i + 8);
        if (slice.length === 0) continue;
        segments.push({
          start: Number(((slice[0]?.start ?? 0) / 1000).toFixed(2)),
          end: Number(((slice[slice.length - 1]?.end ?? 0) / 1000).toFixed(2)),
          text: slice.map((w) => w.text).join(" ").trim(),
        });
      }

      if (segments.length === 0 && transcriptData.text?.trim()) {
        segments.push({
          start: 0,
          end: input.durationHintSec ?? 5,
          text: transcriptData.text.trim(),
        });
      }

      if (segments.length === 0) {
        throw new ApiError("SOURCE_NO_AUDIO", "No speech detected in audio");
      }

      return {
        segments,
        language: transcriptData.language_code ?? input.languageCode ?? "en",
      };
    },

    async healthCheck(keyOverride?: string) {
      const key = sanitizeEnvValue(keyOverride) ?? apiKey;
      if (!key) return { ok: false, message: "Missing key" };
      const res = await fetchFn("https://api.assemblyai.com/v2/transcript?limit=1", {
        headers: { authorization: key },
      }).catch(() => null);
      if (!res) return { ok: false, message: "Network error" };
      return res.ok ? { ok: true } : { ok: false, message: `HTTP ${res.status}` };
    },
  };
}
