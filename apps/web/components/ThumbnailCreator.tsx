"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { dictionary, translate } from "@/lib/i18n";
import { apiFetch } from "@/lib/client-api";
import { readLocalByokKeys } from "@/lib/byok-local";
import { clearThumbnailHandoff, readThumbnailHandoff } from "@/lib/thumbnail-handoff";
import {
  addThumbnailLayer,
  applyThumbnailPreset,
  BACKGROUND_GRADIENTS,
  clampFilters,
  createInitialThumbnailState,
  DEFAULT_THUMBNAIL_FILTERS,
  deleteThumbnailLayer,
  duplicateThumbnailLayer,
  findTopLayerAtPoint,
  getCanvasDimensions,
  MIN_BURMESE_LINE_HEIGHT,
  moveThumbnailLayer,
  QUICK_RECAP_BADGES,
  renderThumbnailToCanvas,
  THUMBNAIL_FONT_FAMILIES,
  THUMBNAIL_RATIOS,
  updateThumbnailLayer,
  type LayerHitBox,
  type ThumbnailAspectRatio,
  type ThumbnailFontFamily,
  type ThumbnailPresetId,
  type ThumbnailState,
} from "@/lib/thumbnail-canvas";
import { FallbackAttributionPill } from "./FallbackAttributionPill";
import { IconCheck, IconDownload, IconImage, IconSparkles, IconTrash } from "./Icons";

export type ThumbnailControlTab = "background" | "text" | "badges" | "export";

type BadgeTheme = {
  id: string;
  label: string;
  bgColor: string;
  color: string;
};

const BADGE_THEMES: ReadonlyArray<BadgeTheme> = [
  { id: "crimson", label: "Crimson", bgColor: "#E11D48", color: "#FFFFFF" },
  { id: "gold", label: "Gold", bgColor: "#FACC15", color: "#090A0F" },
  { id: "sky", label: "Sky", bgColor: "#0284C7", color: "#FFFFFF" },
  { id: "dark", label: "Noir", bgColor: "#111827", color: "#F9FAFB" },
  { id: "violet", label: "Neon", bgColor: "#9333EA", color: "#FFFFFF" },
];

export function ThumbnailCreator({
  locale,
  initialParams,
  initialTab = "text",
}: {
  locale: Locale;
  initialParams?: {
    title?: string | null;
    badge?: string | null;
    ratio?: string | null;
  };
  initialTab?: ThumbnailControlTab;
}) {
  const t = dictionary(locale);

  const [state, setState] = useState<ThumbnailState>(() =>
    createInitialThumbnailState({
      title: initialParams?.title,
      badge: initialParams?.badge,
      ratio: initialParams?.ratio,
      locale,
    }),
  );
  const [activeTab, setActiveTab] = useState<ThumbnailControlTab>(initialTab);
  const [customBadgeText, setCustomBadgeText] = useState("");
  const [badgeTheme, setBadgeTheme] = useState<BadgeTheme>(BADGE_THEMES[0]!);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [bgPrompt, setBgPrompt] = useState("");
  const [bgGenerating, setBgGenerating] = useState(false);
  const [bgError, setBgError] = useState<string | null>(null);
  const [bgProvider, setBgProvider] = useState<string | null>(null);
  const [bgObjectUrl, setBgObjectUrl] = useState<string | null>(null);
  const [overlayObjectUrl, setOverlayObjectUrl] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgImageRef = useRef<HTMLImageElement | null>(null);
  const overlayImageRef = useRef<HTMLImageElement | null>(null);
  const hitBoxesRef = useRef<LayerHitBox[]>([]);
  const dragRef = useRef<{
    layerId: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  const dims = useMemo(() => getCanvasDimensions(state.aspectRatio), [state.aspectRatio]);
  const selectedLayer = useMemo(
    () => state.selectedLayerId === "image-overlay" ? null : state.layers.find((l) => l.id === state.selectedLayerId) ?? state.layers[0] ?? null,
    [state.layers, state.selectedLayerId],
  );
  const selectedOverlay = state.selectedLayerId === "image-overlay" && Boolean(state.imageOverlay);

  // Revoke previous object URL when replaced or unmounted
  useEffect(() => {
    return () => {
      if (bgObjectUrl) URL.revokeObjectURL(bgObjectUrl);
    };
  }, [bgObjectUrl]);

  useEffect(() => {
    return () => {
      if (overlayObjectUrl) URL.revokeObjectURL(overlayObjectUrl);
    };
  }, [overlayObjectUrl]);

  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const img = bgImageRef.current;
    hitBoxesRef.current = renderThumbnailToCanvas(ctx, state, {
      image: img,
      imageNaturalWidth: img?.naturalWidth ?? 0,
      imageNaturalHeight: img?.naturalHeight ?? 0,
      overlayImage: overlayImageRef.current,
      overlayImageNaturalWidth: overlayImageRef.current?.naturalWidth ?? 0,
      overlayImageNaturalHeight: overlayImageRef.current?.naturalHeight ?? 0,
      themePrimaryColor: typeof window === "undefined" ? undefined : getComputedStyle(document.documentElement).getPropertyValue("--alice-primary").trim(),
      showSafeZones: state.showSafeZones,
      forExport: false,
      selectedLayerId: state.selectedLayerId,
    });
  }, [state]);

  useEffect(() => {
    redrawCanvas();
  }, [redrawCanvas]);

  // Ingest cross-tool image handoff (e.g. from /music-video or /images)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handoff = readThumbnailHandoff();
    if (!handoff) return;

    const img = new Image();
    img.onload = () => {
      bgImageRef.current = img;
      setState((prev) => ({
        ...prev,
        ...(handoff.ratio ? { aspectRatio: handoff.ratio } : {}),
        background: {
          ...prev.background,
          hasImage: true,
          imageName: handoff.source ? `${handoff.source}-cover.png` : "handoff-cover.png",
        },
      }));
      clearThumbnailHandoff();
    };
    img.src = handoff.imageDataUrl;
  }, []);

  function handleSelectImage(file: File | null) {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      bgImageRef.current = img;
      setBgObjectUrl(url);
      setState((prev) => ({
        ...prev,
        background: {
          ...prev.background,
          hasImage: true,
          imageName: file.name,
        },
      }));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  function handleSelectOverlay(file: File | null) {
    if (!file) return;
    if (overlayObjectUrl) URL.revokeObjectURL(overlayObjectUrl);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      overlayImageRef.current = img;
      setOverlayObjectUrl(url);
      setState((prev) => ({
        ...prev,
        selectedLayerId: "image-overlay",
        imageOverlay: { imageName: file.name, x: 72, y: 50, scale: 0.8, opacity: 1 },
      }));
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }

  function handleClearOverlay() {
    overlayImageRef.current = null;
    if (overlayObjectUrl) URL.revokeObjectURL(overlayObjectUrl);
    setOverlayObjectUrl(null);
    setState((prev) => ({
      ...prev,
      imageOverlay: null,
      selectedLayerId: prev.layers[0]?.id ?? null,
    }));
  }

  async function handleGenerateBackground() {
    if (bgPrompt.trim().length < 2 || bgGenerating) return;
    setBgGenerating(true);
    setBgError(null);
    const keys = readLocalByokKeys();
    const result = await apiFetch<{ imageDataUrl: string; provider?: string }>("/api/images/generate", {
      method: "POST",
      body: JSON.stringify({
        prompt: bgPrompt.trim(),
        title: selectedLayer?.text.slice(0, 120),
        ...(keys.geminiApiKey ? { byokGeminiKey: keys.geminiApiKey } : {}),
      }),
    });
    setBgGenerating(false);
    if (!result.ok || !result.data.imageDataUrl) {
      setBgError(result.ok ? t.errors.INTERNAL : result.error.error || t.errors.INTERNAL);
      return;
    }
    setBgProvider(result.data.provider ?? "unknown");
    if (bgObjectUrl) URL.revokeObjectURL(bgObjectUrl);
    setBgObjectUrl(null);
    const img = new Image();
    img.onload = () => {
      bgImageRef.current = img;
      setState((prev) => ({
        ...prev,
        background: { ...prev.background, hasImage: true, imageName: t["thumbnail.aiGeneratedBackground"] },
      }));
    };
    img.onerror = () => setBgError(t["thumbnail.backgroundGenerateFailed"]);
    img.src = result.data.imageDataUrl;
  }

  function readThemeColor(token: "--alice-primary" | "--alice-accent"): string {
    return getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  }

  function handleClearImage() {
    bgImageRef.current = null;
    if (bgObjectUrl) URL.revokeObjectURL(bgObjectUrl);
    setBgObjectUrl(null);
    setState((prev) => ({
      ...prev,
      background: {
        ...prev.background,
        hasImage: false,
        imageName: null,
      },
    }));
  }

  function clientPointToCanvas(clientX: number, clientY: number): { x: number; y: number } | null {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * dims.width,
      y: ((clientY - rect.top) / rect.height) * dims.height,
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const pt = clientPointToCanvas(e.clientX, e.clientY);
    if (!pt) return;
    const overlay = state.imageOverlay;
    const overlayImage = overlayImageRef.current;
    let overlayHit: LayerHitBox | null = null;
    if (overlay && overlayImage && overlayImage.naturalWidth > 0 && overlayImage.naturalHeight > 0) {
      const maxWidth = dims.width * 0.42 * overlay.scale;
      const maxHeight = dims.height * 0.42 * overlay.scale;
      const aspect = overlayImage.naturalWidth / overlayImage.naturalHeight;
      const overlayWidth = Math.min(maxWidth, maxHeight * aspect);
      const overlayHeight = overlayWidth / aspect;
      const centerX = (overlay.x / 100) * dims.width;
      const centerY = (overlay.y / 100) * dims.height;
      if (pt.x >= centerX - overlayWidth / 2 && pt.x <= centerX + overlayWidth / 2 && pt.y >= centerY - overlayHeight / 2 && pt.y <= centerY + overlayHeight / 2) {
        overlayHit = { layerId: "image-overlay", x: centerX - overlayWidth / 2, y: centerY - overlayHeight / 2, width: overlayWidth, height: overlayHeight, centerX, centerY };
      }
    }
    const hit = overlayHit ?? findTopLayerAtPoint(hitBoxesRef.current, pt.x, pt.y);
    if (!hit) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without capture
    }

    setState((prev) => ({ ...prev, selectedLayerId: hit.layerId }));
    dragRef.current = {
      layerId: hit.layerId,
      offsetX: pt.x - hit.centerX,
      offsetY: pt.y - hit.centerY,
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = clientPointToCanvas(e.clientX, e.clientY);
    if (!pt) return;

    const nextX = Math.min(100, Math.max(0, ((pt.x - drag.offsetX) / dims.width) * 100));
    const nextY = Math.min(100, Math.max(0, ((pt.y - drag.offsetY) / dims.height) * 100));
    if (drag.layerId === "image-overlay") {
      setState((prev) => prev.imageOverlay ? ({ ...prev, imageOverlay: { ...prev.imageOverlay, x: Math.round(nextX * 10) / 10, y: Math.round(nextY * 10) / 10 } }) : prev);
      return;
    }
    setState((prev) =>
      updateThumbnailLayer(prev, drag.layerId, {
        x: Math.round(nextX * 10) / 10,
        y: Math.round(nextY * 10) / 10,
      }),
    );
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (dragRef.current) {
      dragRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore if not captured
      }
    }
  }

  function handleExport(format: "png" | "jpg") {
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = dims.width;
    exportCanvas.height = dims.height;
    const ctx = exportCanvas.getContext("2d");
    if (!ctx) return;

    const img = bgImageRef.current;
    renderThumbnailToCanvas(ctx, state, {
      image: img,
      imageNaturalWidth: img?.naturalWidth ?? 0,
      imageNaturalHeight: img?.naturalHeight ?? 0,
      overlayImage: overlayImageRef.current,
      overlayImageNaturalWidth: overlayImageRef.current?.naturalWidth ?? 0,
      overlayImageNaturalHeight: overlayImageRef.current?.naturalHeight ?? 0,
      showSafeZones: false,
      forExport: true,
      selectedLayerId: null,
    });

    const mime = format === "png" ? "image/png" : "image/jpeg";
    const quality = format === "png" ? undefined : 0.92;
    const ratioSlug = state.aspectRatio.replace(":", "x");
    const filename = `alice-thumbnail-${ratioSlug}.${format}`;

    exportCanvas.toBlob(
      (blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setExportNote(
          translate(locale, "thumbnail.exportReady", {
            width: dims.width,
            height: dims.height,
          }),
        );
      },
      mime,
      quality,
    );
  }

  function handleAddQuickBadge(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    setState((prev) =>
      addThumbnailLayer(prev, "badge", {
        text: trimmed,
        bgColor: badgeTheme.bgColor,
        color: badgeTheme.color,
        bgOpacity: 0.96,
      }),
    );
  }

  const ratioContainerClass =
    state.aspectRatio === "9:16"
      ? "aspect-[9/16] w-full max-w-[min(100%,calc(64vh*9/16))] mx-auto"
      : state.aspectRatio === "4:5"
        ? "aspect-[4/5] w-full max-w-[min(100%,calc(64vh*4/5))] mx-auto"
        : state.aspectRatio === "1:1"
          ? "aspect-square w-full max-w-[min(100%,64vh)] mx-auto"
          : "aspect-[16/9] w-full";

  return (
    <div className="space-y-5 overflow-x-hidden pb-8">
      {/* Header strip */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]">
              <IconImage className="h-4 w-4" />
            </span>
            <h1 className="text-lg font-bold tracking-tight text-brand-foreground sm:text-xl">
              {t["thumbnail.title"]}
            </h1>
            <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--alice-link)]">
              {t["thumbnail.zeroServerBadge"]}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-brand-muted sm:text-sm">
            {t["thumbnail.subtitle"]}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              handleClearImage();
              handleClearOverlay();
              setState(
                createInitialThumbnailState({
                  title: initialParams?.title,
                  badge: initialParams?.badge,
                  ratio: initialParams?.ratio,
                  locale,
                }),
              );
              setExportNote(null);
            }}
            className="studio-btn-secondary !px-3 !py-2 !text-xs"
          >
            {t["thumbnail.resetAll"]}
          </button>
          <button
            type="button"
            data-testid="export-png-btn"
            onClick={() => handleExport("png")}
            className="studio-btn-primary !px-3.5 !py-2 !text-xs"
          >
            <IconDownload className="h-3.5 w-3.5" />
            {t["thumbnail.downloadPng"]}
          </button>
          <button
            type="button"
            data-testid="export-jpg-btn"
            onClick={() => handleExport("jpg")}
            className="studio-btn-secondary !border-[var(--alice-accent)]/55 !px-3.5 !py-2 !text-xs !text-[var(--alice-link)]"
          >
            <IconDownload className="h-3.5 w-3.5" />
            {t["thumbnail.downloadJpg"]}
          </button>
        </div>
      </div>

      {exportNote ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3.5 py-2.5 text-xs text-[var(--alice-link)]"
        >
          <IconCheck className="h-4 w-4 shrink-0 text-[var(--alice-link)]" />
          <span>{exportNote}</span>
        </div>
      ) : null}

      {/* Aspect ratio + 1-Click Movie Recap Style Presets */}
      <div className="studio-card grid gap-4 p-4 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-brand-muted">
            {t["thumbnail.aspectRatio"]}
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {THUMBNAIL_RATIOS.map((r) => {
              const active = state.aspectRatio === r.id;
              const labelKey =
                r.id === "16:9"
                  ? "thumbnail.ratio16x9"
                  : r.id === "9:16"
                    ? "thumbnail.ratio9x16"
                    : r.id === "4:5"
                      ? "thumbnail.ratio4x5"
                      : "thumbnail.ratio1x1";
              return (
                <button
                  key={r.id}
                  type="button"
                  data-testid={`ratio-btn-${r.id}`}
                  onClick={() =>
                    setState((prev) => ({
                      ...prev,
                      aspectRatio: r.id as ThumbnailAspectRatio,
                    }))
                  }
                  className={`rounded-xl border px-2.5 py-2 text-left text-xs transition ${
                    active
                      ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground shadow-sm"
                      : "border-white/10 bg-white/[0.03] text-brand-muted hover:border-white/25 hover:text-brand-foreground"
                  }`}
                >
                  <div className="font-bold">{r.shortLabel}</div>
                  <div className="truncate text-[10px] text-brand-muted">
                    {t[labelKey].replace(`${r.shortLabel} `, "")}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2 lg:col-span-7">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-brand-muted">
            <IconSparkles className="h-3.5 w-3.5 text-[var(--alice-link)]" />
            <span>{t["thumbnail.presetsTitle"]}</span>
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                {
                  id: "youtube-yellow-stroke",
                  label: t["thumbnail.presetYellowStroke"],
                  dot: "bg-yellow-400",
                },
                {
                  id: "red-ep-white-bold",
                  label: t["thumbnail.presetRedEp"],
                  dot: "bg-red-500",
                },
                {
                  id: "tiktok-vertical-hook",
                  label: t["thumbnail.presetTikTokHook"],
                  dot: "bg-[var(--alice-primary)]/15",
                },
                {
                  id: "neon-glow-drama",
                  label: t["thumbnail.presetNeonDrama"],
                  dot: "bg-[var(--alice-primary)]/15",
                },
              ] as Array<{ id: ThumbnailPresetId; label: string; dot: string }>
            ).map((preset) => {
              const active = state.activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`preset-btn-${preset.id}`}
                  onClick={() => setState((prev) => applyThumbnailPreset(prev, preset.id))}
                  className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left text-[11px] font-medium leading-tight transition ${
                    active
                      ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-brand-foreground"
                      : "border-white/10 bg-white/[0.03] text-brand-muted hover:border-white/25 hover:text-brand-foreground"
                  }`}
                >
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${preset.dot}`} />
                  <span className="line-clamp-2">{preset.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Responsive Split Workspace */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left/Top: Interactive Canvas Preview + Touch Controls */}
        <div className="space-y-3 lg:col-span-7">
          <div className="studio-card p-3 sm:p-4">
            <div className="flex w-full items-center justify-center overflow-hidden rounded-xl bg-black/75 p-2">
              <div className={`relative max-w-full ${ratioContainerClass}`}>
                <canvas
                  ref={canvasRef}
                  data-testid="thumbnail-canvas"
                  width={dims.width}
                  height={dims.height}
                  style={{ touchAction: "none" }}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className="block h-full w-full cursor-grab rounded-lg border border-white/10 object-contain active:cursor-grabbing"
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-brand-muted">
              <span>{t["thumbnail.dragHint"]}</span>
              <span className="tabular-nums font-mono text-brand-muted">
                {dims.width}×{dims.height}px
              </span>
            </div>

            {/* Layer quick selector + fine-tune mobile X/Y/Scale sliders */}
            <div className="mt-3 space-y-3 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {state.layers.map((layer, index) => {
                  const active = layer.id === selectedLayer?.id;
                  return (
                    <button
                      key={layer.id}
                      type="button"
                      onClick={() =>
                        setState((prev) => ({
                          ...prev,
                          selectedLayerId: layer.id,
                        }))
                      }
                      className={`max-w-[160px] truncate rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                        active
                          ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                          : "border-white/10 bg-white/[0.04] text-brand-muted hover:text-brand-foreground"
                      }`}
                    >
                      {index + 1}. {layer.text.replace(/\n/g, " ") || layer.type}
                    </button>
                  );
                })}
                {state.imageOverlay ? (
                  <button type="button" onClick={() => setState((prev) => ({ ...prev, selectedLayerId: "image-overlay" }))} className={`rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap leading-relaxed ${selectedOverlay ? "studio-accent-chip" : "studio-subcard"}`}>
                    {t["thumbnail.imageOverlayLayer"]}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setState((prev) => addThumbnailLayer(prev, "text"));
                    setActiveTab("text");
                  }}
                  className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-xs font-semibold text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                >
                  {t["thumbnail.addText"]}
                </button>
              </div>

              {selectedLayer ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="space-y-1 text-[11px] text-brand-muted">
                    <div className="flex justify-between">
                      <span>{t["thumbnail.posX"]}</span>
                      <span className="tabular-nums font-mono">{Math.round(selectedLayer.x)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={selectedLayer.x}
                      onChange={(e) =>
                        setState((prev) =>
                          updateThumbnailLayer(prev, selectedLayer.id, {
                            x: Number(e.target.value),
                          }),
                        )
                      }
                      className="w-full accent-rose-500"
                    />
                  </label>
                  <label className="space-y-1 text-[11px] text-brand-muted">
                    <div className="flex justify-between">
                      <span>{t["thumbnail.posY"]}</span>
                      <span className="tabular-nums font-mono">{Math.round(selectedLayer.y)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={selectedLayer.y}
                      onChange={(e) =>
                        setState((prev) =>
                          updateThumbnailLayer(prev, selectedLayer.id, {
                            y: Number(e.target.value),
                          }),
                        )
                      }
                      className="w-full accent-rose-500"
                    />
                  </label>
                  <label className="space-y-1 text-[11px] text-brand-muted">
                    <div className="flex justify-between">
                      <span>{t["thumbnail.scale"]}</span>
                      <span className="tabular-nums font-mono">
                        {Math.round(selectedLayer.scale * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.4}
                      max={2.4}
                      step={0.05}
                      value={selectedLayer.scale}
                      onChange={(e) =>
                        setState((prev) =>
                          updateThumbnailLayer(prev, selectedLayer.id, {
                            scale: Number(e.target.value),
                          }),
                        )
                      }
                      className="w-full accent-rose-500"
                    />
                  </label>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* Right/Bottom: Control Tabs */}
        <div className="space-y-3 lg:col-span-5">
          <div className="studio-card overflow-hidden">
            {/* Tab Bar */}
            <div className="grid grid-cols-2 gap-1 border-b border-white/10 bg-black/30 p-1.5 sm:grid-cols-4">
              {(
                [
                  { id: "background", label: t["thumbnail.tabBackground"] },
                  { id: "text", label: t["thumbnail.tabText"] },
                  { id: "badges", label: t["thumbnail.tabBadges"] },
                  { id: "export", label: t["thumbnail.tabSafeExport"] },
                ] as Array<{ id: ThumbnailControlTab; label: string }>
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`thumbnail-tab-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-lg px-2 py-2 text-center text-[11px] font-semibold leading-tight transition ${
                      active
                        ? "bg-[var(--alice-primary)]/15 text-brand-foreground ring-1 ring-rose-400/50"
                        : "text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-4 p-4 text-xs">
              {/* TAB 1: Background & Filters */}
              {activeTab === "background" ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="studio-btn-primary cursor-pointer !text-xs">
                      <IconImage className="h-3.5 w-3.5" />
                      <span>{t["thumbnail.uploadBg"]}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => handleSelectImage(e.target.files?.[0] ?? null)}
                        className="sr-only"
                      />
                    </label>
                    {state.background.hasImage ? (
                      <button
                        type="button"
                        onClick={handleClearImage}
                        className="studio-btn-secondary !text-xs"
                      >
                        {t["thumbnail.clearBg"]}
                      </button>
                    ) : null}
                  </div>

                  <div className="studio-subcard space-y-2.5 p-3.5">
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--alice-fg)]">{t["thumbnail.aiBackgroundPrompt"]}</span>
                      <textarea
                        value={bgPrompt}
                        onChange={(event) => setBgPrompt(event.target.value)}
                        rows={2}
                        maxLength={1200}
                        placeholder={t["thumbnail.aiBackgroundPlaceholder"]}
                        className="studio-input leading-relaxed"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={bgGenerating || bgPrompt.trim().length < 2}
                      onClick={() => void handleGenerateBackground()}
                      className="studio-btn-primary !text-xs whitespace-nowrap leading-relaxed"
                    >
                      <IconSparkles className="h-3.5 w-3.5" />
                      {bgGenerating ? t["thumbnail.aiBackgroundGenerating"] : t["thumbnail.aiBackgroundGenerate"]}
                    </button>
                    {bgError ? <p role="alert" className="leading-relaxed text-[var(--alice-muted)]">{bgError}</p> : null}
                    {bgProvider ? <FallbackAttributionPill provider={bgProvider} /> : null}
                  </div>

                  <div className="studio-subcard flex flex-wrap items-center gap-2 p-3.5">
                    <label className="studio-btn-secondary cursor-pointer !text-xs whitespace-nowrap leading-relaxed">
                      <IconImage className="h-3.5 w-3.5" />
                      <span>{t["thumbnail.uploadOverlay"]}</span>
                      <input type="file" accept="image/*" onChange={(event) => handleSelectOverlay(event.target.files?.[0] ?? null)} className="sr-only" />
                    </label>
                    {state.imageOverlay ? (
                      <>
                        <span className="max-w-36 truncate text-[var(--alice-muted)]">{state.imageOverlay.imageName}</span>
                        <button type="button" onClick={handleClearOverlay} className="studio-btn-secondary !text-xs whitespace-nowrap leading-relaxed">{t["thumbnail.removeOverlay"]}</button>
                        <div className="grid w-full grid-cols-2 gap-2">
                          <label className="space-y-1 text-[var(--alice-muted)]">
                            <span>{t["thumbnail.overlayScale"]}</span>
                            <input type="range" min={0.2} max={2} step={0.05} value={state.imageOverlay.scale} onChange={(event) => setState((prev) => prev.imageOverlay ? ({ ...prev, imageOverlay: { ...prev.imageOverlay, scale: Number(event.target.value) } }) : prev)} className="w-full" />
                          </label>
                          <label className="space-y-1 text-[var(--alice-muted)]">
                            <span>{t["thumbnail.overlayOpacity"]}</span>
                            <input type="range" min={0.1} max={1} step={0.05} value={state.imageOverlay.opacity} onChange={(event) => setState((prev) => prev.imageOverlay ? ({ ...prev, imageOverlay: { ...prev.imageOverlay, opacity: Number(event.target.value) } }) : prev)} className="w-full" />
                          </label>
                        </div>
                      </>
                    ) : null}
                  </div>

                  <div className="space-y-2">
                    <p className="font-medium text-brand-muted">{t["thumbnail.gradientsLabel"]}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {BACKGROUND_GRADIENTS.map((g) => {
                        const active =
                          !state.background.hasImage && state.background.gradientId === g.id;
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() => {
                              handleClearImage();
                              setState((prev) => ({
                                ...prev,
                                background: {
                                  ...prev.background,
                                  hasImage: false,
                                  gradientId: g.id,
                                },
                              }));
                            }}
                            className={`flex items-center gap-2 rounded-xl border p-2 text-left text-[11px] transition ${
                              active
                                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                                : "border-white/10 bg-white/[0.03] text-brand-muted hover:border-white/25"
                            }`}
                          >
                            <span
                              className="h-5 w-5 shrink-0 rounded-md border border-white/15"
                              style={{
                                background: `linear-gradient(135deg, ${g.stops[0]}, ${g.stops[1]}, ${g.stops[2]})`,
                              }}
                            />
                            <span className="truncate">{g.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-3 border-t border-white/10 pt-3">
                    {(
                      [
                        {
                          key: "brightness",
                          label: t["thumbnail.brightness"],
                          min: 50,
                          max: 150,
                          unit: "%",
                        },
                        {
                          key: "contrast",
                          label: t["thumbnail.contrast"],
                          min: 50,
                          max: 150,
                          unit: "%",
                        },
                        {
                          key: "saturation",
                          label: t["thumbnail.saturation"],
                          min: 0,
                          max: 200,
                          unit: "%",
                        },
                        {
                          key: "blur",
                          label: t["thumbnail.blur"],
                          min: 0,
                          max: 20,
                          unit: "px",
                        },
                        {
                          key: "vignette",
                          label: t["thumbnail.vignette"],
                          min: 0,
                          max: 85,
                          unit: "%",
                        },
                      ] as const
                    ).map((item) => (
                      <label key={item.key} className="block space-y-1 text-brand-muted">
                        <div className="flex justify-between">
                          <span>{item.label}</span>
                          <span className="tabular-nums font-mono text-brand-muted">
                            {state.background.filters[item.key]}
                            {item.unit}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={item.min}
                          max={item.max}
                          value={state.background.filters[item.key]}
                          onChange={(e) =>
                            setState((prev) => ({
                              ...prev,
                              background: {
                                ...prev.background,
                                filters: clampFilters({
                                  ...prev.background.filters,
                                  [item.key]: Number(e.target.value),
                                }),
                              },
                            }))
                          }
                          className="w-full accent-rose-500"
                        />
                      </label>
                    ))}

                    {state.background.hasImage ? (
                      <label className="block space-y-1 text-brand-muted">
                        <div className="flex justify-between">
                          <span>{t["thumbnail.zoom"]}</span>
                          <span className="tabular-nums font-mono text-brand-muted">
                            {Math.round(state.background.filters.zoom * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={2}
                          step={0.05}
                          value={state.background.filters.zoom}
                          onChange={(e) =>
                            setState((prev) => ({
                              ...prev,
                              background: {
                                ...prev.background,
                                filters: clampFilters({
                                  ...prev.background.filters,
                                  zoom: Number(e.target.value),
                                }),
                              },
                            }))
                          }
                          className="w-full accent-rose-500"
                        />
                      </label>
                    ) : null}

                    <button
                      type="button"
                      onClick={() =>
                        setState((prev) => ({
                          ...prev,
                          background: {
                            ...prev.background,
                            filters: { ...DEFAULT_THUMBNAIL_FILTERS },
                          },
                        }))
                      }
                      className="studio-btn-secondary !text-xs"
                    >
                      {t["thumbnail.resetFilters"]}
                    </button>
                  </div>
                </div>
              ) : null}

              {/* TAB 2: Text & Burmese Fonts */}
              {activeTab === "text" ? (
                <div className="space-y-3.5">
                  {selectedLayer ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-semibold text-brand-muted">
                          {t["thumbnail.layersTitle"]}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setState((prev) =>
                                moveThumbnailLayer(prev, selectedLayer.id, "forward"),
                              )
                            }
                            className="studio-btn-secondary !px-2 !py-1 !text-[11px]"
                          >
                            ↑ {t["thumbnail.bringForward"]}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setState((prev) =>
                                moveThumbnailLayer(prev, selectedLayer.id, "backward"),
                              )
                            }
                            className="studio-btn-secondary !px-2 !py-1 !text-[11px]"
                          >
                            ↓ {t["thumbnail.sendBackward"]}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setState((prev) => duplicateThumbnailLayer(prev, selectedLayer.id))
                            }
                            className="studio-btn-secondary !px-2 !py-1 !text-[11px]"
                          >
                            {t["thumbnail.duplicate"]}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setState((prev) => deleteThumbnailLayer(prev, selectedLayer.id))
                            }
                            className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-1 text-[11px] font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                          >
                            <IconTrash className="inline h-3 w-3" /> {t["thumbnail.deleteLayer"]}
                          </button>
                        </div>
                      </div>

                      <label className="block space-y-1">
                        <span className="font-medium text-brand-muted">
                          {t["thumbnail.textContent"]}
                        </span>
                        <textarea
                          lang="my"
                          rows={3}
                          value={selectedLayer.text}
                          onChange={(e) =>
                            setState((prev) =>
                              updateThumbnailLayer(prev, selectedLayer.id, {
                                text: e.target.value,
                              }),
                            )
                          }
                          className="studio-input font-sans leading-relaxed"
                        />
                      </label>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="block space-y-1">
                          <span className="font-medium text-brand-muted">
                            {t["thumbnail.fontFamily"]}
                          </span>
                          <select
                            value={selectedLayer.fontFamily}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  fontFamily: e.target.value as ThumbnailFontFamily,
                                }),
                              )
                            }
                            className="studio-input"
                          >
                            {THUMBNAIL_FONT_FAMILIES.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        <div className="flex items-end gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  bold: !selectedLayer.bold,
                                }),
                              )
                            }
                            className={`flex-1 rounded-lg border px-2.5 py-2 text-xs font-bold transition ${
                              selectedLayer.bold
                                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                                : "border-white/15 bg-white/[0.04] text-brand-muted"
                            }`}
                          >
                            B · {t["thumbnail.bold"]}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  italic: !selectedLayer.italic,
                                }),
                              )
                            }
                            className={`flex-1 rounded-lg border px-2.5 py-2 text-xs italic transition ${
                              selectedLayer.italic
                                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                                : "border-white/15 bg-white/[0.04] text-brand-muted"
                            }`}
                          >
                            I · {t["thumbnail.italic"]}
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="block space-y-1 text-brand-muted">
                          <div className="flex justify-between">
                            <span>{t["thumbnail.fontSize"]}</span>
                            <span className="tabular-nums font-mono">{selectedLayer.fontSize}px</span>
                          </div>
                          <input
                            type="range"
                            min={24}
                            max={140}
                            value={selectedLayer.fontSize}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  fontSize: Number(e.target.value),
                                }),
                              )
                            }
                            className="w-full accent-rose-500"
                          />
                        </label>

                        <label className="block space-y-1 text-brand-muted">
                          <div className="flex justify-between">
                            <span>{t["thumbnail.lineHeight"]}</span>
                            <span className="tabular-nums font-mono">
                              {selectedLayer.lineHeight.toFixed(2)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={MIN_BURMESE_LINE_HEIGHT}
                            max={2.1}
                            step={0.05}
                            value={selectedLayer.lineHeight}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  lineHeight: Number(e.target.value),
                                }),
                              )
                            }
                            className="w-full accent-rose-500"
                          />
                        </label>
                      </div>

                      {/* Colors, Stroke, Shadow, Glow, Box Background */}
                      <div className="grid grid-cols-2 gap-3 border-t border-white/10 pt-3">
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5">
                          <span className="text-brand-muted">{t["thumbnail.textColor"]}</span>
                          <input
                            type="color"
                            value={selectedLayer.color}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  color: e.target.value,
                                }),
                              )
                            }
                            className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5">
                          <span className="text-brand-muted">{t["thumbnail.strokeColor"]}</span>
                          <input
                            type="color"
                            value={selectedLayer.strokeColor}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  strokeColor: e.target.value,
                                }),
                              )
                            }
                            className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent"
                          />
                        </label>
                        <div className="col-span-2 flex flex-wrap items-center gap-2">
                          <span className="text-[var(--alice-muted)]">{t["thumbnail.themeStrokeColors"]}</span>
                          <button type="button" onClick={() => setState((prev) => updateThumbnailLayer(prev, selectedLayer.id, { strokeColor: readThemeColor("--alice-primary") }))} className="studio-btn-secondary !px-2.5 !py-1 !text-[11px] whitespace-nowrap leading-relaxed">
                            <span className="h-3 w-3 rounded-full" style={{ backgroundColor: "var(--alice-primary)" }} />{t["theme.brand.cobalt"]}
                          </button>
                          <button type="button" onClick={() => setState((prev) => updateThumbnailLayer(prev, selectedLayer.id, { strokeColor: readThemeColor("--alice-accent") }))} className="studio-btn-secondary !px-2.5 !py-1 !text-[11px] whitespace-nowrap leading-relaxed">
                            <span className="h-3 w-3 rounded-full" style={{ backgroundColor: "var(--alice-accent)" }} />{t["theme.brand.terracotta"]}
                          </button>
                        </div>
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5">
                          <span className="text-brand-muted">{t["thumbnail.glowColor"]}</span>
                          <input
                            type="color"
                            value={selectedLayer.glowColor}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  glowColor: e.target.value,
                                }),
                              )
                            }
                            className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5">
                          <span className="text-brand-muted">{t["thumbnail.boxColor"]}</span>
                          <input
                            type="color"
                            value={selectedLayer.bgColor}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  bgColor: e.target.value,
                                }),
                              )
                            }
                            className="h-6 w-8 cursor-pointer rounded border-0 bg-transparent"
                          />
                        </label>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="block space-y-1 text-brand-muted">
                          <div className="flex justify-between">
                            <span>{t["thumbnail.strokeWidth"]}</span>
                            <span className="tabular-nums font-mono">
                              {selectedLayer.strokeWidth}px
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={24}
                            value={selectedLayer.strokeWidth}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  strokeWidth: Number(e.target.value),
                                }),
                              )
                            }
                            className="w-full accent-rose-500"
                          />
                        </label>
                        <label className="block space-y-1 text-brand-muted">
                          <div className="flex justify-between">
                            <span>{t["thumbnail.shadowBlur"]}</span>
                            <span className="tabular-nums font-mono">
                              {selectedLayer.shadowBlur}px
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={40}
                            value={selectedLayer.shadowBlur}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  shadowBlur: Number(e.target.value),
                                }),
                              )
                            }
                            className="w-full accent-rose-500"
                          />
                        </label>
                        <label className="block space-y-1 text-brand-muted">
                          <div className="flex justify-between">
                            <span>{t["thumbnail.glowBlur"]}</span>
                            <span className="tabular-nums font-mono">
                              {selectedLayer.glowBlur}px
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={45}
                            value={selectedLayer.glowBlur}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  glowBlur: Number(e.target.value),
                                }),
                              )
                            }
                            className="w-full accent-rose-500"
                          />
                        </label>
                        <label className="block space-y-1 text-brand-muted">
                          <div className="flex justify-between">
                            <span>{t["thumbnail.boxOpacity"]}</span>
                            <span className="tabular-nums font-mono">
                              {Math.round(selectedLayer.bgOpacity * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={selectedLayer.bgOpacity}
                            onChange={(e) =>
                              setState((prev) =>
                                updateThumbnailLayer(prev, selectedLayer.id, {
                                  bgOpacity: Number(e.target.value),
                                }),
                              )
                            }
                            className="w-full accent-rose-500"
                          />
                        </label>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setState((prev) => addThumbnailLayer(prev, "text"))}
                      className="studio-btn-primary w-full"
                    >
                      {t["thumbnail.addText"]}
                    </button>
                  )}
                </div>
              ) : null}

              {/* TAB 3: Badges & Stickers */}
              {activeTab === "badges" ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {BADGE_THEMES.map((theme) => (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => setBadgeTheme(theme)}
                        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                          badgeTheme.id === theme.id
                            ? "border-white/60 bg-white/15 text-brand-foreground"
                            : "border-white/10 bg-white/[0.03] text-brand-muted"
                        }`}
                      >
                        <span
                          className="h-3 w-3 rounded-full"
                          style={{ backgroundColor: theme.bgColor }}
                        />
                        <span>{theme.label}</span>
                      </button>
                    ))}
                  </div>

                  <div className="space-y-2">
                    <p className="font-medium text-brand-muted">{t["thumbnail.quickBadges"]}</p>
                    <div className="flex flex-wrap gap-2">
                      {QUICK_RECAP_BADGES.map((badge) => (
                        <button
                          key={badge}
                          type="button"
                          onClick={() => handleAddQuickBadge(badge)}
                          className="rounded-xl border border-white/15 bg-white/[0.05] px-3 py-1.5 text-xs font-bold text-brand-foreground transition hover:border-[var(--alice-primary)]/40 hover:bg-[var(--alice-primary)]/15"
                        >
                          {badge}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex gap-2 border-t border-white/10 pt-3">
                    <input
                      type="text"
                      value={customBadgeText}
                      onChange={(e) => setCustomBadgeText(e.target.value)}
                      placeholder={t["thumbnail.customBadgePlaceholder"]}
                      className="studio-input flex-1"
                    />
                    <button
                      type="button"
                      disabled={!customBadgeText.trim()}
                      onClick={() => {
                        handleAddQuickBadge(customBadgeText);
                        setCustomBadgeText("");
                      }}
                      className="studio-btn-primary shrink-0 !text-xs"
                    >
                      {t["thumbnail.addCustomBadge"]}
                    </button>
                  </div>
                </div>
              ) : null}

              {/* TAB 4: Safe Zones & Export */}
              {activeTab === "export" ? (
                <div className="space-y-4">
                  <label className="studio-subcard flex items-start gap-3 p-3.5 text-xs">
                    <input
                      type="checkbox"
                      data-testid="safe-zones-toggle"
                      checked={state.showSafeZones}
                      onChange={(e) =>
                        setState((prev) => ({
                          ...prev,
                          showSafeZones: e.target.checked,
                        }))
                      }
                      className="mt-0.5 h-4 w-4 accent-rose-500"
                    />
                    <div className="space-y-1">
                      <span className="font-semibold text-brand-foreground">
                        {t["thumbnail.safeZonesToggle"]}
                      </span>
                      <p className="leading-relaxed text-brand-muted">
                        {t["thumbnail.safeZonesNote"]}
                      </p>
                    </div>
                  </label>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => handleExport("png")}
                      className="studio-btn-primary w-full !py-3 !text-xs"
                    >
                      <IconDownload className="h-4 w-4" />
                      {t["thumbnail.downloadPng"]}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport("jpg")}
                      className="studio-btn-secondary w-full !border-[var(--alice-accent)]/55 !py-3 !text-xs !text-[var(--alice-link)]"
                    >
                      <IconDownload className="h-4 w-4" />
                      {t["thumbnail.downloadJpg"]}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
