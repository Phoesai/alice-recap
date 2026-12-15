/**
 * Browser-local original video retention store (Memory + OPFS).
 *
 * Cloud-First Blueprint v2:
 *   Step 1 extracts lightweight 16 kHz mono audio and uploads only that audio to
 *   the server while retaining the full original video locally in browser memory
 *   and Origin Private File System (OPFS). Browser rendering (Tier 1 WebCodecs /
 *   Tier 2 ffmpeg.wasm) reads directly from this local File across refreshes.
 */

type OpfsRefMeta = {
  binName: string;
  name: string;
  type: string;
  size: number;
  lastModified: number;
  updatedAt: number;
};

const OPFS_DIR_NAME = "alice-local-videos";
const MAX_ENTRY_AGE_MS = 48 * 3600 * 1000;

const memoryFiles = new Map<string, File>();

function safeKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function refFileName(key: string): string {
  return `ref_${safeKey(key)}.json`;
}

function defaultBinName(key: string): string {
  return `bin_${safeKey(key)}.media`;
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) {
    return null;
  }
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
  } catch {
    return null;
  }
}

async function readOpfsMeta(
  dir: FileSystemDirectoryHandle,
  refName: string,
): Promise<OpfsRefMeta | null> {
  try {
    const fh = await dir.getFileHandle(refName);
    const file = await fh.getFile();
    const parsed = JSON.parse(await file.text()) as OpfsRefMeta;
    if (!parsed?.binName || !parsed?.name) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeOpfsMeta(
  dir: FileSystemDirectoryHandle,
  refName: string,
  meta: OpfsRefMeta,
): Promise<void> {
  const fh = await dir.getFileHandle(refName, { create: true });
  const writable = await fh.createWritable();
  try {
    await writable.write(JSON.stringify(meta));
  } finally {
    await writable.close();
  }
}

async function listAllRefs(
  dir: FileSystemDirectoryHandle,
): Promise<Array<{ refName: string; meta: OpfsRefMeta }>> {
  const out: Array<{ refName: string; meta: OpfsRefMeta }> = [];
  const entriesFn = (
    dir as unknown as { entries?: () => AsyncIterable<[string, FileSystemHandle]> }
  ).entries;
  if (typeof entriesFn !== "function") return out;

  try {
    for await (const [name, handle] of entriesFn.call(dir)) {
      if (handle.kind === "file" && name.startsWith("ref_") && name.endsWith(".json")) {
        const meta = await readOpfsMeta(dir, name);
        if (meta) out.push({ refName: name, meta });
      }
    }
  } catch {
    // ignore iterator failures
  }
  return out;
}

export async function pruneExpiredLocalVideos(): Promise<void> {
  const dir = await getOpfsDir();
  if (!dir) return;
  const now = Date.now();
  const refs = await listAllRefs(dir);
  const keptBins = new Set<string>();

  for (const { refName, meta } of refs) {
    if (now - meta.updatedAt > MAX_ENTRY_AGE_MS) {
      await dir.removeEntry(refName).catch(() => {});
    } else {
      keptBins.add(meta.binName);
    }
  }

  const entriesFn = (
    dir as unknown as { entries?: () => AsyncIterable<[string, FileSystemHandle]> }
  ).entries;
  if (typeof entriesFn !== "function") return;
  try {
    for await (const [name, handle] of entriesFn.call(dir)) {
      if (handle.kind === "file" && name.startsWith("bin_") && !keptBins.has(name)) {
        await dir.removeEntry(name).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup failures
  }
}

export async function saveLocalVideo(key: string, file: File): Promise<boolean> {
  if (!key) return false;
  memoryFiles.set(key, file);

  const dir = await getOpfsDir();
  if (!dir) return true;

  try {
    const refName = refFileName(key);
    const existing = await readOpfsMeta(dir, refName);
    if (
      existing &&
      existing.name === file.name &&
      existing.size === file.size &&
      existing.lastModified === file.lastModified
    ) {
      await writeOpfsMeta(dir, refName, { ...existing, updatedAt: Date.now() });
      return true;
    }

    const binName = defaultBinName(key);
    const binHandle = await dir.getFileHandle(binName, { create: true });
    const writable = await binHandle.createWritable();
    try {
      if (typeof file.stream === "function") {
        await file.stream().pipeTo(writable);
      } else {
        await writable.write(file);
        await writable.close();
      }
    } catch (err) {
      await writable.abort?.().catch(() => {});
      throw err;
    }

    await writeOpfsMeta(dir, refName, {
      binName,
      name: file.name,
      type: file.type || "video/mp4",
      size: file.size,
      lastModified: file.lastModified || Date.now(),
      updatedAt: Date.now(),
    });
    void pruneExpiredLocalVideos();
    return true;
  } catch {
    // In-memory retention still works even if OPFS quota/write fails
    return false;
  }
}

export async function getLocalVideoFile(key: string): Promise<File | null> {
  if (!key) return null;
  const mem = memoryFiles.get(key);
  if (mem) return mem;

  const dir = await getOpfsDir();
  if (!dir) return null;

  try {
    const meta = await readOpfsMeta(dir, refFileName(key));
    if (!meta) return null;
    const binHandle = await dir.getFileHandle(meta.binName);
    const opfsFile = await binHandle.getFile();
    const restored = new File([opfsFile], meta.name, {
      type: meta.type || opfsFile.type || "video/mp4",
      lastModified: meta.lastModified,
    });
    memoryFiles.set(key, restored);
    return restored;
  } catch {
    return null;
  }
}

export async function hasLocalVideoFile(key: string): Promise<boolean> {
  if (!key) return false;
  if (memoryFiles.has(key)) return true;
  const dir = await getOpfsDir();
  if (!dir) return false;
  const meta = await readOpfsMeta(dir, refFileName(key));
  if (!meta) return false;
  try {
    await dir.getFileHandle(meta.binName);
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-associates a retained local video (e.g. from `draft:active` or `source:<id>`)
 * to a newly created `job:<jobId>` without duplicating the binary bytes in OPFS.
 */
export async function aliasLocalVideo(
  fromKey: string,
  toKey: string,
  fallbackFile?: File | null,
): Promise<boolean> {
  if (!toKey) return false;
  const mem = (fromKey ? memoryFiles.get(fromKey) : undefined) ?? fallbackFile ?? null;
  if (mem) {
    memoryFiles.set(toKey, mem);
  }

  const dir = await getOpfsDir();
  if (!dir) return Boolean(mem);

  try {
    const existingFrom = fromKey ? await readOpfsMeta(dir, refFileName(fromKey)) : null;
    if (existingFrom) {
      await writeOpfsMeta(dir, refFileName(toKey), {
        ...existingFrom,
        updatedAt: Date.now(),
      });
      return true;
    }
    if (mem) {
      return await saveLocalVideo(toKey, mem);
    }
  } catch {
    // ignore OPFS alias error; memoryFiles still holds mem
  }
  return Boolean(mem);
}

export async function removeLocalVideo(key: string): Promise<void> {
  if (!key) return;
  memoryFiles.delete(key);

  const dir = await getOpfsDir();
  if (!dir) return;

  try {
    const refName = refFileName(key);
    const target = await readOpfsMeta(dir, refName);
    await dir.removeEntry(refName).catch(() => {});
    if (!target) return;

    const remaining = await listAllRefs(dir);
    const stillReferenced = remaining.some((r) => r.meta.binName === target.binName);
    if (!stillReferenced) {
      await dir.removeEntry(target.binName).catch(() => {});
    }
  } catch {
    // ignore OPFS removal failures
  }
}

export function sourceVideoKey(sourceId: string): string {
  return `source:${sourceId}`;
}

export function jobVideoKey(jobId: string): string {
  return `job:${jobId}`;
}

export async function saveLocalVideoForSource(sourceId: string, file: File): Promise<boolean> {
  return saveLocalVideo(sourceVideoKey(sourceId), file);
}

export async function getLocalVideoFileForSource(sourceId: string): Promise<File | null> {
  return getLocalVideoFile(sourceVideoKey(sourceId));
}

export async function bindLocalVideoToJob(
  sourceId: string | null | undefined,
  jobId: string,
  fallbackFile?: File | null,
): Promise<boolean> {
  const fromKey = sourceId ? sourceVideoKey(sourceId) : "draft:active";
  return aliasLocalVideo(fromKey, jobVideoKey(jobId), fallbackFile);
}

export async function getLocalVideoFileForJob(jobId: string): Promise<File | null> {
  return getLocalVideoFile(jobVideoKey(jobId));
}

export async function hasLocalVideoFileForJob(jobId: string): Promise<boolean> {
  return hasLocalVideoFile(jobVideoKey(jobId));
}

export async function removeLocalVideoForJob(jobId: string): Promise<void> {
  return removeLocalVideo(jobVideoKey(jobId));
}

export function clearMemoryLocalVideosForTests(): void {
  memoryFiles.clear();
}
