"use client";

import { useCallback, useEffect, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { DEFAULT_LOOK, type Look } from "@alice/core/look";
import { formatRetentionCountdown } from "@alice/core/manual";
import { readLocalByokKeys } from "@/lib/byok-local";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { IconDownload, IconFilm, IconPlay, IconSliders } from "./Icons";
import { LookEditor } from "./LookEditor";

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
  hasVideo: boolean;
  hasSrt: boolean;
  hasThumb: boolean;
  hasPostKit: boolean;
  expiresAt: string | null;
  createdAt: string;
};

export function LibraryPanel({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [jobs, setJobs] = useState<JobItem[]>([]);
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

    const [res, srcRes] = await Promise.all([
      apiFetch<{ items: JobItem[] }>(`/api/jobs?${params.toString()}`),
      apiFetch<{ sources: SourceItem[] }>("/api/sources/upload"),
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

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  async function handleDownload(
    jobId: string,
    kind: "video" | "srt" | "thumb" | "postkit" | "part",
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

  const allSelected = jobs.length > 0 && selectedIds.size === jobs.length;
  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(jobs.map((j) => j.id)));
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

  const hasFailedOrCancelled = jobs.some(
    (j) => j.status === "FAILED" || j.status === "CANCELLED" || j.status === "EXPIRED",
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t["library.title"]}</h1>
          <p className="text-xs text-white/55">{t["library.subtitle"]}</p>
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

      {errorText ? (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200">
          {errorText}
        </div>
      ) : null}

      <div className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-3">
          {jobs.length > 0 ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-white/85">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
                className="h-4 w-4 accent-rose-500"
              />
              <span>{t["library.selectAll"]}</span>
            </label>
          ) : null}

          <label className="flex items-center gap-2 text-xs text-white/70">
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

          <label className="flex items-center gap-2 text-xs text-white/70">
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
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedIds.size > 0 ? (
            <button
              type="button"
              disabled={busyDelete}
              onClick={() => void handleBulkDeleteSelected()}
              className="rounded-lg border border-rose-500/50 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30 disabled:opacity-50"
            >
              {translate(locale, "library.deleteSelected", { count: selectedIds.size })}
            </button>
          ) : null}
          {hasFailedOrCancelled ? (
            <button
              type="button"
              disabled={busyDelete}
              onClick={() => void handleCleanFailedCancelled()}
              className="rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-white/75 hover:border-rose-500/40 hover:text-rose-200 disabled:opacity-50"
            >
              {t["library.cleanFailed"]}
            </button>
          ) : null}
        </div>
      </div>

      {rerenderJob ? (
        <section className="studio-card space-y-4 border-rose-500/40 p-6">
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
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-white/50">
            {t["library.sourcesTitle"]}
          </h2>
          <div className="space-y-2.5">
            {sources.map((src) => {
              const badgeClass =
                src.status === "READY"
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                  : src.status === "DOWNLOADING" || src.status === "UPLOADING"
                    ? "border-sky-500/35 bg-sky-500/15 text-sky-200"
                    : "border-rose-500/35 bg-rose-500/15 text-rose-200";
              return (
                <div
                  key={src.sourceId}
                  className="studio-card flex flex-wrap items-center gap-3 p-4 text-sm"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-white/80">
                        {src.platform}
                      </span>
                      <span className="max-w-xs truncate font-medium text-white">
                        {src.title || src.url || src.sourceId}
                      </span>
                      <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}>
                        {src.status}
                      </span>
                      {src.durationSeconds ? (
                        <span className="text-xs text-white/55">
                          {Math.round(src.durationSeconds)}s
                        </span>
                      ) : null}
                      {src.bytes ? (
                        <span className="text-xs text-white/55">
                          {(src.bytes / (1024 * 1024)).toFixed(1)} MB
                        </span>
                      ) : null}
                    </div>
                    {src.errorMessage ? (
                      <p className="text-xs text-rose-300">{src.errorMessage}</p>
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
                        className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-500/25"
                      >
                        {t["studio.linkCancelBtn"]}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void handleDeleteSource(src.sourceId)}
                      className="rounded-lg border border-rose-500/30 px-2.5 py-1.5 text-xs text-rose-200 hover:bg-rose-500/15"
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

      {loading ? (
        <p className="text-sm text-white/60">{t["common.loading"]}</p>
      ) : jobs.length === 0 ? (
        <div className="studio-card p-8 text-center text-sm text-white/55">{t["library.empty"]}</div>
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => {
            const statusLabel = translate(locale, `job.status.${job.status}`);
            const retention = formatRetentionCountdown(job.expiresAt);
            const checked = selectedIds.has(job.id);
            const badgeColor =
              job.status === "DONE"
                ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                : job.status === "FAILED" || job.status === "EXPIRED"
                  ? "border-rose-500/35 bg-rose-500/15 text-rose-200"
                  : "border-sky-500/35 bg-sky-500/15 text-sky-200";

            return (
              <div
                key={job.id}
                className={`studio-card flex flex-wrap items-center gap-3 p-4 text-sm transition ${
                  checked ? "border-rose-500/50 bg-rose-500/[0.04]" : ""
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleSelect(job.id)}
                  aria-label={job.sourceName ?? job.id}
                  className="h-4 w-4 shrink-0 accent-rose-500"
                />
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.06] text-rose-300">
                  <IconFilm className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-white/80">
                      {job.mode}
                    </span>
                    <span className="max-w-xs truncate font-medium text-white">
                      {job.sourceName ?? job.id}
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${badgeColor}`}>
                      {statusLabel.startsWith("job.status.") ? job.status : statusLabel}
                    </span>
                    {job.mode === "PRO" && job.sourceSeconds && job.outputSeconds ? (
                      <span className="rounded-full border border-fuchsia-500/35 bg-fuchsia-500/15 px-2 py-0.5 text-[11px] text-fuchsia-200">
                        {Math.round(job.sourceSeconds)}s → {Math.round(job.outputSeconds)}s recap
                      </span>
                    ) : null}
                    {job.expiresAt && job.status === "DONE" ? (
                      <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] text-amber-200">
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
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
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
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200"
                    >
                      {t["studio.reviewAction"]} →
                    </a>
                  ) : null}
                  {job.status === "AWAITING_TRANSLATION" ? (
                    <a
                      href={`/manual?job=${encodeURIComponent(job.id)}`}
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200"
                    >
                      {t["nav.manual"]} →
                    </a>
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
                          className="rounded-lg border border-fuchsia-500/40 bg-fuchsia-500/10 px-2.5 py-1.5 text-xs text-fuchsia-200 hover:bg-fuchsia-500/20"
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
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200 hover:bg-emerald-500/20"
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
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-xs text-sky-200 hover:bg-sky-500/20"
                    >
                      <IconSliders className="h-3.5 w-3.5" />
                      {t["studio.rerender"]}
                    </button>
                  ) : null}
                  <a
                    href={`/studio?job=${encodeURIComponent(job.id)}`}
                    className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs text-white/80 hover:border-rose-400/50 hover:text-white"
                  >
                    {t["studio.openJob"]}
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleDelete(job.id)}
                    className="rounded-lg border border-rose-500/30 px-2.5 py-1.5 text-xs text-rose-200 hover:bg-rose-500/15"
                  >
                    {t["common.delete"]}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
