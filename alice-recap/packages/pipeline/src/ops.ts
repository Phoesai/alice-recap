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
  expiredOrders: number;
  freedBytes: number;
  disk: DiskUsageSummary;
};

/**
 * Retention & disk sweep (plan §13.1 & §14.3):
 * 1. Expired DONE jobs -> delete output/srt/thumb/postkit/work artifacts -> status=EXPIRED
 * 2. Terminal jobs older than sourceDeleteAfterHours (default 24h) -> delete sourcePath
 * 3. Stale PENDING orders older than 48h -> status=EXPIRED
 */
export async function runRetentionSweep(opts?: {
  db?: typeof defaultPrisma;
  store?: typeof defaultStorage;
  dryRun?: boolean;
  now?: Date;
  sourceDeleteAfterHours?: number;
  orderExpireAfterHours?: number;
}): Promise<RetentionSweepResult> {
  const db = opts?.db ?? defaultPrisma;
  const store = opts?.store ?? defaultStorage;
  const dryRun = opts?.dryRun ?? false;
  const now = opts?.now ?? new Date();
  const sourceAfterHours = opts?.sourceDeleteAfterHours ?? 24;
  const orderAfterHours = opts?.orderExpireAfterHours ?? 48;

  const sourceCutoff = new Date(now.getTime() - sourceAfterHours * 3600 * 1000);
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

      const partsAbsDir = resolveSafeStoragePath(`jobs/${job.id}/parts`);
      const partsSize = await measureDirBytes(partsAbsDir);
      freedBytes += partsSize;
      if (!dryRun && partsSize > 0) {
        await fs.rm(partsAbsDir, { recursive: true, force: true }).catch(() => {});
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

  const disk = await getStorageDiskStats();

  // If disk > 80% in live mode, sweep any remaining job directories belonging to EXPIRED jobs
  if (!dryRun && disk.alert) {
    const expiredAll = await db.job.findMany({
      where: { status: "EXPIRED" },
      take: 1000,
    });
    for (const ej of expiredAll) {
      const jobDirBytes = await measureDirBytes(resolveSafeStoragePath(`jobs/${ej.id}`)).catch(
        () => 0,
      );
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
