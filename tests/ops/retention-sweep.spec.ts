import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@alice/core/passwords";
import { runRetentionSweep } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

type SweepDb = NonNullable<Parameters<typeof runRetentionSweep>[0]>["db"];

async function writeTimedFile(absPath: string, bytes: number | string, mtime: Date) {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  const content = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.alloc(bytes, 5);
  await fs.writeFile(absPath, content);
  await fs.utimes(absPath, mtime, mtime);
  return content.byteLength;
}

async function exists(absPath: string): Promise<boolean> {
  return fs
    .lstat(absPath)
    .then(() => true)
    .catch(() => false);
}

describe("runRetentionSweep global sources/ orphan cleanup & prep_quota pruning", () => {
  let tmpRoot: string;
  let storageRoot: string;
  let outsideRoot: string;
  const origStorageRoot = process.env.STORAGE_ROOT;

  beforeEach(async () => {
    mockPrisma.__reset();
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-retention-"));
    storageRoot = path.join(tmpRoot, "storage");
    outsideRoot = path.join(tmpRoot, "outside");
    await fs.mkdir(storageRoot, { recursive: true });
    await fs.mkdir(outsideRoot, { recursive: true });
    process.env.STORAGE_ROOT = storageRoot;
  });

  afterEach(async () => {
    if (origStorageRoot === undefined) delete process.env.STORAGE_ROOT;
    else process.env.STORAGE_ROOT = origStorageRoot;
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("cleans expired orphaned temp media and .wav/.stt.json across multiple users while preserving fresh/active files and blocking symlink escapes", async () => {
    const now = new Date("2026-11-16T12:00:00.000Z");
    const oldTime = new Date(now.getTime() - 30 * 3600 * 1000);
    const freshTime = new Date(now.getTime() - 2 * 3600 * 1000);

    // Seed user for active job safeguard
    const gammaUser = await mockPrisma.user.create({
      data: {
        email: "gamma@alice.local",
        passwordHash: await hashPassword("Password123!"),
        role: "USER",
        planId: "starter",
        credits: 20,
      },
    });
    await mockPrisma.job.create({
      data: {
        id: "job_running_src_1",
        userId: gammaUser.id,
        mode: "AI",
        status: "RUNNING",
        stage: "transcribe",
        sourceKind: "UPLOAD",
        sourcePath: "sources/user_gamma/src_activejob001.mp4",
        lang: "my",
      },
    });

    const alphaDir = path.join(storageRoot, "sources", "user_alpha");
    const betaDir = path.join(storageRoot, "sources", "user_beta");
    const gammaDir = path.join(storageRoot, "sources", "user_gamma");

    // 1. User Alpha: full expired Step 1/2 source group -> should be completely removed + empty dir removed
    let expectedDeletedFiles = 0;
    let expectedDeletedBytes = 0;
    const alphaFiles: Array<[string, number | string]> = [
      ["src_oldready0001.json", JSON.stringify({ sourceId: "src_oldready0001", status: "READY" })],
      ["src_oldready0001.mp4", 2048],
      ["src_oldready0001.wav", 1024],
      ["src_oldready0001.stt.json", JSON.stringify({ language: "en", segments: [] })],
      ["src_oldready0001.prep.json", JSON.stringify({ sourceId: "src_oldready0001", status: "READY" })],
      ["src_oldready0001.SUBTITLE.my.srt", "1\n00:00:00,000 --> 00:00:01,000\nhi\n"],
    ];
    for (const [name, content] of alphaFiles) {
      expectedDeletedBytes += await writeTimedFile(path.join(alphaDir, name), content, oldTime);
      expectedDeletedFiles += 1;
    }

    // 2. User Beta:
    // (a) Expired orphan .wav & .stt.json with no .json record + stray expired temp file -> removed
    expectedDeletedBytes += await writeTimedFile(path.join(betaDir, "src_orphanwav001.wav"), 512, oldTime);
    expectedDeletedFiles += 1;
    expectedDeletedBytes += await writeTimedFile(
      path.join(betaDir, "src_orphanwav001.stt.json"),
      JSON.stringify({ language: "en", segments: [] }),
      oldTime,
    );
    expectedDeletedFiles += 1;
    expectedDeletedBytes += await writeTimedFile(path.join(betaDir, "stray_leftover.tmp"), 256, oldTime);
    expectedDeletedFiles += 1;

    // (b) Fresh Step 1/2 group -> kept
    await writeTimedFile(
      path.join(betaDir, "src_fresh0000001.json"),
      JSON.stringify({ sourceId: "src_fresh0000001", status: "READY" }),
      freshTime,
    );
    await writeTimedFile(path.join(betaDir, "src_fresh0000001.mp4"), 1500, freshTime);
    await writeTimedFile(path.join(betaDir, "src_fresh0000001.wav"), 800, freshTime);

    // (c) Group with old .json/.mp4 but freshly touched .wav -> whole group kept
    await writeTimedFile(
      path.join(betaDir, "src_groupkeep001.json"),
      JSON.stringify({ sourceId: "src_groupkeep001", status: "READY" }),
      oldTime,
    );
    await writeTimedFile(path.join(betaDir, "src_groupkeep001.mp4"), 1024, oldTime);
    await writeTimedFile(path.join(betaDir, "src_groupkeep001.wav"), 512, freshTime);

    // 3. User Gamma:
    // (a) Active UPLOADING and DOWNLOADING records (even if mtime is old) -> kept
    await writeTimedFile(
      path.join(gammaDir, "src_uploading001.json"),
      JSON.stringify({ sourceId: "src_uploading001", status: "UPLOADING" }),
      oldTime,
    );
    await writeTimedFile(path.join(gammaDir, "src_uploading001.mp4"), 4096, oldTime);
    await writeTimedFile(
      path.join(gammaDir, "src_download0001.json"),
      JSON.stringify({ sourceId: "src_download0001", status: "DOWNLOADING" }),
      oldTime,
    );
    await writeTimedFile(path.join(gammaDir, "src_download0001.mp4"), 1024, oldTime);

    // (b) Active RUNNING prep record -> kept
    await writeTimedFile(
      path.join(gammaDir, "src_preprunning1.json"),
      JSON.stringify({ sourceId: "src_preprunning1", status: "READY" }),
      oldTime,
    );
    await writeTimedFile(
      path.join(gammaDir, "src_preprunning1.prep.json"),
      JSON.stringify({ sourceId: "src_preprunning1", status: "RUNNING" }),
      oldTime,
    );
    await writeTimedFile(path.join(gammaDir, "src_preprunning1.wav"), 512, oldTime);

    // (c) Referenced by an active RUNNING Job -> kept
    await writeTimedFile(
      path.join(gammaDir, "src_activejob001.json"),
      JSON.stringify({ sourceId: "src_activejob001", status: "READY" }),
      oldTime,
    );
    await writeTimedFile(path.join(gammaDir, "src_activejob001.mp4"), 2048, oldTime);
    await writeTimedFile(path.join(gammaDir, "src_activejob001.wav"), 1024, oldTime);

    // 4. Symlink escape safeguard: outside file linked inside sources/ must NEVER be deleted
    const outsideVictim = path.join(outsideRoot, "secret.txt");
    await writeTimedFile(outsideVictim, "do-not-delete", oldTime);
    await fs.symlink(
      outsideRoot,
      path.join(storageRoot, "sources", "user_symlink_escape"),
      process.platform === "win32" ? "junction" : "dir",
    );
    try {
      await fs.symlink(outsideVictim, path.join(betaDir, "src_symlnk000001.mp4"), "file");
    } catch (err) {
      if ((err as { code?: string })?.code !== "EPERM") throw err;
    }

    // Dry run reports exact counts/bytes without deleting anything
    const dryRes = await runRetentionSweep({
      db: mockPrisma as unknown as SweepDb,
      dryRun: true,
      now,
      orphanSourceTtlHours: 24,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.orphanedSourceFiles).toBe(expectedDeletedFiles);
    expect(dryRes.orphanedSourceBytes).toBe(expectedDeletedBytes);
    expect(dryRes.freedBytes).toBe(expectedDeletedBytes);
    expect(await exists(path.join(alphaDir, "src_oldready0001.mp4"))).toBe(true);
    expect(await exists(path.join(betaDir, "src_orphanwav001.wav"))).toBe(true);

    // Live sweep deletes only expired orphans and leaves fresh/active/symlink targets untouched
    const liveRes = await runRetentionSweep({
      db: mockPrisma as unknown as SweepDb,
      dryRun: false,
      now,
      orphanSourceTtlHours: 24,
    });
    expect(liveRes.dryRun).toBe(false);
    expect(liveRes.orphanedSourceFiles).toBe(expectedDeletedFiles);
    expect(liveRes.orphanedSourceBytes).toBe(expectedDeletedBytes);
    expect(liveRes.freedBytes).toBe(expectedDeletedBytes);

    // User alpha expired files + empty folder removed
    expect(await exists(alphaDir)).toBe(false);

    // User beta orphan removed, fresh & group-fresh kept
    expect(await exists(path.join(betaDir, "src_orphanwav001.wav"))).toBe(false);
    expect(await exists(path.join(betaDir, "src_orphanwav001.stt.json"))).toBe(false);
    expect(await exists(path.join(betaDir, "stray_leftover.tmp"))).toBe(false);
    expect(await exists(path.join(betaDir, "src_fresh0000001.mp4"))).toBe(true);
    expect(await exists(path.join(betaDir, "src_fresh0000001.wav"))).toBe(true);
    expect(await exists(path.join(betaDir, "src_groupkeep001.mp4"))).toBe(true);
    expect(await exists(path.join(betaDir, "src_groupkeep001.wav"))).toBe(true);

    // User gamma active files kept
    expect(await exists(path.join(gammaDir, "src_uploading001.mp4"))).toBe(true);
    expect(await exists(path.join(gammaDir, "src_download0001.mp4"))).toBe(true);
    expect(await exists(path.join(gammaDir, "src_preprunning1.wav"))).toBe(true);
    expect(await exists(path.join(gammaDir, "src_activejob001.mp4"))).toBe(true);
    expect(await exists(path.join(gammaDir, "src_activejob001.wav"))).toBe(true);

    // Outside symlink target untouched
    expect(await exists(outsideVictim)).toBe(true);
  });

  it("prunes stale prep_quota:* rows older than 7 days while preserving recent quota rows and unrelated settings", async () => {
    const now = new Date("2026-11-16T12:00:00.000Z");

    const seedKeys = [
      "prep_quota:u1:2026-11-01", // 15d old -> prune
      "prep_quota:u2:2026-11-08", // 8d old -> prune
      "prep_quota:u1:2026-11-09", // 7d boundary -> keep
      "prep_quota:u1:2026-11-15", // 1d old -> keep
      "prep_quota:u1:2026-11-16", // today -> keep
      "maintenance",
      "ai_providers",
    ];

    for (const key of seedKeys) {
      await mockPrisma.setting.upsert({
        where: { key },
        create: { key, value: { count: 3 } },
        update: { value: { count: 3 } },
      });
    }

    const dry = await runRetentionSweep({
      db: mockPrisma as unknown as SweepDb,
      dryRun: true,
      now,
      prepQuotaRetentionDays: 7,
    });
    expect(dry.prunedQuotaRows).toBe(2);
    expect(await mockPrisma.setting.findUnique({ where: { key: "prep_quota:u1:2026-11-01" } })).not.toBeNull();

    const live = await runRetentionSweep({
      db: mockPrisma as unknown as SweepDb,
      dryRun: false,
      now,
      prepQuotaRetentionDays: 7,
    });
    expect(live.prunedQuotaRows).toBe(2);

    // Stale rows deleted
    expect(await mockPrisma.setting.findUnique({ where: { key: "prep_quota:u1:2026-11-01" } })).toBeNull();
    expect(await mockPrisma.setting.findUnique({ where: { key: "prep_quota:u2:2026-11-08" } })).toBeNull();

    // Recent rows + non-quota settings intact
    expect(await mockPrisma.setting.findUnique({ where: { key: "prep_quota:u1:2026-11-09" } })).not.toBeNull();
    expect(await mockPrisma.setting.findUnique({ where: { key: "prep_quota:u1:2026-11-15" } })).not.toBeNull();
    expect(await mockPrisma.setting.findUnique({ where: { key: "prep_quota:u1:2026-11-16" } })).not.toBeNull();
    expect(await mockPrisma.setting.findUnique({ where: { key: "maintenance" } })).not.toBeNull();
    expect(await mockPrisma.setting.findUnique({ where: { key: "ai_providers" } })).not.toBeNull();
  });
});
