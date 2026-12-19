"use client";

import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { Locale } from "@alice/core/i18n";
import type { Look } from "@alice/core/look";
import { getTextAnimationCssClass, getTextAnimationCssTiming } from "@/lib/editor/text-animations";
import {
  formatClockMmSs,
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
  outputSeconds?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
};

type DragMode =
  | { type: "blur-move"; startY: number; origY: number }
  | { type: "blur-top"; startY: number; origY: number; origH: number }
  | { type: "blur-bottom"; startY: number; origY: number; origH: number }
  | { type: "sub-move"; startY: number; origY: number }
  | { type: "hook1-move"; startY: number; origY: number }
  | { type: "hook1-size"; startY: number; origSize: number }
  | { type: "hook2-move"; startY: number; origY: number }
  | { type: "hook2-size"; startY: number; origSize: number }
  | { type: "logo"; startX: number; startY: number; origX: number; origY: number }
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
  hideActivityLog = false,
  safeZoneOverlay,
  onSafeZoneOverlayChange,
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
  hideActivityLog?: boolean;
  safeZoneOverlay?: boolean;
  onSafeZoneOverlayChange?: (enabled: boolean) => void;
}) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const backgroundVideoRef = useRef<HTMLVideoElement | null>(null);
  const foregroundVideoRef = useRef<HTMLVideoElement | null>(null);
  const [dragMode, setDragMode] = useState<DragMode>(null);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const safeZoneVisible = safeZoneOverlay ?? showSafeZone;
  const [logsOpen, setLogsOpen] = useState(false);
  const [previewTimeSec, setPreviewTimeSec] = useState(0);
  const animationClass = getTextAnimationCssClass(look.textAnimation);
  const animationStyle = getTextAnimationCssTiming(look.textAnimation, previewTimeSec);

  const seekPreviewToFirstPaint = (event: SyntheticEvent<HTMLVideoElement>) => {
    const video = event.currentTarget;
    if (video.currentTime === 0 && video.duration > 0.2) video.currentTime = 0.1;
  };

  const isPosterBg = look.layout === "fb_poster_bg";
  const isCollage = look.layout === "collage_3stack";
  const isStackLayout = isPosterBg || isCollage;
  const activePreviewVideoSrc = filePreviewUrl || previewClipUrl;
  const posterImageSelected =
    isPosterBg && look.fbPoster.bgMode !== "auto_blur" && Boolean(look.fbPoster.bgImagePath);
  const shouldBlurBackground = isPosterBg
    ? look.fbPoster.bgMode === "auto_blur"
    : isCollage && (look.fbPoster.topFill === "blur_video" || look.fbPoster.bottomFill === "blur_video");
  const backgroundFilter = `blur(${Math.max(0, Math.min(40, look.fbPoster.bgBlur))}px) brightness(${Math.round((1 - Math.max(0, Math.min(0.85, look.fbPoster.bgDim))) * 100)}%)`;
  const aspectClass =
    isStackLayout
      ? "aspect-[9/16] w-full max-w-[270px] max-h-[380px] lg:max-h-[460px]"
      : look.ratio === "9:16"
      ? "aspect-[9/16] w-full max-w-[270px] max-h-[380px] lg:max-h-[460px]"
      : look.ratio === "4:5"
        ? "aspect-[4/5] w-full max-w-[320px] max-h-[400px]"
        : look.ratio === "1:1"
          ? "aspect-square w-full max-w-[360px] max-h-[360px] lg:max-h-[420px]"
          : "aspect-video w-full";

  const blurY = Math.max(0, Math.min(98, look.blurBandY ?? 78));
  const blurH = Math.max(2, Math.min(100 - blurY, look.blurBandHeight ?? 18));
  const configuredSubY =
    typeof look.captionStyle?.verticalPct === "number"
      ? look.captionStyle.verticalPct
      : typeof look.captionStyle?.subtitleYPercent === "number"
        ? look.captionStyle.subtitleYPercent
        : look.captionStyle?.position === "top"
          ? 14
          : look.captionStyle?.position === "middle"
            ? 50
            : 82;
  const subY = look.blurSourceSubs && look.captionStyle?.subOverBlur
    ? Math.max(4, Math.min(96, blurY + blurH / 2))
    : configuredSubY;

  useEffect(() => {
    const foreground = foregroundVideoRef.current;
    const background = backgroundVideoRef.current;
    if (!foreground || !background) return;
    const syncBackground = () => {
      if (Math.abs(background.currentTime - foreground.currentTime) > 0.12) {
        try { background.currentTime = foreground.currentTime; } catch { /* wait for metadata */ }
      }
    };
    const playBackground = () => {
      syncBackground();
      void background.play().catch(() => {});
    };
    const pauseBackground = () => background.pause();
    foreground.addEventListener("timeupdate", syncBackground);
    foreground.addEventListener("seeked", syncBackground);
    foreground.addEventListener("play", playBackground);
    foreground.addEventListener("pause", pauseBackground);
    background.addEventListener("loadedmetadata", syncBackground);
    syncBackground();
    if (!foreground.paused) playBackground();
    return () => {
      foreground.removeEventListener("timeupdate", syncBackground);
      foreground.removeEventListener("seeked", syncBackground);
      foreground.removeEventListener("play", playBackground);
      foreground.removeEventListener("pause", pauseBackground);
      background.removeEventListener("loadedmetadata", syncBackground);
    };
  }, [activePreviewVideoSrc, look.layout]);

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragMode || !frameRef.current) return;
    const rect = frameRef.current.getBoundingClientRect();
    if (rect.height <= 0) return;
    if (dragMode.type === "logo") {
      const deltaXPct = ((e.clientX - dragMode.startX) / rect.width) * 100;
      const deltaYPct = ((e.clientY - dragMode.startY) / rect.height) * 100;
      const logoHalfWidthPct = look.logo.sizePct / 2;
      const logoHalfHeightPct = (look.logo.sizePct * rect.width) / (2 * rect.height);
      onChangeLook((prev) => ({
        ...prev,
        logo: {
          ...prev.logo,
          xPct: Math.max(logoHalfWidthPct, Math.min(100 - logoHalfWidthPct, Math.round(dragMode.origX + deltaXPct))),
          yPct: Math.max(logoHalfHeightPct, Math.min(100 - logoHalfHeightPct, Math.round(dragMode.origY + deltaYPct))),
        },
      }));
      return;
    }
    const deltaPct = ((e.clientY - dragMode.startY) / rect.height) * 100;

    if (dragMode.type === "hook1-move") {
      const nextY = Math.round(Math.max(4, Math.min(92, dragMode.origY + deltaPct)));
      onChangeLook((prev) => ({ ...prev, fbPoster: { ...prev.fbPoster, hookLine1YPercent: nextY } }));
    } else if (dragMode.type === "hook1-size") {
      const nextSize = Math.round(Math.max(14, Math.min(44, dragMode.origSize + deltaPct * 0.35)));
      onChangeLook((prev) => ({ ...prev, fbPoster: { ...prev.fbPoster, hookLine1Size: nextSize } }));
    } else if (dragMode.type === "hook2-move") {
      const nextY = Math.round(Math.max(4, Math.min(92, dragMode.origY + deltaPct)));
      onChangeLook((prev) => ({ ...prev, fbPoster: { ...prev.fbPoster, hookLine2YPercent: nextY } }));
    } else if (dragMode.type === "hook2-size") {
      const nextSize = Math.round(Math.max(14, Math.min(44, dragMode.origSize + deltaPct * 0.35)));
      onChangeLook((prev) => ({ ...prev, fbPoster: { ...prev.fbPoster, hookLine2Size: nextSize } }));
    } else if (dragMode.type === "blur-move") {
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
      if (look.blurSourceSubs && look.captionStyle.subOverBlur) {
        const nextBandY = Math.round(Math.max(0, Math.min(100 - blurH, nextSubY - blurH / 2)));
        onChangeLook((prev) => ({ ...prev, blurBandY: nextBandY }));
      } else {
        const nextPos = nextSubY < 33 ? "top" : nextSubY > 66 ? "bottom" : "middle";
        onChangeLook((prev) => ({
          ...prev,
          captionStyle: {
            ...prev.captionStyle,
            subtitleYPercent: nextSubY,
            verticalPct: nextSubY,
            position: nextPos,
          },
        }));
      }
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
  const isDone = activeJob?.status === "DONE";
  const pct = isDone ? 100 : renderStatus?.pct ?? activeJob?.progress ?? progressPercent ?? 0;
  const completedStatusLabel = locale === "my"
    ? "ပြီးဆုံးပါပြီ — ဒေါင်းလုဒ်ဆွဲရန် အသင့်ဖြစ်ပါပြီ"
    : "Completed — Output ready for download";
  const outputDurationLabel = typeof activeJob?.outputSeconds === "number" && activeJob.outputSeconds > 0
    ? formatClockMmSs(activeJob.outputSeconds)
    : null;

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
      className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#0b0d13] p-3 sm:p-4"
    >
      {/* Preview Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-brand-foreground">
            {locale === "my" ? "တိုက်ရိုက် အစမ်းကြည့်" : "Interactive Preview"}
          </span>
          <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-brand-muted">
            {look.ratio}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {previewClipUrl ? (
            <>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                8s Look Preview
              </span>
              {onClearPreviewClip ? (
                <button
                  type="button"
                  onClick={onClearPreviewClip}
                  className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-brand-muted hover:text-brand-foreground"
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
                  className="w-12 rounded border border-white/10 bg-black/50 px-1.5 py-0.5 text-center font-mono text-[11px] text-brand-foreground"
                />
              ) : null}
              <button
                type="button"
                data-testid="preview-8s-btn"
                disabled={!canPreview8s || previewClipBusy}
                onClick={onGeneratePreview8s}
                className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-[11px] font-medium text-[var(--alice-link)] transition hover:bg-[var(--alice-primary)]/25 disabled:opacity-45"
              >
                {previewClipBusy ? `Rendering ${previewClipProgress ?? 0}%` : "Preview 8s"}
              </button>
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => {
              const next = !safeZoneVisible;
              setShowSafeZone(next);
              onSafeZoneOverlayChange?.(next);
            }}
            className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
              safeZoneVisible
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                : "border-white/10 bg-white/5 text-brand-muted hover:text-brand-foreground"
            }`}
          >
            Safe-Zone {safeZoneVisible ? "On" : "Off"}
          </button>
        </div>
      </div>

      {/* Aspect-Ratio Constrained Canvas */}
      <div className="flex items-center justify-center rounded-xl bg-black/70 p-2 sm:p-3">
        <div
          ref={frameRef}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`relative mx-auto overflow-hidden rounded-xl border border-white/15 bg-zinc-950 select-none ${aspectClass}`}
        >
          {isStackLayout ? (
            <div data-testid="preview-poster-composite" className="absolute inset-0 overflow-hidden bg-gradient-to-b from-zinc-800 via-zinc-950 to-zinc-800">
              {posterImageSelected && look.fbPoster.bgImagePath ? (
                <img
                  src={`/api/look/poster?path=${encodeURIComponent(look.fbPoster.bgImagePath)}`}
                  alt="Poster background"
                  className="absolute inset-0 h-full w-full object-cover"
                />
              ) : shouldBlurBackground && activePreviewVideoSrc ? (
                <video
                  onTimeUpdate={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
                  onSeeked={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
                  onLoadedMetadata={seekPreviewToFirstPaint}
                  onLoadedData={seekPreviewToFirstPaint}
                  ref={backgroundVideoRef}
                  src={activePreviewVideoSrc}
                  muted
                  loop
                  playsInline
                  aria-hidden="true"
                  className="absolute inset-0 h-full w-full object-cover"
                  style={{ filter: backgroundFilter, transform: "scale(1.12)" }}
                />
              ) : previewThumbUrl && (isCollage || look.fbPoster.bgMode === "auto_blur") ? (
                <img
                  src={previewThumbUrl}
                  alt=""
                  className="absolute inset-0 h-full w-full scale-110 object-cover"
                  style={{ filter: backgroundFilter, transform: "scale(1.12)" }}
                />
              ) : null}
              {isCollage && look.fbPoster.topFill === "upload" && look.fbPoster.topImagePath ? (
                <img
                  src={`/api/look/poster?path=${encodeURIComponent(look.fbPoster.topImagePath)}`}
                  alt="Top collage background"
                  className="absolute inset-x-0 top-0 h-[28%] w-full object-cover"
                />
              ) : null}
              {isCollage && look.fbPoster.bottomFill === "upload" && look.fbPoster.bottomImagePath ? (
                <img
                  src={`/api/look/poster?path=${encodeURIComponent(look.fbPoster.bottomImagePath)}`}
                  alt="Bottom collage background"
                  className="absolute inset-x-0 bottom-0 h-[34%] w-full object-cover"
                />
              ) : null}
              {isPosterBg && posterImageSelected ? <div className="absolute inset-0 bg-black/10" /> : null}
              {isCollage ? <div className="absolute inset-0 bg-black/10" /> : null}
              {isPosterBg && look.fbPoster.titleTagEnabled !== false && look.fbPoster.titleTag.trim() ? (
                <span className="absolute left-1/2 top-[31%] z-20 max-w-[88%] -translate-x-1/2 truncate rounded-lg bg-black/75 px-2 py-1 text-center text-[10px] font-semibold text-yellow-200">
                  {look.fbPoster.titleTag.trim()}
                </span>
              ) : null}
              {isPosterBg ? (
                <div className="absolute inset-x-0 top-1/2 aspect-video w-full -translate-y-1/2 overflow-hidden border-y border-white/20 bg-black/25">
                  {activePreviewVideoSrc ? (
                    <video
                      onTimeUpdate={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
                      onSeeked={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
                      onLoadedMetadata={seekPreviewToFirstPaint}
                      onLoadedData={seekPreviewToFirstPaint}
                      ref={foregroundVideoRef}
                      src={activePreviewVideoSrc}
                      controls
                      playsInline
                      className="h-full w-full object-cover"
                      style={{ filter: look.fbPoster.clipGrade === "noir_bw" ? "grayscale(1) contrast(1.2)" : look.fbPoster.clipGrade === "cinematic" ? "saturate(1.15) contrast(1.05)" : undefined }}
                    />
                  ) : previewThumbUrl ? <img src={previewThumbUrl} alt={movieTitle || "Preview"} className="h-full w-full object-cover" /> : null}
                </div>
              ) : (
                <>
                  <div className="absolute inset-x-0 top-[28%] h-[38%] overflow-hidden border-y border-white/20 bg-black/25">
                    {activePreviewVideoSrc ? (
                      <video
                        onTimeUpdate={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
                        onSeeked={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
                        onLoadedMetadata={seekPreviewToFirstPaint}
                        onLoadedData={seekPreviewToFirstPaint}
                        ref={foregroundVideoRef}
                        src={activePreviewVideoSrc}
                        controls
                        playsInline
                        className="h-full w-full object-cover"
                        style={{ filter: look.fbPoster.collageClipStyle === "bw_contrast" ? "grayscale(1) contrast(1.2)" : look.fbPoster.collageClipStyle === "warm_film" ? "sepia(.35) saturate(1.2)" : undefined, transform: `${look.fbPoster.collageClipStyle === "zoom_crop" ? "scale(1.25) " : ""}scaleX(${look.mirror ? -1 : 1})` }}
                      />
                    ) : previewThumbUrl ? <img src={previewThumbUrl} alt="Collage middle scene" className="h-full w-full object-cover" /> : null}
                  </div>
                  {look.fbPoster.titleTagEnabled !== false && look.fbPoster.seriesTitle.trim() ? <span className="absolute bottom-2 left-2 z-10 max-w-[calc(100%-1rem)] truncate rounded bg-black/75 px-2 py-1 text-[10px] font-semibold text-white">{look.fbPoster.seriesTitle}</span> : null}
                </>
              )}
            </div>
          ) : previewClipUrl ? (
            <video
              onTimeUpdate={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
              onSeeked={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
              onLoadedMetadata={seekPreviewToFirstPaint}
              onLoadedData={seekPreviewToFirstPaint}
              src={previewClipUrl}
              controls
              autoPlay
              playsInline
              className="h-full w-full object-contain"
            />
          ) : filePreviewUrl ? (
            <video
              onTimeUpdate={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
              onSeeked={(event) => setPreviewTimeSec(event.currentTarget.currentTime)}
              onLoadedMetadata={seekPreviewToFirstPaint}
              onLoadedData={seekPreviewToFirstPaint}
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
              <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[11px] font-medium text-brand-muted">
                {sourceTab === "link" && linkUrl
                  ? "Link Source Ready"
                  : "Upload or Paste Link"}
              </span>
              <p className="max-w-xs truncate text-xs text-brand-muted">
                {movieTitle || (sourceTab === "link" && linkUrl ? linkUrl : "Drag blur band & Burmese subtitle here")}
              </p>
            </div>
          )}


          {isDone && outputDurationLabel ? (
            <div
              data-testid="preview-output-duration"
              className="pointer-events-none absolute bottom-3 right-3 z-50 rounded-md border border-white/20 bg-black/75 px-2 py-1 font-mono text-[11px] font-semibold tabular-nums text-white shadow-lg"
              aria-label={locale === "my" ? `အထွက်ကြာချိန် ${outputDurationLabel}` : `Output duration ${outputDurationLabel}`}
            >
              {outputDurationLabel}
            </div>
          ) : null}

          {!previewClipUrl && look.logo.enabled ? (
            <div
              data-testid="preview-logo-overlay"
              onPointerDown={(e) => {
                e.stopPropagation();
                frameRef.current?.setPointerCapture(e.pointerId);
                setDragMode({ type: "logo", startX: e.clientX, startY: e.clientY, origX: look.logo.xPct, origY: look.logo.yPct });
              }}
              className="absolute z-30 flex aspect-square min-w-0 cursor-move items-center justify-center overflow-hidden bg-black/65 px-1 text-center font-semibold leading-tight text-white backdrop-blur"
              style={{
                left: `${look.logo.xPct}%`,
                top: `${look.logo.yPct}%`,
                width: `${look.logo.sizePct}%`,
                transform: "translate(-50%, -50%)",
                opacity: look.logo.opacity,
                borderRadius: look.logo.mask === "circle" ? "50%" : look.logo.mask === "square" ? "0.2rem" : "0.5rem",
                touchAction: "none",
                fontSize: "clamp(8px, 2vw, 12px)",
              }}
            >
              {look.logo.text.trim() || "ALICE Recap"}
            </div>
          ) : null}

          {isStackLayout ? ([
            {
              line: 1 as const,
              text: (look.fbPoster.hookLinesEnabled === false || look.fbPoster.hookLine1Enabled === false) ? "" : look.fbPoster.hookLine1,
              size: look.fbPoster.hookLine1Size,
              y: look.fbPoster.hookLine1YPercent,
              color: look.fbPoster.hookLine1Color,
              backdrop: look.fbPoster.hookLine1Backdrop,
            },
            {
              line: 2 as const,
              text: (look.fbPoster.hookLinesEnabled === false || look.fbPoster.hookLine2Enabled === false) ? "" : look.fbPoster.hookLine2,
              size: look.fbPoster.hookLine2Size,
              y: look.fbPoster.hookLine2YPercent,
              color: look.fbPoster.hookLine2Color,
              backdrop: look.fbPoster.hookLine2Backdrop,
            },
          ].map((hook) => {
            if (!hook.text.trim()) return null;
            const moveType = hook.line === 1 ? "hook1-move" : "hook2-move";
            const sizeType = hook.line === 1 ? "hook1-size" : "hook2-size";
            return (
              <div
                key={hook.line}
                data-testid={`preview-hook-line-${hook.line}`}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  frameRef.current?.setPointerCapture(e.pointerId);
                  setDragMode({ type: moveType, startY: e.clientY, origY: hook.y });
                }}
                className={`touch-none absolute inset-x-3 z-30 flex cursor-move justify-center text-center font-black leading-tight ${animationClass} ${hook.backdrop ? "rounded-lg bg-black/70 px-2 py-1 backdrop-blur-sm" : ""}`}
                style={{ top: `${hook.y}%`, transform: "translateY(-10%)", color: hook.color, fontSize: `${hook.size}px`, ...animationStyle }}
                title={`Drag to move Hook Line ${hook.line}`}
              >
                <span className="max-w-full break-words">{hook.text.trim()}</span>
                <button
                  type="button"
                  aria-label={`Resize Hook Line ${hook.line}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    frameRef.current?.setPointerCapture(e.pointerId);
                    setDragMode({ type: sizeType, startY: e.clientY, origSize: hook.size });
                  }}
                  className="touch-none absolute -bottom-2 -right-2 grid h-4 w-4 cursor-nwse-resize place-items-center rounded-full border border-white/50 bg-black/70 text-[9px] text-white"
                >↘</button>
              </div>
            );
          })) : null}

          {/* Safe-Zone Guide */}
          {safeZoneVisible ? (
            <div className="pointer-events-none absolute inset-[6%] rounded-lg border border-dashed border-white/20" />
          ) : null}

          {/* Draggable & Resizable Source Blur Band */}
          {look.blurSourceSubs ? (
            <div
              data-testid="preview-blur-band"
              style={{
                top: `${blurY}%`,
                height: `${blurH}%`,
                ...(look.blurSourceSubsStyle === "solid"
                  ? {}
                  : {
                      backdropFilter: "blur(14px)",
                      WebkitBackdropFilter: "blur(14px)",
                    }),
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                setDragMode({ type: "blur-move", startY: e.clientY, origY: blurY });
              }}
              className={`touch-none absolute inset-x-0 z-10 cursor-ns-resize border-y ${look.blurSourceSubsStyle === "solid" ? "border-[var(--alice-accent)]/80 bg-slate-950/90" : "border-amber-200/70 bg-black/10"}`}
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
            className="touch-none absolute inset-x-4 z-20 flex cursor-ns-resize justify-center"
          >
            <div
              style={{
                color: look.captionStyle?.color || "#FFFFFF",
                fontSize: `${Math.max(12, Math.min(24, Math.round(16 * ((look.captionStyle?.size ?? 100) / 100))))}px`,
                textShadow: `0 1px 3px ${look.captionStyle?.strokeColor || "#000000"}`,
                backgroundColor: look.captionStyle?.boxBg ? "rgba(0,0,0,0.65)" : "transparent",
                ...animationStyle,
              }}
              className={`rounded-lg px-3 py-1.5 text-center font-medium leading-[1.65] ${animationClass}`}
            >
              မြန်မာစာတန်းထိုး နမူနာ
            </div>
          </div>
          {!previewClipUrl && look.frameBorder.enabled ? (
            <div
              data-testid="preview-frame-border"
              className="pointer-events-none absolute z-40"
              style={{ inset: `${look.frameBorder.inset}px`, border: `${look.frameBorder.width}px solid ${look.frameBorder.color}` }}
            />
          ) : null}
        </div>
      </div>

      {/* Compact 5-Stage Progress Strip */}
      {!hideActivityLog ? <div className="space-y-2 rounded-xl border border-white/10 bg-black/40 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-brand-foreground">
            {isDone
              ? completedStatusLabel
              : renderStatus?.label ?? (activeJob ? `Pipeline: ${activeJob.status}` : "Ready to process")}
          </span>
          <span className="font-mono text-[11px] text-[var(--alice-link)]">
            {Math.round(pct)}%
            {activeElapsedSec > 0 ? ` · ${activeElapsedSec}s` : ""}
          </span>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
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
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : current
                      ? "border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                      : "border-white/10 bg-white/[0.02] text-brand-muted"
                }`}
              >
                {idx + 1}. {st.label}
              </div>
            );
          })}
        </div>

        {isStalled && activeJob && onResumeJob ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            <span>
              {activeJob.errorMessage || "Job stalled or failed. Resume from last checkpoint."}
            </span>
            <button
              type="button"
              disabled={resumingJob}
              onClick={() => onResumeJob(activeJob.id)}
              className="studio-btn-secondary !border-amber-400/50 !px-2.5 !py-1 !text-[11px] !text-amber-200"
            >
              {resumingJob ? "Resuming…" : "Resume / Retry Stage"}
            </button>
          </div>
        ) : null}
      </div> : null}

      {/* Collapsible Activity Log */}
      {!hideActivityLog ? (
      <div className="rounded-xl border border-white/10 bg-black/40 text-xs">
        <button
          type="button"
          onClick={() => setLogsOpen((v) => !v)}
          className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium text-brand-muted hover:text-brand-foreground"
        >
          <span>Activity log ({clientProgressLogs.length})</span>
          <span>{logsOpen || hasErrorLog ? "▲" : "▼"}</span>
        </button>
        {logsOpen || hasErrorLog ? (
          <div className="max-h-40 space-y-1 overflow-y-auto border-t border-white/10 p-2.5 font-mono text-[11px]">
            {clientProgressLogs.length === 0 ? (
              <div className="text-brand-muted">No activity yet.</div>
            ) : (
              clientProgressLogs.slice(-20).map((log) => (
                <div
                  key={log.id}
                  className={
                    log.level === "error"
                      ? "text-rose-400"
                      : log.level === "ok"
                        ? "text-emerald-400"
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
