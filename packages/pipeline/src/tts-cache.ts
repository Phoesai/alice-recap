import { createHash } from "node:crypto";
import { storage } from "./storage";

export type TtsClipCacheKey = {
  text: string;
  provider: string;
  voiceId: string;
  model: string;
  speed: number;
  pitch: number;
};

export function hashTtsClipKey(input: TtsClipCacheKey): string {
  const key = {
    text: input.text.trim(),
    provider: input.provider,
    voiceId: input.voiceId,
    model: input.model,
    speed: input.speed,
    pitch: input.pitch,
  };
  return createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 16);
}

export function ttsClipPath(jobId: string, index: number, hash: string): string {
  return `jobs/${jobId}/tts-clips/${String(index).padStart(4, "0")}-${hash}.mp3`;
}

export async function readTtsClip(
  jobId: string,
  index: number,
  key: TtsClipCacheKey,
  store: typeof storage = storage,
): Promise<Buffer | null> {
  try {
    const audio = await store.readFile(ttsClipPath(jobId, index, hashTtsClipKey(key)));
    return audio.byteLength > 0 ? audio : null;
  } catch {
    return null;
  }
}

export async function writeTtsClip(
  jobId: string,
  index: number,
  key: TtsClipCacheKey,
  audio: Buffer,
  store: typeof storage = storage,
): Promise<void> {
  if (audio.byteLength === 0) return;
  await store.writeFile(ttsClipPath(jobId, index, hashTtsClipKey(key)), audio, {
    contentType: "audio/mpeg",
  });
}
