"use client";

import { useCallback, useEffect, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";

type StorageData = {
  usedBytes: number;
  totalBytes: number;
  outputsBytes: number;
  workBytes: number;
  videos: Array<{
    id: string;
    mode: string;
    status: string;
    sourceName: string | null;
    outputBytes: number;
    sourceBytes: number;
    retention: { expired: boolean; formatted: string };
  }>;
};

function fmtMb(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function UsagePanel({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [data, setData] = useState<StorageData | null>(null);
  const [busy, setBusy] = useState(false);
  const [infoText, setInfoText] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<StorageData>("/api/storage");
    if (res.ok) setData(res.data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCleanup() {
    setBusy(true);
    setInfoText(null);
    const res = await apiFetch<{ freedBytes: number; cleanedJobs: number }>("/api/storage/cleanup", {
      method: "POST",
    });
    setBusy(false);
    if (res.ok) {
      setInfoText(
        translate(locale, "usage.cleaned", {
          bytes: Math.round(res.data.freedBytes / 1024),
          count: res.data.cleanedJobs,
        }),
      );
      await load();
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t["usage.title"]}</h1>
          <p className="text-xs text-brand-muted">{t["usage.subtitle"]}</p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCleanup()}
          className="studio-btn-primary !text-xs"
        >
          {busy ? t["common.loading"] : t["usage.cleanupBtn"]}
        </button>
      </div>

      {infoText ? (
        <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          {infoText}
        </div>
      ) : null}

      {data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="studio-card p-5">
              <p className="text-xs text-brand-muted">{t["usage.usedStorage"]}</p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums text-brand-foreground">
                {fmtMb(data.usedBytes)}{" "}
                <span className="text-sm font-normal text-brand-muted">
                  / {Math.round(data.totalBytes / 1024 ** 3)} GB
                </span>
              </p>
            </div>
            <div className="studio-card p-5">
              <p className="text-xs text-brand-muted">{t["usage.outputsStorage"]}</p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                {fmtMb(data.outputsBytes)}
              </p>
            </div>
            <div className="studio-card p-5">
              <p className="text-xs text-brand-muted">{t["usage.sourceStorage"]}</p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                {fmtMb(data.workBytes)}
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            {data.videos.map((v) => (
              <div
                key={v.id}
                className="studio-card flex flex-wrap items-center gap-3 px-4 py-3 text-sm"
              >
                <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-brand-muted">
                  {v.mode}
                </span>
                <span className="max-w-xs truncate font-medium text-brand-foreground">
                  {v.sourceName ?? v.id}
                </span>
                <span className="text-xs tabular-nums text-brand-muted">
                  {fmtMb(v.outputBytes + v.sourceBytes)}
                </span>
                <span className="ml-auto rounded-full bg-[var(--alice-accent)]/20 px-2.5 py-0.5 text-xs text-[var(--alice-link)]">
                  {v.retention.expired
                    ? t["library.expiredLabel"]
                    : translate(locale, "library.deletesIn", { time: v.retention.formatted })}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="text-sm text-brand-muted">{t["common.loading"]}</p>
      )}
    </div>
  );
}
