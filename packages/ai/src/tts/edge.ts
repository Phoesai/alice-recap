import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { resolveVoiceConfig, shapeTtsTextForProsody } from "@alice/core/render";
import type { TtsAdapter } from "../types";

const execFileAsync = promisify(execFile);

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
            timeout: 120_000,
            signal: callOpts?.signal,
          });
        }

        const audio = await fs.readFile(tmpFile);
        if (audio.byteLength === 0) {
          throw new ApiError("TTS_FAILED", "Edge TTS produced empty audio");
        }
        const safeRate = Math.max(0.5, Math.min(2, input.rate ?? 1));
        const estSeconds = Math.max(1, Number((text.length / (13 * safeRate)).toFixed(2)));
        return { audio, seconds: estSeconds };
      } catch (err) {
        if (err instanceof ApiError) throw err;
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        throw new ApiError(
          "TTS_FAILED",
          err instanceof Error ? `Edge TTS failed: ${err.message}` : "Edge TTS failed",
        );
      } finally {
        await fs.rm(tmpFile, { force: true }).catch(() => {});
      }
    },
  };
}
