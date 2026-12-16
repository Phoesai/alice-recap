"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { dictionary } from "@/lib/i18n";
import {
  computeOverallProgressPct,
  computePipelineEta,
  formatClockMmSs,
  formatLogTimestamp,
  resolveFiveStageStates,
  type PipelineLogLine,
} from "@/lib/pipeline-progress";
import { IconAlert, IconCheck, IconChevronDown, IconSparkles } from "./Icons";

const DEFAULT_EXTERNAL_EDITOR_URL = "https://www.capcut.com/editor";
const EXTERNAL_EDITOR_STORAGE_KEY = "alice_external_web_editor_url";

function validExternalEditorUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export type PipelineProgressPanelProps = {
  locale: Locale;
  jobTitle?: string | null;
  jobId?: string | null;
  status?: string | null;
  stage?: string | null;
  progress?: number | null;
  sourceSeconds?: number | null;
  uploadPercent?: number | null;
  browserRenderLabel?: string | null;
  browserRenderPct?: number | null;
  submitting?: boolean;
  preparing?: boolean;
  processingActive?: boolean;
  uploading?: boolean;
  extracting?: boolean;
  isStalled?: boolean;
  elapsedSec?: number;
  serverEtaSeconds?: number | null;
  logs?: PipelineLogLine[];
  errorDiagnostic?: string | null;
  onDismiss?: () => void;
  onResume?: () => void;
  onPause?: () => void;
  onRetryRender?: (engine: "webcodecs" | "wasm") => void;
  onReattachVideo?: (file: File) => void;
  showVideoReattach?: boolean;
  renderEngine?: string | null;
  stage4AssetsReady?: boolean;
  hasNarration?: boolean;
  hasSubtitles?: boolean;
  hasScript?: boolean;
  onDownloadAsset?: (kind: "narration" | "srt" | "script") => void;
  controlBusy?: boolean;
};

export function PipelineProgressPanel({
  locale,
  jobTitle,
  jobId,
  status,
  stage,
  progress,
  sourceSeconds,
  uploadPercent,
  browserRenderLabel,
  browserRenderPct,
  submitting = false,
  preparing = false,
  processingActive = false,
  uploading = false,
  extracting = false,
  isStalled = false,
  elapsedSec = 0,
  serverEtaSeconds = null,
  logs = [],
  errorDiagnostic,
  onDismiss,
  onResume,
  onPause,
  onRetryRender,
  onReattachVideo,
  showVideoReattach = false,
  renderEngine,
  stage4AssetsReady = false,
  hasNarration = false,
  hasSubtitles = false,
  hasScript = false,
  onDownloadAsset,
  controlBusy = false,
}: PipelineProgressPanelProps) {
  const t = dictionary(locale);
  const [logsCopied, setLogsCopied] = useState(false);
  const [externalEditorUrl, setExternalEditorUrl] = useState(DEFAULT_EXTERNAL_EDITOR_URL);
  const [externalEditorUrlDraft, setExternalEditorUrlDraft] = useState(DEFAULT_EXTERNAL_EDITOR_URL);
  const [externalEditorUrlError, setExternalEditorUrlError] = useState("");
  const activeRenderEngine = (renderEngine || "auto").toLowerCase();
  const [selectedRenderEngine, setSelectedRenderEngine] = useState<"webcodecs" | "wasm">(
    activeRenderEngine.includes("wasm") ? "wasm" : "webcodecs",
  );
  useEffect(() => {
    if (activeRenderEngine.includes("wasm")) setSelectedRenderEngine("wasm");
    else if (activeRenderEngine.includes("webcodecs") || activeRenderEngine.includes("hardware") || activeRenderEngine.includes("browser-hw")) setSelectedRenderEngine("webcodecs");
  }, [activeRenderEngine]);
  useEffect(() => {
    try {
      const savedUrl = window.localStorage.getItem(EXTERNAL_EDITOR_STORAGE_KEY);
      const validUrl = savedUrl ? validExternalEditorUrl(savedUrl) : null;
      if (validUrl) {
        setExternalEditorUrl(validUrl);
        setExternalEditorUrlDraft(validUrl);
      }
    } catch {
      // localStorage may be unavailable in private or restricted browsing contexts.
    }
  }, []);

  function saveExternalEditorUrl() {
    const validUrl = validExternalEditorUrl(externalEditorUrlDraft);
    if (!validUrl) {
      setExternalEditorUrlError("Enter a valid HTTPS editor URL.");
      return;
    }
    setExternalEditorUrl(validUrl);
    setExternalEditorUrlDraft(validUrl);
    setExternalEditorUrlError("");
    try {
      window.localStorage.setItem(EXTERNAL_EDITOR_STORAGE_KEY, validUrl);
    } catch {
      setExternalEditorUrlError("The URL is set for this session but could not be saved in this browser.");
    }
  }

  function openExternalEditor() {
    const url = validExternalEditorUrl(externalEditorUrl);
    if (url) window.open(url, "alice_external_web_editor");
  }

  const logViewportRef = useRef<HTMLDivElement | null>(null);
  const progressSamplesRef = useRef<{ key: string; lastPct: number; transitions: number } | null>(null);
  const [progressTransitions, setProgressTransitions] = useState(0);

  const normalizedStatus = (status ?? "").trim().toUpperCase();
  const isErrorState =
    normalizedStatus === "FAILED" ||
    normalizedStatus === "CANCELLED" ||
    normalizedStatus === "EXPIRED" ||
    Boolean(isStalled);
  const isDone = normalizedStatus === "DONE";
  const isStageFiveRender = normalizedStatus === "AWAITING_BROWSER_RENDER" || (stage ?? "").trim().toLowerCase() === "render";
  const isPaused =
    normalizedStatus === "AWAITING_REVIEW" ||
    normalizedStatus === "AWAITING_TRANSLATION" ||
    normalizedStatus === "PAUSED";

  const [tickSec, setTickSec] = useState(0);
  useEffect(() => {
    setTickSec(elapsedSec);
  }, [elapsedSec]);

  useEffect(() => {
    if (isDone || isErrorState || isPaused) return;
    const id = setInterval(() => {
      setTickSec((s) => s + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [isDone, isErrorState, isPaused]);

  const effectiveElapsedSec = Math.max(elapsedSec, tickSec);

  const progressPct = useMemo(
    () =>
      computeOverallProgressPct({
        jobStatus: status,
        jobProgress: progress,
        uploadPercent,
        browserRenderPct,
        submitting,
        uploading,
        extracting,
      }),
    [
      status,
      progress,
      uploadPercent,
      browserRenderPct,
      submitting,
      uploading,
      extracting,
    ],
  );

  const effectiveStage = useMemo(() => {
    if (stage) return stage;
    if (uploading || extracting || submitting || preparing) return "upload";
    return null;
  }, [stage, uploading, extracting, submitting, preparing]);

  const progressSampleKey = jobId ?? jobTitle ?? "pipeline";
  useEffect(() => {
    const previous = progressSamplesRef.current;
    if (!previous || previous.key !== progressSampleKey) {
      progressSamplesRef.current = {
        key: progressSampleKey,
        lastPct: progressPct,
        transitions: 0,
      };
      setProgressTransitions(0);
      return;
    }
    if (progressPct > previous.lastPct) {
      const transitions = previous.transitions + 1;
      progressSamplesRef.current = { key: progressSampleKey, lastPct: progressPct, transitions };
      setProgressTransitions(transitions);
    }
  }, [progressPct, progressSampleKey]);
  const observedProgressTransitions =
    progressSamplesRef.current?.key === progressSampleKey
      ? progressTransitions
      : 0;

  const fiveStages = useMemo(
    () =>
      resolveFiveStageStates({
        stage: effectiveStage,
        status: status ?? (submitting || uploading || extracting || preparing ? "RUNNING" : undefined),
      }),
    [effectiveStage, status, submitting, uploading, extracting, preparing],
  );

  const eta = useMemo(
    () =>
      computePipelineEta({
        progressPct,
        elapsedSec: effectiveElapsedSec,
        sourceSeconds,
        status: status ?? (submitting || uploading || extracting || preparing ? "RUNNING" : undefined),
        progressTransitions: observedProgressTransitions,
      }),
    [progressPct, effectiveElapsedSec, sourceSeconds, status, submitting, uploading, extracting, preparing, observedProgressTransitions],
  );

  useEffect(() => {
    if (logViewportRef.current) {
      logViewportRef.current.scrollTop = logViewportRef.current.scrollHeight;
    }
  }, [logs]);

  const stageStatusLabel = useMemo(() => {
    if (normalizedStatus === "DONE") return t["studio.progressEtaDone"];
    if (browserRenderLabel && normalizedStatus === "AWAITING_BROWSER_RENDER") {
      return browserRenderLabel;
    }
    if (preparing) return "Preparing source…";
    if (effectiveStage) {
      const key = `studio.stage.${effectiveStage}` as keyof typeof t;
      const val = t[key];
      if (typeof val === "string") return val;
    }
    if (uploading) return t["studio.stage.upload"];
    if (extracting) return t["studio.extractingAudio"];
    if (submitting) return t["studio.startingPipeline"];
    if (normalizedStatus === "QUEUED" || normalizedStatus === "RUNNING") return t["studio.startingPipeline"];
    return t["studio.progressPanelTitle"];
  }, [
    browserRenderLabel,
    effectiveStage,
    extracting,
    normalizedStatus,
    preparing,
    submitting,
    t,
    uploading,
  ]);

  const etaText = useMemo(() => {
    if (eta.statusKind === "starting") return stageStatusLabel;
    if (eta.statusKind === "done") return t["studio.progressEtaDone"];
    if (eta.statusKind === "paused") return t["studio.progressEtaPaused"];
    if (eta.statusKind === "error") return t["studio.progressEtaUnavailable"];
    const etaFormatted =
      typeof serverEtaSeconds === "number" &&
      Number.isFinite(serverEtaSeconds) &&
      serverEtaSeconds > 0
        ? formatClockMmSs(serverEtaSeconds)
        : eta.formattedMmSs;
    return `${t["studio.progressEtaLabel"]} ~Est. ${etaFormatted}`;
  }, [eta, serverEtaSeconds, stageStatusLabel, t]);

  async function handleCopyLogs() {
    const lines = logs.map(
      (line) => `[${formatLogTimestamp(line.at)}] [${line.level.toUpperCase()}] [${line.stage}] ${line.message}`,
    );
    if (errorDiagnostic) {
      lines.push(`[diagnostic] ${errorDiagnostic}`);
    }
    const payload = lines.join("\n") || t["studio.progressLogsEmpty"];
    let copied = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload);
        copied = true;
      }
    } catch {
      // Fallback below when clipboard API is blocked
    }
    if (!copied && typeof document !== "undefined") {
      try {
        const ta = document.createElement("textarea");
        ta.value = payload;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setLogsCopied(true);
      setTimeout(() => setLogsCopied(false), 2500);
    }
  }

  return (
    <div
      data-testid="pipeline-progress-panel"
      data-pipeline-status={isErrorState ? "error" : isDone ? "done" : "running"}
      className={`studio-subcard min-w-0 max-w-full space-y-4 overflow-x-clip p-3 sm:p-5 ${
        isErrorState
          ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15/[0.06]"
          : isDone
            ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15/[0.05]"
            : "border-[var(--alice-primary)]/40 bg-gradient-to-br from-rose-500/[0.06] via-black/40 to-fuchsia-500/[0.06]"
      }`}
    >
      {/* Top Bar: Title, Percentage & Timers */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <IconSparkles
              className={`h-4 w-4 shrink-0 ${
                isErrorState
                  ? "text-[var(--alice-link)]"
                  : isDone
                    ? "text-[var(--alice-link)]"
                    : "animate-pulse text-[var(--alice-link)]"
              }`}
            />
            <h3 className="text-sm font-semibold text-brand-foreground">
              {t["studio.progressPanelTitle"]}
            </h3>
            {jobTitle ? (
              <span className="max-w-[240px] truncate rounded-full border border-white/15 bg-white/[0.05] px-2 py-0.5 text-[11px] text-brand-muted">
                {jobTitle}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-brand-muted">{stageStatusLabel}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="pipeline-elapsed-badge"
            className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1 text-[11px] font-medium tabular-nums text-brand-muted"
          >
            {t["studio.progressElapsedLabel"]} {formatClockMmSs(effectiveElapsedSec)}
          </span>
          <span
            data-testid="pipeline-eta-badge"
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium tabular-nums ${
              isErrorState
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                : isDone
                  ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                  : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
            }`}
          >
            {etaText}
          </span>
          <span
            data-testid="pipeline-progress-pct"
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold tabular-nums ${
              isErrorState
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                : isDone
                  ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                  : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
            }`}
          >
            {progressPct}%
          </span>
          {onDismiss && (isDone || isErrorState) ? (
            <button
              type="button"
              onClick={onDismiss}
              className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-brand-muted hover:text-brand-foreground"
              aria-label={t["common.close"]}
            >
              ×
            </button>
          ) : null}
        </div>
        {(showVideoReattach || processingActive || ["QUEUED", "RUNNING", "PAUSED", "FAILED", "CANCELLED", "AWAITING_BROWSER_RENDER"].includes(normalizedStatus)) && (
          <div data-testid="pipeline-header-controls" className="flex w-full flex-wrap items-center gap-2 border-t border-white/10 pt-3">
            <button
              type="button"
              disabled={!onPause || controlBusy || isDone || ["PAUSED", "FAILED", "CANCELLED", "EXPIRED"].includes(normalizedStatus)}
              onClick={onPause}
              className="min-h-11 rounded-lg border border-white/20 bg-white/5 px-3 py-2 text-xs font-semibold text-brand-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >Pause / Stop</button>
            <button
              type="button"
              disabled={!onResume || controlBusy || !(["PAUSED", "FAILED", "CANCELLED"].includes(normalizedStatus) || isStalled)}
              onClick={onResume}
              className="min-h-11 rounded-lg border border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 px-3 py-2 text-xs font-semibold text-brand-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >Restart / Resume</button>
            <div className="flex w-full flex-wrap items-center gap-2 text-xs sm:ml-auto sm:w-auto">
              <span className="text-[11px] text-brand-muted">Render engine</span>
              <div role="group" aria-label="Browser render engine" className="inline-flex max-w-full flex-wrap rounded-lg border border-white/15 bg-black/20 p-0.5">
                {([["webcodecs", "Browser Hardware (WebCodecs)"], ["wasm", "Browser WASM (ffmpeg.wasm)"]] as const).map(([engine, label]) => (
                  <button key={engine} type="button" aria-pressed={selectedRenderEngine === engine} onClick={() => setSelectedRenderEngine(engine)} className={`rounded-md px-2.5 py-1.5 font-semibold transition ${selectedRenderEngine === engine ? "bg-[var(--alice-primary)]/25 text-brand-foreground ring-1 ring-[var(--alice-primary)]/50" : "text-brand-muted hover:text-brand-foreground"}`}>{label}</button>
                ))}
              </div>
              <button
                type="button"
                disabled={!onRetryRender || controlBusy || !isStageFiveRender || isDone}
                onClick={() => onRetryRender?.(selectedRenderEngine)}
                className="rounded-lg border border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 px-3 py-1.5 font-semibold text-brand-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >Retry Render</button>
              {showVideoReattach && jobId && onReattachVideo ? (
                <>
                  <label data-testid="stage-five-video-reattach" className="inline-flex cursor-pointer items-center rounded-lg border-2 border-amber-300/70 bg-amber-400/15 px-3 py-1.5 font-bold text-brand-foreground shadow-sm hover:bg-amber-300/25">
                    Re-attach Original Video (.mp4) &amp; Render
                    <input type="file" accept="video/mp4,.mp4" className="sr-only" onChange={(event) => {
                      const selected = event.target.files?.[0] ?? null;
                      if (selected) onReattachVideo(selected);
                      event.currentTarget.value = "";
                    }} />
                  </label>
                  <span className="basis-full text-[11px] text-brand-muted">Stages 1–4 will not run again.</span>
                </>
              ) : null}
              {!isStageFiveRender ? <span className="text-[11px] text-brand-muted">Available during Stage 5 MP4 Render</span> : null}
            </div>
          </div>
        )}
      </div>

      {["QUEUED", "RUNNING", "AWAITING_BROWSER_RENDER"].includes(normalizedStatus) ? (
        <aside data-testid="background-processing-safe-notice" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--alice-accent)]/60 bg-[var(--alice-accent)]/15 px-4 py-3 text-brand-foreground shadow-[0_0_24px_rgba(250,204,21,0.08)]">
          <p className="max-w-3xl text-xs font-medium leading-relaxed">Long scripts &amp; voiceovers continue safely in the background — you can open Library anytime to resume or download.</p>
          <a href="/library" className="shrink-0 rounded-lg border border-[var(--alice-accent)]/70 bg-black/35 px-3 py-2 text-xs font-bold text-[var(--alice-link)] hover:bg-black/50">Open Library →</a>
        </aside>
      ) : null}

      {stage4AssetsReady && jobId ? (
        <section
          data-testid="stage-four-assets-action-bar"
          aria-label="Ready Assets & Quick Edit"
          className="rounded-xl border border-emerald-400/35 bg-emerald-500/[0.07] p-3 sm:p-3.5"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-brand-foreground">Ready Assets &amp; Quick Edit</h4>
              <p className="text-[11px] text-brand-muted">Stage 4 assets are ready. MP4 rendering continues independently.</p>
            </div>
            <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">Stage 4 ready</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!hasNarration || !onDownloadAsset} onClick={() => onDownloadAsset?.("narration")} className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-brand-foreground hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45">Download TTS Audio (.wav)</button>
            <button type="button" disabled={!hasSubtitles || !onDownloadAsset} onClick={() => onDownloadAsset?.("srt")} className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-brand-foreground hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45">Download Subtitles (.srt)</button>
            <button type="button" disabled={!hasScript || !onDownloadAsset} onClick={() => onDownloadAsset?.("script")} className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-brand-foreground hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45">Download Script (script.txt)</button>
            <a href={`/editor?jobId=${encodeURIComponent(jobId)}`} className="rounded-lg border border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 px-3 py-2 text-xs font-semibold text-brand-foreground hover:bg-[var(--alice-primary)]/25">Open in Built-in Quick Editor</a>
            <button type="button" onClick={openExternalEditor} className="rounded-lg border border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 px-3 py-2 text-xs font-semibold text-brand-foreground hover:bg-[var(--alice-primary)]/25">Open Web Video Editor ↗</button>
            <details className="relative">
              <summary className="cursor-pointer list-none rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-brand-muted hover:text-brand-foreground">Editor URL settings</summary>
              <div className="absolute left-0 z-50 mt-2 w-[min(20rem,calc(100vw-3rem))] rounded-xl border border-white/15 bg-[var(--alice-card)] p-3 shadow-xl">
                <label className="block space-y-1 text-xs">
                  <span className="text-brand-muted">Preferred web video editor URL</span>
                  <input type="url" value={externalEditorUrlDraft} onChange={(event) => { setExternalEditorUrlDraft(event.target.value); setExternalEditorUrlError(""); }} placeholder={DEFAULT_EXTERNAL_EDITOR_URL} className="studio-input w-full" />
                </label>
                <p className="mt-1 text-[10px] text-brand-muted">Must use HTTPS. Opens in the same named browser window for reuse.</p>
                {externalEditorUrlError ? <p role="alert" className="mt-1 text-[11px] text-[var(--alice-link)]">{externalEditorUrlError}</p> : null}
                <button type="button" onClick={saveExternalEditorUrl} className="mt-2 rounded-lg border border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs font-semibold text-brand-foreground">Save editor URL</button>
              </div>
            </details>
          </div>
        </section>
      ) : null}

      {/* Determinate Overall Progress Bar (0–100%) */}
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPct}
        aria-label={t["studio.progressPanelTitle"]}
        className="h-2.5 overflow-hidden rounded-full bg-white/10"
      >
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            isErrorState
              ? "bg-gradient-to-r from-rose-600 to-rose-400"
              : isDone
                ? "bg-gradient-to-r from-emerald-500 to-teal-400"
                : "bg-gradient-to-r from-rose-500 via-fuchsia-500 to-sky-400"
          }`}
          style={{ width: `${Math.max(progressPct, isDone ? 100 : 2)}%` }}
        />
      </div>

      {/* 5-Stage Live Step Indicator */}
      <div
        data-testid="pipeline-stage-stepper"
        className="grid grid-cols-1 gap-2 sm:grid-cols-5"
      >
        {fiveStages.map((s) => {
          const badgeStyle =
            s.state === "done"
              ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
              : s.state === "active"
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground ring-1 ring-fuchsia-400/35"
                : s.state === "paused"
                  ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                  : s.state === "error"
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    : "border-white/10 bg-white/[0.03] text-brand-muted";

          return (
            <div
              key={s.id}
              data-stage-id={s.id}
              data-stage-state={s.state}
              className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-[11px] font-medium transition ${badgeStyle}`}
            >
              <span
                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                  s.state === "done"
                    ? "bg-[var(--alice-primary)]/15 text-black"
                    : s.state === "active"
                      ? "animate-pulse bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : s.state === "paused"
                        ? "bg-[var(--alice-accent)]/20 text-black"
                        : s.state === "error"
                          ? "bg-[var(--alice-primary)]/15 text-brand-foreground"
                          : "bg-white/10 text-brand-muted"
                }`}
              >
                {s.state === "done" ? (
                  <IconCheck className="h-3 w-3" />
                ) : s.state === "error" ? (
                  "!"
                ) : (
                  s.index
                )}
              </span>
              <span className="leading-snug">{t[s.labelKey]}</span>
            </div>
          );
        })}
      </div>

      {/* Clear Error / Stall Diagnostics */}
      {isErrorState && (errorDiagnostic || isStalled) ? (
        <div
          data-testid="pipeline-error-diagnostic"
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-xs text-[var(--alice-link)]"
        >
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--alice-link)]" />
          <div className="space-y-0.5">
            <div className="font-semibold text-[var(--alice-link)]">
              {t["studio.progressErrorDiagTitle"]}
            </div>
            <p className="leading-relaxed text-[var(--alice-link)]">
              {errorDiagnostic ||
                "Pipeline job appears stalled. Check logs below or resume from the last completed stage."}
            </p>
            {isStalled && onResume ? (
              <button
                type="button"
                onClick={onResume}
                className="mt-2 rounded-lg border border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/20 px-3 py-1.5 text-xs font-semibold text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/30"
              >
                {t["studio.progressResumeStage"]}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Expandable Timestamped Terminal Log Console */}
      <details
        data-testid="pipeline-log-console"
        open={isErrorState}
        className="overflow-hidden rounded-xl border border-white/10 bg-black/55"
      >
        <summary className="cursor-pointer px-3 py-2 text-[11px] font-medium text-brand-muted">{t["studio.events"]} ({logs.length}) · Activity log</summary>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-3 py-2 text-[11px]">
          <div className="inline-flex items-center gap-1.5 font-medium text-brand-muted" aria-live="polite">
            <IconChevronDown className="h-3.5 w-3.5 rotate-180" />
          </div>

          <button
            type="button"
            data-testid="pipeline-copy-logs-btn"
            onClick={() => void handleCopyLogs()}
            className="rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] font-medium text-brand-muted hover:border-white/30 hover:text-brand-foreground"
          >
            {logsCopied ? t["studio.progressLogsCopied"] : t["studio.progressCopyLogs"]}
          </button>
        </div>

        <div
            ref={logViewportRef}
            className="min-h-[260px] max-h-[480px] space-y-1 overflow-y-auto px-3 py-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words"
          >
            {logs.length === 0 ? (
              <p className="text-brand-muted">{t["studio.progressLogsEmpty"]}</p>
            ) : (
              logs.map((entry) => {
                const lineColor =
                  entry.level === "error"
                    ? "text-[var(--alice-link)]"
                    : entry.level === "warn"
                      ? "text-[var(--alice-link)]"
                      : entry.level === "ok"
                        ? "text-[var(--alice-link)]"
                        : "text-brand-muted";
                return (
                  <div key={entry.id} className={`flex items-start gap-2 ${lineColor}`}>
                    <span className="shrink-0 text-brand-muted">
                      [{formatLogTimestamp(entry.at)}]
                    </span>
                    <span className="shrink-0 rounded bg-white/10 px-1.5 text-[10px] text-brand-muted">
                      {entry.level.toUpperCase()}
                    </span>
                    <span className="shrink-0 rounded bg-white/10 px-1.5 text-[10px] text-brand-muted">
                      {entry.stage}
                    </span>
                    <span className="min-w-0 whitespace-pre-wrap break-words">{entry.message}</span>
                  </div>
                );
              })
            )}
          </div>
        </details>
    </div>
  );
}
