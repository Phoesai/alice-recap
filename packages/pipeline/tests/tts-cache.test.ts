import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { storage } from "../src/storage";
import { hashTtsClipKey, readTtsClip, ttsClipPath, writeTtsClip } from "../src/tts-cache";

const jobs: string[] = [];
const cacheKey = {
  text: "  This is a test line.  ",
  provider: "elevenlabs",
  voiceId: "Voice_ID_123456",
  model: "eleven_v3",
  speed: 1.05,
  pitch: 0,
};

afterEach(async () => {
  for (const jobId of jobs.splice(0)) await storage.removeJobDir(jobId);
});

describe("segment TTS clip storage cache", () => {
  it("uses a stable 16-character digest and reloads non-empty clips from storage", async () => {
    const jobId = `tts_cache_${randomUUID().replaceAll("-", "")}`;
    jobs.push(jobId);
    const digest = hashTtsClipKey(cacheKey);
    expect(digest).toMatch(/^[a-f0-9]{16}$/);
    expect(hashTtsClipKey({ ...cacheKey, text: cacheKey.text.trim() })).toBe(digest);
    expect(ttsClipPath(jobId, 3, digest)).toBe(`jobs/${jobId}/tts-clips/0003-${digest}.mp3`);
    await expect(readTtsClip(jobId, 3, cacheKey)).resolves.toBeNull();

    const audio = Buffer.from("synthetic mpeg frame payload");
    await writeTtsClip(jobId, 3, cacheKey, audio);
    await expect(readTtsClip(jobId, 3, cacheKey)).resolves.toEqual(audio);
    expect(hashTtsClipKey({ ...cacheKey, pitch: 1 })).not.toBe(digest);
  });
});
