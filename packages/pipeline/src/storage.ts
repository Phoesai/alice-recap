import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

function findRepoRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 6; i += 1) {
    if (fsSync.existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return startDir;
}

export function resolveStorageRoot(): string {
  const configured = process.env.STORAGE_ROOT?.trim() || "./.storage";
  if (path.isAbsolute(configured)) return path.resolve(configured);
  return path.resolve(findRepoRoot(process.cwd()), configured);
}

export function resolveSafeStoragePath(relPath: string): string {
  const root = resolveStorageRoot();
  const cleaned = relPath.replace(/^[/\\]+/, "");
  const full = path.resolve(root, cleaned);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Invalid storage path");
  }
  return full;
}

export const storage = {
  async appendAtOffset(relPath: string, chunk: Buffer, expectedOffset: number): Promise<number> {
    const full = resolveSafeStoragePath(relPath);
    await fs.mkdir(path.dirname(full), { recursive: true });

    let currentSize = 0;
    try {
      const st = await fs.stat(full);
      currentSize = st.size;
    } catch {
      currentSize = 0;
    }

    if (currentSize > expectedOffset) {
      await fs.truncate(full, expectedOffset);
    } else if (currentSize < expectedOffset) {
      throw new Error(`Storage file shorter than expected offset (${currentSize} < ${expectedOffset})`);
    }

    const fh = await fs.open(full, expectedOffset === 0 ? "w" : "a");
    try {
      await fh.write(chunk, 0, chunk.length, null);
    } finally {
      await fh.close();
    }

    return expectedOffset + chunk.length;
  },

  async writeFile(relPath: string, content: Buffer | string): Promise<number> {
    const full = resolveSafeStoragePath(relPath);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    await fs.writeFile(full, buf);
    return buf.byteLength;
  },

  async readFile(relPath: string): Promise<Buffer> {
    const full = resolveSafeStoragePath(relPath);
    return fs.readFile(full);
  },

  async readRange(relPath: string, offset: number, length: number): Promise<Buffer> {
    const full = resolveSafeStoragePath(relPath);
    const fh = await fs.open(full, "r");
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  },

  async stat(relPath: string): Promise<{ size: number } | null> {
    try {
      const full = resolveSafeStoragePath(relPath);
      const st = await fs.stat(full);
      return { size: st.size };
    } catch {
      return null;
    }
  },

  async remove(relPath: string | null | undefined): Promise<void> {
    if (!relPath) return;
    try {
      const full = resolveSafeStoragePath(relPath);
      await fs.rm(full, { force: true });
    } catch {
      // best-effort cleanup
    }
  },

  async removeJobDir(jobId: string): Promise<void> {
    if (!/^[a-zA-Z0-9_-]+$/.test(jobId)) return;
    try {
      const full = resolveSafeStoragePath(`jobs/${jobId}`);
      await fs.rm(full, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  },
};
