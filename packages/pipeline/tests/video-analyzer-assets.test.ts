import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractVideoAnalyzerAssets } from "../src/video-analyzer";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "alice-video-analyzer-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("video analyzer media extraction", () => {
  it("probes a supported video and extracts a mock audio track without FFmpeg", async () => {
    const dir = await createTempDir();
    const sourcePath = path.join(dir, "source.mp4");
    const workDir = path.join(dir, "work");
    const header = Buffer.alloc(64);
    header.writeUInt32BE(24, 0);
    header.write("ftyp", 4, "ascii");
    header.write("isom", 8, "ascii");
    header.write("isomiso2", 16, "ascii");
    await writeFile(sourcePath, header);

    const assets = await extractVideoAnalyzerAssets({
      sourceAbsPath: sourcePath,
      workDir,
      durationHintSec: 24,
      aiMock: true,
      maxFrames: 6,
    });

    expect(assets.probe).toMatchObject({ durationSeconds: 24, hasAudio: true, hasVideo: true });
    expect(assets.keyframes).toEqual([]);
    expect(assets.audio.byteLength).toBeGreaterThan(44);
    expect(assets.audio.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(await readFile(path.join(workDir, "analysis-audio.mp3"))).toEqual(assets.audio);
  });

  it("rejects an unsupported container before attempting audio extraction", async () => {
    const dir = await createTempDir();
    const sourcePath = path.join(dir, "not-a-video.bin");
    await writeFile(sourcePath, Buffer.from("not a supported media container"));

    await expect(
      extractVideoAnalyzerAssets({ sourceAbsPath: sourcePath, workDir: path.join(dir, "work"), aiMock: true }),
    ).rejects.toMatchObject({ code: "SOURCE_UNSUPPORTED" });
  });
});
