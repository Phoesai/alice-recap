import { describe, expect, it } from "vitest";
import {
  BATCH_QUEUE_STORAGE_KEY,
  createBatchUrlItems,
  loadBatchQueue,
  runBatchQueueSequential,
  type BatchQueueItem,
} from "../lib/batch-queue";

describe("Quick Mode Batch Queue + Skip-on-Error", () => {
  it("deduplicates URLs and caps batch at 5 items", () => {
    const urls = [
      "https://youtu.be/1",
      "https://youtu.be/2",
      "https://youtu.be/2",
      "https://youtu.be/3",
      "https://youtu.be/4",
      "https://youtu.be/5",
      "https://youtu.be/6",
    ].join("\n");

    const items = createBatchUrlItems(urls, []);
    expect(items).toHaveLength(5);
    expect(items.map((i) => i.url)).toEqual([
      "https://youtu.be/1",
      "https://youtu.be/2",
      "https://youtu.be/3",
      "https://youtu.be/4",
      "https://youtu.be/5",
    ]);
  });

  it("skips failed item #2 (CLOUD_IP_BLOCKED) and completes items #1 and #3", async () => {
    let items: BatchQueueItem[] = createBatchUrlItems(
      "https://youtu.be/1\nhttps://youtu.be/2\nhttps://youtu.be/3",
      [],
    );
    const logs: string[] = [];

    await runBatchQueueSequential({
      getItems: () => items,
      updateItem: (id, patch) => {
        items = items.map((x) => (x.id === id ? { ...x, ...patch } : x));
      },
      onLog: (msg) => logs.push(msg),
      processItem: async (item) => {
        if (item.url === "https://youtu.be/2") {
          const err = new Error("Datacenter IP blocked") as Error & { code?: string };
          err.code = "CLOUD_IP_BLOCKED";
          throw err;
        }
        return { jobId: `job-${item.url}` };
      },
    });

    expect(items[0]?.status).toBe("completed");
    expect(items[0]?.jobId).toBe("job-https://youtu.be/1");
    expect(items[1]?.status).toBe("failed");
    expect(items[1]?.errorCode).toBe("CLOUD_IP_BLOCKED");
    expect(items[2]?.status).toBe("completed");
    expect(items[2]?.jobId).toBe("job-https://youtu.be/3");
    expect(logs.some((l) => l.includes("skipping to next item"))).toBe(true);
  });

  it("marks restored file items without in-memory File as failed after reload", () => {
    const mockStorage = {
      getItem: (k: string) =>
        k === BATCH_QUEUE_STORAGE_KEY
          ? JSON.stringify([
              {
                id: "missing-file-1",
                kind: "file",
                label: "movie.mp4",
                fileName: "movie.mp4",
                status: "queued",
                progressPct: 0,
                addedAt: 1,
              },
            ])
          : null,
      setItem: () => {},
      removeItem: () => {},
    };

    const restored = loadBatchQueue(mockStorage);
    expect(restored[0]?.status).toBe("failed");
    expect(restored[0]?.errorMessage).toContain("expired after reload");
  });
});
