"use client";

import { useEffect, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import {
  CAPTION_POSITIONS,
  CLIP_GRADES,
  COLLAGE_CLIP_STYLES,
  FRAME_BGS,
  FRAME_BORDER_COLORS,
  LOGO_MASKS,
  GENRE_BGM_PRESETS,
  LOGO_CORNERS,
  normalizeBgmPreset,
  ORIGINAL_AUDIO,
  QUALITIES,
  RATIOS,
  SUBTITLE_LANGUAGES,
  type Look,
} from "@alice/core/look";
import { sanitizeMovieTitle, type MovieContext } from "@alice/core/pipeline";
import { FONTS_CATALOG, resolveFontFamily } from "@alice/core/render";
import { ensureCsrfToken } from "@/lib/client-api";
import { clampLogoPositionPct } from "@/lib/look-preview";
import { dictionary, translate } from "@/lib/i18n";
import { CSRF_HEADER } from "@/lib/session";

type FontOption = { id: string; label: string; family: string };

const SAMPLE_CAPTION_BY_LANG: Record<string, string> = {
  my: "မင်္ဂလာပါ — ဒီဇာတ်လမ်းရဲ့ အဓိကအချက်ကို ကြည့်ကြရအောင်",
  en: "Watch closely as the story takes an unexpected turn",
};

const ASPECT_CLASS_BY_RATIO: Record<Look["ratio"], string> = {
  "9:16": "aspect-[9/16] max-w-[270px]",
  "4:5": "aspect-[4/5] max-w-[320px]",
  "1:1": "aspect-square max-w-[350px]",
  "16:9": "aspect-video max-w-[540px]",
  original: "aspect-video max-w-[540px]",
};

function defaultVerticalPct(position: Look["captionStyle"]["position"], isPosterBg: boolean): number {
  if (position === "top") return 12;
  if (position === "middle") return 50;
  return isPosterBg ? 74 : 84;
}

export function LookEditor({
  locale,
  lang,
  look,
  onChange,
  fonts,
  compact = false,
  mode,
  previewThumbUrl,
  previewVideoUrl,
  sampleCaptionText,
  suggestedBgm,
  movieTitle,
  movieContext,
  proClipCount,
}: {
  locale: Locale;
  lang: "my" | "en";
  look: Look;
  onChange: (next: Look) => void;
  fonts?: FontOption[];
  compact?: boolean;
  mode?: "MANUAL" | "SUBTITLE" | "AI" | "PRO" | "DUBBING";
  previewThumbUrl?: string | null;
  previewVideoUrl?: string | null;
  sampleCaptionText?: string | null;
  suggestedBgm?: Look["bgm"]["preset"] | null;
  movieTitle?: string | null;
  movieContext?: MovieContext | null;
  proClipCount?: number | null;
}) {
  const t = dictionary(locale);
  const [posterUploading, setPosterUploading] = useState(false);
  const [posterError, setPosterError] = useState<string | null>(null);
  const [hooksGenerating, setHooksGenerating] = useState(false);
  const [hookVariation, setHookVariation] = useState(0);
  const [aiCoverPrompt, setAiCoverPrompt] = useState("");
  const [aiCoverGenerating, setAiCoverGenerating] = useState(false);
  const [aiCoverProvider, setAiCoverProvider] = useState<string | null>(null);
  const [draggingCaption, setDraggingCaption] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewMuted, setPreviewMuted] = useState(true);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [previewVideoSize, setPreviewVideoSize] = useState<{ width: number; height: number } | null>(null);
  const [bgmPreviewPlaying, setBgmPreviewPlaying] = useState(false);
  const previewFrameRef = useRef<HTMLDivElement | null>(null);
  const logoDraggingRef = useRef(false);
  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const autoHooksKeyRef = useRef<string | null>(null);
  const lookRef = useRef(look);
  lookRef.current = look;

  const fontList =
    fonts && fonts.length > 0
      ? fonts
      : FONTS_CATALOG.map((f) => ({ id: f.id, label: f.label, family: f.family }));
  const fontFamily = look.customFontFamily || resolveFontFamily(look.fontId);

  const isPosterBg = look.layout === "fb_poster_bg";
  const isCollage3Stack = look.layout === "collage_3stack";
  const frameBg = look.frameBg ?? "crop";
  const blurStrength = look.blurStrength ?? 14;
  const frameDim = look.frameDim ?? 0.38;
  const isBlurFill = !isPosterBg && !isCollage3Stack && frameBg === "blur_fill";

  const fb = look.fbPoster ?? {
    hookLine1: "",
    hookLine2: "",
    titleTag: "",
    bgMode: "auto_blur" as const,
    bgImagePath: null,
    bgBlur: 12,
    bgDim: 0.38,
    clipGrade: "natural" as const,
  };

  const sampleImgSrc = previewThumbUrl || "/demo/scene-1.jpg";
  const subtitleLangMode = look.subtitleLang ?? "same";
  const effectiveSubMode = subtitleLangMode === "same" ? lang : subtitleLangMode;
  const primarySampleRaw =
    sampleCaptionText?.trim() || SAMPLE_CAPTION_BY_LANG[lang] || SAMPLE_CAPTION_BY_LANG.my!;
  const mySample = lang === "my" ? primarySampleRaw : SAMPLE_CAPTION_BY_LANG.my!;
  const enSample = lang === "en" ? primarySampleRaw : SAMPLE_CAPTION_BY_LANG.en!;
  const sampleTextRaw =
    effectiveSubMode === "none"
      ? ""
      : effectiveSubMode === "dual"
        ? `${mySample}\n${enSample}`
        : effectiveSubMode === "en"
          ? enSample
          : mySample;
  const sampleText = look.captionStyle.uppercase ? sampleTextRaw.toUpperCase() : sampleTextRaw;
  const previewFontPx = Math.max(
    13,
    Math.round((isPosterBg ? 15 : 20) * (look.captionStyle.size / 100)),
  );

  useEffect(() => {
    return () => {
      bgmAudioRef.current?.pause();
      bgmAudioRef.current = null;
    };
  }, []);

  useEffect(() => {
    const assetPath = look.customFontAssetPath;
    const family = look.customFontFamily;
    if (!assetPath || !family || typeof FontFace === "undefined") return;
    let disposed = false;
    void (async () => {
      let url: string | null = null;
      try {
        const response = await fetch(`/api/look/font?path=${encodeURIComponent(assetPath)}`, { credentials: "same-origin" });
        if (!response.ok) return;
        url = URL.createObjectURL(await response.blob());
        const face = new FontFace(family, `url(${url})`);
        await face.load();
        if (!disposed) document.fonts.add(face);
      } catch { /* leave the selected system font as fallback */ }
      finally { if (url) URL.revokeObjectURL(url); }
    })();
    return () => { disposed = true; };
  }, [look.customFontAssetPath, look.customFontFamily]);

  useEffect(() => {
    if (bgmPreviewPlaying && bgmAudioRef.current) {
      bgmAudioRef.current.volume = Math.max(0.1, Math.min(1, look.bgm.volume || 0.25));
    }
  }, [look.bgm.volume, bgmPreviewPlaying]);

  function stopBgmPreview() {
    bgmAudioRef.current?.pause();
    bgmAudioRef.current = null;
    setBgmPreviewPlaying(false);
  }

  function toggleBgmPreview() {
    if (bgmPreviewPlaying) {
      stopBgmPreview();
      return;
    }
    const preset = normalizeBgmPreset(look.bgm.preset);
    if (preset === "none") return;
    stopBgmPreview();
    const audio = new Audio(`/api/bgm/preview?preset=${encodeURIComponent(preset)}`);
    audio.loop = true;
    audio.volume = Math.max(0.1, Math.min(1, look.bgm.volume || 0.25));
    audio.onended = () => setBgmPreviewPlaying(false);
    audio.onerror = () => setBgmPreviewPlaying(false);
    bgmAudioRef.current = audio;
    setBgmPreviewPlaying(true);
    void audio.play().catch(() => setBgmPreviewPlaying(false));
  }

  const normalizedBgm = normalizeBgmPreset(look.bgm.preset);

  function bgmPresetLabel(preset: (typeof GENRE_BGM_PRESETS)[number]): string {
    if (preset === "horror-ambient") return t["studio.bgmPresetHorror"];
    if (preset === "romance-piano") return t["studio.bgmPresetRomance"];
    if (preset === "action-pulse") return t["studio.bgmPresetAction"];
    if (preset === "mystery-pad") return t["studio.bgmPresetMystery"];
    return t["studio.bgmPresetNone"];
  }

  function subLangLabel(sub: (typeof SUBTITLE_LANGUAGES)[number]): string {
    if (sub === "my") return t["studio.subLangMy"];
    if (sub === "en") return t["studio.subLangEn"];
    if (sub === "dual") return t["studio.subLangDual"];
    if (sub === "none") return t["studio.subLangNone"];
    return t["studio.subLangSame"];
  }

  useEffect(() => {
    if (mainVideoRef.current) {
      mainVideoRef.current.playbackRate = look.speed;
    }
    if (bgVideoRef.current) {
      bgVideoRef.current.playbackRate = look.speed;
    }
  }, [look.speed, previewVideoUrl, isPosterBg, isBlurFill]);

  useEffect(() => {
    setPreviewPlaying(false);
    setVideoTime(0);
    setPreviewVideoSize(null);
  }, [previewVideoUrl]);

  function togglePreviewPlayback() {
    const main = mainVideoRef.current;
    if (!main) return;
    if (main.paused) {
      void main.play().catch(() => {});
      if (bgVideoRef.current) {
        bgVideoRef.current.currentTime = main.currentTime;
        void bgVideoRef.current.play().catch(() => {});
      }
      setPreviewPlaying(true);
    } else {
      main.pause();
      bgVideoRef.current?.pause();
      setPreviewPlaying(false);
    }
  }

  function seekPreviewVideo(nextSec: number) {
    setVideoTime(nextSec);
    if (mainVideoRef.current) mainVideoRef.current.currentTime = nextSec;
    if (bgVideoRef.current) bgVideoRef.current.currentTime = nextSec;
  }

  function fmtMediaSec(sec: number): string {
    const whole = Math.max(0, Math.floor(sec));
    const m = Math.floor(whole / 60);
    const s = whole % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  const previewAspectByRatio: Record<Look["ratio"], number> = {
    "9:16": 9 / 16,
    "4:5": 4 / 5,
    "1:1": 1,
    "16:9": 16 / 9,
    original: previewVideoSize
      ? previewVideoSize.width / Math.max(1, previewVideoSize.height)
      : 16 / 9,
  };
  const previewCanvasAspect = isPosterBg ? 9 / 16 : previewAspectByRatio[look.ratio];
  const previewSourceAspect = previewVideoSize
    ? previewVideoSize.width / Math.max(1, previewVideoSize.height)
    : previewCanvasAspect;
  const blurRegionHeight = isPosterBg
    ? Math.min(1, previewCanvasAspect * (9 / 16))
    : isBlurFill
      ? Math.min(1, previewCanvasAspect / Math.max(0.01, previewSourceAspect))
      : 1;
  const blurRegionTop = (1 - blurRegionHeight) / 2;
  const blurBandY = Math.max(0, Math.min(98, look.blurBandY ?? 78));
  const blurBandHeight = Math.max(2, Math.min(100 - blurBandY, look.blurBandHeight ?? 18));
  const blurBandPreviewTopPct = (blurRegionTop + (blurRegionHeight * blurBandY) / 100) * 100;
  const blurBandPreviewHeightPct = blurRegionHeight * blurBandHeight;
  const blurBandPreviewStyle = {
    top: `${blurBandPreviewTopPct}%`,
    height: `${blurBandPreviewHeightPct}%`,
  };
  const activeVerticalPct = look.blurSourceSubs && look.captionStyle.subOverBlur
    ? Math.round(blurBandPreviewTopPct + blurBandPreviewHeightPct / 2)
    : typeof look.captionStyle.verticalPct === "number"
      ? Math.max(8, Math.min(92, look.captionStyle.verticalPct))
      : defaultVerticalPct(look.captionStyle.position, isPosterBg);

  const captionBold = look.captionStyle.bold !== false;
  const captionBoxBg = Boolean(look.captionStyle.boxBg);

  function patchFbPoster(patch: Partial<Look["fbPoster"]>) {
    onChange({
      ...look,
      fbPoster: { ...fb, ...patch },
    });
  }

  function setCaptionVerticalPct(pct: number) {
    const clamped = Math.max(8, Math.min(92, Math.round(pct)));
    const nextPos: Look["captionStyle"]["position"] =
      clamped < 38 ? "top" : clamped <= 62 ? "middle" : "bottom";
    onChange({
      ...look,
      captionStyle: {
        ...look.captionStyle,
        position: nextPos,
        verticalPct: clamped,
      },
    });
  }

  function updateLogoPosition(clientX: number, clientY: number) {
    const frame = previewFrameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    const position = clampLogoPositionPct(clientX, clientY, rect, look.logo.sizePct);
    if (!position) return;
    onChange({ ...look, logo: { ...look.logo, ...position } });
  }

  function updatePctFromClientY(clientY: number) {
    const frame = previewFrameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.height <= 0) return;
    const rawPct = ((clientY - rect.top) / rect.height) * 100;
    setCaptionVerticalPct(rawPct);
  }

  function handlePreviewVideoMetadata(video: HTMLVideoElement) {
    setVideoDuration(video.duration || 0);
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setPreviewVideoSize({ width: video.videoWidth, height: video.videoHeight });
    }
  }

  async function handleUploadPoster(file: File | null) {
    if (!file) return;
    setPosterError(null);
    setPosterUploading(true);
    try {
      const csrf = await ensureCsrfToken();
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/studio/background", {
        method: "POST",
        headers: csrf ? { [CSRF_HEADER]: csrf } : {},
        body: form,
      });
      const json = (await res.json().catch(() => ({}))) as {
        bgImagePath?: string;
        error?: string;
      };
      if (!res.ok || !json.bgImagePath) {
        setPosterError(json.error ?? "Upload failed");
      } else {
        setAiCoverProvider(null);
        patchFbPoster({ bgMode: "poster_image", bgImagePath: json.bgImagePath });
      }
    } catch {
      setPosterError("Background image upload failed");
    } finally {
      setPosterUploading(false);
    }
  }

  async function handleGenerateHooks(opts?: { variation?: number; force?: boolean }) {
    const nextVar = opts?.variation ?? hookVariation;
    const latest = lookRef.current;
    const latestFb = latest.fbPoster ?? fb;
    const cleanTitle =
      sanitizeMovieTitle(movieTitle ?? "") ||
      sanitizeMovieTitle(movieContext?.title ?? "") ||
      movieTitle?.trim() ||
      movieContext?.title?.trim() ||
      (latestFb.titleTag && latestFb.titleTag !== "Movie Recap (2026)" ? latestFb.titleTag : "");

    setHooksGenerating(true);
    setPosterError(null);
    try {
      const csrf = await ensureCsrfToken();
      const res = await fetch("/api/studio/hooks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { [CSRF_HEADER]: csrf } : {}),
        },
        body: JSON.stringify({
          title: cleanTitle || undefined,
          movieContext: movieContext ?? null,
          lang,
          variation: nextVar,
        }),
      });
      if (!res.ok) return;
      const json = (await res.json().catch(() => null)) as {
        titleTag?: string;
        hookLine1?: string;
        hookLine2?: string;
      } | null;
      if (!json) return;

      const cur = lookRef.current;
      const curFb = cur.fbPoster ?? fb;
      const resolvedTitleTag =
        json.titleTag?.trim() ||
        cleanTitle ||
        (curFb.titleTag === "Movie Recap (2026)" ? "" : curFb.titleTag) ||
        "Movie Recap (2026)";

      onChange({
        ...cur,
        fbPoster: {
          ...curFb,
          titleTag: opts?.force || !curFb.titleTag || curFb.titleTag === "Movie Recap (2026)"
            ? resolvedTitleTag
            : curFb.titleTag,
          hookLine1: json.hookLine1?.trim() || curFb.hookLine1,
          hookLine2: json.hookLine2?.trim() || curFb.hookLine2,
        },
      });
    } finally {
      setHooksGenerating(false);
    }
  }

  async function handleGenerateAiCover() {
    const latest = lookRef.current;
    const latestFb = latest.fbPoster ?? fb;
    const cleanTitle =
      sanitizeMovieTitle(movieTitle ?? "") ||
      sanitizeMovieTitle(movieContext?.title ?? "") ||
      movieTitle?.trim() ||
      movieContext?.title?.trim() ||
      latestFb.titleTag ||
      undefined;

    setAiCoverGenerating(true);
    setPosterError(null);
    try {
      const csrf = await ensureCsrfToken();
      const res = await fetch("/api/studio/cover", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { [CSRF_HEADER]: csrf } : {}),
        },
        body: JSON.stringify({
          title: cleanTitle,
          movieContext: movieContext ?? null,
          hookLine1: latestFb.hookLine1 || undefined,
          hookLine2: latestFb.hookLine2 || undefined,
          customPrompt: aiCoverPrompt.trim() || undefined,
          lang,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        bgImagePath?: string;
        provider?: string;
        error?: string;
      };
      if (!res.ok || !json.bgImagePath) {
        setPosterError(json.error ?? "AI cover generation failed");
        return;
      }
      setAiCoverProvider(json.provider ?? "ai");
      onChange({
        ...lookRef.current,
        fbPoster: {
          ...(lookRef.current.fbPoster ?? fb),
          bgMode: "ai_cover",
          bgImagePath: json.bgImagePath,
        },
      });
    } catch {
      setPosterError("AI cover generation failed");
    } finally {
      setAiCoverGenerating(false);
    }
  }

  useEffect(() => {
    const verticalActive = isPosterBg || look.ratio === "9:16";
    if (!verticalActive) return;

    const resolvedTitle =
      sanitizeMovieTitle(movieTitle ?? "") ||
      sanitizeMovieTitle(movieContext?.title ?? "") ||
      movieTitle?.trim() ||
      movieContext?.title?.trim() ||
      "";
    const hasCustomContext = Boolean(resolvedTitle || movieContext);
    if (!hasCustomContext) return;

    const key = `${resolvedTitle}|${movieContext?.genre ?? ""}|${movieContext?.vibeSummary ?? ""}|${lang}`;
    const isGenericHook1 =
      !fb.hookLine1.trim() ||
      fb.hookLine1 === "YOU WON'T EXPECT THIS ENDING" ||
      fb.hookLine1 === "မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်းပိုင်း";
    const isGenericHook2 = !fb.hookLine2.trim();
    const isGenericTitle = !fb.titleTag.trim() || fb.titleTag === "Movie Recap (2026)";

    if (autoHooksKeyRef.current !== key && (isGenericHook1 || isGenericHook2 || isGenericTitle)) {
      autoHooksKeyRef.current = key;
      void handleGenerateHooks({ variation: 0, force: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPosterBg, look.ratio, movieTitle, movieContext, lang]);

  const audioOptionLabel = (oa: Look["originalAudio"]) => {
    if (oa === "duck") return t["studio.origAudioDub"];
    if (oa === "keep") return t["studio.origAudioKeep"];
    return t["studio.origAudioMute"];
  };

  return (
    <div data-testid="look-editor" className="grid min-w-0 items-start gap-4 lg:gap-6 lg:grid-cols-[1.05fr_1.15fr]">
      <div className="order-2 min-w-0 space-y-4 lg:order-1">
        {/* Layout Switcher: Standard Frame vs Blur-Fill vs Facebook 9:16 Poster-Background Composite */}
        <div className="studio-subcard space-y-3 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-brand-muted">{t["look.layoutLabel"]}</span>
              {mode === "PRO" && typeof proClipCount === "number" && proClipCount > 0 ? (
                <span className="rounded-md border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--alice-link)]">
                  {translate(locale, "studio.proClipCount", { count: proClipCount })}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-black/40 p-1 text-xs">
              <button
                type="button"
                onClick={() => onChange({ ...look, layout: "standard" })}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  look.layout === "standard" ? "bg-[var(--alice-primary)]/15 text-brand-foreground" : "text-brand-muted hover:text-brand-foreground"
                }`}
              >
                {t["look.layoutStandard"]}
              </button>
              <button
                type="button"
                onClick={() => onChange({ ...look, layout: "collage_3stack", ratio: "9:16" })}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  isCollage3Stack ? "bg-gradient-to-r from-amber-500 to-rose-600 text-brand-foreground shadow-sm" : "text-brand-muted hover:text-brand-foreground"
                }`}
              >
                {t["look.layoutCollage3Stack"]}
              </button>
              <button
                type="button"
                onClick={() => {
                  const cleanTitle =
                    sanitizeMovieTitle(movieTitle ?? "") ||
                    sanitizeMovieTitle(movieContext?.title ?? "") ||
                    movieTitle?.trim() ||
                    movieContext?.title?.trim() ||
                    "";
                  onChange({
                    ...look,
                    layout: "fb_poster_bg",
                    ratio: "9:16",
                    fbPoster: {
                      ...fb,
                      hookLine1:
                        fb.hookLine1 ||
                        (cleanTitle
                          ? ""
                          : lang === "my"
                            ? "မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်းပိုင်း"
                            : "YOU WON'T EXPECT THIS ENDING"),
                      titleTag:
                        (fb.titleTag && fb.titleTag !== "Movie Recap (2026)" ? fb.titleTag : "") ||
                        cleanTitle ||
                        "Movie Recap (2026)",
                    },
                  });
                }}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  isPosterBg
                    ? "bg-gradient-to-r from-amber-500 to-rose-600 text-brand-foreground shadow-sm"
                    : "text-brand-muted hover:text-brand-foreground"
                }`}
              >
                {t["look.layoutFbPoster"]}
              </button>
            </div>
          </div>

          {isCollage3Stack ? (
            <div className="grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs"><span className="text-brand-muted">{t["look.hookLine1"]}</span><input className="studio-input !py-1.5" value={fb.hookLine1} onChange={(e) => patchFbPoster({ hookLine1: e.target.value })} maxLength={80} /></label>
              <label className="space-y-1 text-xs"><span className="text-brand-muted">{t["look.hookLine2"]}</span><input className="studio-input !py-1.5" value={fb.hookLine2} onChange={(e) => patchFbPoster({ hookLine2: e.target.value })} maxLength={80} /></label>
              <label className="space-y-1 text-xs"><span className="text-brand-muted">{t["look.collageAccent"]}</span><input type="color" className="h-9 w-full rounded border border-white/15 bg-black" value={fb.accentColor} onChange={(e) => patchFbPoster({ accentColor: e.target.value.toUpperCase() })} /></label>
              <label className="space-y-1 text-xs"><span className="text-brand-muted">{t["look.collageClipStyle"]}</span><select className="studio-input !py-1.5" value={fb.collageClipStyle} onChange={(e) => patchFbPoster({ collageClipStyle: e.target.value as Look["fbPoster"]["collageClipStyle"] })}>{COLLAGE_CLIP_STYLES.map((style) => <option key={style} value={style}>{t[style === "bw_contrast" ? "look.collageStyleBw" : style === "warm_film" ? "look.collageStyleWarm" : "look.collageStyleZoom"]}</option>)}</select></label>
              <label className="space-y-1 text-xs sm:col-span-2"><span className="text-brand-muted">{t["look.collageSeriesTitle"]}</span><input className="studio-input !py-1.5" value={fb.seriesTitle} onChange={(e) => patchFbPoster({ seriesTitle: e.target.value })} maxLength={60} /></label>
            </div>
          ) : null}
          {!isPosterBg && !isCollage3Stack ? (
            <div className="space-y-3 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-brand-muted">{t["look.frameBgLabel"]}</span>
                <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-black/40 p-1">
                  {FRAME_BGS.map((bg) => (
                    <button
                      key={bg}
                      type="button"
                      onClick={() => onChange({ ...look, frameBg: bg })}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                        frameBg === bg ? "bg-white/15 text-brand-foreground" : "text-brand-muted hover:text-brand-foreground"
                      }`}
                    >
                      {bg === "blur_fill" ? t["look.frameBgBlurFill"] : t["look.frameBgCrop"]}
                    </button>
                  ))}
                </div>
              </div>

              {isBlurFill ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="text-brand-muted">
                      {t["look.bgBlur"]} ({blurStrength})
                    </span>
                    <input
                      type="range"
                      min={2}
                      max={35}
                      step={2}
                      value={blurStrength}
                      onChange={(e) => onChange({ ...look, blurStrength: Number(e.target.value) })}
                      className="w-full accent-rose-500"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="text-brand-muted">
                      {t["look.bgDim"]} ({Math.round(frameDim * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={0.85}
                      step={0.05}
                      value={frameDim}
                      onChange={(e) => onChange({ ...look, frameDim: Number(e.target.value) })}
                      className="w-full accent-rose-500"
                    />
                  </label>
                </div>
              ) : null}

              {look.ratio === "9:16" ? (
                <div className="space-y-2.5 rounded-xl border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20/[0.05] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--alice-link)]">
                      9:16 {t["look.titleTag"]} & Hooks
                    </span>
                    <button
                      type="button"
                      disabled={hooksGenerating}
                      onClick={() => {
                        const nextV = hookVariation + 1;
                        setHookVariation(nextV);
                        void handleGenerateHooks({ variation: nextV, force: true });
                      }}
                      className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-[11px] font-medium text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20 disabled:opacity-50"
                    >
                      {hooksGenerating ? t["look.regeneratingHooks"] : t["look.regenerateHooksBtn"]}
                    </button>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      maxLength={80}
                      value={fb.hookLine1}
                      onChange={(e) => patchFbPoster({ hookLine1: e.target.value })}
                      placeholder={t["look.hookLine1"]}
                      className="studio-input !py-1 text-xs sm:col-span-2"
                    />
                    <input
                      type="text"
                      maxLength={80}
                      value={fb.hookLine2}
                      onChange={(e) => patchFbPoster({ hookLine2: e.target.value })}
                      placeholder={t["look.hookLine2"]}
                      className="studio-input !py-1 text-xs"
                    />
                    <input
                      type="text"
                      maxLength={60}
                      value={fb.titleTag}
                      onChange={(e) => patchFbPoster({ titleTag: e.target.value })}
                      placeholder={t["look.titleTag"]}
                      className="studio-input !py-1 text-xs"
                    />
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
              <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
                <span className="text-[11px] text-brand-muted">
                  {movieTitle || movieContext ? t["look.autoHooksHint"] : ""}
                </span>
                <button
                  type="button"
                  disabled={hooksGenerating}
                  onClick={() => {
                    const nextV = hookVariation + 1;
                    setHookVariation(nextV);
                    void handleGenerateHooks({ variation: nextV, force: true });
                  }}
                  className="rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-[11px] font-medium text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20 disabled:opacity-50"
                >
                  {hooksGenerating ? t["look.regeneratingHooks"] : t["look.regenerateHooksBtn"]}
                </button>
              </div>

              <label className="block space-y-1 text-xs sm:col-span-2">
                <span className="text-[var(--alice-link)]">{t["look.hookLine1"]}</span>
                <input
                  type="text"
                  maxLength={80}
                  value={fb.hookLine1}
                  onChange={(e) => patchFbPoster({ hookLine1: e.target.value })}
                  placeholder={
                    lang === "my"
                      ? "ဥပမာ - ဆုမဲပေါက်လို့ ပျော်ရွှင်နေတဲ့"
                      : "Top attention headline..."
                  }
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-[var(--alice-link)]">{t["look.hookLine2"]}</span>
                <input
                  type="text"
                  maxLength={80}
                  value={fb.hookLine2}
                  onChange={(e) => patchFbPoster({ hookLine2: e.target.value })}
                  placeholder={lang === "my" ? "ဥပမာ - ကောင်မလေး" : "Red punchline..."}
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-yellow-200/90">{t["look.titleTag"]}</span>
                <input
                  type="text"
                  maxLength={60}
                  value={fb.titleTag}
                  onChange={(e) => patchFbPoster({ titleTag: e.target.value })}
                  placeholder={movieTitle?.trim() || "Movie title"}
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["look.bgMode"]}</span>
                <select
                  value={fb.bgMode}
                  onChange={(e) =>
                    patchFbPoster({ bgMode: e.target.value as Look["fbPoster"]["bgMode"] })
                  }
                  className="studio-input !py-1.5"
                >
                  <option value="auto_blur">{t["look.bgAutoBlur"]}</option>
                  <option value="poster_image">{t["look.bgPosterImage"]}</option>
                  <option value="ai_cover">{t["look.bgAiCover"]}</option>
                </select>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["look.clipGrade"]}</span>
                <select
                  value={fb.clipGrade}
                  onChange={(e) =>
                    patchFbPoster({ clipGrade: e.target.value as Look["fbPoster"]["clipGrade"] })
                  }
                  className="studio-input !py-1.5"
                >
                  {CLIP_GRADES.map((g) => (
                    <option key={g} value={g}>
                      {g === "noir_bw" ? "Noir B&W" : g === "cinematic" ? "Cinematic" : "Natural"}
                    </option>
                  ))}
                </select>
              </label>

              {fb.bgMode === "poster_image" ? (
                <div className="space-y-1.5 text-xs sm:col-span-2">
                  <span className="block text-brand-muted">{t["look.uploadPoster"]}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                      disabled={posterUploading}
                      onChange={(e) => void handleUploadPoster(e.target.files?.[0] ?? null)}
                      className="flex-1 rounded-xl border border-dashed border-white/20 bg-black/40 p-2 text-xs text-brand-muted"
                    />
                    {fb.bgImagePath ? (
                      <button
                        type="button"
                        onClick={() => patchFbPoster({ bgImagePath: null, bgMode: "auto_blur" })}
                        className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1.5 text-xs text-[var(--alice-link)]"
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                  {posterUploading ? (
                    <p className="text-[11px] text-brand-muted">{t["common.loading"]}</p>
                  ) : null}
                  {posterError ? <p className="text-[11px] text-[var(--alice-link)]">{posterError}</p> : null}
                </div>
              ) : null}

              {fb.bgMode === "ai_cover" ? (
                <div className="space-y-2.5 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15/[0.06] p-3 text-xs sm:col-span-2">
                  <label className="block space-y-1">
                    <span className="text-[var(--alice-link)]">{t["look.aiCoverPromptLabel"]}</span>
                    <input
                      type="text"
                      maxLength={300}
                      value={aiCoverPrompt}
                      onChange={(e) => setAiCoverPrompt(e.target.value)}
                      placeholder={t["look.aiCoverPromptPlaceholder"]}
                      className="studio-input !py-1.5 text-xs"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={aiCoverGenerating}
                      onClick={() => void handleGenerateAiCover()}
                      className="studio-btn-primary !px-3.5 !py-1.5 !text-xs"
                    >
                      {aiCoverGenerating
                        ? t["look.aiCoverGenerating"]
                        : t["look.aiCoverGenerateBtn"]}
                    </button>
                    {fb.bgImagePath ? (
                      <button
                        type="button"
                        onClick={() => {
                          setAiCoverProvider(null);
                          patchFbPoster({ bgImagePath: null, bgMode: "auto_blur" });
                        }}
                        className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1.5 text-xs text-[var(--alice-link)]"
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                  {fb.bgImagePath ? (
                    <p className="text-[11px] text-[var(--alice-link)]">
                      ✓ {t["look.aiCoverReady"]}
                      {aiCoverProvider ? ` (${aiCoverProvider})` : ""}
                    </p>
                  ) : null}
                  {posterError ? <p className="text-[11px] text-[var(--alice-link)]">{posterError}</p> : null}
                </div>
              ) : null}

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">
                  {t["look.bgBlur"]} ({fb.bgBlur})
                </span>
                <input
                  type="range"
                  min={0}
                  max={30}
                  step={2}
                  value={fb.bgBlur}
                  onChange={(e) => patchFbPoster({ bgBlur: Number(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">
                  {t["look.bgDim"]} ({Math.round(fb.bgDim * 100)}%)
                </span>
                <input
                  type="range"
                  min={0}
                  max={0.8}
                  step={0.05}
                  value={fb.bgDim}
                  onChange={(e) => patchFbPoster({ bgDim: Number(e.target.value) })}
                  className="w-full accent-amber-400"
                />
              </label>
            </div>
          )}
        </div>

        {/* Video Size / Font / Caption Styles */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.ratioLabel"]}</span>
            <select
              disabled={isPosterBg || isCollage3Stack}
              value={isPosterBg || isCollage3Stack ? "9:16" : look.ratio}
              onChange={(e) => onChange({ ...look, ratio: e.target.value as Look["ratio"] })}
              className="studio-input !py-1.5 disabled:opacity-60"
            >
              {RATIOS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.qualityLabel"]}</span>
            <select
              value={look.quality}
              onChange={(e) => onChange({ ...look, quality: e.target.value as Look["quality"] })}
              className="studio-input !py-1.5"
            >
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q === "720p" ? t["studio.qualityBalanced"] : t["studio.qualityHigh"]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.fontLabel"]}</span>
            <select
              value={look.fontId}
              onChange={(e) => onChange({ ...look, fontId: e.target.value })}
              className="studio-input !py-1.5"
            >
              {fontList.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs sm:col-span-2">
            <span className="text-brand-muted">{t["look.customFontUpload"]}</span>
            <input type="file" accept=".ttf,.otf,font/ttf,font/otf" className="studio-input !py-1.5" onChange={async (e) => {
              const file = e.currentTarget.files?.[0];
              if (!file) return;
              if (!/\.(ttf|otf)$/i.test(file.name)) return;
              const family = `AliceCustom_${file.name.replace(/[^a-z0-9]/gi, "_").slice(0, 48)}`;
              try {
                const fontUrl = URL.createObjectURL(file);
                const face = new FontFace(family, `url(${fontUrl})`);
                await face.load();
                URL.revokeObjectURL(fontUrl);
                document.fonts.add(face);
                const csrf = await ensureCsrfToken();
                const form = new FormData(); form.append("file", file);
                const response = await fetch("/api/look/font", { method: "POST", headers: csrf ? { [CSRF_HEADER]: csrf } : {}, body: form });
                const result = await response.json().catch(() => ({})) as { fontAssetPath?: string };
                if (!response.ok || !result.fontAssetPath) { setPosterError(t["look.fontUploadFailed"]); return; }
                onChange({ ...look, customFontFamily: family, customFontAssFamily: file.name.replace(/\.(ttf|otf)$/i, "").slice(0, 100), customFontFileName: file.name, customFontAssetPath: result.fontAssetPath });
              } catch { setPosterError(t["look.fontUploadFailed"]); }
            }} />
            {look.customFontFileName ? <span className="text-[10px] text-brand-muted">{look.customFontFileName}</span> : null}
            {look.customFontFileName ? <input type="text" aria-label={t["look.customFontFamily"]} placeholder={t["look.customFontFamily"]} value={look.customFontAssFamily ?? ""} onChange={(e) => onChange({ ...look, customFontAssFamily: e.target.value })} className="studio-input !py-1.5" /> : null}
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.subLangLabel"]}</span>
            <select
              value={subtitleLangMode}
              onChange={(e) =>
                onChange({
                  ...look,
                  subtitleLang: e.target.value as Look["subtitleLang"],
                })
              }
              className="studio-input !py-1.5"
            >
              {SUBTITLE_LANGUAGES.map((sub) => (
                <option key={sub} value={sub}>
                  {subLangLabel(sub)}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.subSizeLabel"]}</span>
            <select
              value={String(look.captionStyle.size)}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: { ...look.captionStyle, size: Number(e.target.value) },
                })
              }
              className="studio-input !py-1.5"
            >
              <option value="80">S (80%)</option>
              <option value="100">M (100%)</option>
              <option value="135">L (135%)</option>
              <option value="160">XL (160%)</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.subPosLabel"]}</span>
            <select
              value={look.captionStyle.position}
              onChange={(e) => {
                const pos = e.target.value as Look["captionStyle"]["position"];
                onChange({
                  ...look,
                  captionStyle: {
                    ...look.captionStyle,
                    position: pos,
                    verticalPct: defaultVerticalPct(pos, isPosterBg),
                  },
                });
              }}
              className="studio-input !py-1.5"
            >
              {CAPTION_POSITIONS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.maxLinesLabel"]}</span>
            <select
              value={String(look.captionStyle.maxLines)}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: { ...look.captionStyle, maxLines: Number(e.target.value) },
                })
              }
              className="studio-input !py-1.5"
            >
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.colorLabel"]}</span>
            <input
              type="color"
              value={look.captionStyle.color}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: { ...look.captionStyle, color: e.target.value.toUpperCase() },
                })
              }
              className="h-9 w-full cursor-pointer rounded-lg border border-white/15 bg-black/60 px-1 py-0.5"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.strokeColorLabel"]}</span>
            <input
              type="color"
              value={look.captionStyle.strokeColor}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: { ...look.captionStyle, strokeColor: e.target.value.toUpperCase() },
                })
              }
              className="h-9 w-full cursor-pointer rounded-lg border border-white/15 bg-black/60 px-1 py-0.5"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">
              {t["studio.strokeWidthLabel"]} ({look.captionStyle.strokeWidth}px)
            </span>
            <input
              type="range"
              min={0}
              max={8}
              step={1}
              value={look.captionStyle.strokeWidth}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: { ...look.captionStyle, strokeWidth: Number(e.target.value) },
                })
              }
              className="mt-2 w-full accent-rose-500"
            />
          </label>
        </div>

        {/* Fine Caption Position (Y%) + Bold + Box Background */}
        <div className="studio-subcard space-y-3 p-3.5">
          <label className="flex items-center gap-2 text-xs text-brand-muted">
            <input
              type="checkbox"
              checked={Boolean(look.blurSourceSubs && look.captionStyle.subOverBlur)}
              onChange={(event) => onChange({
                ...look,
                blurSourceSubs: event.target.checked ? true : look.blurSourceSubs,
                captionStyle: { ...look.captionStyle, subOverBlur: event.target.checked },
              })}
              className="h-4 w-4 accent-rose-500"
            />
            <span>{t["look.subOverBlur"]}</span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.boxOpacity"]} ({Math.round(look.captionStyle.boxOpacity * 100)}%)</span><input type="range" min="0" max="1" step="0.05" value={look.captionStyle.boxOpacity} onChange={(e) => onChange({ ...look, captionStyle: { ...look.captionStyle, boxOpacity: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
            <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.strokeStrength"]} ({look.captionStyle.strokeStrength})</span><input type="range" min="0" max="10" value={look.captionStyle.strokeStrength} onChange={(e) => onChange({ ...look, captionStyle: { ...look.captionStyle, strokeStrength: Number(e.target.value), strokeWidth: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-brand-muted">
              {t["look.captionYLabel"]} ({activeVerticalPct}%)
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {[
                { label: t["look.captionPresetTop"], pct: 12 },
                { label: t["look.captionPresetCenter"], pct: 50 },
                { label: t["look.captionPresetReels"], pct: 74 },
                { label: t["look.captionPresetBottom"], pct: 86 },
              ].map((preset) => (
                <button
                  key={preset.pct}
                  type="button"
                  disabled={look.blurSourceSubs && look.captionStyle.subOverBlur}
                  onClick={() => setCaptionVerticalPct(preset.pct)}
                  className={`min-h-9 rounded-lg border px-2.5 py-1 text-[11px] transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    Math.abs(activeVerticalPct - preset.pct) <= 3
                      ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                      : "border-white/10 bg-black/40 text-brand-muted hover:text-white"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <input
            type="range"
            min={8}
            max={92}
            step={1}
            value={activeVerticalPct}
            disabled={look.blurSourceSubs && look.captionStyle.subOverBlur}
            onChange={(e) => setCaptionVerticalPct(Number(e.target.value))}
            className="w-full touch-pan-x accent-rose-500 disabled:opacity-45"
          />

          <div className="flex flex-wrap items-center gap-5 pt-0.5 text-xs text-brand-muted">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={captionBold}
                onChange={(e) =>
                  onChange({
                    ...look,
                    captionStyle: { ...look.captionStyle, bold: e.target.checked },
                  })
                }
                className="h-4 w-4 accent-rose-500"
              />
              <span>{t["look.captionBold"]}</span>
            </label>

            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={captionBoxBg}
                onChange={(e) =>
                  onChange({
                    ...look,
                    captionStyle: { ...look.captionStyle, boxBg: e.target.checked },
                  })
                }
                className="h-4 w-4 accent-rose-500"
              />
              <span>{t["look.captionBoxBg"]}</span>
            </label>

            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(look.blurSourceSubs)}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  onChange({
                    ...look,
                    blurSourceSubs: enabled,
                    captionStyle: {
                      ...look.captionStyle,
                      ...(enabled ? {} : { subOverBlur: false }),
                    },
                  });
                }}
                className="h-4 w-4 accent-rose-500"
              />
              <span>{t["studio.blurSourceSubsLabel"]}</span>
            </label>

            {!compact ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={look.captionStyle.uppercase}
                  onChange={(e) =>
                    onChange({
                      ...look,
                      captionStyle: { ...look.captionStyle, uppercase: e.target.checked },
                    })
                  }
                  className="h-4 w-4 accent-rose-500"
                />
                <span>{t["studio.uppercaseLabel"]}</span>
              </label>
            ) : null}
          </div>
          {look.blurSourceSubs ? (
            <div data-testid="blur-band-controls" className="grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
              <label className="block min-w-0 space-y-1.5 text-xs">
                <span className="flex items-center justify-between gap-2 text-brand-muted">
                  <span>{t["studio.blurBandTopLabel"]}</span>
                  <span className="shrink-0 tabular-nums text-brand-muted">{blurBandY}%</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={98}
                  step={1}
                  value={blurBandY}
                  onChange={(e) => {
                    const nextY = Number(e.target.value);
                    onChange({
                      ...look,
                      blurBandY: nextY,
                      blurBandHeight: Math.min(look.blurBandHeight ?? 18, 100 - nextY),
                    });
                  }}
                  className="w-full touch-pan-x accent-rose-500"
                />
              </label>
              <label className="block min-w-0 space-y-1.5 text-xs">
                <span className="flex items-center justify-between gap-2 text-brand-muted">
                  <span>{t["studio.blurBandHeightLabel"]}</span>
                  <span className="shrink-0 tabular-nums text-brand-muted">{blurBandHeight}%</span>
                </span>
                <input
                  type="range"
                  min={2}
                  max={Math.max(2, 100 - blurBandY)}
                  step={1}
                  value={blurBandHeight}
                  onChange={(e) => onChange({ ...look, blurBandHeight: Number(e.target.value) })}
                  className="w-full touch-pan-x accent-rose-500"
                />
              </label>
            </div>
          ) : null}
        </div>

        {!compact ? (
          <>
            <div className="studio-subcard grid gap-3 p-3.5 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">
                  {t["studio.zoomLabel"]} ({look.zoom.toFixed(2)}x)
                </span>
                <input
                  type="range"
                  min={1}
                  max={1.5}
                  step={0.05}
                  value={look.zoom}
                  onChange={(e) => onChange({ ...look, zoom: Number(e.target.value) })}
                  className="w-full accent-rose-500"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">
                  {t["studio.speedLabel"]} ({look.speed.toFixed(2)}x)
                </span>
                <input
                  type="range"
                  min={0.75}
                  max={1.5}
                  step={0.05}
                  value={look.speed}
                  onChange={(e) => onChange({ ...look, speed: Number(e.target.value) })}
                  className="w-full accent-rose-500"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">
                  {t["studio.randCropLabel"]} ({look.randCropPx})
                </span>
                <input
                  type="range"
                  min={0}
                  max={16}
                  step={2}
                  value={look.randCropPx}
                  onChange={(e) => onChange({ ...look, randCropPx: Number(e.target.value) })}
                  className="w-full accent-rose-500"
                />
              </label>

              <label className="flex items-center gap-2 pt-3 text-xs text-brand-muted">
                <input
                  type="checkbox"
                  checked={look.mirror}
                  onChange={(e) => onChange({ ...look, mirror: e.target.checked })}
                  className="h-4 w-4 accent-rose-500"
                />
                <span>{t["studio.mirrorLabel"]}</span>
              </label>
            </div>

            {mode !== "MANUAL" ? (
              <div className="studio-subcard space-y-3 p-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-brand-muted">{t["studio.bgmFreeLabel"]}</span>
                      {suggestedBgm && suggestedBgm !== "none" ? (
                        <span className="rounded bg-[var(--alice-accent)]/20 px-1.5 py-0.5 text-[10px] text-[var(--alice-link)]">
                          {t["studio.bgmSuggestedBadge"]}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={normalizedBgm}
                        onChange={(e) => {
                          stopBgmPreview();
                          onChange({
                            ...look,
                            bgm: {
                              ...look.bgm,
                              preset: e.target.value as Look["bgm"]["preset"],
                            },
                          });
                        }}
                        className="studio-input !py-1.5 flex-1"
                      >
                        {GENRE_BGM_PRESETS.map((b) => (
                          <option key={b} value={b}>
                            {bgmPresetLabel(b)}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={normalizedBgm === "none"}
                        onClick={toggleBgmPreview}
                        className="shrink-0 rounded-lg border border-white/15 bg-black/50 px-2.5 py-1.5 text-[11px] font-medium text-brand-muted hover:border-[var(--alice-primary)]/40 disabled:opacity-40"
                      >
                        {bgmPreviewPlaying ? `■ ${t["studio.bgmStopBtn"]}` : `▶ ${t["studio.bgmPreviewBtn"]}`}
                      </button>
                    </div>
                  </div>

                  <label className="block space-y-1 text-xs">
                    <span className="text-brand-muted">
                      {t["studio.bgmVolumeLabel"]} ({Math.round(look.bgm.volume * 100)}%)
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={0.6}
                      step={0.05}
                      value={look.bgm.volume}
                      onChange={(e) =>
                        onChange({
                          ...look,
                          bgm: { ...look.bgm, volume: Number(e.target.value) },
                        })
                      }
                      className="mt-2 w-full accent-rose-500"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <span className="text-brand-muted">{t["studio.origAudioLabel"]}</span>
                    <select
                      value={look.originalAudio}
                      onChange={(e) =>
                        onChange({
                          ...look,
                          originalAudio: e.target.value as Look["originalAudio"],
                        })
                      }
                      className="studio-input !py-1.5"
                    >
                      {ORIGINAL_AUDIO.map((oa) => (
                        <option key={oa} value={oa}>
                          {audioOptionLabel(oa)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {normalizedBgm !== "none" ? (
                  <label className="flex items-center gap-2 text-xs text-brand-muted">
                    <input
                      type="checkbox"
                      checked={look.bgm.autoDuck !== false}
                      onChange={(e) =>
                        onChange({
                          ...look,
                          bgm: { ...look.bgm, autoDuck: e.target.checked },
                        })
                      }
                      className="h-4 w-4 accent-rose-500"
                    />
                    <span>{t["studio.bgmAutoDuckLabel"]}</span>
                  </label>
                ) : null}
              </div>
            ) : null}

            <div className="studio-subcard grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
              <label className="flex items-center gap-2 text-xs text-brand-muted">
                <input
                  type="checkbox"
                  checked={look.logo.enabled}
                  onChange={(e) =>
                    onChange({ ...look, logo: { ...look.logo, enabled: e.target.checked } })
                  }
                  className="h-4 w-4 accent-rose-500"
                />
                <span>{t["studio.logoEnabledLabel"]}</span>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["studio.logoTextLabel"]}</span>
                <input
                  type="text"
                  maxLength={40}
                  value={look.logo.text}
                  onChange={(e) =>
                    onChange({ ...look, logo: { ...look.logo, text: e.target.value } })
                  }
                  placeholder="@alice"
                  className="studio-input !py-1"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["studio.logoCornerLabel"]}</span>
                <select
                  value={look.logo.corner}
                  onChange={(e) =>
                    onChange({
                      ...look,
                      logo: {
                        ...look.logo,
                        corner: e.target.value as Look["logo"]["corner"],
                        xPct: e.target.value.endsWith("l") ? 12 : 88,
                        yPct: e.target.value.startsWith("t") ? 10 : 90,
                      },
                    })
                  }
                  className="studio-input !py-1.5"
                >
                  {LOGO_CORNERS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["look.logoMask"]}</span>
                <select className="studio-input !py-1.5" value={look.logo.mask} onChange={(e) => onChange({ ...look, logo: { ...look.logo, mask: e.target.value as Look["logo"]["mask"] } })}>{LOGO_MASKS.map((mask) => <option key={mask} value={mask}>{t[mask === "original" ? "look.logoMaskOriginal" : mask === "circle" ? "look.logoMaskCircle" : "look.logoMaskSquare"]}</option>)}</select>
              </label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.logoSize"]} ({look.logo.sizePct}%)</span><input type="range" min="4" max="40" value={look.logo.sizePct} onChange={(e) => onChange({ ...look, logo: { ...look.logo, sizePct: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.logoX"]} ({look.logo.xPct}%)</span><input type="range" min="0" max="100" value={look.logo.xPct} onChange={(e) => onChange({ ...look, logo: { ...look.logo, xPct: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.logoY"]} ({look.logo.yPct}%)</span><input type="range" min="0" max="100" value={look.logo.yPct} onChange={(e) => onChange({ ...look, logo: { ...look.logo, yPct: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
            </div>

            <div className="studio-subcard grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
              <label className="flex items-center gap-2 text-xs text-brand-muted"><input type="checkbox" checked={look.frameBorder.enabled} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, enabled: e.target.checked } })} className="h-4 w-4 accent-rose-500" /><span>{t["look.frameBorder"]}</span></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.borderColor"]}</span><div className="flex items-center gap-2"><input type="color" value={look.frameBorder.color} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, color: e.target.value.toUpperCase() } })} className="h-9 min-w-0 flex-1 rounded border border-white/15 bg-black" />{FRAME_BORDER_COLORS.map((color) => <button key={color} type="button" title={t[color === "#FACC15" ? "look.borderGold" : color === "#FFFFFF" ? "look.borderWhite" : color === "#E11D48" ? "look.borderCrimson" : "look.borderCyan"]} aria-label={t[color === "#FACC15" ? "look.borderGold" : color === "#FFFFFF" ? "look.borderWhite" : color === "#E11D48" ? "look.borderCrimson" : "look.borderCyan"]} onClick={() => onChange({ ...look, frameBorder: { ...look.frameBorder, color } })} className="h-6 w-6 rounded-full border border-white/30" style={{ backgroundColor: color }} />)}</div></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.borderWidth"]} ({look.frameBorder.width}px)</span><input type="range" min="2" max="16" value={look.frameBorder.width} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, width: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.borderInset"]} ({look.frameBorder.inset}px)</span><input type="range" min="0" max="24" value={look.frameBorder.inset} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, inset: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["studio.introTextLabel"]}</span>
                <input
                  type="text"
                  maxLength={120}
                  value={look.introText}
                  onChange={(e) => onChange({ ...look, introText: e.target.value })}
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["studio.outroTextLabel"]}</span>
                <input
                  type="text"
                  maxLength={120}
                  value={look.outroText}
                  onChange={(e) => onChange({ ...look, outroText: e.target.value })}
                  className="studio-input !py-1.5"
                />
              </label>
            </div>
          </>
        ) : null}
      </div>

      {/* Large Interactive Touch-Draggable Live Preview Canvas Panel */}
      <div className="studio-subcard order-1 flex min-w-0 flex-col items-center space-y-3 p-3.5 sm:p-5 lg:order-2 lg:sticky lg:top-6">
        <div className="flex w-full items-center justify-between text-xs text-brand-muted">
          <span className="flex items-center gap-1.5 font-medium">
            <span className="h-2 w-2 rounded-full bg-[var(--alice-primary)]/15" />
            {t["studio.livePreview"]}
          </span>
          <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-brand-muted">
            {isPosterBg
              ? `FB 9:16 · ${look.quality}`
              : isBlurFill
                ? `${look.ratio} Blur · ${look.quality}`
                : `${look.ratio} · ${look.quality}`}
          </span>
        </div>

        <div
          ref={previewFrameRef}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest("[data-logo-drag]")) {
              logoDraggingRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              updateLogoPosition(e.clientX, e.clientY);
              return;
            }
            setDraggingCaption(true);
            e.currentTarget.setPointerCapture(e.pointerId);
            updatePctFromClientY(e.clientY);
          }}
          onPointerMove={(e) => {
            if (logoDraggingRef.current) {
              updateLogoPosition(e.clientX, e.clientY);
              return;
            }
            if (!draggingCaption) return;
            updatePctFromClientY(e.clientY);
          }}
          onPointerUp={(e) => {
            logoDraggingRef.current = false;
            if (!draggingCaption) {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
              return;
            }
            setDraggingCaption(false);
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={() => { logoDraggingRef.current = false; setDraggingCaption(false); }}
          className={`relative w-full touch-none select-none overflow-hidden rounded-2xl border bg-black shadow-2xl transition-colors ${
            draggingCaption ? "border-[var(--alice-primary)]/40 cursor-ns-resize" : "border-white/15 cursor-ns-resize"
          } ${isPosterBg || isCollage3Stack ? ASPECT_CLASS_BY_RATIO["9:16"] : ASPECT_CLASS_BY_RATIO[look.ratio]}`}
        >
          {isCollage3Stack ? (
            <>
              <div className="absolute inset-x-0 top-0 z-10 flex h-[28%] flex-col items-center justify-center gap-1 bg-black/90 px-3 text-center">
                <p className="text-[13px] font-black leading-tight" style={{ color: fb.accentColor, fontFamily }}>{fb.hookLine1 || t["look.collageHeadlineSample"]}</p>
                {fb.hookLine2 ? <p className="text-[11px] font-bold text-white" style={{ fontFamily }}>{fb.hookLine2}</p> : null}
              </div>
              <div className="absolute inset-x-0 top-[28%] h-[38%] overflow-hidden border-y border-white/20 bg-black">
                {previewVideoUrl ? <video src={previewVideoUrl} muted loop playsInline className="h-full w-full object-cover" style={{ filter: fb.collageClipStyle === "bw_contrast" ? "grayscale(1) contrast(1.2)" : fb.collageClipStyle === "warm_film" ? "sepia(.35) saturate(1.2)" : "saturate(1.15)", transform: fb.collageClipStyle === "zoom_crop" ? "scale(1.25)" : undefined }} /> : <img src={sampleImgSrc} alt="Collage middle clip" className="h-full w-full object-cover" style={{ filter: fb.collageClipStyle === "bw_contrast" ? "grayscale(1) contrast(1.2)" : fb.collageClipStyle === "warm_film" ? "sepia(.35) saturate(1.2)" : undefined }} />}
              </div>
              <div className="absolute inset-x-0 bottom-0 h-[34%] overflow-hidden bg-black">
                {previewVideoUrl ? <video src={previewVideoUrl} muted loop playsInline className="h-full w-full object-cover" /> : <img src={sampleImgSrc} alt="Primary scene" className="h-full w-full object-cover" />}
                {fb.seriesTitle ? <span className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 text-[10px] font-semibold text-white">{fb.seriesTitle}</span> : null}
              </div>
            </>
          ) : isPosterBg ? (
            <>
              <div
                className="pointer-events-none absolute inset-0 bg-slate-900"
                style={{
                  filter: `blur(${Math.min(14, Math.round(fb.bgBlur / 2))}px)`,
                }}
              >
                {(fb.bgMode === "poster_image" || fb.bgMode === "ai_cover") && fb.bgImagePath ? (
                  <img
                    src={`/api/look/poster?path=${encodeURIComponent(fb.bgImagePath)}`}
                    alt="Poster Background"
                    className="h-full w-full object-cover"
                  />
                ) : previewVideoUrl ? (
                  <video
                    ref={bgVideoRef}
                    src={previewVideoUrl}
                    muted
                    loop
                    playsInline
                    preload="metadata"
                    className="h-full w-full object-cover opacity-85"
                  />
                ) : (
                  <img
                    src={sampleImgSrc}
                    alt="Auto Blur Preview"
                    className="h-full w-full object-cover opacity-85"
                  />
                )}
              </div>
              <div
                className="pointer-events-none absolute inset-0 bg-black"
                style={{ opacity: Math.max(0.15, fb.bgDim) }}
              />

              <div className="pointer-events-none absolute inset-x-2 top-[7%] z-10 flex flex-col items-center space-y-1 text-center">
                {fb.hookLine1 ? (
                  <p
                    className="text-[12px] font-extrabold leading-tight text-yellow-400 drop-shadow-[0_2px_2px_rgba(0,0,0,0.95)]"
                    style={{ fontFamily }}
                  >
                    {fb.hookLine1}
                  </p>
                ) : null}
                {fb.hookLine2 ? (
                  <p
                    className="text-[12px] font-extrabold leading-tight text-red-500 drop-shadow-[0_2px_2px_rgba(255,255,255,0.85)]"
                    style={{ fontFamily }}
                  >
                    {fb.hookLine2}
                  </p>
                ) : null}
              </div>

              {fb.titleTag ? (
                <div className="pointer-events-none absolute inset-x-2 top-[28%] z-10 flex justify-center">
                  <span
                    className="rounded bg-black/55 px-2 py-0.5 text-[10px] font-bold text-yellow-300 shadow"
                    style={{ fontFamily }}
                  >
                    {fb.titleTag}
                  </span>
                </div>
              ) : null}

              <div className="pointer-events-none absolute inset-x-0 top-1/2 z-10 aspect-video -translate-y-1/2 overflow-hidden border-y border-white/15 bg-black">
                {previewVideoUrl ? (
                  <video
                    ref={mainVideoRef}
                    src={previewVideoUrl}
                    muted={previewMuted}
                    loop
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={(e) => handlePreviewVideoMetadata(e.currentTarget)}
                    onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                    onEnded={() => setPreviewPlaying(false)}
                    className="h-full w-full object-cover transition-transform duration-150"
                    style={{
                      transform: `scale(${look.zoom}) scaleX(${look.mirror ? -1 : 1})`,
                      filter:
                        fb.clipGrade === "noir_bw"
                          ? "grayscale(1) contrast(1.18)"
                          : fb.clipGrade === "cinematic"
                            ? "contrast(1.1) saturate(1.15)"
                            : undefined,
                    }}
                  />
                ) : (
                  <img
                    src={sampleImgSrc}
                    alt="Middle Clip"
                    className="h-full w-full object-cover transition-transform duration-150"
                    style={{
                      transform: `scale(${look.zoom}) scaleX(${look.mirror ? -1 : 1})`,
                      filter:
                        fb.clipGrade === "noir_bw"
                          ? "grayscale(1) contrast(1.18)"
                          : fb.clipGrade === "cinematic"
                            ? "contrast(1.1) saturate(1.15)"
                            : undefined,
                    }}
                  />
                )}
                {look.blurSourceSubs ? (
                  <div
                    className="pointer-events-none absolute inset-x-0 z-10 border-y border-white/15 bg-black/45 backdrop-blur-lg"
                    style={{ top: `${blurBandY}%`, height: `${blurBandHeight}%` }}
                  />
                ) : null}
                {look.logo.enabled || look.watermark ? (
                  <span className="absolute bottom-1 right-1.5 rounded bg-black/50 px-1.5 py-0.5 text-[9px] font-semibold text-brand-muted">
                    {look.logo.text.trim() || "ALICE"}
                  </span>
                ) : null}
              </div>
            </>
          ) : isBlurFill ? (
            <>
              {previewVideoUrl ? (
                <video
                  ref={bgVideoRef}
                  src={previewVideoUrl}
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-all duration-150"
                  style={{
                    filter: `blur(${Math.max(2, Math.min(18, Math.round(blurStrength / 2)))}px)`,
                  }}
                />
              ) : (
                <img
                  src={sampleImgSrc}
                  alt="Blurred Backdrop"
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-all duration-150"
                  style={{
                    filter: `blur(${Math.max(2, Math.min(18, Math.round(blurStrength / 2)))}px)`,
                  }}
                />
              )}
              <div
                className="pointer-events-none absolute inset-0 bg-black"
                style={{ opacity: Math.min(0.65, Math.max(0.1, frameDim)) }}
              />
              <div className="pointer-events-none relative z-10 flex h-full w-full items-center justify-center">
                {previewVideoUrl ? (
                  <video
                    ref={mainVideoRef}
                    src={previewVideoUrl}
                    muted={previewMuted}
                    loop
                    playsInline
                    preload="metadata"
                    onLoadedMetadata={(e) => handlePreviewVideoMetadata(e.currentTarget)}
                    onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                    onEnded={() => setPreviewPlaying(false)}
                    className="max-h-full w-full object-contain transition-transform duration-150"
                    style={{
                      transform: `scaleX(${look.mirror ? -1 : 1})`,
                    }}
                  />
                ) : (
                  <img
                    src={sampleImgSrc}
                    alt="Movie Preview Frame"
                    className="max-h-full w-full object-contain transition-transform duration-150"
                    style={{
                      transform: `scaleX(${look.mirror ? -1 : 1})`,
                    }}
                  />
                )}
              </div>
            </>
          ) : previewVideoUrl ? (
            <video
              ref={mainVideoRef}
              src={previewVideoUrl}
              muted={previewMuted}
              loop
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => handlePreviewVideoMetadata(e.currentTarget)}
              onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
              onEnded={() => setPreviewPlaying(false)}
              className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-transform duration-150"
              style={{
                transform: `scale(${look.zoom}) scaleX(${look.mirror ? -1 : 1})`,
              }}
            />
          ) : (
            <img
              src={sampleImgSrc}
              alt="Movie Preview Frame"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-transform duration-150"
              style={{
                transform: `scale(${look.zoom}) scaleX(${look.mirror ? -1 : 1})`,
              }}
            />
          )}

          {!isPosterBg && look.blurSourceSubs ? (
            <div
              className="pointer-events-none absolute inset-x-0 z-10 border-y border-white/15 bg-black/45 backdrop-blur-lg"
              style={blurBandPreviewStyle}
            />
          ) : null}

          {look.introText.trim() ? (
            <div className="pointer-events-none absolute left-2.5 top-2.5 z-20 rounded-md bg-black/70 px-2 py-0.5 text-[10px] text-[var(--alice-link)]">
              {look.introText}
            </div>
          ) : null}

          {!isPosterBg && (look.logo.enabled || look.watermark) ? (
            <div
              data-logo-drag
              className="absolute z-40 flex aspect-square cursor-move items-center justify-center overflow-hidden bg-black/65 px-1 text-center text-[10px] font-semibold text-white backdrop-blur"
              style={{ left: `${look.logo.xPct}%`, top: `${look.logo.yPct}%`, width: `${look.logo.sizePct}%`, transform: "translate(-50%, -50%)", opacity: look.logo.opacity, borderRadius: look.logo.mask === "circle" ? "50%" : look.logo.mask === "square" ? "0.2rem" : "0.5rem", touchAction: "none" }}
            >
              {look.logo.text.trim() || "ALICE Recap"}
            </div>
          ) : null}

          {look.frameBorder.enabled ? <div className="pointer-events-none absolute z-50" style={{ inset: `${look.frameBorder.inset}px`, border: `${look.frameBorder.width}px solid ${look.frameBorder.color}` }} /> : null}

          {draggingCaption ? (
            <div
              className="pointer-events-none absolute inset-x-0 z-20 border-t border-dashed border-[var(--alice-primary)]/40"
              style={{ top: `${activeVerticalPct}%` }}
            />
          ) : null}

          {sampleText ? (
            <div
              className="absolute inset-x-3 z-30 -translate-y-1/2 whitespace-pre-line text-center leading-snug"
              style={{
                top: `${activeVerticalPct}%`,
                fontFamily,
                fontSize: `${previewFontPx}px`,
                fontWeight: captionBold ? 700 : 400,
                color: look.captionStyle.color,
                textShadow: `0 0 ${Math.max(1, look.captionStyle.strokeWidth)}px ${look.captionStyle.strokeColor}, 1px 1px 2px ${look.captionStyle.strokeColor}`,
              }}
            >
              <span
                className={`inline-block rounded-lg px-3 py-1 transition ${
                  captionBoxBg
                    ? "backdrop-blur-md shadow-lg ring-1 ring-white/15 box-decoration-clone"
                    : draggingCaption
                      ? "ring-1 ring-rose-400/80 bg-black/35"
                      : "hover:ring-1 hover:ring-white/40"
                }`}
                style={{ backgroundColor: captionBoxBg ? `rgba(0,0,0,${look.captionStyle.boxOpacity})` : undefined }}
              >
                {sampleText}
              </span>
            </div>
          ) : (
            <div
              className="pointer-events-none absolute inset-x-3 z-30 -translate-y-1/2 text-center"
              style={{ top: `${activeVerticalPct}%` }}
            >
              <span className="rounded-full border border-white/15 bg-black/60 px-3 py-1 text-[10px] text-brand-muted">
                {t["studio.subLangNone"]}
              </span>
            </div>
          )}

          <div className="pointer-events-none absolute bottom-1.5 right-2 z-20 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-brand-muted">
            ↕ Y: {activeVerticalPct}%
          </div>
        </div>

        {previewVideoUrl ? (
          <div className="flex w-full items-center gap-2 rounded-xl border border-white/10 bg-black/45 px-3 py-1.5 text-xs">
            <button
              type="button"
              onClick={togglePreviewPlayback}
              className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] font-medium text-brand-foreground hover:border-[var(--alice-primary)]/40"
            >
              {previewPlaying ? "⏸ Pause" : "▶ Play"}
            </button>
            <button
              type="button"
              onClick={() => setPreviewMuted((m) => !m)}
              className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-brand-muted hover:border-white/30"
              title={previewMuted ? "Unmute" : "Mute"}
            >
              {previewMuted ? "🔇" : "🔊"}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(1, Math.floor(videoDuration || 100))}
              step={1}
              value={Math.min(Math.floor(videoTime), Math.floor(videoDuration || 100))}
              onChange={(e) => seekPreviewVideo(Number(e.target.value))}
              className="flex-1 accent-rose-500"
            />
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-brand-muted">
              {fmtMediaSec(videoTime)} / {fmtMediaSec(videoDuration)}
            </span>
          </div>
        ) : null}

        <p className="text-center text-[11px] font-medium text-[var(--alice-link)]">
          {t["look.dragHint"]}
        </p>
        <p className="text-center text-[11px] text-brand-muted">
          {fontFamily} ·{" "}
          {normalizedBgm !== "none" ? `BGM: ${bgmPresetLabel(normalizedBgm)}` : audioOptionLabel(look.originalAudio)}
        </p>
      </div>
    </div>
  );
}
