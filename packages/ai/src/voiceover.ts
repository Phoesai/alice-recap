import { ApiError } from "@alice/core/errors";
import { shapeTtsTextForProsody } from "@alice/core/render";
import {
  splitVoiceoverScript,
  type VoiceoverLanguage,
  type VoiceoverStyle,
} from "@alice/core";
import type { VoiceGenre } from "@alice/core/look";

export type VoiceoverSynthesisCall = {
  text: string;
  voiceId: string;
  lang: VoiceoverLanguage;
  rate: number;
  genre?: Exclude<VoiceGenre, "auto">;
};

export type VoiceoverChunkResult = {
  audio: Buffer;
  seconds: number;
  provider?: string;
};

export async function synthesizeVoiceoverChunks(opts: {
  script: string;
  voiceId: string;
  language: VoiceoverLanguage;
  rate?: number;
  style?: VoiceoverStyle;
  signal?: AbortSignal;
  concurrency?: number;
  synthesize: (
    input: VoiceoverSynthesisCall,
    callOpts?: { signal?: AbortSignal },
  ) => Promise<VoiceoverChunkResult>;
}): Promise<{
  chunks: Buffer[];
  seconds: number;
  chunkCount: number;
  providers: string[];
}> {
  const textChunks = splitVoiceoverScript(opts.script);
  if (textChunks.length === 0) {
    throw new ApiError("VALIDATION_FAILED", "Enter a voiceover script before generating audio.");
  }
  const baseRate = Math.max(0.5, Math.min(2, opts.rate ?? 1));
  const styleRate =
    opts.style === "warm" ? 0.97 : opts.style === "dramatic" ? 0.92 : opts.style === "comedic" ? 1.05 : 1;
  const rate = Math.max(0.5, Math.min(2, Number((baseRate * styleRate).toFixed(2))));
  const genre: Exclude<VoiceGenre, "auto"> | undefined =
    opts.style === "warm" ? "romance" : opts.style === "dramatic" ? "mystery" : undefined;
  const results = new Array<VoiceoverChunkResult>(textChunks.length);
  let cursor = 0;
  const concurrency = Math.max(1, Math.min(4, Math.floor(opts.concurrency ?? 3)));

  const worker = async () => {
    while (true) {
      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const index = cursor;
      cursor += 1;
      if (index >= textChunks.length) return;
      const text = textChunks[index]!;
      const shaped = shapeTtsTextForProsody(text, opts.language) || text;
      const result = await opts.synthesize(
        {
          text: shaped,
          voiceId: opts.voiceId,
          lang: opts.language,
          rate,
          ...(genre ? { genre } : {}),
        },
        { signal: opts.signal },
      );
      if (!result.audio || result.audio.byteLength === 0) {
        throw new ApiError("TTS_FAILED", `Voice chunk ${index + 1} returned empty audio.`);
      }
      results[index] = result;
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, textChunks.length) }, () => worker()));
  const providers = [...new Set(results.map((result) => result.provider).filter(Boolean) as string[])];
  return {
    chunks: results.map((result) => result.audio),
    seconds: Number(results.reduce((total, result) => total + result.seconds, 0).toFixed(2)),
    chunkCount: results.length,
    providers,
  };
}
