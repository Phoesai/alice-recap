import fs from "node:fs/promises";
import path from "node:path";
import {
  computeDiskUsageSummary,
  type DiskUsageSummary,
} from "@alice/core/ops";
import { prisma as defaultPrisma } from "@alice/db";
import {
  resolveSafeStoragePath,
  resolveStorageRoot,
  storage as defaultStorage,
} from "./storage";

async function measureDirBytes(dir: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        total += await measureDirBytes(full);
      } else if (entry.isFile()) {
        const st = await fs.stat(full).catch(() => null);
        if (st) total += st.size;
      }
    }
  } catch {
    // ignore missing dir
  }
  return total;
}

export async function getStorageDiskStats(): Promise<DiskUsageSummary> {
  if (defaultStorage.driver === "r2") {
    const items = await defaultStorage.list("").catch(() => []);
    const storageBytes = items.reduce((sum, item) => sum + item.size, 0);
    return computeDiskUsageSummary({
      storageBytes,
      freeBytes: 0,
      totalBytes: 0,
    });
  }

  const root = resolveStorageRoot();
  await fs.mkdir(root, { recursive: true }).catch(() => {});
  const storageBytes = await measureDirBytes(root);

  let freeBytes = 0;
  let totalBytes = 0;
  try {
    const statFs = await fs.statfs(root);
    const bsize = Number(statFs.bsize || 4096);
    totalBytes = Number(statFs.blocks) * bsize;
    freeBytes = Number(statFs.bavail) * bsize;
  } catch {
    totalBytes = 0;
    freeBytes = 0;
  }

  return computeDiskUsageSummary({
    storageBytes,
    freeBytes,
    totalBytes,
  });
}

export type RetentionSweepResult = {
  dryRun: boolean;
  expiredJobs: number;
  purgedSources: number;
  orphanedSourceFiles: number;
  orphanedSourceBytes: number;
  prunedQuotaRows: number;
  expiredOrders: number;
  freedBytes: number;
  disk: DiskUsageSummary;
};

const SOURCE_GROUP_RE = /^(src_[A-Za-z0-9_-]{8,64})\./;
const PREP_QUOTA_KEY_RE = /^prep_quota:.+:(\d{4}-\d{2}-\d{2})$/;
const ACTIVE_JOB_STATUSES = ["AWAITING_VIDEO", "QUEUED", "RUNNING"] as const;

function assertContainedUnder(rootAbs: string, targetAbs: string): string {
  const normRoot = path.resolve(rootAbs);
  const normTarget = path.resolve(targetAbs);
  const rel = path.relative(normRoot, normTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Path escapes allowed sources directory");
  }
  return normTarget;
}

async function readJsonFileSafe<T>(absPath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(absPath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function sweepOrphanedSourcesR2(opts: {
  db: typeof defaultPrisma;
  cutoffMs: number;
  dryRun: boolean;
}): Promise<{ filesDeleted: number; bytesReclaimed: number }> {
  const activeJobs = await opts.db.job
    .findMany({
      where: { status: { in: [...ACTIVE_JOB_STATUSES] } },
      take: 5000,
    })
    .catch(() => []);

  const protectedRelPaths = new Set<string>();
  const protectedSourceKeys = new Set<string>();
  for (const job of activeJobs) {
    if (!job.sourcePath) continue;
    const norm = job.sourcePath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!norm.startsWith("sources/")) continue;
    protectedRelPaths.add(norm);
    const parts = norm.split("/");
    const maybeUser = parts[1];
    const maybeFile = parts[2];
    const m = maybeFile?.match(SOURCE_GROUP_RE);
    if (maybeUser && m?.[1]) {
      protectedSourceKeys.add(`${maybeUser}:${m[1]}`);
    }
  }

  const objects = await defaultStorage.list("sources/").catch(() => []);
  const groups = new Map<string, Array<{ key: string; size: number; mtimeMs: number; fileName: string; userId: string }>>();
  const stray: Array<{ key: string; size: number; mtimeMs: number }> = [];

  for (const obj of objects) {
    const rel = obj.key.replace(/^\/+/, "");
    const parts = rel.split("/");
    if (parts.length === 3 && parts[0] === "sources") {
      const userId = parts[1]!;
      const fileName = parts[2]!;
      const match = fileName.match(SOURCE_GROUP_RE);
      if (match?.[1]) {
        const groupKey = `${userId}:${match[1]}`;
        const list = groups.get(groupKey) ?? [];
        list.push({
          key: rel,
          size: obj.size,
          mtimeMs: obj.lastModified.getTime(),
          fileName,
          userId,
        });
        groups.set(groupKey, list);
        continue;
      }
    }
    stray.push({ key: rel, size: obj.size, mtimeMs: obj.lastModified.getTime() });
  }

  let filesDeleted = 0;
  let bytesReclaimed = 0;

  for (const [groupKey, items] of groups) {
    if (protectedSourceKeys.has(groupKey)) continue;
    if (items.some((it) => protectedRelPaths.has(it.key) || it.mtimeMs > opts.cutoffMs)) continue;

    const sourceId = groupKey.split(":")[1]!;
    const metaItem = items.find((it) => it.fileName === `${sourceId}.json`);
    if (metaItem) {
      const raw = await defaultStorage
        .readFile(metaItem.key)
        .then((b) => JSON.parse(b.toString("utf8")) as { status?: string })
        .catch(() => null);
      if (raw?.status === "UPLOADING" || raw?.status === "DOWNLOADING") continue;
    }

    const prepItem = items.find((it) => it.fileName === `${sourceId}.prep.json`);
    if (prepItem) {
      const raw = await defaultStorage
        .readFile(prepItem.key)
        .then((b) => JSON.parse(b.toString("utf8")) as { status?: string })
        .catch(() => null);
      if (raw?.status === "RUNNING") continue;
    }

    for (const item of items) {
      filesDeleted += 1;
      bytesReclaimed += item.size;
      if (!opts.dryRun) {
        await defaultStorage.remove(item.key);
      }
    }
  }

  for (const item of stray) {
    if (protectedRelPaths.has(item.key)) continue;
    if (item.mtimeMs <= opts.cutoffMs) {
      filesDeleted += 1;
      bytesReclaimed += item.size;
      if (!opts.dryRun) {
        await defaultStorage.remove(item.key);
      }
    }
  }

  return { filesDeleted, bytesReclaimed };
}

async function sweepOrphanedSources(opts: {
  db: typeof defaultPrisma;
  cutoffMs: number;
  dryRun: boolean;
}): Promise<{ filesDeleted: number; bytesReclaimed: number }> {
  if (defaultStorage.driver === "r2") {
    return sweepOrphanedSourcesR2(opts);
  }

  let sourcesRootAbs: string;
  try {
    sourcesRootAbs = resolveSafeStoragePath("sources");
  } catch {
    return { filesDeleted: 0, bytesReclaimed: 0 };
  }

  const rootStat = await fs.lstat(sourcesRootAbs).catch(() => null);
  if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    return { filesDeleted: 0, bytesReclaimed: 0 };
  }
  const sourcesRootReal = await fs.realpath(sourcesRootAbs).catch(() => null);
  if (!sourcesRootReal) {
    return { filesDeleted: 0, bytesReclaimed: 0 };
  }

  // Protect any source files/prefixes referenced by active jobs
  const protectedAbsPaths = new Set<string>();
  const protectedSourceKeys = new Set<string>();
  const activeJobs = await opts.db.job
    .findMany({
      where: { status: { in: [...ACTIVE_JOB_STATUSES] } },
      take: 5000,
    })
    .catch(() => []);

  for (const job of activeJobs) {
    if (!job.sourcePath) continue;
    try {
      const candidateAbs = resolveSafeStoragePath(job.sourcePath);
      const rel = path.relative(sourcesRootAbs, candidateAbs);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        protectedAbsPaths.add(candidateAbs);
        const parts = rel.split(path.sep);
        const maybeUser = parts[0];
        const maybeFile = parts[1];
        const m = maybeFile?.match(SOURCE_GROUP_RE);
        if (maybeUser && m?.[1]) {
          protectedSourceKeys.add(`${maybeUser}:${m[1]}`);
        }
      }
    } catch {
      // ignore invalid sourcePath
    }
  }

  let filesDeleted = 0;
  let bytesReclaimed = 0;

  const topEntries = await fs.readdir(sourcesRootAbs, { withFileTypes: true }).catch(() => []);
  for (const topEntry of topEntries) {
    if (topEntry.isSymbolicLink()) continue;
    if (!topEntry.name || topEntry.name === "." || topEntry.name === "..") continue;
    if (topEntry.name.includes("/") || topEntry.name.includes("\\")) continue;

    let topAbs: string;
    try {
      topAbs = assertContainedUnder(
        sourcesRootAbs,
        resolveSafeStoragePath(path.posix.join("sources", topEntry.name)),
      );
    } catch {
      continue;
    }

    // Stray file sitting directly inside sources/
    if (topEntry.isFile()) {
      if (protectedAbsPaths.has(topAbs)) continue;
      const st = await fs.lstat(topAbs).catch(() => null);
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      if (st.mtimeMs <= opts.cutoffMs) {
        filesDeleted += 1;
        bytesReclaimed += st.size;
        if (!opts.dryRun) {
          await fs.rm(topAbs, { force: true }).catch(() => {});
        }
      }
      continue;
    }

    if (!topEntry.isDirectory()) continue;

    const userDirReal = await fs.realpath(topAbs).catch(() => null);
    if (!userDirReal) continue;
    try {
      assertContainedUnder(sourcesRootReal, userDirReal);
    } catch {
      continue;
    }

    const userId = topEntry.name;
    const childEntries = await fs.readdir(topAbs, { withFileTypes: true }).catch(() => []);
    const groups = new Map<string, string[]>();
    const strayFiles: string[] = [];

    for (const child of childEntries) {
      if (child.isSymbolicLink() || !child.isFile()) continue;
      if (!child.name || child.name.includes("/") || child.name.includes("\\")) continue;
      const match = child.name.match(SOURCE_GROUP_RE);
      if (match?.[1]) {
        const list = groups.get(match[1]) ?? [];
        list.push(child.name);
        groups.set(match[1], list);
      } else {
        strayFiles.push(child.name);
      }
    }

    let deletedAnyInUserDir = false;

    for (const [sourceId, fileNames] of groups) {
      if (protectedSourceKeys.has(`${userId}:${sourceId}`)) continue;

      const resolvedFiles: Array<{ abs: string; size: number; mtimeMs: number; name: string }> = [];
      let isProtected = false;
      let hasFreshFile = false;

      for (const fileName of fileNames) {
        let fileAbs: string;
        try {
          fileAbs = assertContainedUnder(
            topAbs,
            resolveSafeStoragePath(path.posix.join("sources", userId, fileName)),
          );
        } catch {
          isProtected = true;
          break;
        }
        if (protectedAbsPaths.has(fileAbs)) {
          isProtected = true;
          break;
        }
        const st = await fs.lstat(fileAbs).catch(() => null);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        if (st.mtimeMs > opts.cutoffMs) {
          hasFreshFile = true;
        }
        resolvedFiles.push({ abs: fileAbs, size: st.size, mtimeMs: st.mtimeMs, name: fileName });
      }

      if (isProtected || hasFreshFile || resolvedFiles.length === 0) continue;

      // Never delete active/in-progress uploads, downloads, or running source-preps
      const metaEntry = resolvedFiles.find((f) => f.name === `${sourceId}.json`);
      if (metaEntry) {
        const rec = await readJsonFileSafe<{ status?: string }>(metaEntry.abs);
        if (rec?.status === "UPLOADING" || rec?.status === "DOWNLOADING") {
          continue;
        }
      }

      const prepEntry = resolvedFiles.find((f) => f.name === `${sourceId}.prep.json`);
      if (prepEntry) {
        const prepRec = await readJsonFileSafe<{ status?: string }>(prepEntry.abs);
        if (prepRec?.status === "RUNNING") {
          continue;
        }
      }

      for (const f of resolvedFiles) {
        filesDeleted += 1;
        bytesReclaimed += f.size;
        if (!opts.dryRun) {
          await fs.rm(f.abs, { force: true }).catch(() => {});
          deletedAnyInUserDir = true;
        }
      }
    }

    for (const fileName of strayFiles) {
      let fileAbs: string;
      try {
        fileAbs = assertContainedUnder(
          topAbs,
          resolveSafeStoragePath(path.posix.join("sources", userId, fileName)),
        );
      } catch {
        continue;
      }
      if (protectedAbsPaths.has(fileAbs)) continue;
      const st = await fs.lstat(fileAbs).catch(() => null);
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      if (st.mtimeMs <= opts.cutoffMs) {
        filesDeleted += 1;
        bytesReclaimed += st.size;
        if (!opts.dryRun) {
          await fs.rm(fileAbs, { force: true }).catch(() => {});
          deletedAnyInUserDir = true;
        }
      }
    }

    if (!opts.dryRun && deletedAnyInUserDir) {
      const remaining = await fs.readdir(topAbs).catch(() => ["keep"]);
      if (remaining.length === 0) {
        await fs.rmdir(topAbs).catch(() => {});
      }
    }
  }

  return { filesDeleted, bytesReclaimed };
}

async function pruneStalePrepQuotaRows(opts: {
  db: typeof defaultPrisma;
  now: Date;
  retentionDays: number;
  dryRun: boolean;
}): Promise<number> {
  const settingModel = (
    opts.db as unknown as {
      setting?: {
        findMany?: (args: {
          where: { key: { startsWith: string } };
          take: number;
        }) => Promise<Array<{ key: string; updatedAt: Date }>>;
        deleteMany?: (args: {
          where: { key: { in: string[] } };
        }) => Promise<{ count: number }>;
      };
    }
  ).setting;

  if (!settingModel?.findMany || !settingModel?.deleteMany) {
    return 0;
  }

  const rows = await settingModel.findMany({
    where: { key: { startsWith: "prep_quota:" } },
    take: 5000,
  });

  const cutoffMs = opts.now.getTime() - opts.retentionDays * 24 * 60 * 60 * 1000;
  const staleKeys: string[] = [];

  for (const row of rows) {
    const m = row.key.match(PREP_QUOTA_KEY_RE);
    if (m?.[1]) {
      const [y, mo, d] = m[1].split("-").map(Number);
      if (y && mo && d) {
        const dayEndMs = Date.UTC(y, mo - 1, d, 23, 59, 59, 999);
        if (dayEndMs < cutoffMs) {
          staleKeys.push(row.key);
        }
        continue;
      }
    }
    if (row.updatedAt instanceof Date && row.updatedAt.getTime() < cutoffMs) {
      staleKeys.push(row.key);
    }
  }

  if (!opts.dryRun && staleKeys.length > 0) {
    for (let i = 0; i < staleKeys.length; i += 500) {
      const chunk = staleKeys.slice(i, i + 500);
      await settingModel.deleteMany({
        where: { key: { in: chunk } },
      });
    }
  }

  return staleKeys.length;
}

/**
 * Retention & disk sweep (plan §13.1 & §14.3):
 * 1. Expired DONE jobs -> delete output/srt/thumb/postkit/work artifacts -> status=EXPIRED
 * 2. Terminal jobs older than sourceDeleteAfterHours (default 24h) -> delete sourcePath
 * 3. Global Step 1/2 orphaned temp sources (`sources/<userId>/`) older than TTL -> delete
 * 4. Stale `prep_quota:<userId>:<YYYY-MM-DD>` setting rows older than 7 days -> prune
 * 5. Stale PENDING orders older than 48h -> status=EXPIRED
 */
export async function runRetentionSweep(opts?: {
  db?: typeof defaultPrisma;
  store?: typeof defaultStorage;
  dryRun?: boolean;
  now?: Date;
  sourceDeleteAfterHours?: number;
  orphanSourceTtlHours?: number;
  prepQuotaRetentionDays?: number;
  orderExpireAfterHours?: number;
}): Promise<RetentionSweepResult> {
  const db = opts?.db ?? defaultPrisma;
  const store = opts?.store ?? defaultStorage;
  const dryRun = opts?.dryRun ?? false;
  const now = opts?.now ?? new Date();
  const sourceAfterHours = opts?.sourceDeleteAfterHours ?? 24;
  const envOrphanTtl = Number(process.env.SOURCE_TEMP_TTL_HOURS);
  const orphanAfterHours =
    opts?.orphanSourceTtlHours ??
    opts?.sourceDeleteAfterHours ??
    (Number.isFinite(envOrphanTtl) && envOrphanTtl > 0 ? envOrphanTtl : 24);
  const quotaRetentionDays = opts?.prepQuotaRetentionDays ?? 7;
  const orderAfterHours = opts?.orderExpireAfterHours ?? 48;

  const sourceCutoff = new Date(now.getTime() - sourceAfterHours * 3600 * 1000);
  const orphanCutoffMs = now.getTime() - orphanAfterHours * 3600 * 1000;
  const orderCutoff = new Date(now.getTime() - orderAfterHours * 3600 * 1000);

  let expiredJobs = 0;
  let purgedSources = 0;
  let expiredOrders = 0;
  let freedBytes = 0;

  const candidateJobs = await db.job.findMany({
    take: 1000,
    orderBy: { createdAt: "asc" },
  });

  for (const job of candidateJobs) {
    const isPastExpiry =
      job.status === "DONE" &&
      job.expiresAt instanceof Date &&
      job.expiresAt.getTime() <= now.getTime();

    if (isPastExpiry) {
      const artifactRels = [
        job.outputPath,
        job.srtPath,
        job.thumbPath,
        job.postKitPath,
        `jobs/${job.id}/captions.ass`,
        `jobs/${job.id}/audio.wav`,
        `jobs/${job.id}/narration.wav`,
      ].filter((p): p is string => Boolean(p));

      for (const rel of artifactRels) {
        const st = await store.stat(rel);
        if (st) freedBytes += st.size;
        if (!dryRun) await store.remove(rel);
      }

      const partsPrefix = `jobs/${job.id}/parts/`;
      const partsList = await store.list(partsPrefix).catch(() => []);
      const partsSize = partsList.reduce((sum, item) => sum + item.size, 0);
      freedBytes += partsSize;
      if (!dryRun && partsSize > 0) {
        await store.removePrefix(partsPrefix).catch(() => {});
      }

      if (!dryRun) {
        await db.job.update({
          where: { id: job.id },
          data: {
            status: "EXPIRED",
            outputPath: null,
            srtPath: null,
            thumbPath: null,
            postKitPath: null,
          },
        });
        await db.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "retention",
            status: "EXPIRED",
            level: "info",
            message: "Retention expired — output artifacts deleted",
          },
        });
      }
      expiredJobs += 1;
    }

    const isTerminal =
      job.status === "EXPIRED" ||
      job.status === "FAILED" ||
      job.status === "CANCELLED" ||
      isPastExpiry;
    const refTime = job.finishedAt ?? job.createdAt;
    if (
      isTerminal &&
      job.sourcePath &&
      refTime instanceof Date &&
      refTime.getTime() <= sourceCutoff.getTime()
    ) {
      const st = await store.stat(job.sourcePath);
      if (st) freedBytes += st.size;
      if (!dryRun) {
        await store.remove(job.sourcePath);
        await db.job.update({
          where: { id: job.id },
          data: { sourcePath: null },
        });
      }
      purgedSources += 1;
    }
  }

  // Expire untouched PENDING orders > 48h (§13.1)
  const orders = await db.order.findMany({
    where: { status: "PENDING" },
    take: 1000,
    orderBy: { createdAt: "asc" },
  });
  for (const ord of orders) {
    if (ord.createdAt instanceof Date && ord.createdAt.getTime() <= orderCutoff.getTime()) {
      if (!dryRun) {
        await db.order.update({
          where: { id: ord.id },
          data: { status: "EXPIRED", note: ord.note ?? "Expired after 48h without payment proof" },
        });
      }
      expiredOrders += 1;
    }
  }

  const orphanSweep = await sweepOrphanedSources({
    db,
    cutoffMs: orphanCutoffMs,
    dryRun,
  });
  freedBytes += orphanSweep.bytesReclaimed;

  const prunedQuotaRows = await pruneStalePrepQuotaRows({
    db,
    now,
    retentionDays: quotaRetentionDays,
    dryRun,
  });

  const disk = await getStorageDiskStats();

  // If disk > 80% in live mode, sweep any remaining job directories belonging to EXPIRED jobs
  if (!dryRun && disk.alert) {
    const expiredAll = await db.job.findMany({
      where: { status: "EXPIRED" },
      take: 1000,
    });
    for (const ej of expiredAll) {
      const items = await store.list(`jobs/${ej.id}/`).catch(() => []);
      const jobDirBytes = items.reduce((sum, item) => sum + item.size, 0);
      if (jobDirBytes > 0) {
        freedBytes += jobDirBytes;
        await store.removeJobDir(ej.id);
      }
    }
  }

  return {
    dryRun,
    expiredJobs,
    purgedSources,
    orphanedSourceFiles: orphanSweep.filesDeleted,
    orphanedSourceBytes: orphanSweep.bytesReclaimed,
    prunedQuotaRows,
    expiredOrders,
    freedBytes,
    disk,
  };
}

export type LedgerMismatch = {
  userId: string;
  email: string;
  credits: number;
  ledgerSum: number;
  delta: number;
};

export type LedgerAuditResult = {
  ok: boolean;
  checkedUsers: number;
  mismatches: LedgerMismatch[];
};

/**
 * Invariant I1 check: User.credits must equal sum(LedgerEntry.amount).
 */
export async function runLedgerAudit(
  db: typeof defaultPrisma = defaultPrisma,
): Promise<LedgerAuditResult> {
  const users = await db.user.findMany({ take: 10_000 });
  const entries = await db.ledgerEntry.findMany({ take: 50_000 });

  const sums = new Map<string, number>();
  for (const entry of entries) {
    sums.set(entry.userId, (sums.get(entry.userId) ?? 0) + entry.amount);
  }

  const mismatches: LedgerMismatch[] = [];
  for (const u of users) {
    const ledgerSum = sums.get(u.id) ?? 0;
    if (u.credits !== ledgerSum) {
      mismatches.push({
        userId: u.id,
        email: u.email,
        credits: u.credits,
        ledgerSum,
        delta: u.credits - ledgerSum,
      });
    }
  }

  return {
    ok: mismatches.length === 0,
    checkedUsers: users.length,
    mismatches,
  };
}
