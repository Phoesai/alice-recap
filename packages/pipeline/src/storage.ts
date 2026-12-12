import { createHash } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { inferContentType, R2Client, type R2Config } from "./r2-client";

export type StorageDriver = "local" | "r2";

export interface StorageConfig {
  driver: StorageDriver;
  root: string;
  r2?: R2Config;
}

export interface StorageFileStat {
  size: number;
  lastModified?: Date;
  contentType?: string;
}

export interface StorageListedItem {
  key: string;
  size: number;
  lastModified: Date;
}

export interface StorageReadStreamResult {
  stream: ReadableStream<Uint8Array>;
  totalSize: number;
  contentLength: number;
  contentType: string;
}

function findWorkspaceRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (fsSync.existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

let storageEnvProvider: (() => Record<string, string | undefined>) | null = null;

export function setStorageEnvProvider(provider: (() => Record<string, string | undefined>) | null): void {
  storageEnvProvider = provider;
}

function storageEnv(): Record<string, string | undefined> {
  return storageEnvProvider?.() ?? process.env;
}

export function resolveStorageRoot(): string {
  const configured = storageEnv().STORAGE_ROOT?.trim();
  if (configured) return path.resolve(configured);
  return path.join(findWorkspaceRoot(), ".storage");
}

export function normalizeStorageRelPath(relPath: string): string {
  const cleaned = path.posix
    .normalize(relPath.replace(/\\/g, "/"))
    .replace(/^\/+/, "");
  if (!cleaned || cleaned === "." || cleaned.startsWith("..") || cleaned.includes("\0")) {
    throw new Error(`Invalid storage path: ${relPath}`);
  }
  return cleaned;
}

export function resolveSafeStoragePath(relPath: string): string {
  const root = path.resolve(resolveStorageRoot());
  const cleaned = normalizeStorageRelPath(relPath);
  const resolved = path.resolve(root, cleaned);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Invalid storage path: ${relPath}`);
  }
  return resolved;
}

export function getStorageConfig(
  rawEnv: Record<string, string | undefined> = storageEnv(),
): StorageConfig {
  const root = resolveStorageRoot();
  const rawDriver = (rawEnv.STORAGE_DRIVER ?? "").trim().toLowerCase();
  const bucket = (rawEnv.R2_BUCKET ?? rawEnv.S3_BUCKET ?? "").trim();
  const endpoint = (rawEnv.R2_ENDPOINT ?? rawEnv.S3_ENDPOINT ?? "").trim();
  const accessKeyId = (rawEnv.R2_ACCESS_KEY_ID ?? rawEnv.AWS_ACCESS_KEY_ID ?? "").trim();
  const secretAccessKey = (rawEnv.R2_SECRET_ACCESS_KEY ?? rawEnv.AWS_SECRET_ACCESS_KEY ?? "").trim();
  const region = (rawEnv.R2_REGION ?? rawEnv.AWS_REGION ?? "auto").trim() || "auto";
  const keyPrefix = (rawEnv.R2_KEY_PREFIX ?? "").trim() || undefined;
  const publicUrl = (rawEnv.R2_PUBLIC_URL ?? "").trim() || undefined;

  const hasAllR2Creds = Boolean(bucket && endpoint && accessKeyId && secretAccessKey);

  if (rawDriver === "r2" || rawDriver === "s3") {
    const missing: string[] = [];
    if (!bucket) missing.push("R2_BUCKET");
    if (!endpoint) missing.push("R2_ENDPOINT");
    if (!accessKeyId) missing.push("R2_ACCESS_KEY_ID");
    if (!secretAccessKey) missing.push("R2_SECRET_ACCESS_KEY");
    if (missing.length > 0) {
      throw new Error(
        `STORAGE_DRIVER=${rawDriver} requires missing environment variable(s): ${missing.join(", ")}`,
      );
    }
    return {
      driver: "r2",
      root,
      r2: { bucket, endpoint, accessKeyId, secretAccessKey, region, keyPrefix, publicUrl },
    };
  }

  if (hasAllR2Creds && rawDriver !== "local") {
    return {
      driver: "r2",
      root,
      r2: { bucket, endpoint, accessKeyId, secretAccessKey, region, keyPrefix, publicUrl },
    };
  }

  return { driver: "local", root };
}

let cachedSig: string | null = null;
let cachedClient: R2Client | null = null;
let loggedStartupSig: string | null = null;

function buildSignature(cfg: StorageConfig): string {
  if (cfg.driver !== "r2" || !cfg.r2) return `local|${cfg.root}`;
  return [
    "r2",
    cfg.r2.bucket,
    cfg.r2.endpoint,
    cfg.r2.accessKeyId,
    cfg.r2.region,
    cfg.r2.keyPrefix ?? "",
  ].join("|");
}

export function logActiveStorageDriver(cfg: StorageConfig = getStorageConfig()): StorageDriver {
  const sig = buildSignature(cfg);
  if (loggedStartupSig !== sig) {
    loggedStartupSig = sig;
    if (cfg.driver === "r2" && cfg.r2) {
      console.info(`[storage] Active driver: r2 (bucket=${cfg.r2.bucket})`);
    } else {
      console.info("[storage] Active driver: local (ephemeral)");
    }
  }
  return cfg.driver;
}

export function getActiveStorageDriver(): StorageDriver {
  const cfg = getStorageConfig();
  logActiveStorageDriver(cfg);
  return cfg.driver;
}

export function resetStorageForTests(): void {
  cachedSig = null;
  cachedClient = null;
  loggedStartupSig = null;
}

function getStorageRuntime(): { config: StorageConfig; r2: R2Client | null } {
  const config = getStorageConfig();
  logActiveStorageDriver(config);
  const sig = buildSignature(config);
  if (config.driver === "r2" && config.r2) {
    if (cachedSig !== sig || !cachedClient) {
      cachedClient = new R2Client(config.r2);
      cachedSig = sig;
    }
    return { config, r2: cachedClient };
  }
  cachedClient = null;
  cachedSig = sig;
  return { config, r2: null };
}

export function resolveTempStorageRoot(): string {
  const custom = storageEnv().STORAGE_TEMP_ROOT?.trim();
  if (custom) return path.resolve(custom);
  const cfg = getStorageConfig();
  const scope = createHash("sha256")
    .update(buildSignature(cfg))
    .digest("hex")
    .slice(0, 12);
  return path.join(os.tmpdir(), `alice-recap-cache-${scope}`);
}

export function resolveTempWorkPath(relPath: string): string {
  const root = path.resolve(resolveTempStorageRoot());
  const cleaned = normalizeStorageRelPath(relPath);
  const resolved = path.resolve(root, cleaned);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Invalid temp storage path: ${relPath}`);
  }
  return resolved;
}

export async function clearTempStorageCache(): Promise<void> {
  const dir = resolveTempStorageRoot();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

export async function createScopedTempDir(prefix = "alice-work-"): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: async () => {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function r2MetaPath(tmpPath: string): string {
  return `${tmpPath}.r2meta.json`;
}

async function readR2Meta(tmpPath: string): Promise<{ size: number; etag?: string } | null> {
  const raw = await fs.readFile(r2MetaPath(tmpPath), "utf8").catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as { size: number; etag?: string };
  } catch {
    return null;
  }
}

async function writeR2Meta(
  tmpPath: string,
  meta: { size: number; etag?: string },
): Promise<void> {
  await fs.writeFile(r2MetaPath(tmpPath), JSON.stringify(meta), "utf8").catch(() => {});
}

export async function ensureLocalInputFile(relPath: string): Promise<string> {
  const cleaned = normalizeStorageRelPath(relPath);
  const { r2 } = getStorageRuntime();
  if (!r2) {
    const localAbs = resolveSafeStoragePath(cleaned);
    const st = await fs.stat(localAbs).catch(() => null);
    if (!st?.isFile()) {
      const err = new Error(`ENOENT: local storage file not found: ${cleaned}`) as Error & {
        code: string;
      };
      err.code = "ENOENT";
      throw err;
    }
    return localAbs;
  }

  const head = await r2.headObject(cleaned);
  if (!head) {
    const err = new Error(`ENOENT: R2 object not found: ${cleaned}`) as Error & {
      code: string;
      statusCode: number;
    };
    err.code = "ENOENT";
    err.statusCode = 404;
    throw err;
  }

  const tmpAbs = resolveTempWorkPath(cleaned);
  const localSt = await fs.stat(tmpAbs).catch(() => null);
  if (localSt?.isFile() && localSt.size === head.size) {
    const meta = await readR2Meta(tmpAbs);
    if (meta && meta.size === head.size && (!head.etag || meta.etag === head.etag)) {
      return tmpAbs;
    }
  }

  await r2.downloadToFile(cleaned, tmpAbs);
  await writeR2Meta(tmpAbs, { size: head.size, etag: head.etag });
  return tmpAbs;
}

async function listLocalRecursive(
  baseRoot: string,
  currentDir: string,
  prefixNorm: string,
  out: StorageListedItem[],
): Promise<void> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const abs = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await listLocalRecursive(baseRoot, abs, prefixNorm, out);
    } else if (entry.isFile()) {
      const st = await fs.stat(abs).catch(() => null);
      if (!st) continue;
      const rel = path.relative(baseRoot, abs).split(path.sep).join("/");
      if (!prefixNorm || rel.startsWith(prefixNorm)) {
        out.push({
          key: rel,
          size: st.size,
          lastModified: st.mtime,
        });
      }
    }
  }
}

export const storage = {
  get driver(): StorageDriver {
    return getActiveStorageDriver();
  },

  async appendAtOffset(relPath: string, chunk: Buffer, expectedOffset: number): Promise<number> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    const targetPath = r2 ? resolveTempWorkPath(cleaned) : resolveSafeStoragePath(cleaned);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });

    let currentSize = 0;
    try {
      const st = await fs.stat(targetPath);
      currentSize = st.size;
    } catch {
      currentSize = 0;
    }

    // If R2 is active and local temp staging disappeared mid-upload (container restart),
    // restore the already-uploaded prefix from R2 before appending the next chunk.
    if (r2 && expectedOffset > 0 && currentSize < expectedOffset) {
      const remoteHead = await r2.headObject(cleaned);
      if (remoteHead && remoteHead.size >= expectedOffset) {
        await r2.downloadToFile(cleaned, targetPath);
        currentSize = remoteHead.size;
      }
    }

    if (currentSize > expectedOffset) {
      await fs.truncate(targetPath, expectedOffset);
      currentSize = expectedOffset;
    } else if (currentSize < expectedOffset) {
      throw new Error(`Offset mismatch: expected ${currentSize}, got ${expectedOffset}`);
    }

    const fh = await fs.open(targetPath, expectedOffset === 0 ? "w" : "a");
    try {
      await fh.write(chunk, 0, chunk.length, null);
    } finally {
      await fh.close();
    }

    const totalSize = expectedOffset + chunk.length;
    if (r2) {
      await r2.putFile(cleaned, targetPath);
      const head = await r2.headObject(cleaned).catch(() => null);
      if (head) await writeR2Meta(targetPath, { size: head.size, etag: head.etag });
    }
    return totalSize;
  },

  async writeFile(
    relPath: string,
    content: Buffer | Uint8Array | string,
    opts?: { contentType?: string },
  ): Promise<number> {
    const cleaned = normalizeStorageRelPath(relPath);
    const buf =
      typeof content === "string"
        ? Buffer.from(content, "utf8")
        : Buffer.isBuffer(content)
          ? content
          : Buffer.from(content);
    const { r2 } = getStorageRuntime();
    if (r2) {
      const written = await r2.putObject(cleaned, buf, opts);
      // Invalidate stale temp cache if present so subsequent ensureLocalInputFile stays consistent
      const tmp = resolveTempWorkPath(cleaned);
      await fs.rm(tmp, { force: true }).catch(() => {});
      await fs.rm(r2MetaPath(tmp), { force: true }).catch(() => {});
      return written;
    }

    const full = resolveSafeStoragePath(cleaned);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, buf);
    return buf.length;
  },

  async writeFileFromPath(
    relPath: string,
    localAbsPath: string,
    opts?: { contentType?: string },
  ): Promise<number> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (r2) {
      const written = await r2.putFile(cleaned, localAbsPath, opts);
      const tmp = resolveTempWorkPath(cleaned);
      if (path.resolve(localAbsPath) !== path.resolve(tmp)) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        await fs.rm(r2MetaPath(tmp), { force: true }).catch(() => {});
      } else {
        const head = await r2.headObject(cleaned).catch(() => null);
        if (head) await writeR2Meta(tmp, { size: head.size, etag: head.etag });
      }
      return written;
    }

    const dest = resolveSafeStoragePath(cleaned);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    if (path.resolve(localAbsPath) !== path.resolve(dest)) {
      await fs.copyFile(localAbsPath, dest);
    }
    const st = await fs.stat(dest);
    return st.size;
  },

  async readFile(relPath: string): Promise<Buffer> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (r2) {
      return r2.getObject(cleaned);
    }
    const full = resolveSafeStoragePath(cleaned);
    return fs.readFile(full);
  },

  async readRange(relPath: string, offset: number, length: number): Promise<Buffer> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (r2) {
      return r2.getObjectRange(cleaned, offset, length);
    }
    const full = resolveSafeStoragePath(cleaned);
    const fh = await fs.open(full, "r");
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  },

  async openReadStream(
    relPath: string,
    range?: { start: number; end: number },
  ): Promise<StorageReadStreamResult> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (r2) {
      const head = await r2.headObject(cleaned);
      if (!head) {
        const err = new Error(`ENOENT: R2 object not found: ${cleaned}`) as Error & {
          code: string;
          statusCode: number;
        };
        err.code = "ENOENT";
        err.statusCode = 404;
        throw err;
      }
      const totalSize = head.size;
      const safeRange =
        range && totalSize > 0
          ? {
              start: Math.max(0, Math.min(totalSize - 1, range.start)),
              end: Math.max(0, Math.min(totalSize - 1, range.end)),
            }
          : undefined;
      const got = await r2.getObjectStream(cleaned, safeRange);
      const expectedLen = safeRange
        ? safeRange.end - safeRange.start + 1
        : totalSize;
      return {
        stream: got.stream,
        totalSize,
        contentLength: got.size > 0 ? got.size : expectedLen,
        contentType: got.contentType ?? inferContentType(cleaned),
      };
    }

    const full = resolveSafeStoragePath(cleaned);
    const st = await fs.stat(full);
    const totalSize = st.size;
    const safeRange =
      range && totalSize > 0
        ? {
            start: Math.max(0, Math.min(totalSize - 1, range.start)),
            end: Math.max(0, Math.min(totalSize - 1, range.end)),
          }
        : undefined;
    const contentLength = safeRange ? safeRange.end - safeRange.start + 1 : totalSize;
    const nodeStream = fsSync.createReadStream(
      full,
      safeRange ? { start: safeRange.start, end: safeRange.end } : undefined,
    );
    return {
      stream: Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>,
      totalSize,
      contentLength,
      contentType: inferContentType(cleaned),
    };
  },

  async stat(relPath: string): Promise<StorageFileStat | null> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (r2) {
      const head = await r2.headObject(cleaned);
      if (!head) return null;
      return {
        size: head.size,
        lastModified: head.lastModified,
        contentType: head.contentType,
      };
    }
    try {
      const full = resolveSafeStoragePath(cleaned);
      const st = await fs.stat(full);
      if (!st.isFile()) return null;
      return {
        size: st.size,
        lastModified: st.mtime,
        contentType: inferContentType(cleaned),
      };
    } catch {
      return null;
    }
  },

  async exists(relPath: string): Promise<boolean> {
    return Boolean(await this.stat(relPath));
  },

  async list(prefix = ""): Promise<StorageListedItem[]> {
    const normPrefix = prefix
      ? prefix.replace(/\\/g, "/").replace(/^\/+/, "")
      : "";
    if (normPrefix.includes("..") || normPrefix.includes("\0")) {
      throw new Error(`Invalid storage prefix: ${prefix}`);
    }
    const { config, r2 } = getStorageRuntime();
    if (r2) {
      const items = await r2.listObjectsV2(normPrefix);
      return items.map((it) => ({
        key: it.key,
        size: it.size,
        lastModified: it.lastModified,
      }));
    }

    const root = path.resolve(config.root);
    const startDir = normPrefix
      ? path.resolve(root, normPrefix.replace(/\/+$/, ""))
      : root;
    if (startDir !== root && !startDir.startsWith(root + path.sep)) {
      throw new Error(`Invalid storage prefix: ${prefix}`);
    }
    const out: StorageListedItem[] = [];
    const st = await fs.stat(startDir).catch(() => null);
    if (st?.isDirectory()) {
      await listLocalRecursive(root, startDir, normPrefix, out);
    } else if (st?.isFile()) {
      const rel = path.relative(root, startDir).split(path.sep).join("/");
      if (!normPrefix || rel.startsWith(normPrefix)) {
        out.push({ key: rel, size: st.size, lastModified: st.mtime });
      }
    }
    return out;
  },

  async copy(srcRelPath: string, destRelPath: string): Promise<void> {
    const src = normalizeStorageRelPath(srcRelPath);
    const dest = normalizeStorageRelPath(destRelPath);
    const { r2 } = getStorageRuntime();
    if (r2) {
      await r2.copyObject(src, dest);
      const tmpDest = resolveTempWorkPath(dest);
      await fs.rm(tmpDest, { force: true }).catch(() => {});
      await fs.rm(r2MetaPath(tmpDest), { force: true }).catch(() => {});
      return;
    }

    const srcAbs = resolveSafeStoragePath(src);
    const destAbs = resolveSafeStoragePath(dest);
    await fs.mkdir(path.dirname(destAbs), { recursive: true });
    await fs.copyFile(srcAbs, destAbs);
  },

  async remove(relPath: string): Promise<void> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (r2) {
      await r2.deleteObject(cleaned).catch(() => {});
      const tmp = resolveTempWorkPath(cleaned);
      await fs.rm(tmp, { force: true }).catch(() => {});
      await fs.rm(r2MetaPath(tmp), { force: true }).catch(() => {});
      return;
    }
    try {
      const full = resolveSafeStoragePath(cleaned);
      await fs.rm(full, { force: true });
    } catch {
      // ignore missing
    }
  },

  async removePrefix(prefix: string): Promise<number> {
    const normPrefix = prefix.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normPrefix || normPrefix.includes("..") || normPrefix.includes("\0")) {
      throw new Error(`Invalid storage prefix: ${prefix}`);
    }
    const { r2 } = getStorageRuntime();
    if (r2) {
      const deleted = await r2.deletePrefix(normPrefix).catch(() => 0);
      const tmpRoot = path.resolve(resolveTempStorageRoot());
      const tmpPrefixPath = path.resolve(tmpRoot, normPrefix.replace(/\/+$/, ""));
      if (tmpPrefixPath.startsWith(tmpRoot + path.sep)) {
        await fs.rm(tmpPrefixPath, { recursive: true, force: true }).catch(() => {});
      }
      return deleted;
    }

    const items = await this.list(normPrefix);
    let count = 0;
    for (const item of items) {
      await fs.rm(resolveSafeStoragePath(item.key), { force: true }).catch(() => {});
      count += 1;
    }
    return count;
  },

  async removeJobDir(jobId: string): Promise<void> {
    const { r2 } = getStorageRuntime();
    if (r2) {
      await r2.deletePrefix(`jobs/${jobId}/`).catch(() => {});
      const tmpJobDir = resolveTempWorkPath(`jobs/${jobId}`);
      await fs.rm(tmpJobDir, { recursive: true, force: true }).catch(() => {});
    }
    try {
      const full = resolveSafeStoragePath(`jobs/${jobId}`);
      await fs.rm(full, { recursive: true, force: true });
    } catch {
      // ignore
    }
  },

  async getSignedDownloadUrl(
    relPath: string,
    opts?: { expiresInSeconds?: number; filename?: string; contentType?: string },
  ): Promise<string | null> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (!r2) return null;
    return r2.presignGetUrl(cleaned, opts);
  },

  async getSignedUploadUrl(
    relPath: string,
    opts?: { expiresInSeconds?: number },
  ): Promise<string | null> {
    const cleaned = normalizeStorageRelPath(relPath);
    const { r2 } = getStorageRuntime();
    if (!r2) return null;
    return r2.presignPutUrl(cleaned, opts);
  },

  async ensureLocalFile(relPath: string): Promise<string> {
    return ensureLocalInputFile(relPath);
  },
};

export type StorageAdapter = typeof storage;
