"use client";

import { useCallback, useEffect, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { DEFAULT_LOOK, type Look } from "@alice/core/look";
import { formatRetentionCountdown } from "@alice/core/manual";
import { readLocalByokKeys } from "@/lib/byok-local";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { availableArtifactLabels, rendererLabel } from "@/lib/job-artifacts";
import { hasLocalVideoFileForJob } from "@/lib/local-video-store";
import { IconDownload, IconFilm, IconPlay, IconSliders } from "./Icons";
import { LookEditor } from "./LookEditor";

function formatBytes(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = safe / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

function fmtSplitPartDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}m ${String(rem).padStart(2, "0")}s`;
}

type SourceItem = {
  sourceId: string;
  kind: "LINK" | "UPLOAD";
  sourceKind: "VIDEO" | "AUDIO";
  status: string;
  platform: string;
  title: string | null;
  url: string;
  durationSeconds: number | null;
  bytes: number | null;
  errorMessage: string | null;
  updatedAt: string;
};

type HistoryEntry = {
  id: string;
  category: "job" | "voiceover" | "analyzer";
  title: string;
  description: string;
  createdAt: string;
  status?: string;
  mode?: string;
  durationSeconds?: number;
  sizeBytes?: number;
  hasDownload: boolean;
  downloadUrl?: string;
};

type HistoryStorage = {
  usedBytes: number;
  quotaBytes: number;
  projectCount: number;
};

type JobItem = {
  id: string;
  mode: string;
  status: string;
  stage: string | null;
  progress: number;
  isStalled?: boolean;
  sourceName: string | null;
  sourceKind: string;
  sourceSeconds?: number | null;
  outputSeconds?: number | null;
  splitParts?: Array<{ index: number; seconds: number; bytes: number }>;
  lang: string;
  look: unknown;
  renderPath: string | null;
  engine?: string | null;
  hasVideo: boolean;
  hasAudio: boolean;
  hasSrt: boolean;
  hasThumb: boolean;
  hasPostKit: boolean;
  expiresAt: string | null;
  createdAt: string;
};

export function LibraryPanel({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [missingLocalVideoJobIds, setMissingLocalVideoJobIds] = useState<Set<string>>(() => new Set());
  const [historyItems, setHistoryItems] = useState<HistoryEntry[]>([]);
  const [storageInfo, setStorageInfo] = useState<HistoryStorage | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<"all" | "job" | "voiceover" | "analyzer">("all");
  const [historyQuery, setHistoryQuery] = useState("");
  const [historySort, setHistorySort] = useState<"newest" | "oldest" | "name">("newest");
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [resumingJobId, setResumingJobId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState("");
  const [modeFilter, setModeFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyDelete, setBusyDelete] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [rerenderJob, setRerenderJob] = useState<JobItem | null>(null);
  const [rerenderLook, setRerenderLook] = useState<Look>(DEFAULT_LOOK);
  const [rerenderBusy, setRerenderBusy] = useState(false);

  const errMsg = useCallback(
    (code: string, fallback: string) => {
      const m = translate(locale, `errors.${code}`);
      return m.startsWith("errors.") ? fallback : m;
    },
    [locale],
  );

  const loadJobs = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ limit: "100" });
    if (statusFilter) params.set("status", statusFilter);
    if (modeFilter) params.set("mode", modeFilter);

    const [res, srcRes, historyRes] = await Promise.all([
      apiFetch<{ items: JobItem[] }>(`/api/jobs?${params.toString()}`),
      apiFetch<{ sources: SourceItem[] }>("/api/sources/upload"),
      apiFetch<{ items: HistoryEntry[]; storage: HistoryStorage }>("/api/history?limit=200"),
    ]);
    setLoading(false);
    if (res.ok) {
      setJobs(res.data.items);
      const validIds = new Set(res.data.items.map((j) => j.id));
      setSelectedIds((prev) => new Set([...prev].filter((id) => validIds.has(id))));
    } else {
      setErrorText(errMsg(res.error.code, res.error.error));
    }
    if (srcRes.ok) {
      setSources(srcRes.data.sources);
    }
    if (historyRes.ok) {
      setHistoryItems(historyRes.data.items.filter((item) => item.category !== "job"));
      setStorageInfo(historyRes.data.storage);
    }
  }, [errMsg, modeFilter, statusFilter]);

  async function handleResumeJob(job: JobItem) {
    setErrorText(null);
    setResumingJobId(job.id);
    const payload =
      job.mode === "MANUAL" ? { localByokKeys: readLocalByokKeys() } : {};
    const res = await apiFetch<{ job: JobItem }>(
      `/api/jobs/${encodeURIComponent(job.id)}/resume`,
      { method: "POST", body: JSON.stringify(payload) },
    );
    setResumingJobId(null);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    await loadJobs();
  }

  async function handleCancelSource(sourceId: string) {
    setErrorText(null);
    const res = await apiFetch(
      `/api/sources/link/${encodeURIComponent(sourceId)}/cancel`,
      { method: "POST" },
    );
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    await loadJobs();
  }

  async function handleDeleteSource(sourceId: string) {
    setErrorText(null);
    const res = await apiFetch(
      `/api/sources/link/${encodeURIComponent(sourceId)}`,
      { method: "DELETE" },
    );
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setSources((prev) => prev.filter((s) => s.sourceId !== sourceId));
  }

  async function handleDeleteHistoryItem(item: HistoryEntry) {
    setErrorText(null);
    const result = await apiFetch<{ ok: boolean }>(`/api/history/${encodeURIComponent(item.id)}`, { method: "DELETE" });
    if (!result.ok) {
      setErrorText(translate(locale, "history.deleteFailed"));
      return;
    }
    setHistoryItems((previous) => previous.filter((entry) => entry.id !== item.id));
    setStorageInfo((previous) => previous ? ({
      ...previous,
      projectCount: Math.max(0, previous.projectCount - 1),
      usedBytes: Math.max(0, previous.usedBytes - (item.sizeBytes ?? 0)),
    }) : previous);
  }

  async function handleHistoryDownload(item: HistoryEntry) {
    if (!item.downloadUrl) return;
    if (item.category !== "job") {
      window.location.assign(item.downloadUrl);
      return;
    }
    const result = await apiFetch<{ url: string; signedUrl?: string }>(item.downloadUrl);
    if (!result.ok) {
      setErrorText(errMsg(result.error.code, result.error.error));
      return;
    }
    window.location.assign(result.data.signedUrl ?? result.data.url);
  }

  const localVideoProbeIds = jobs.filter((job) => job.sourceKind === "VIDEO").map((job) => job.id).join("|");

  useEffect(() => {
    let active = true;
    const videoJobIds = localVideoProbeIds ? localVideoProbeIds.split("|") : [];
    void Promise.all(videoJobIds.map(async (jobId) => ({ jobId, available: await hasLocalVideoFileForJob(jobId) })))
      .then((results) => {
        if (!active) return;
        setMissingLocalVideoJobIds(new Set(results.filter((result) => !result.available).map((result) => result.jobId)));
      });
    return () => { active = false; };
  }, [localVideoProbeIds]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  async function handleDownload(
    jobId: string,
    kind: "video" | "srt" | "thumb" | "postkit" | "part" | "narration",
    part?: number,
  ) {
    const query =
      kind === "part" && part
        ? `kind=part&part=${encodeURIComponent(String(part))}`
        : `kind=${kind}`;
    const res = await apiFetch<{ url: string }>(
      `/api/jobs/${encodeURIComponent(jobId)}/download-url?${query}`,
    );
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    window.location.assign(res.data.url);
  }

  async function handleDelete(jobId: string) {
    setErrorText(null);
    const res = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(jobId);
      return next;
    });
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  async function handleBulkDeleteSelected() {
    if (selectedIds.size === 0) return;
    setErrorText(null);
    setBusyDelete(true);
    const ids = [...selectedIds];
    const res = await apiFetch<{ ok: boolean; deletedCount: number }>("/api/jobs/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ ids }),
    });
    setBusyDelete(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setSelectedIds(new Set());
    await loadJobs();
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  async function handleCleanFailedCancelled() {
    setErrorText(null);
    setBusyDelete(true);
    const res = await apiFetch<{ ok: boolean; deletedCount: number }>("/api/jobs/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ cleanupFailedCancelled: true }),
    });
    setBusyDelete(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    await loadJobs();
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const normalizedQuery = historyQuery.trim().toLocaleLowerCase();
  const showJobs = categoryFilter === "all" || categoryFilter === "job";
  const visibleJobs = jobs
    .filter((job) => !normalizedQuery || `${job.sourceName ?? ""} ${job.id} ${job.mode} ${job.status}`.toLocaleLowerCase().includes(normalizedQuery))
    .sort((a, b) => historySort === "name"
      ? (a.sourceName ?? a.id).localeCompare(b.sourceName ?? b.id)
      : historySort === "oldest"
        ? Date.parse(a.createdAt) - Date.parse(b.createdAt)
        : Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const visibleHistoryItems = historyItems
    .filter((item) => categoryFilter === "all" || item.category === categoryFilter)
    .filter((item) => !normalizedQuery || `${item.title} ${item.description}`.toLocaleLowerCase().includes(normalizedQuery))
    .sort((a, b) => historySort === "name"
      ? a.title.localeCompare(b.title)
      : historySort === "oldest"
        ? Date.parse(a.createdAt) - Date.parse(b.createdAt)
        : Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const allSelected = visibleJobs.length > 0 && visibleJobs.every((job) => selectedIds.has(job.id));
  const hasVisibleHistory = visibleHistoryItems.length > 0;
  const historyEmptyForFilter = !loading && (
    (categoryFilter === "job" && visibleJobs.length === 0) ||
    (categoryFilter !== "job" && categoryFilter !== "all" && !hasVisibleHistory) ||
    (categoryFilter === "all" && visibleJobs.length === 0 && !hasVisibleHistory)
  );
  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleJobs.map((j) => j.id)));
    }
  }

  async function handleApplyRerender() {
    if (!rerenderJob) return;
    setErrorText(null);
    setRerenderBusy(true);
    const res = await apiFetch<{ job: JobItem }>(
      `/api/jobs/${encodeURIComponent(rerenderJob.id)}/rerender`,
      {
        method: "POST",
        body: JSON.stringify({ look: rerenderLook, async: true }),
      },
    );
    setRerenderBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setRerenderJob(null);
    await loadJobs();
  }

  const hasFailedOrCancelled = visibleJobs.some(
    (j) => j.status === "FAILED" || j.status === "CANCELLED" || j.status === "EXPIRED",
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t["library.title"]}</h1>
          <p className="text-xs text-brand-muted">{t["library.subtitle"]}</p>
        </div>
        <div className="flex items-center gap-2">
          <a href="/studio" className="studio-btn-primary !text-xs">
            + {t["nav.studio"]}
          </a>
          <a href="/usage" className="studio-btn-secondary !text-xs">
            {t["usage.title"]} →
          </a>
        </div>
      </div>

      {storageInfo ? (
        <section className="studio-card space-y-2.5 p-3.5" aria-label={t["history.storageTitle"]}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--alice-fg)]">{t["history.storageTitle"]}</h2>
            <span className="text-xs text-[var(--alice-muted)]">{translate(locale, "history.storageCount", { count: storageInfo.projectCount })}</span>
          </div>
          <p className="text-xs leading-relaxed text-[var(--alice-muted)]">
            {translate(locale, "history.storageUsed", { used: formatBytes(storageInfo.usedBytes), total: formatBytes(storageInfo.quotaBytes) })}
          </p>
          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--alice-surface-raised)]">
            <div className="h-full rounded-full bg-[var(--alice-primary)]" style={{ width: `${Math.min(100, storageInfo.quotaBytes > 0 ? (storageInfo.usedBytes / storageInfo.quotaBytes) * 100 : 0)}%` }} />
          </div>
        </section>
      ) : null}

      {errorText ? (
        <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          {errorText}
        </div>
      ) : null}

      <div className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-[var(--alice-muted)]">
            <span>{t["history.categoryLabel"]}</span>
            <select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value as typeof categoryFilter)} className="studio-input !w-auto !py-1 !text-xs whitespace-nowrap leading-relaxed">
              <option value="all">{t["history.categoryAll"]}</option>
              <option value="job">{t["history.categoryJobs"]}</option>
              <option value="voiceover">{t["history.categoryVoiceovers"]}</option>
              <option value="analyzer">{t["history.categoryAnalyzers"]}</option>
            </select>
          </label>
          <label className="min-w-[min(100%,14rem)] flex-1 space-y-1 text-xs text-[var(--alice-muted)]">
            <span className="sr-only">{t["history.searchLabel"]}</span>
            <input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder={t["history.searchPlaceholder"]} className="studio-input !py-1.5 !text-xs leading-relaxed" />
          </label>
          <label className="flex items-center gap-2 text-xs text-[var(--alice-muted)]">
            <span>{t["history.sortLabel"]}</span>
            <select value={historySort} onChange={(event) => setHistorySort(event.target.value as typeof historySort)} className="studio-input !w-auto !py-1 !text-xs whitespace-nowrap leading-relaxed">
              <option value="newest">{t["history.sortNewest"]}</option>
              <option value="oldest">{t["history.sortOldest"]}</option>
              <option value="name">{t["history.sortName"]}</option>
            </select>
          </label>
          {showJobs && visibleJobs.length > 0 ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-brand-muted">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
                className="h-4 w-4 accent-rose-500"
              />
              <span>{t["library.selectAll"]}</span>
            </label>
          ) : null}

          {showJobs ? (
            <>
              <label className="flex items-center gap-2 text-xs text-[var(--alice-muted)]">
                <span>{t["library.filterStatus"]}</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="studio-input !w-auto !py-1 !text-xs"
                >
                  <option value="">{t["library.all"]}</option>
                  <option value="DONE">{t["job.status.DONE"]}</option>
                  <option value="RUNNING">{t["job.status.RUNNING"]}</option>
                  <option value="AWAITING_TRANSLATION">{t["job.status.AWAITING_TRANSLATION"]}</option>
                  <option value="AWAITING_REVIEW">{t["job.status.AWAITING_REVIEW"]}</option>
                  <option value="AWAITING_BROWSER_RENDER">{t["job.status.AWAITING_BROWSER_RENDER"]}</option>
                  <option value="FAILED">{t["job.status.FAILED"]}</option>
                  <option value="CANCELLED">{t["job.status.CANCELLED"]}</option>
                  <option value="EXPIRED">{t["job.status.EXPIRED"]}</option>
                </select>
              </label>

              <label className="flex items-center gap-2 text-xs text-[var(--alice-muted)]">
                <span>{t["library.filterMode"]}</span>
                <select
                  value={modeFilter}
                  onChange={(e) => setModeFilter(e.target.value)}
                  className="studio-input !w-auto !py-1 !text-xs"
                >
                  <option value="">{t["library.all"]}</option>
                  <option value="AI">AI</option>
                  <option value="PRO">PRO</option>
                  <option value="DUBBING">DUBBING</option>
                  <option value="SUBTITLE">SUBTITLE</option>
                  <option value="MANUAL">MANUAL</option>
                </select>
              </label>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showJobs && selectedIds.size > 0 ? (
            <button
              type="button"
              disabled={busyDelete}
              onClick={() => void handleBulkDeleteSelected()}
              className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15 disabled:opacity-50"
            >
              {translate(locale, "library.deleteSelected", { count: selectedIds.size })}
            </button>
          ) : null}
          {hasFailedOrCancelled ? (
            <button
              type="button"
              disabled={busyDelete}
              onClick={() => void handleCleanFailedCancelled()}
              className="rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-brand-muted hover:border-[var(--alice-primary)]/40 hover:text-[var(--alice-link)] disabled:opacity-50"
            >
              {t["library.cleanFailed"]}
            </button>
          ) : null}
        </div>
      </div>

      {rerenderJob ? (
        <section className="studio-card space-y-4 border-[var(--alice-primary)]/40 p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">
              {t["studio.rerenderTitle"]} — {rerenderJob.sourceName ?? rerenderJob.id}
            </h2>
            <button
              type="button"
              onClick={() => setRerenderJob(null)}
              className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
            >
              {t["common.close"]}
            </button>
          </div>
          <LookEditor
            locale={locale}
            lang={(rerenderJob.lang as "my" | "en") || "my"}
            look={rerenderLook}
            onChange={setRerenderLook}
            compact
          />
          <button
            type="button"
            disabled={rerenderBusy}
            onClick={() => void handleApplyRerender()}
            className="studio-btn-primary"
          >
            {rerenderBusy ? t["studio.rerendering"] : t["studio.applyRerender"]}
          </button>
        </section>
      ) : null}

      {sources.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-muted">
            {t["library.sourcesTitle"]}
          </h2>
          <div className="space-y-2.5">
            {sources.map((src) => {
              const badgeClass =
                src.status === "READY"
                  ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                  : src.status === "DOWNLOADING" || src.status === "UPLOADING"
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]";
              return (
                <div
                  key={src.sourceId}
                  className="studio-card flex flex-wrap items-center gap-3 p-4 text-sm"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-brand-muted">
                        {src.platform}
                      </span>
                      <span className="max-w-xs truncate font-medium text-brand-foreground">
                        {src.title || src.url || src.sourceId}
                      </span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}>
                        {src.status}
                      </span>
                      {src.durationSeconds ? (
                        <span className="text-xs text-brand-muted">
                          {Math.round(src.durationSeconds)}s
                        </span>
                      ) : null}
                      {src.bytes ? (
                        <span className="text-xs text-brand-muted">
                          {(src.bytes / (1024 * 1024)).toFixed(1)} MB
                        </span>
                      ) : null}
                    </div>
                    {src.errorMessage ? (
                      <p className="text-xs text-[var(--alice-link)]">{src.errorMessage}</p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {src.status === "READY" ? (
                      <a
                        href={`/studio?source=${encodeURIComponent(src.sourceId)}`}
                        className="studio-btn-primary !px-3 !py-1.5 !text-xs"
                      >
                        <IconPlay className="h-3.5 w-3.5" />
                        {t["library.continueInStudio"]} →
                      </a>
                    ) : null}
                    {src.status === "DOWNLOADING" ? (
                      <button
                        type="button"
                        onClick={() => void handleCancelSource(src.sourceId)}
                        className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20"
                      >
                        {t["studio.linkCancelBtn"]}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void handleDeleteSource(src.sourceId)}
                      className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                    >
                      {t["common.delete"]}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {visibleHistoryItems.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--alice-muted)]">{t["history.creativeProjects"]}</h2>
          <div className="space-y-2">
            {visibleHistoryItems.map((item) => (
              <article key={item.id} className="studio-card flex flex-wrap items-center justify-between gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="alice-accent-chip rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase whitespace-nowrap leading-relaxed">
                      {item.category === "voiceover" ? t["history.categoryVoiceovers"] : t["history.categoryAnalyzers"]}
                    </span>
                    <h3 className="truncate text-sm font-semibold text-[var(--alice-fg)]">{item.title}</h3>
                    {item.durationSeconds ? <span className="text-[11px] text-[var(--alice-muted)]">{fmtSplitPartDuration(item.durationSeconds)}</span> : null}
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--alice-muted)]">{item.description}</p>
                  <p className="mt-1 text-[10px] text-[var(--alice-muted)]">{new Date(item.createdAt).toLocaleString(locale === "my" ? "my-MM" : "en-US")}{item.sizeBytes ? ` · ${formatBytes(item.sizeBytes)}` : ""}</p>
                </div>
                <div className="flex items-center gap-2">
                  {item.hasDownload && item.downloadUrl ? <button type="button" onClick={() => void handleHistoryDownload(item)} className="studio-btn-secondary !px-3 !py-1.5 !text-xs whitespace-nowrap leading-relaxed">{t["history.downloadAction"]}</button> : null}
                  <button type="button" onClick={() => void handleDeleteHistoryItem(item)} className="studio-btn-secondary !px-3 !py-1.5 !text-xs whitespace-nowrap leading-relaxed">{t["common.delete"]}</button>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {loading ? (
        <p className="text-sm text-[var(--alice-muted)]">{t["common.loading"]}</p>
      ) : null}
      {historyEmptyForFilter ? (
        <div className="studio-card p-6 text-center text-sm text-[var(--alice-muted)]">{t["history.noItems"]}</div>
      ) : null}
      {showJobs && visibleJobs.length > 0 ? (
        <div className="space-y-3">
          {visibleJobs.map((job) => {
            const statusLabel = translate(locale, `job.status.${job.status}`);
            const retention = formatRetentionCountdown(job.expiresAt);
            const checked = selectedIds.has(job.id);
            const badgeColor =
              job.status === "DONE"
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                : job.status === "FAILED" || job.status === "EXPIRED"
                  ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                  : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]";

            return (
              <div
                key={job.id}
                className={`studio-card flex flex-wrap items-center gap-3 p-4 text-sm transition ${
                  checked ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15/[0.04]" : ""
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleSelect(job.id)}
                  aria-label={job.sourceName ?? job.id}
                  className="h-4 w-4 shrink-0 accent-rose-500"
                />
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-[var(--alice-link)]">
                  <IconFilm className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-brand-muted">
                      {job.mode}
                    </span>
                    <span className="max-w-xs truncate font-medium text-brand-foreground">
                      {job.sourceName ?? job.id}
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeColor}`}>
                      {statusLabel.startsWith("job.status.") ? job.status : statusLabel}
                    </span>
                    {missingLocalVideoJobIds.has(job.id) ? (
                      <span role="status" className="w-full rounded-lg border border-amber-300/30 bg-amber-400/10 px-2.5 py-1.5 text-[11px] text-amber-100">
                        {t["library.localVideoMissing"]}
                      </span>
                    ) : null}
                    {job.mode === "PRO" && job.sourceSeconds && job.outputSeconds ? (
                      <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[11px] text-[var(--alice-link)]">
                        {Math.round(job.sourceSeconds)}s → {Math.round(job.outputSeconds)}s recap
                      </span>
                    ) : null}
                    {rendererLabel(job.engine, job.renderPath) ? <span data-testid="library-renderer-badge" className="text-[10px] text-brand-muted">{rendererLabel(job.engine, job.renderPath)}</span> : null}
                    {job.hasAudio && job.hasSrt ? (
                      <span data-testid="library-stage-four-ready-badge" className="w-full rounded-lg border border-emerald-300/45 bg-emerald-400/15 px-3 py-1.5 text-[11px] font-bold text-emerald-100">
                        Stage 4 Ready — Open in Editor / Continue
                      </span>
                    ) : null}
                    {job.status === "DONE" ? (
                      <span data-testid="library-artifact-summary" className="w-full text-[11px] text-brand-muted">
                        Available: {availableArtifactLabels({ ...job, splitPartCount: job.splitParts?.length }).join(" · ") || "No downloadable artifacts"}
                      </span>
                    ) : null}
                    {job.expiresAt && job.status === "DONE" ? (
                      <span className="rounded-full bg-[var(--alice-accent)]/20 px-2.5 py-0.5 text-[11px] text-[var(--alice-link)]">
                        {retention.expired
                          ? t["library.expiredLabel"]
                          : translate(locale, "library.deletesIn", { time: retention.formatted })}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {job.status === "FAILED" || job.status === "CANCELLED" || job.isStalled ? (
                    <button
                      type="button"
                      disabled={resumingJobId === job.id}
                      onClick={() => void handleResumeJob(job)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15 disabled:opacity-50"
                    >
                      <IconPlay className="h-3.5 w-3.5" />
                      {resumingJobId === job.id
                        ? t["studio.resumingJob"]
                        : t["studio.resumeFromStoppedBtn"]}
                    </button>
                  ) : null}
                  {job.status === "AWAITING_REVIEW" ? (
                    <a
                      href={`/studio?job=${encodeURIComponent(job.id)}`}
                      className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3 py-1.5 text-xs font-medium text-[var(--alice-link)]"
                    >
                      {t["studio.reviewAction"]} →
                    </a>
                  ) : null}
                  {job.status === "AWAITING_TRANSLATION" ? (
                    <a
                      href={`/manual?job=${encodeURIComponent(job.id)}`}
                      className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-3 py-1.5 text-xs font-medium text-[var(--alice-link)]"
                    >
                      {t["nav.manual"]} →
                    </a>
                  ) : null}
                  {job.hasAudio && job.hasSrt ? (
                    <a data-testid="library-stage-four-ready-action" href={`/studio?jobId=${encodeURIComponent(job.id)}`} className="studio-btn-primary !px-3 !py-1.5 !text-xs">Open in Editor / Continue →</a>
                  ) : null}
                  {job.hasAudio ? (
                    <button type="button" onClick={() => void handleDownload(job.id, "narration")} className="studio-btn-secondary !px-2.5 !py-1.5 !text-xs">Download Narration WAV</button>
                  ) : null}
                  {job.hasVideo ? (
                    <button
                      type="button"
                      onClick={() => void handleDownload(job.id, "video")}
                      className="studio-btn-primary !px-3 !py-1.5 !text-xs"
                    >
                      <IconDownload className="h-3.5 w-3.5" />
                      {t["studio.downloadVideo"]}
                    </button>
                  ) : null}
                  {job.splitParts && job.splitParts.length > 0
                    ? job.splitParts.map((part) => (
                        <button
                          key={part.index}
                          type="button"
                          onClick={() => void handleDownload(job.id, "part", part.index)}
                          className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                        >
                          {translate(locale, "studio.downloadPart", {
                            n: part.index,
                            sec: fmtSplitPartDuration(part.seconds),
                          })}
                        </button>
                      ))
                    : null}
                  {job.hasSrt ? (
                    <button
                      type="button"
                      onClick={() => void handleDownload(job.id, "srt")}
                      className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                    >
                      {t["studio.downloadSrt"]}
                    </button>
                  ) : null}
                  {job.hasThumb ? (
                    <button
                      type="button"
                      onClick={() => void handleDownload(job.id, "thumb")}
                      className="studio-btn-secondary !px-2.5 !py-1.5 !text-xs"
                    >
                      {t["studio.downloadThumb"]}
                    </button>
                  ) : null}
                  {job.hasPostKit ? (
                    <button
                      type="button"
                      onClick={() => void handleDownload(job.id, "postkit")}
                      className="studio-btn-secondary !px-2.5 !py-1.5 !text-xs"
                    >
                      {t["studio.downloadPostKit"]}
                    </button>
                  ) : null}
                  {job.status === "DONE" ? (
                    <button
                      type="button"
                      onClick={() => {
                        setRerenderJob(job);
                        setRerenderLook((job.look as Look) || DEFAULT_LOOK);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                    >
                      <IconSliders className="h-3.5 w-3.5" />
                      {t["studio.rerender"]}
                    </button>
                  ) : null}
                  {job.hasSrt ? (
                    <a
                      href={`/editor?jobId=${encodeURIComponent(job.id)}`}
                      className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/20"
                    >
                      Quick Timeline Editor →
                    </a>
                  ) : null}
                  <a
                    href={`/studio?jobId=${encodeURIComponent(job.id)}`}
                    className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1.5 text-xs font-semibold text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/25"
                  >
                    {t["library.continueInStudio"]}
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleDelete(job.id)}
                    className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1.5 text-xs text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                  >
                    {t["common.delete"]}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
