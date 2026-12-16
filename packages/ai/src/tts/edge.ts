/**
 * Node-only TTS adapters: Edge TTS launches an external binary and the module
 * uses filesystem APIs. Keep this barrel on server/pipeline paths, never client components.
 */
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { resolveVoiceConfig, shapeTtsTextForProsody } from "@alice/core/render";
import type { TtsAdapter } from "../types";

const execFileAsync = promisify(execFile);
export const EDGE_TTS_TIMEOUT_MS = 30_000;
export const EDGE_TTS_RETRIES = 2;

export function buildEdgeTtsArgs(params: {
  voiceId?: string | null;
  text: string;
  outPath: string;
  rate?: number | null;
  pitch?: number | null;
}): {
  edgeVoice: string;
  lang: "my" | "en";
  rateStr: string;
  pitchHz: number;
  shapedText: string;
  args: string[];
} {
  const voice = resolveVoiceConfig(params.voiceId);
  const isBurmeseVoice =
    voice.lang === "my" || voice.edgeVoice.toLowerCase().startsWith("my-");
  const safeRate = Math.max(0.5, Math.min(2, params.rate ?? 1));
  const ratePct = Math.round((safeRate - 1) * 100);
  const rateStr = `${ratePct >= 0 ? "+" : ""}${ratePct}%`;
  const requestedPitch =
    typeof params.pitch === "number" && Number.isFinite(params.pitch)
      ? Math.round(Math.max(-30, Math.min(30, params.pitch)))
      : 0;
  // Edge TTS Burmese voices (my-MM-ThihaNeural / my-MM-NilarNeural) reject non-zero pitch shifts
  const pitchHz = isBurmeseVoice ? 0 : requestedPitch;
  const pitchStr = `${pitchHz >= 0 ? "+" : ""}${pitchHz}Hz`;
  const shapedText = shapeTtsTextForProsody(params.text, voice.lang);
  const args = [
    "--voice",
    voice.edgeVoice,
    `--rate=${rateStr}`,
    `--pitch=${pitchStr}`,
    "--text",
    shapedText || params.text.trim(),
    "--write-media",
    params.outPath,
  ];
  return {
    edgeVoice: voice.edgeVoice,
    lang: voice.lang,
    rateStr,
    pitchHz,
    shapedText,
    args,
  };
}

export function createEdgeTtsAdapter(opts?: {
  execImpl?: (voice: string, text: string, outPath: string, rate?: number, pitch?: number, signal?: AbortSignal) => Promise<void>;
}): TtsAdapter {
  return {
    id: "edge",
    async synthesize(input, callOpts) {
      const text = input.text.trim();
      if (!text) {
        throw new ApiError("TTS_FAILED", "Empty narration text");
      }

      const tmpFile = path.join(
        os.tmpdir(),
        `alice-edge-${Date.now()}-${Math.random().toString(16).slice(2)}.mp3`,
      );
      const built = buildEdgeTtsArgs({
        voiceId: input.voiceId,
        text,
        outPath: tmpFile,
        rate: input.rate,
        pitch: input.pitch,
      });

      try {
        let audio: Buffer | null = null;
        let lastError: unknown;
        for (let attempt = 0; attempt <= EDGE_TTS_RETRIES; attempt += 1) {
          if (callOpts?.signal?.aborted) {
            throw callOpts.signal.reason ?? new DOMException("Aborted", "AbortError");
          }
          if (attempt > 0) await fs.rm(tmpFile, { force: true }).catch(() => {});
          try {
            if (opts?.execImpl) {
              await opts.execImpl(
                built.edgeVoice,
                built.shapedText || text,
                tmpFile,
                input.rate,
                built.pitchHz,
                callOpts?.signal,
              );
            } else {
              await execFileAsync("edge-tts", built.args, {
                timeout: EDGE_TTS_TIMEOUT_MS,
                signal: callOpts?.signal,
              });
            }
            audio = await fs.readFile(tmpFile);
            if (audio.byteLength === 0) throw new ApiError("TTS_FAILED", "Edge TTS produced empty audio");
            break;
          } catch (err) {
            if (callOpts?.signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) throw err;
            lastError = err;
            if (attempt < EDGE_TTS_RETRIES) {
              console.warn(`[tts:edge] ${built.edgeVoice} attempt ${attempt + 1} failed; retrying`);
            }
          }
        }
        if (!audio?.byteLength) {
          throw new ApiError(
            "TTS_FAILED",
            lastError instanceof Error ? `Edge TTS failed after ${EDGE_TTS_RETRIES + 1} attempts: ${lastError.message}` : "Edge TTS failed after retries",
          );
        }
        const safeRate = Math.max(0.5, Math.min(2, input.rate ?? 1));
        const estSeconds = Math.max(1, Number((text.length / (13 * safeRate)).toFixed(2)));
        console.info(`[tts:edge] provider=edge voice=${built.edgeVoice}`);
        return { audio, seconds: estSeconds };
      } finally {
        await fs.rm(tmpFile, { force: true }).catch(() => {});
      }
    },
  };
}

/** OpenAI's neural speech endpoint, retaining the selected narrator gender. */
export function createOpenAiTtsAdapter(fetchImpl: typeof fetch = fetchWithPublicDnsPinning, configuredApiKey?: string): TtsAdapter {
  return {
    id: "openai",
    async synthesize(input, opts) {
      const key = configuredApiKey?.trim() || process.env.OPENAI_API_KEY?.trim();
      if (!key) throw new ApiError("TTS_FAILED", "OpenAI TTS API key is not configured");
      const gender = resolveVoiceConfig(input.voiceId).gender;
      const voice = gender === "male" ? "onyx" : "nova";
      const response = await fetchImpl("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        signal: opts?.signal,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "tts-1",
          voice,
          input: input.text.trim(),
          response_format: "mp3",
          speed: Math.max(0.25, Math.min(4, input.rate ?? 1)),
        }),
      });
      if (!response.ok) throw new ApiError("TTS_FAILED", `OpenAI TTS failed (${response.status})`);
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.byteLength) throw new ApiError("TTS_FAILED", "OpenAI TTS returned empty audio");
      const rate = Math.max(0.5, Math.min(2, input.rate ?? 1));
      console.info(`[tts:openai] voice=${voice} narrator=${gender}`);
      return { audio, seconds: Math.max(1, Number((input.text.trim().length / (13 * rate)).toFixed(2))) };
    },
  };
}

/** Last-resort HTTP speech endpoint; only used after Edge and neural providers fail. */
export function createGoogleTranslateTtsAdapter(fetchImpl: typeof fetch = fetchWithPublicDnsPinning): TtsAdapter {
  return {
    id: "http",
    async synthesize(input, opts) {
      const text = input.text.trim();
      if (!text) throw new ApiError("TTS_FAILED", "Empty narration text");
      const lang = resolveVoiceConfig(input.voiceId).lang;
      if (lang !== "my" && lang !== "en") {
        throw new ApiError("TTS_FAILED", "Google Translate fallback supports only Burmese and English");
      }
      const url = new URL("https://translate.google.com/translate_tts");
      url.search = new URLSearchParams({ ie: "UTF-8", q: text.slice(0, 200), tl: lang, client: "tw-ob" }).toString();
      const response = await fetchImpl(url, {
        signal: opts?.signal,
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      if (!response.ok) throw new ApiError("TTS_FAILED", `Google Translate TTS failed (${response.status})`);
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.byteLength) throw new ApiError("TTS_FAILED", "Google Translate TTS returned empty audio");
      console.warn(`[tts:google-translate] fallback voice=Google Translate default lang=${lang}`);
      const rate = Math.max(0.5, Math.min(2, input.rate ?? 1));
      return { audio, seconds: Math.max(1, Number((text.length / (13 * rate)).toFixed(2))) };
    },
  };
}

/** Backward-compatible helper preserving the quality-first OpenAI then Google order. */
export function createHttpFallbackTtsAdapter(fetchImpl: typeof fetch = fetchWithPublicDnsPinning, configuredApiKey?: string): TtsAdapter {
  return {
    id: "http",
    async synthesize(input, opts) {
      const key = configuredApiKey?.trim() || process.env.OPENAI_API_KEY?.trim();
      if (key) return createOpenAiTtsAdapter(fetchImpl, key).synthesize(input, opts);
      return createGoogleTranslateTtsAdapter(fetchImpl).synthesize(input, opts);
    },
  };
}
