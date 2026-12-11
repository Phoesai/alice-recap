import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultMediaTools, inspectMediaHeader } from "../src/media";

const originalPath = process.env.PATH;

afterEach(() => {
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
});

function makeMp4Header(durationSeconds = 8): Buffer {
  const bytes = Buffer.alloc(128);
  bytes.writeUInt32BE(16, 0);
  bytes.write("ftyp", 4, "ascii");
  bytes.write("isom", 8, "ascii");
  const mvhdType = 40;
  bytes.writeUInt32BE(108, mvhdType - 4);
  bytes.write("mvhd", mvhdType, "ascii");
  bytes.writeUInt32BE(1_000, mvhdType + 16);
  bytes.writeUInt32BE(durationSeconds * 1_000, mvhdType + 20);
  bytes.write("soun", 80, "ascii");
  bytes.write("vide", 96, "ascii");
  return bytes;
}

describe("portable media probing and extraction", () => {
  it("inspects MP4 mvhd duration and audio/video stream handlers", () => {
    const result = inspectMediaHeader(makeMp4Header(), "VIDEO", undefined, 128);
    expect(result).toEqual({
      durationSeconds: 8,
      hasAudio: true,
      hasVideo: true,
      format: "mp4",
    });
  });

  it("falls back to header inspection when ffprobe cannot be spawned", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "alice-probe-fallback-"));
    const mediaPath = path.join(dir, "source.mp4");
    process.env.PATH = dir;
    await writeFile(mediaPath, makeMp4Header(11));
    try {
      const result = await defaultMediaTools.probe({
        absPath: mediaPath,
        sourceKind: "VIDEO",
        maxLenMin: 30,
        aiMock: false,
      });
      expect(result.durationSeconds).toBe(11);
      expect(result.hasAudio).toBe(true);
      expect(result.hasVideo).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("passes through an audio-only MP3 when ffmpeg is unavailable", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "alice-extract-fallback-"));
    const input = path.join(dir, "audio.mp3");
    const output = path.join(dir, "extracted.mp3");
    const audio = Buffer.from([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]);
    process.env.PATH = dir;
    await writeFile(input, audio);
    try {
      await defaultMediaTools.extractAudio({
        sourceAbsPath: input,
        outAudioAbsPath: output,
        sourceKind: "VIDEO",
        aiMock: false,
      });
      expect(await readFile(output)).toEqual(audio);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
