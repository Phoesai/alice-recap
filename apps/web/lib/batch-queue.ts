export const BATCH_QUEUE_STORAGE_KEY = "alice_studio_batch_queue_v1";
export const MAX_BATCH_ITEMS = 5;

export type BatchItemStatus =
  | "queued"
  | "extracting"
  | "processing"
  | "completed"
  | "failed";

export type BatchQueueItem = {
  id: string;
  kind: "url" | "file";
  label: string;
  url?: string;
  fileName?: string;
  status: BatchItemStatus;
  progressPct: number;
  jobId?: string;
  errorCode?: string;
  errorMessage?: string;
  addedAt: number;
};

export type BatchStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const batchFileMap = new Map<string, File>();

export function loadBatchQueue(storage?: BatchStorageLike | null): BatchQueueItem[] {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return [];
  try {
    const raw = store.getItem(BATCH_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_BATCH_ITEMS).map((item: BatchQueueItem) => {
      if (
        item.kind === "file" &&
        (item.status === "queued" || item.status === "extracting" || item.status === "processing") &&
        !batchFileMap.has(item.id)
      ) {
        return {
          ...item,
          status: "failed" as const,
          errorCode: "FILE_EXPIRED",
          errorMessage: "Local file reference expired after reload — re-select file to retry",
        };
      }
      return item;
    });
  } catch {
    return [];
  }
}

export function saveBatchQueue(
  items: BatchQueueItem[],
  storage?: BatchStorageLike | null,
): void {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return;
  try {
    store.setItem(BATCH_QUEUE_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_BATCH_ITEMS)));
  } catch {
    // ignore storage quota errors
  }
}

export function createBatchUrlItems(
  rawText: string,
  existing: BatchQueueItem[],
): BatchQueueItem[] {
  const seen = new Set(
    existing.filter((i) => i.kind === "url" && i.url).map((i) => i.url!.trim()),
  );
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const out: BatchQueueItem[] = [];
  const remaining = Math.max(0, MAX_BATCH_ITEMS - existing.length);
  for (const line of lines) {
    if (out.length >= remaining) break;
    if (seen.has(line)) continue;
    seen.add(line);
    out.push({
      id: `batch-url-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: "url",
      label: line,
      url: line,
      status: "queued",
      progressPct: 0,
      addedAt: Date.now(),
    });
  }
  return out;
}

export function createBatchFileItems(
  files: File[],
  existing: BatchQueueItem[],
): BatchQueueItem[] {
  const remaining = Math.max(0, MAX_BATCH_ITEMS - existing.length);
  const out: BatchQueueItem[] = [];
  for (const file of files.slice(0, remaining)) {
    const id = `batch-file-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    batchFileMap.set(id, file);
    out.push({
      id,
      kind: "file",
      label: file.name,
      fileName: file.name,
      status: "queued",
      progressPct: 0,
      addedAt: Date.now(),
    });
  }
  return out;
}

export type BatchController = {
  pause: () => void;
  resume: () => void;
  cancelRemaining: () => void;
};

export async function runBatchQueueSequential(opts: {
  getItems: () => BatchQueueItem[];
  updateItem: (id: string, patch: Partial<BatchQueueItem>) => void;
  processItem: (
    item: BatchQueueItem,
    index: number,
    helpers: {
      setStatus: (status: BatchItemStatus, progressPct?: number) => void;
    },
  ) => Promise<{ jobId?: string }>;
  onLog?: (message: string, level?: "info" | "ok" | "error") => void;
  isPaused?: () => boolean;
  isCancelled?: () => boolean;
}): Promise<void> {
  const initial = opts.getItems();
  for (let i = 0; i < initial.length; i += 1) {
    if (opts.isCancelled?.()) break;

    while (opts.isPaused?.() && !opts.isCancelled?.()) {
      await new Promise((r) => setTimeout(r, 150));
    }
    if (opts.isCancelled?.()) break;

    const current = opts.getItems().find((x) => x.id === initial[i]!.id);
    if (!current || current.status !== "queued") continue;

    try {
      opts.updateItem(current.id, {
        status: current.kind === "file" ? "extracting" : "processing",
        progressPct: 10,
        errorCode: undefined,
        errorMessage: undefined,
      });

      const res = await opts.processItem(current, i + 1, {
        setStatus: (status, progressPct) => {
          opts.updateItem(current.id, {
            status,
            ...(typeof progressPct === "number" ? { progressPct } : {}),
          });
        },
      });

      opts.updateItem(current.id, {
        status: "completed",
        progressPct: 100,
        ...(res.jobId ? { jobId: res.jobId } : {}),
      });
      opts.onLog?.(`[queue] Item #${i + 1} (${current.label}) completed.`, "ok");
    } catch (err) {
      const e = err as { code?: string; message?: string };
      const code = e?.code ?? "BATCH_ITEM_FAILED";
      const message =
        err instanceof Error ? err.message : e?.message ?? "Unknown error";
      opts.updateItem(current.id, {
        status: "failed",
        errorCode: code,
        errorMessage: message,
      });
      opts.onLog?.(
        `[queue] Item #${i + 1} (${current.label}) failed: ${message} — skipping to next item`,
        "error",
      );
    }
  }
}
