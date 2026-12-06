"use client";

import { useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import type { Look } from "@alice/core/look";
import {
  mapStageToFiveStageIndex,
  type PipelineLogLine,
} from "@/lib/pipeline-progress";

const PREVIEW_STAGES = [
  { id: "source", label: "Source Ready" },
  { id: "stt", label: "Audio & STT" },
  { id: "script", label: "Burmese Script" },
  { id: "tts", label: "TTS Voiceover" },
  { id: "render", label: "MP4 Render" },
] as const;

export type PreviewJobLike = {
  id: string;
  status: string;
  stage?: string | null;
  progress?: number | null;
  sourceSeconds?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
};

type DragMode =
  | { type: "blur-move"; startY: number; origY: number }
  | { type: "blur-top"; startY: number; origY: number; origH: number }
  | { type: "blur-bottom"; startY: number; origY: number; origH: number }
  | { type: "sub-move"; startY: number; origY: number }
  | null;

export function StudioPreviewStage({
  locale,
  filePreviewUrl,
  previewThumbUrl,
  sourceTab,
  linkUrl,
  movieTitle,
  look,
  onChangeLook,
  activeJob,
  progressPercent,
  clientProgressLogs,
  hideActivityLog = false,
  activeElapsedSec,
  renderStatus,
  onResumeJob,
  resumingJob,
  canPreview8s,
  previewClipUrl,
  previewClipBusy,
  previewClipProgress,
  previewStartSec = 0,
  onChangePreviewStartSec,
  onGeneratePreview8s,
  onClearPreviewClip,
}: {
  locale: Locale;
  filePreviewUrl: string | null;
  previewThumbUrl: string | null;
  sourceTab: "file" | "link";
  linkUrl: string;
  movieTitle: string;
  look: Look;
  onChangeLook: (updater: (prev: Look) => Look) => void;
  activeJob: PreviewJobLike | null;
  progressPercent: number | null;
  clientProgressLogs: PipelineLogLine[];
  hideActivityLog?: boolean;
  activeElapsedSec: number;
  renderStatus?: { label: string; pct: number } | null;
  onResumeJob?: (jobId: string) => void;
  resumingJob?: boolean;
  canPreview8s?: boolean;
  previewClipUrl?: string | null;
  previewClipBusy?: boolean;
  previewClipProgress?: number;
  previewStartSec?: number;
  onChangePreviewStartSec?: (sec: number) => void;
  onGeneratePreview8s?: () => void;
  onClearPreviewClip?: () => void;
}) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [dragMode, setDragMode] = useState<DragMode>(null);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [logsOpen, setLogsOpen] = useState(false);

  const aspectClass =
    look.ratio === "9:16"
      ? "aspect-[9/16] max-h-[380px] lg:max-h-[460px]"
      : look.ratio === "1:1"
        ? "aspect-square max-h-[360px] lg:max-h-[420px]"
        : "aspect-video w-full";

  const subY =
    typeof look.captionStyle?.subtitleYPercent === "number"
      ? look.captionStyle.subtitleYPercent
      : look.captionStyle?.position === "top"
        ? 14
        : look.captionStyle?.position === "middle"
          ? 50
          : 82;

  const blurY = Math.max(0, Math.min(98, look.blurBandY ?? 78));
  const blurH = Math.max(2, Math.min(100 - blurY, look.blurBandHeight ?? 18));

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragMode || !frameRef.current) return;
    const rect = frameRef.current.getBoundingClientRect();
    if (rect.height <= 0) return;
    const deltaPct = ((e.clientY - dragMode.startY) / rect.height) * 100;

    if (dragMode.type === "blur-move") {
      const nextY = Math.round(Math.max(0, Math.min(100 - blurH, dragMode.origY + deltaPct)));
      onChangeLook((prev) => ({ ...prev, blurBandY: nextY }));
    } else if (dragMode.type === "blur-top") {
      const bottom = dragMode.origY + dragMode.origH;
      const nextY = Math.round(Math.max(0, Math.min(bottom - 4, dragMode.origY + deltaPct)));
      const nextH = Math.round(Math.max(4, bottom - nextY));
      onChangeLook((prev) => ({ ...prev, blurBandY: nextY, blurBandHeight: nextH }));
    } else if (dragMode.type === "blur-bottom") {
      const nextH = Math.round(
        Math.max(4, Math.min(100 - dragMode.origY, dragMode.origH + deltaPct)),
      );
      onChangeLook((prev) => ({ ...prev, blurBandHeight: nextH }));
    } else if (dragMode.type === "sub-move") {
      const nextSubY = Math.round(Math.max(8, Math.min(92, dragMode.origY + deltaPct)));
      const nextPos = nextSubY < 33 ? "top" : nextSubY > 66 ? "bottom" : "middle";
      onChangeLook((prev) => ({
        ...prev,
        captionStyle: {
          ...prev.captionStyle,
          subtitleYPercent: nextSubY,
          position: nextPos,
        },
      }));
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragMode) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setDragMode(null);
  }

  const stageIdx = activeJob
    ? mapStageToFiveStageIndex(activeJob.stage ?? null, activeJob.status)
    : -1;
  const pct =
    renderStatus?.pct ??
    activeJob?.progress ??
    progressPercent ??
    0;

  const isStalled =
    activeJob &&
    (activeJob.status === "FAILED" ||
      (activeJob.status === "RUNNING" && activeElapsedSec > 90));

  const hasErrorLog =
    Boolean(activeJob?.errorMessage) ||
    clientProgressLogs.some((l) => l.level === "error");

  return (
    <div
      data-testid="studio-preview-stage"
      className="studio-card flex flex-col gap-3 p-3 sm:p-4"
    >
      {/* Preview Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--alice-border)] pb-2.5 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-brand-foreground">
            {locale === "my" ? "တိုက်ရိုက် အစမ်းကြည့်" : "Interactive Preview"}
          </span>
          <span className="rounded border border-[var(--alice-border)] bg-[var(--alice-surface-raised)] px-1.5 py-0.5 font-mono text-[10px] text-brand-muted">
            {look.ratio}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {previewClipUrl ? (
            <>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-500">
                8s Look Preview
              </span>
              {onClearPreviewClip ? (
                <button
                  type="button"
                  onClick={onClearPreviewClip}
                  className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
                >
                  Back to Source
                </button>
              ) : null}
            </>
          ) : null}
          {onGeneratePreview8s ? (
            <div className="flex items-center gap-1">
              {onChangePreviewStartSec ? (
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={previewStartSec}
                  onChange={(e) => onChangePreviewStartSec(Math.max(0, Number(e.target.value) || 0))}
                  aria-label="Preview start second"
                  title="Start second"
                  className="studio-input w-12 !px-1.5 !py-0.5 text-center font-mono text-[11px]"
                />
              ) : null}
              <button
                type="button"
                data-testid="preview-8s-btn"
                disabled={!canPreview8s || previewClipBusy}
                onClick={onGeneratePreview8s}
                className="studio-btn-primary !px-2.5 !py-1 !text-[11px] disabled:opacity-45"
              >
                {previewClipBusy ? `Rendering ${previewClipProgress ?? 0}%` : "Preview 8s"}
              </button>
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => setShowSafeZone((v) => !v)}
            className={`studio-btn-secondary !px-2.5 !py-1 !text-[11px] ${
              showSafeZone
                ? "!border-[var(--alice-primary)]/50 !bg-[var(--alice-primary)]/15 !text-[var(--alice-link)]"
                : ""
            }`}
          >
            Safe-Zone {showSafeZone ? "On" : "Off"}
          </button>
        </div>
      </div>

      {/* Aspect-Ratio Constrained Canvas (always dark in both Coral Cream & Midnight Crimson) */}
      <div className="alice-media-stage flex items-center justify-center rounded-xl p-2 sm:p-3">
        <div
          ref={frameRef}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`alice-media-stage relative mx-auto overflow-hidden rounded-xl border border-white/15 select-none ${aspectClass}`}
        >
          {previewClipUrl ? (
            <video
              src={previewClipUrl}
              controls
              autoPlay
              playsInline
              className="h-full w-full object-contain"
            />
          ) : filePreviewUrl ? (
            <video
              src={filePreviewUrl}
              poster={previewThumbUrl ?? undefined}
              controls
              playsInline
              className="h-full w-full object-contain"
            />
          ) : previewThumbUrl ? (
            <img
              src={previewThumbUrl}
              alt={movieTitle || "Preview"}
              className="h-full w-full object-contain"
            />
          ) : (
            <div className="flex h-full min-h-[200px] w-full flex-col items-center justify-center gap-2 p-6 text-center">
              <span className="rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[11px] font-medium text-zinc-200">
                {sourceTab === "link" && linkUrl
                  ? "Link Source Ready"
                  : "Upload or Paste Link"}
              </span>
              <p className="max-w-xs truncate text-xs text-zinc-300">
                {movieTitle || (sourceTab === "link" && linkUrl ? linkUrl : "Drag blur band & Burmese subtitle here")}
              </p>
            </div>
          )}

          {/* Protective Media Scrim */}
          <div
            aria-hidden="true"
            className="alice-media-scrim pointer-events-none absolute inset-0"
          />

          {/* Safe-Zone Guide */}
          {showSafeZone ? (
            <div className="pointer-events-none absolute inset-[6%] rounded-lg border border-dashed border-white/25" />
          ) : null}

          {/* Draggable & Resizable Source Blur Band */}
          {look.blurSourceSubs ? (
            <div
              data-testid="preview-blur-band"
              style={{ top: `${blurY}%`, height: `${blurH}%` }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                setDragMode({ type: "blur-move", startY: e.clientY, origY: blurY });
              }}
              className="touch-none absolute inset-x-0 z-10 cursor-ns-resize border-y border-amber-400/80 bg-amber-400/20 backdrop-blur-sm"
            >
              {/* Top resize handle */}
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDragMode({
                    type: "blur-top",
                    startY: e.clientY,
                    origY: blurY,
                    origH: blurH,
                  });
                }}
                className="touch-none absolute inset-x-0 -top-1.5 h-3 cursor-n-resize"
              />
              <div className="flex h-full items-center justify-center">
                <span className="rounded bg-black/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                  Blur Y: {blurY}% · H: {blurH}%
                </span>
              </div>
              {/* Bottom resize handle */}
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDragMode({
                    type: "blur-bottom",
                    startY: e.clientY,
                    origY: blurY,
                    origH: blurH,
                  });
                }}
                className="touch-none absolute inset-x-0 -bottom-1.5 h-3 cursor-s-resize"
              />
            </div>
          ) : null}

          {/* Draggable Burmese Subtitle Overlay */}
          <div
            data-testid="preview-subtitle-overlay"
            style={{ top: `${subY}%`, transform: "translateY(-50%)" }}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragMode({ type: "sub-move", startY: e.clientY, origY: subY });
            }}
            className="touch-none absolute inset-x-3 z-20 flex cursor-ns-resize justify-center sm:inset-x-4"
          >
            <div
              style={{
                color: look.captionStyle?.color || "#FFFFFF",
                fontSize: `${Math.max(12, Math.min(24, Math.round(16 * ((look.captionStyle?.size ?? 100) / 100))))}px`,
                textShadow: `0 1px 3px ${look.captionStyle?.strokeColor || "#000000"}`,
              }}
              className={`alice-media-caption w-full rounded-full px-4 py-1.5 text-center font-medium leading-[1.65] ${
                look.captionStyle?.boxBg ? "ring-1 ring-white/20" : ""
              }`}
            >
              မြန်မာစာတန်း နမူနာ — နေရာကို ဆွဲရွှေ့နိုင်ပါသည်
            </div>
          </div>
        </div>
      </div>

      {/* Compact 5-Stage Progress Strip */}
      <div className="studio-subcard space-y-2 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-brand-foreground">
            {renderStatus?.label ??
              (activeJob
                ? `Pipeline: ${activeJob.status}`
                : "Ready to process")}
          </span>
          <span className="font-mono text-[11px] text-[var(--alice-link)]">
            {Math.round(pct)}%
            {activeElapsedSec > 0 ? ` · ${activeElapsedSec}s` : ""}
          </span>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--alice-border)]">
          <div
            className="h-full rounded-full bg-[var(--alice-primary)] transition-all duration-300"
            style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
          />
        </div>

        <div className="grid grid-cols-5 gap-1 pt-1 text-[10px]">
          {PREVIEW_STAGES.map((st, idx) => {
            const done = stageIdx > idx || activeJob?.status === "DONE";
            const current = stageIdx === idx && activeJob?.status !== "DONE";
            return (
              <div
                key={st.id}
                className={`truncate rounded border px-1.5 py-1 text-center ${
                  done
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-500"
                    : current
                      ? "border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                      : "border-[var(--alice-border)] bg-[var(--alice-surface-raised)] text-brand-muted"
                }`}
              >
                {idx + 1}. {st.label}
              </div>
            );
          })}
        </div>

        {isStalled && activeJob && onResumeJob ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-[11px] text-brand-foreground">
            <span>
              {activeJob.errorMessage || "Job stalled or failed. Resume from last checkpoint."}
            </span>
            <button
              type="button"
              disabled={resumingJob}
              onClick={() => onResumeJob(activeJob.id)}
              className="studio-btn-secondary !border-amber-500/50 !px-2.5 !py-1 !text-[11px]"
            >
              {resumingJob ? "Resuming…" : "Resume / Retry Stage"}
            </button>
          </div>
        ) : null}
      </div>

      {!hideActivityLog ? (
        <div className="studio-subcard overflow-hidden text-xs">
          <button
            type="button"
            onClick={() => setLogsOpen((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium text-brand-muted hover:text-brand-foreground"
          >
            <span>Activity log ({clientProgressLogs.length})</span>
            <span>{logsOpen || hasErrorLog ? "▲" : "▼"}</span>
          </button>
          {logsOpen || hasErrorLog ? (
            <div className="max-h-40 space-y-1 overflow-y-auto border-t border-[var(--alice-border)] p-2.5 font-mono text-[11px]">
              {clientProgressLogs.length === 0 ? (
                <div className="text-brand-muted">No activity yet.</div>
              ) : (
                clientProgressLogs.slice(-20).map((log) => (
                  <div
                    key={log.id}
                    className={
                      log.level === "error"
                        ? "text-rose-500"
                        : log.level === "ok"
                          ? "text-emerald-500"
                          : "text-brand-muted"
                    }
                  >
                    [{log.stage}] {log.message}
                  </div>
                ))
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}