"use client";

import { useState } from "react";
import {
  MAX_BATCH_ITEMS,
  type BatchQueueItem,
} from "@/lib/batch-queue";

export function BatchQueuePanel({
  items,
  running,
  paused,
  onAddUrls,
  onAddFiles,
  onStart,
  onPause,
  onResume,
  onClearDone,
  onRetryItem,
  onRemoveItem,
}: {
  items: BatchQueueItem[];
  running: boolean;
  paused: boolean;
  onAddUrls: (rawText: string) => void;
  onAddFiles: (files: File[]) => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onClearDone: () => void;
  onRetryItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
}) {
  const [urlText, setUrlText] = useState("");

  const completedCount = items.filter((i) => i.status === "completed").length;
  const failedCount = items.filter((i) => i.status === "failed").length;
  const queuedCount = items.filter((i) => i.status === "queued").length;

  return (
    <div
      data-testid="batch-queue-panel"
      className="space-y-3 rounded-xl border border-white/10 bg-black/35 p-3.5 text-xs"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
        <div className="font-semibold text-brand-foreground">
          Queue: Completed {completedCount}/{items.length} · Failed {failedCount}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!running ? (
            <button
              type="button"
              data-testid="batch-start-btn"
              disabled={queuedCount === 0}
              onClick={onStart}
              className="studio-btn-primary !px-2.5 !py-1 !text-[11px] disabled:opacity-45"
            >
              Start Batch
            </button>
          ) : paused ? (
            <button
              type="button"
              onClick={onResume}
              className="studio-btn-primary !px-2.5 !py-1 !text-[11px]"
            >
              Resume
            </button>
          ) : (
            <button
              type="button"
              onClick={onPause}
              className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
            >
              Pause
            </button>
          )}
          <button
            type="button"
            disabled={completedCount === 0 && failedCount === 0}
            onClick={onClearDone}
            className="studio-btn-secondary !px-2.5 !py-1 !text-[11px] disabled:opacity-45"
          >
            Clear Done
          </button>
        </div>
      </div>

      {/* Add URLs or Files (up to 5) */}
      {items.length < MAX_BATCH_ITEMS ? (
        <div className="space-y-2">
          <textarea
            value={urlText}
            onChange={(e) => setUrlText(e.target.value)}
            rows={3}
            placeholder={`Paste up to ${MAX_BATCH_ITEMS - items.length} video URLs (one per line)...`}
            className="studio-input w-full text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!urlText.trim()}
              onClick={() => {
                onAddUrls(urlText);
                setUrlText("");
              }}
              className="studio-btn-secondary !px-3 !py-1 !text-[11px] disabled:opacity-45"
            >
              Add URLs
            </button>
            <label className="studio-btn-secondary cursor-pointer !px-3 !py-1 !text-[11px]">
              <span>Select up to {MAX_BATCH_ITEMS - items.length} Files</span>
              <input
                type="file"
                accept="video/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = e.target.files ? Array.from(e.target.files) : [];
                  if (list.length > 0) onAddFiles(list);
                  e.target.value = "";
                }}
              />
            </label>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-amber-300">
          Batch limit reached ({MAX_BATCH_ITEMS} items max). Clear done items to add more.
        </p>
      )}

      {/* Per-item rows */}
      {items.length === 0 ? (
        <p className="py-3 text-center text-[11px] text-brand-muted">
          No items in batch queue yet.
        </p>
      ) : (
        <div className="space-y-2">
          {items.map((item, idx) => (
            <div
              key={item.id}
              className="space-y-1.5 rounded-lg border border-white/10 bg-black/45 p-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1 truncate font-medium text-brand-foreground">
                  #{idx + 1} · {item.label}
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                    item.status === "completed"
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : item.status === "failed"
                        ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                        : item.status === "processing" || item.status === "extracting"
                          ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                          : "border-white/15 bg-white/5 text-brand-muted"
                  }`}
                >
                  {item.status}
                </span>
              </div>

              <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full transition-all duration-300 ${
                    item.status === "failed"
                      ? "bg-rose-500"
                      : item.status === "completed"
                        ? "bg-emerald-500"
                        : "bg-[var(--alice-primary)]"
                  }`}
                  style={{ width: `${item.progressPct}%` }}
                />
              </div>

              {item.errorMessage ? (
                <p className="text-[11px] text-rose-400">
                  {item.errorCode ? `[${item.errorCode}] ` : ""}
                  {item.errorMessage}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-1.5">
                {item.status === "failed" ? (
                  <button
                    type="button"
                    onClick={() => onRetryItem(item.id)}
                    className="rounded border border-amber-400/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/20"
                  >
                    Retry
                  </button>
                ) : null}
                {item.status === "completed" && item.jobId ? (
                  <a
                    href={`/api/jobs/${encodeURIComponent(item.jobId)}/download?kind=mp4`}
                    className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/20"
                  >
                    Open / Download
                  </a>
                ) : null}
                <button
                  type="button"
                  disabled={item.status === "processing" || item.status === "extracting"}
                  onClick={() => onRemoveItem(item.id)}
                  className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-brand-muted hover:text-brand-foreground disabled:opacity-40"
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
