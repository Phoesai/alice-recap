import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256File } from "../src/render-server.js";

describe("sha256File streaming digest", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
  });

  it("hashes every chunk and reports the streamed byte count", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-sha256-stream-"));
    tempDirs.push(dir);
    const filePath = path.join(dir, "multi-chunk.mp4");
    const chunks = Array.from({ length: 32 }, (_, index) => Buffer.alloc(64 * 1024, index));
    const expectedHash = createHash("sha256");
    for (const chunk of chunks) expectedHash.update(chunk);
    const expectedBytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    await fs.writeFile(filePath, Buffer.concat(chunks));

    await expect(sha256File(filePath)).resolves.toEqual({
      sha256: expectedHash.digest("hex"),
      bytes: expectedBytes,
    });
  });
});
