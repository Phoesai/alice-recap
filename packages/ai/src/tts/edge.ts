import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "@alice/core/errors";
import { resolveVoiceConfig } from "@alice/core/render";
import type { TtsAdapter } from "../types";

const execFileAsync = promisify(execFile);

export function createEdgeTtsAdapter(opts?: {
  execImpl?: (voice: string, text: string, outPath: string, rate?: number, pitch?: number, signal?: AbortSignal) => Promise<void>;
}): TtsAdapter {
  return {
    id: "edge",
    async synthesize(input, callOpts) {
      const voice = resolveVoiceConfig(input.voiceId);
      const text = input.text.trim();
      if (!text) {
        throw new ApiError("TTS_FAILED", "Empty narration text");
      }

      const tmpFile = path.join(
        os.tmpdir(),
        `alice-edge-${Date.now()}-${Math.random().toString(16).slice(2)}.mp3`,
      );

      try {
        if (opts?.execImpl) {
          await opts.execImpl(voice.edgeVoice, text, tmpFile, input.rate, input.pitch, callOpts?.signal);
        } else {
          const safeRate = Math.max(0.5, Math.min(2, input.rate ?? 1));
          const ratePct = Math.round((safeRate - 1) * 100);
          const rateStr = `${ratePct >= 0 ? "+" : ""}${ratePct}%`;
          const pitchHz =
            typeof input.pitch === "number" && Number.isFinite(input.pitch)
              ? Math.round(Math.max(-30, Math.min(30, input.pitch)))
              : 0;
          const args = [
            "--voice",
            voice.edgeVoice,
            `--rate=${rateStr}`,
            ...(pitchHz !== 0 ? [`--pitch=${pitchHz > 0 ? "+" : ""}${pitchHz}Hz`] : []),
            "--text",
            text,
            "--write-media",
            tmpFile,
          ];
          await execFileAsync("edge-tts", args, {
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
