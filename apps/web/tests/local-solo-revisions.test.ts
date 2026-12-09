import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@alice/db", () => ({ prisma: {} }));

import {
  EPHEMERAL_KEYS_TTL_MS,
  clearEphemeralJobKeys,
  registerEphemeralJobKeys,
  sweepExpiredEphemeralJobKeys,
} from "@alice/pipeline";
import { updateRecordWithRevision } from "@/lib/local-solo-jobs";

type TestRecord = { _rev: number; status: string; logs: string[] };

function copyRecord(record: TestRecord): TestRecord {
  return { ...record, logs: [...record.logs] };
}

describe("Local Solo cross-instance JSON revision updates", () => {
  it("re-reads and merges when a concurrent writer advances the stored revision", async () => {
    let current: TestRecord = { _rev: 1, status: "QUEUED", logs: [] };
    let readCount = 0;
    let initialReaders = 0;
    let releaseInitial!: () => void;
    let finishFirstWrite!: () => void;
    let firstWriteCompleted = false;
    const bothInitialReads = new Promise<void>((resolve) => { releaseInitial = resolve; });
    const firstWrite = new Promise<void>((resolve) => { finishFirstWrite = resolve; });

    const read = async () => {
      readCount += 1;
      const thisRead = readCount;
      if (thisRead <= 2) {
        initialReaders += 1;
        if (initialReaders === 2) releaseInitial();
        await bothInitialReads;
      }
      if (thisRead === 4) await firstWrite;
      return copyRecord(current);
    };
    const write = async (record: TestRecord) => {
      current = copyRecord(record);
      if (!firstWriteCompleted) {
        firstWriteCompleted = true;
        finishFirstWrite();
      }
    };

    const [first, second] = await Promise.all([
      updateRecordWithRevision({
        read,
        write,
        update: (record) => ({ ...record, status: "RUNNING", logs: [...record.logs, "stage-started"] }),
      }),
      updateRecordWithRevision({
        read,
        write,
        update: (record) => ({ ...record, logs: [...record.logs, "provider-event"] }),
      }),
    ]);

    expect([first?._rev, second?._rev].sort()).toEqual([2, 3]);
    expect(current._rev).toBe(3);
    expect(current.status).toBe("RUNNING");
    expect(current.logs).toEqual(expect.arrayContaining(["stage-started", "provider-event"]));
  });

  it("periodically sweeps expired process-local ephemeral key entries", () => {
    const jobId = "local_expired_sweep_test";
    registerEphemeralJobKeys(jobId, { gemini: "AIzaExpiredSweepTestKey123456" });
    expect(sweepExpiredEphemeralJobKeys(Date.now() + EPHEMERAL_KEYS_TTL_MS + 1)).toBeGreaterThanOrEqual(1);
    expect(sweepExpiredEphemeralJobKeys()).toBeGreaterThanOrEqual(0);
    expect(() => clearEphemeralJobKeys(jobId)).not.toThrow();
  });
});

afterEach(() => {
  clearEphemeralJobKeys("local_expired_sweep_test");
});
