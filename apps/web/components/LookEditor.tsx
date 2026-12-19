"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { type Locale } from "@alice/core/i18n";
import {
  CAPTION_POSITIONS,
  CLIP_GRADES,
  COLLAGE_CLIP_STYLES,
  COLLAGE_FILL_MODES,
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
import { FONTS_CATALOG } from "@alice/core/render";
import { ENDING_STYLE_LABELS, ENDING_STYLES } from "@alice/core/studio";
import { resetStudioDefaultPreset, saveStudioDefaultPreset } from "@/lib/studio/default-preset";
import { VOICE_MOOD_PRESETS, type VoiceMoodPreset } from "@/lib/studio/voice-moods";
import { ensureCsrfToken } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { CSRF_HEADER } from "@/lib/session";
import { TEXT_ANIMATION_OPTIONS } from "@/lib/editor/text-animations";

type FontOption = { id: string; label: string; family: string };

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
  suggestedBgm,
  movieTitle,
  movieContext,
  proClipCount,
  onActiveTabChange,
  activeTab: controlledActiveTab,
  hideTabBar = false,
  advancedContent,
  voiceId,
  onVoiceIdChange,
}: {
  locale: Locale;
  lang: "my" | "en";
  look: Look;
  onChange: (next: Look) => void;
  fonts?: FontOption[];
  compact?: boolean;
  mode?: "MANUAL" | "SUBTITLE" | "AI" | "PRO" | "DUBBING";
  suggestedBgm?: Look["bgm"]["preset"] | null;
  movieTitle?: string | null;
  movieContext?: MovieContext | null;
  proClipCount?: number | null;
  onActiveTabChange?: (tab: "Voice & BGM" | "Video & Frame" | "Subtitles" | "Overlay & Logo" | "Advanced") => void;
  activeTab?: "Voice & BGM" | "Video & Frame" | "Subtitles" | "Overlay & Logo" | "Advanced";
  hideTabBar?: boolean;
  advancedContent?: ReactNode;
  voiceId?: string;
  onVoiceIdChange?: (voiceId: string) => void;
}) {
  const t = dictionary(locale);
  const [activeTabState, setActiveTabState] = useState<"Voice & BGM" | "Video & Frame" | "Subtitles" | "Overlay & Logo" | "Advanced">("Video & Frame");
  const activeTab = controlledActiveTab ?? activeTabState;
  const setActiveTab = (tab: typeof activeTabState) => { setActiveTabState(tab); onActiveTabChange?.(tab); };
  const [posterUploading, setPosterUploading] = useState(false);
  const [posterError, setPosterError] = useState<string | null>(null);
  const [hooksGenerating, setHooksGenerating] = useState(false);
  const [hookVariation, setHookVariation] = useState(0);
  const [aiCoverPrompt, setAiCoverPrompt] = useState("");
  const [aiCoverGenerating, setAiCoverGenerating] = useState(false);
  const [aiCoverProvider, setAiCoverProvider] = useState<string | null>(null);
  const [bgmPreviewPlaying, setBgmPreviewPlaying] = useState(false);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const moodAudioRef = useRef<HTMLAudioElement | null>(null);
  const moodAudioUrlRef = useRef<string | null>(null);
  const [previewingMoodId, setPreviewingMoodId] = useState<string | null>(null);
  const [defaultPresetFeedback, setDefaultPresetFeedback] = useState("");
  const [openingClipName, setOpeningClipName] = useState<string | null>(null);
  const [openingClipUrl, setOpeningClipUrl] = useState<string | null>(null);
  const autoHooksKeyRef = useRef<string | null>(null);
  const lookRef = useRef(look);
  lookRef.current = look;

  const fontList =
    fonts && fonts.length > 0
      ? fonts
      : FONTS_CATALOG.map((f) => ({ id: f.id, label: f.label, family: f.family }));

  const isPosterBg = look.layout === "fb_poster_bg";
  const isCollage3Stack = look.layout === "collage_3stack";
  const frameBg = look.frameBg ?? "crop";
  const blurStrength = look.blurStrength ?? 14;
  const frameDim = look.frameDim ?? 0.38;
  const isBlurFill = !isPosterBg && !isCollage3Stack && frameBg === "blur_fill";

  const fb = look.fbPoster ?? {
    hookLine1: "",
    hookLine2: "",
    hookLine1Enabled: true,
    hookLine2Enabled: true,
    titleTagEnabled: true,
    hookLine1Size: 28,
    hookLine1YPercent: 10,
    hookLine1Color: "#FACC15",
    hookLine1Backdrop: true,
    hookLine2Size: 26,
    hookLine2YPercent: 22,
    hookLine2Color: "#EF4444",
    hookLine2Backdrop: true,
    titleTag: "",
    bgMode: "auto_blur" as const,
    bgImagePath: null,
    bgBlur: 12,
    bgDim: 0.38,
    clipGrade: "natural" as const,
    accentColor: "#FACC15",
    collageClipStyle: "natural" as const,
    topFill: "blur_video" as const,
    bottomFill: "blur_video" as const,
    topImagePath: null,
    bottomImagePath: null,
    seriesTitle: "",
  };

  const subtitleLangMode = look.subtitleLang ?? "same";

  const previousModeRef = useRef(mode);
  useEffect(() => {
    if (previousModeRef.current === mode) return;
    previousModeRef.current = mode;
    setActiveTabState("Video & Frame");
    onActiveTabChange?.("Video & Frame");
  }, [mode, onActiveTabChange]);

  useEffect(() => {
    return () => {
      bgmAudioRef.current?.pause();
      bgmAudioRef.current = null;
      moodAudioRef.current?.pause();
      if (moodAudioUrlRef.current) URL.revokeObjectURL(moodAudioUrlRef.current);
      if (typeof window !== "undefined") window.speechSynthesis?.cancel();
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

  useEffect(() => {
    if (activeTab === "Voice & BGM" || !bgmPreviewPlaying) return;
    bgmAudioRef.current?.pause();
    bgmAudioRef.current = null;
    setBgmPreviewPlaying(false);
  }, [activeTab, bgmPreviewPlaying]);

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

  function stopMoodPreview() {
    moodAudioRef.current?.pause();
    moodAudioRef.current = null;
    if (moodAudioUrlRef.current) URL.revokeObjectURL(moodAudioUrlRef.current);
    moodAudioUrlRef.current = null;
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    setPreviewingMoodId(null);
  }

  async function previewVoiceMood(preset: VoiceMoodPreset) {
    if (previewingMoodId === preset.id) {
      stopMoodPreview();
      return;
    }
    stopMoodPreview();
    setPreviewingMoodId(preset.id);
    const sample = "ဒီဇာတ်လမ်းမှာ မထင်မှတ်ထားတဲ့ အလှည့်အပြောင်းတစ်ခုက အရာအားလုံးကို ပြောင်းလဲစေခဲ့တယ်။";
    try {
      const csrfToken = await ensureCsrfToken();
      const response = await fetch("/api/voices/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json", [CSRF_HEADER]: csrfToken },
        body: JSON.stringify({
          voiceId: preset.voiceId,
          lang: "my",
          text: sample,
          voiceGenre: look.voiceGenre ?? "auto",
          speechRate: (look.speechRate ?? 1) * preset.ttsRate,
          pitchOffset: preset.ttsPitch,
        }),
      });
      if (response.ok) {
        const url = URL.createObjectURL(await response.blob());
        moodAudioUrlRef.current = url;
        const audio = new Audio(url);
        moodAudioRef.current = audio;
        audio.onended = () => setPreviewingMoodId(null);
        audio.onerror = () => setPreviewingMoodId(null);
        await audio.play();
        return;
      }
    } catch {
      // Use the browser's local Burmese voice when the preview endpoint is offline.
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const utterance = new SpeechSynthesisUtterance(sample);
      utterance.lang = "my-MM";
      utterance.rate = Math.max(0.5, Math.min(2, (look.speechRate ?? 1) * preset.ttsRate));
      utterance.pitch = Math.max(0.5, Math.min(2, 1 + preset.ttsPitch / 10));
      utterance.onend = () => setPreviewingMoodId(null);
      utterance.onerror = () => setPreviewingMoodId(null);
      window.speechSynthesis.speak(utterance);
    } else {
      setPreviewingMoodId(null);
    }
  }

  function selectVoiceMood(preset: VoiceMoodPreset) {
    stopMoodPreview();
    onChange({ ...look, voiceMoodPreset: preset.id, ttsRate: preset.ttsRate, ttsPitch: preset.ttsPitch });
    onVoiceIdChange?.(preset.voiceId);
  }

  function saveAsDefaultPreset() {
    const success = saveStudioDefaultPreset(look, voiceId ?? "my-nilar");
    setDefaultPresetFeedback(success ? "Saved as default preset" : "Could not save preset in this browser");
  }

  function resetDefaultPreset() {
    const success = resetStudioDefaultPreset();
    setDefaultPresetFeedback(success ? "Default preset reset" : "Could not reset preset in this browser");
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

  const blurBandY = Math.max(0, Math.min(98, look.blurBandY ?? 78));
  const blurBandHeight = Math.max(2, Math.min(100 - blurBandY, look.blurBandHeight ?? 18));
  const activeVerticalPct = look.blurSourceSubs && look.captionStyle.subOverBlur
    ? Math.round(blurBandY + blurBandHeight / 2)
    : typeof look.captionStyle.verticalPct === "number"
      ? Math.max(8, Math.min(92, look.captionStyle.verticalPct))
      : defaultVerticalPct(look.captionStyle.position, isPosterBg);

  const captionBold = look.captionStyle.bold !== false;
  const captionBoxBg = Boolean(look.captionStyle.boxBg);

  function patchFbPoster(patch: Partial<Look["fbPoster"]>) {
    const reEnableIndependentHookControls =
      "hookLine1Enabled" in patch || "hookLine2Enabled" in patch;
    onChange({
      ...look,
      fbPoster: { ...fb, ...patch, ...(reEnableIndependentHookControls ? { hookLinesEnabled: true } : {}) },
    });
  }

  function renderBannerToggle(key: "hookLine1Enabled" | "hookLine2Enabled" | "titleTagEnabled", labelKey: "look.hookLine1" | "look.hookLine2" | "look.titleTag") {
    const enabled = fb[key] !== false;
    const label = t[labelKey];
    return <button type="button" role="switch" aria-checked={enabled} aria-label={`${label} ${enabled ? t["common.on"] : t["common.off"]}`} onClick={() => patchFbPoster({ [key]: !enabled })} className={`rounded border px-2 py-0.5 text-[10px] font-bold ${enabled ? "border-emerald-500/40 text-emerald-200" : "border-white/15 text-brand-muted"}`}>{enabled ? t["common.on"] : t["common.off"]}</button>;
  }

  const legacyBannerToggles = (
    <div className="flex flex-wrap gap-2 sm:col-span-2">
      <button type="button" role="switch" aria-checked={fb.hookLine1Enabled !== false && fb.hookLine2Enabled !== false} aria-label={t["look.hookLinesToggle"]} onClick={() => { const enabled = fb.hookLine1Enabled === false || fb.hookLine2Enabled === false; onChange({ ...look, fbPoster: { ...fb, hookLinesEnabled: enabled, hookLine1Enabled: enabled, hookLine2Enabled: enabled } }); }} className="rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-xs">{t["look.hookLinesToggle"]}</button>
      <button type="button" role="switch" aria-checked={fb.titleTagEnabled !== false} aria-label={t["look.titleTagToggle"]} onClick={() => patchFbPoster({ titleTagEnabled: fb.titleTagEnabled === false })} className="rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-xs">{t["look.titleTagToggle"]}</button>
    </div>
  );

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

  async function handleUploadPoster(file: File | null, collageTarget?: "top" | "bottom") {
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
        if (collageTarget === "top") patchFbPoster({ topFill: "upload", topImagePath: json.bgImagePath });
        else if (collageTarget === "bottom") patchFbPoster({ bottomFill: "upload", bottomImagePath: json.bgImagePath });
        else patchFbPoster({ bgMode: "poster_image", bgImagePath: json.bgImagePath });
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
    <div data-testid="look-editor" className="alice-look-editor w-full min-w-0">
      {!hideTabBar ? (
        <nav aria-label="Video settings" role="tablist" className="sticky top-2 z-20 flex flex-wrap gap-1 rounded-xl border border-[var(--alice-border)] bg-[var(--alice-card)] p-1.5">
          {[
            ...(!compact && mode !== "SUBTITLE" ? ["Voice & BGM"] : []),
            "Video & Frame",
            "Subtitles",
            ...(!compact ? ["Overlay & Logo", "Advanced"] : []),
          ].map((tab) => (
            <button key={tab} type="button" role="tab" aria-selected={activeTab === tab} aria-controls={`look-${tab.toLowerCase().replaceAll(/[^a-z]+/g, "-")}`} onClick={() => setActiveTab(tab as typeof activeTab)} className={`rounded-lg px-2.5 py-1.5 text-[10px] font-medium sm:text-xs ${activeTab === tab ? "bg-[var(--alice-primary)] text-[var(--alice-primary-contrast)]" : "text-brand-muted hover:bg-[var(--alice-surface-raised)] hover:text-brand-foreground"}`}>{tab}</button>
          ))}
        </nav>
      ) : null}
      <div className="w-full min-w-0 space-y-4">
        {activeTab === "Video & Frame" ? <>
        {/* Layout Switcher: Standard Frame vs Blur-Fill vs Facebook 9:16 Poster-Background Composite */}
        <div id="look-video-frame" role="tabpanel" tabIndex={0} className="studio-subcard w-full min-w-0 space-y-3 overflow-hidden p-3.5"><h3 className="text-xs font-semibold text-brand-foreground">Video &amp; Frame</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.ratioLabel"]}</span>
            <select
              disabled={isPosterBg || isCollage3Stack}
              value={isPosterBg || isCollage3Stack ? "9:16" : look.ratio}
              onChange={(e) => onChange({ ...look, ratio: e.target.value as Look["ratio"] })}
              className="studio-input !py-1.5 disabled:opacity-60 w-full min-w-0 truncate pr-8"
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
              className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
            >
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q === "720p" ? t["studio.qualityBalanced"] : t["studio.qualityHigh"]}
                </option>
              ))}
            </select>
          </label>

          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-brand-muted">{t["look.layoutLabel"]}</span>
              {mode === "PRO" && typeof proClipCount === "number" && proClipCount > 0 ? (
                <span className="rounded-md border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--alice-link)]">
                  {translate(locale, "studio.proClipCount", { count: proClipCount })}
                </span>
              ) : null}
            </div>
            <div className="grid w-full min-w-0 grid-cols-1 gap-2.5 overflow-hidden rounded-xl border border-white/10 bg-black/40 p-2 text-xs sm:grid-cols-3">
              <button
                type="button"
                onClick={() => onChange({ ...look, layout: "standard" })}
                className={`min-w-0 whitespace-normal break-words rounded-lg px-2.5 py-2 text-center font-medium leading-relaxed transition ${
                  look.layout === "standard" ? "bg-[var(--alice-primary)]/15 text-brand-foreground" : "text-brand-muted hover:text-brand-foreground"
                }`}
              >
                {t["look.layoutStandard"]}
              </button>
              <button
                type="button"
                onClick={() => onChange({ ...look, layout: "collage_3stack", ratio: "9:16" })}
                className={`min-w-0 whitespace-normal break-words rounded-lg px-2.5 py-2 text-center font-medium leading-relaxed transition ${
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
                className={`min-w-0 whitespace-normal break-words rounded-lg px-2.5 py-2 text-center font-medium leading-relaxed transition ${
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
            <div className="grid w-full min-w-0 gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
              {legacyBannerToggles}
              {(["top", "bottom"] as const).map((side) => {
                const fill = side === "top" ? fb.topFill : fb.bottomFill;
                const imagePath = side === "top" ? fb.topImagePath : fb.bottomImagePath;
                const patch = (next: "upload" | "blur_video") => patchFbPoster(side === "top" ? { topFill: next } : { bottomFill: next });
                return (
                  <div key={side} className="space-y-2 rounded-lg border border-[var(--alice-border)] p-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-brand-foreground">{side === "top" ? "Top Image" : "Bottom Image"}</span>
                      <div className="flex rounded-lg border border-[var(--alice-border)] p-0.5">
                        {COLLAGE_FILL_MODES.map((option) => <button key={option} type="button" aria-pressed={fill === option} onClick={() => patch(option)} className={`rounded px-2 py-1 text-[10px] ${fill === option ? "bg-[var(--alice-primary)]/20 text-brand-foreground" : "text-brand-muted"}`}>{option === "upload" ? "Upload Photo" : "Blur Video BG"}</button>)}
                      </div>
                    </div>
                    {fill === "upload" ? (
                      <div className="flex items-center gap-2">
                        <input type="file" accept="image/jpeg,image/png,image/webp" aria-label={`${side} image`} disabled={posterUploading} onChange={(e) => void handleUploadPoster(e.target.files?.[0] ?? null, side)} className="min-w-0 flex-1 text-[10px]" />
                        {imagePath ? <img src={`/api/look/poster?path=${encodeURIComponent(imagePath)}`} alt={`${side} collage panel`} className="h-12 w-9 rounded object-cover" /> : null}
                      </div>
                    ) : <p className="text-[10px] text-brand-muted">Uses a softened crop of the source video.</p>}
                  </div>
                );
              })}
              {([ ["hookLine1Enabled", "hookLine1", "look.hookLine1", 80], ["hookLine2Enabled", "hookLine2", "look.hookLine2", 80], ["titleTagEnabled", "titleTag", "look.titleTag", 60] ] as const).map(([enabledKey, valueKey, labelKey, maxLength]) => {
                const enabled = fb[enabledKey] !== false;
                return <label key={valueKey} className="space-y-1 text-xs"><span className="flex items-center justify-between gap-2 text-brand-muted"><span>{t[labelKey]}</span><button type="button" role="switch" aria-checked={enabled} aria-label={`${t[labelKey]} ${enabled ? t["common.on"] : t["common.off"]}`} onClick={() => patchFbPoster({ [enabledKey]: !enabled })} className={`rounded border px-2 py-0.5 text-[10px] font-bold ${enabled ? "border-emerald-500/40 text-emerald-200" : "border-white/15 text-brand-muted"}`}>{enabled ? t["common.on"] : t["common.off"]}</button></span><input className="studio-input !py-1.5 disabled:opacity-50" disabled={!enabled} value={fb[valueKey]} onChange={(e) => patchFbPoster({ [valueKey]: e.target.value })} maxLength={maxLength} /></label>;
              })}
              <label className="space-y-1 text-xs"><span className="text-brand-muted">{t["look.collageAccent"]}</span><input type="color" className="h-9 w-full rounded border border-white/15 bg-black" value={fb.accentColor} onChange={(e) => patchFbPoster({ accentColor: e.target.value.toUpperCase() })} /></label>
              <label className="space-y-1 text-xs"><span className="text-brand-muted">{t["look.collageClipStyle"]}</span><select className="studio-input !py-1.5 w-full min-w-0 truncate pr-8" value={fb.collageClipStyle} onChange={(e) => patchFbPoster({ collageClipStyle: e.target.value as Look["fbPoster"]["collageClipStyle"] })}>{COLLAGE_CLIP_STYLES.map((style) => <option key={style} value={style}>{t[style === "natural" ? "look.collageStyleNatural" : style === "bw_contrast" ? "look.collageStyleBw" : style === "warm_film" ? "look.collageStyleWarm" : "look.collageStyleZoom"]}</option>)}</select></label>
              <label className="space-y-1 text-xs sm:col-span-2"><span className="text-brand-muted">{t["look.collageSeriesTitle"]}</span><input className="studio-input !py-1.5" value={fb.seriesTitle} onChange={(e) => patchFbPoster({ seriesTitle: e.target.value })} maxLength={60} /></label>
            </div>
          ) : null}
          {isPosterBg || isCollage3Stack ? (
            <div className="grid w-full min-w-0 gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
              {([1, 2] as const).map((line) => {
                const first = line === 1;
                const sizeKey = first ? "hookLine1Size" : "hookLine2Size";
                const yKey = first ? "hookLine1YPercent" : "hookLine2YPercent";
                const colorKey = first ? "hookLine1Color" : "hookLine2Color";
                const backdropKey = first ? "hookLine1Backdrop" : "hookLine2Backdrop";
                return (
                  <div key={line} className="space-y-2 rounded-xl border border-white/10 bg-black/25 p-3 text-xs">
                    <h4 className="font-semibold text-brand-foreground">Hook Line {line} appearance</h4>
                    <label className="block space-y-1">
                      <span className="text-brand-muted">Font Size ({fb[sizeKey]}px)</span>
                      <input type="range" min={14} max={44} step={1} value={fb[sizeKey]} onChange={(e) => patchFbPoster({ [sizeKey]: Number(e.target.value) })} className="w-full accent-rose-500" />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-brand-muted">Vertical Position ({fb[yKey]}%)</span>
                      <input type="range" min={4} max={92} step={1} value={fb[yKey]} onChange={(e) => patchFbPoster({ [yKey]: Number(e.target.value) })} className="w-full accent-rose-500" />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-brand-muted">Text Color</span>
                      <input type="color" value={fb[colorKey]} onChange={(e) => patchFbPoster({ [colorKey]: e.target.value.toUpperCase() })} className="h-9 w-full rounded border border-white/15 bg-black" />
                    </label>
                    <label className="flex items-center gap-2 text-brand-muted">
                      <input type="checkbox" checked={fb[backdropKey]} onChange={(e) => patchFbPoster({ [backdropKey]: e.target.checked })} />
                      Badge backdrop
                    </label>
                  </div>
                );
              })}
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
                <div className="grid w-full min-w-0 gap-3 sm:grid-cols-2">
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
                  <div className="grid w-full min-w-0 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      maxLength={80}
                      value={fb.hookLine1}
                      disabled={fb.hookLine1Enabled === false}
                      onChange={(e) => patchFbPoster({ hookLine1: e.target.value })}
                      placeholder={t["look.hookLine1"]}
                      className="studio-input !py-1 text-xs sm:col-span-2"
                    />
                    <input
                      type="text"
                      maxLength={80}
                      value={fb.hookLine2}
                      disabled={fb.hookLine2Enabled === false}
                      onChange={(e) => patchFbPoster({ hookLine2: e.target.value })}
                      placeholder={t["look.hookLine2"]}
                      className="studio-input !py-1 text-xs"
                    />
                    <input
                      type="text"
                      maxLength={60}
                      value={fb.titleTag}
                      disabled={fb.titleTagEnabled === false}
                      onChange={(e) => patchFbPoster({ titleTag: e.target.value })}
                      placeholder={t["look.titleTag"]}
                      className="studio-input !py-1 text-xs"
                    />
                  </div>
                </div>
              ) : null}
            </div>
          ) : isPosterBg ? (
            <div className="grid w-full min-w-0 gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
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
                <span className="flex items-center justify-between gap-2 text-[var(--alice-link)]">{t["look.hookLine1"]}{renderBannerToggle("hookLine1Enabled", "look.hookLine1")}</span>
                <input
                  type="text"
                  maxLength={80}
                  value={fb.hookLine1}
                  disabled={fb.hookLine1Enabled === false}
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
                <span className="flex items-center justify-between gap-2 text-[var(--alice-link)]">{t["look.hookLine2"]}{renderBannerToggle("hookLine2Enabled", "look.hookLine2")}</span>
                <input
                  type="text"
                  maxLength={80}
                  value={fb.hookLine2}
                  disabled={fb.hookLine2Enabled === false}
                  onChange={(e) => patchFbPoster({ hookLine2: e.target.value })}
                  placeholder={lang === "my" ? "ဥပမာ - ကောင်မလေး" : "Red punchline..."}
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="flex items-center justify-between gap-2 text-yellow-200/90">{t["look.titleTag"]}{renderBannerToggle("titleTagEnabled", "look.titleTag")}</span>
                <input
                  type="text"
                  maxLength={60}
                  value={fb.titleTag}
                  disabled={fb.titleTagEnabled === false}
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
                  className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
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
                  className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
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
          ) : null}
        </div>

        </> : null}
        {activeTab === "Subtitles" ? <>
        {/* Video Size / Font / Caption Styles */}
        <div id="look-subtitles" role="tabpanel" tabIndex={0} className="grid w-full min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <h3 className="text-xs font-semibold text-brand-foreground sm:col-span-2">Subtitles</h3>
          <label className="block space-y-1 text-xs sm:col-span-2">
            <span className="text-brand-muted">Hook &amp; Caption Motion</span>
            <select
              aria-label="Hook & Caption Motion"
              value={look.textAnimation}
              onChange={(event) => onChange({ ...look, textAnimation: event.target.value as Look["textAnimation"] })}
              className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
            >
              {TEXT_ANIMATION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.fontLabel"]}</span>
            <select
              value={look.fontId}
              onChange={(e) => onChange({ ...look, fontId: e.target.value })}
              className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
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
                <span className="text-brand-muted">{mode === "SUBTITLE" ? "Subtitle language" : t["studio.subLangLabel"]}</span>
                <select
                  value={mode === "SUBTITLE" && subtitleLangMode === "same" ? lang : subtitleLangMode}
              onChange={(e) =>
                onChange({
                  ...look,
                  subtitleLang: e.target.value as Look["subtitleLang"],
                })
              }
              className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
            >
              {SUBTITLE_LANGUAGES.filter((sub) => mode !== "SUBTITLE" || sub !== "same").map((sub) => (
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
              className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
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
              className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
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
              className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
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
        <div className="studio-subcard w-full min-w-0 space-y-3 p-3.5">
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
          <div className="grid w-full min-w-0 gap-3 sm:grid-cols-2">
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

            <div className="w-full space-y-2 sm:col-span-2">
              <div className="text-xs font-semibold text-brand-foreground">Original Subtitle Blur / Cover Box <span className="font-normal text-brand-muted">(မူရင်း စာတန်း Blur / Cover Box)</span></div>
              <label className="flex items-center gap-2 text-xs text-brand-muted">
                <input
                  type="checkbox"
                  checked={Boolean(look.blurSourceSubs)}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    onChange({
                      ...look,
                      blurSourceSubs: enabled,
                      ...(enabled ? {
                        blurSourceSubsStyle: look.blurSourceSubsStyle ?? "blur",
                        blurBandHeight: look.blurSourceSubsStyle ? look.blurBandHeight : 12,
                      } : {}),
                      captionStyle: {
                        ...look.captionStyle,
                        ...(enabled ? {} : { subOverBlur: false }),
                      },
                    });
                  }}
                  className="h-4 w-4 accent-rose-500"
                />
                <span>{look.blurSourceSubs ? "On" : "Off"} · {t["studio.blurSourceSubsLabel"]}</span>
              </label>
            </div>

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
            <div data-testid="blur-band-controls" className="grid w-full min-w-0 gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
              <div className="space-y-1.5 text-xs sm:col-span-2">
                <span className="text-brand-muted">Style Mode / ပုံစံ</span>
                <div className="flex flex-wrap gap-2">
                  {([ ["blur", "Blur · frosted"], ["solid", "Solid Cover Box"] ] as const).map(([style, label]) => (
                    <button key={style} type="button" aria-pressed={(look.blurSourceSubsStyle ?? "blur") === style} onClick={() => onChange({ ...look, blurSourceSubsStyle: style })} className={`rounded-lg border px-3 py-1.5 text-xs ${(look.blurSourceSubsStyle ?? "blur") === style ? "border-[var(--alice-primary)]/55 bg-[var(--alice-primary)]/15 text-brand-foreground" : "border-white/15 bg-black/30 text-brand-muted"}`}>{label}</button>
                  ))}
                </div>
              </div>
              <label className="block min-w-0 space-y-1.5 text-xs">
                <span className="flex items-center justify-between gap-2 text-brand-muted">
                  <span>Vertical Position · Bottom Offset %</span>
                  <span className="shrink-0 tabular-nums text-brand-muted">{Math.round(100 - blurBandY - blurBandHeight)}%</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, 98 - blurBandHeight)}
                  step={1}
                  value={Math.round(100 - blurBandY - blurBandHeight)}
                  onChange={(e) => {
                    const bottomOffset = Number(e.target.value);
                    onChange({ ...look, blurBandY: Math.max(0, 100 - bottomOffset - blurBandHeight) });
                  }}
                  className="w-full touch-pan-x accent-rose-500"
                />
              </label>
              <label className="block min-w-0 space-y-1.5 text-xs">
                <span className="flex items-center justify-between gap-2 text-brand-muted">
                  <span>Box Height %</span>
                  <span className="shrink-0 tabular-nums text-brand-muted">{blurBandHeight}%</span>
                </span>
                <input
                  type="range"
                  min={2}
                  max={Math.max(30, Math.min(100, 100 - blurBandY))}
                  step={1}
                  value={blurBandHeight}
                  onChange={(e) => onChange({ ...look, blurBandHeight: Number(e.target.value) })}
                  className="w-full touch-pan-x accent-rose-500"
                />
              </label>
            </div>
          ) : null}
        </div>

        </> : null}
        {!compact ? (
          <>
            {activeTab === "Advanced" ? <div id="look-advanced" role="tabpanel" tabIndex={0} className="studio-subcard w-full min-w-0 grid gap-3 p-3.5 sm:grid-cols-2 lg:grid-cols-4">
              <h3 className="text-xs font-semibold text-brand-foreground sm:col-span-2 lg:col-span-4">Advanced</h3>
              <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-4">
                <button type="button" onClick={saveAsDefaultPreset} className="studio-btn-secondary !text-xs">Save as Default Preset · ဒါကို default အဖြစ် သိမ်းမယ်</button>
                <button type="button" onClick={resetDefaultPreset} className="studio-btn-secondary !text-xs">Reset Default</button>
                {defaultPresetFeedback ? <span role="status" className="text-xs text-emerald-200">{defaultPresetFeedback}</span> : null}
              </div>
              <div data-testid="opening-theme-upload-box" className="space-y-2 rounded-xl border border-white/10 bg-black/25 p-3 sm:col-span-2 lg:col-span-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-semibold text-brand-foreground">Opening Style / Theme Video (Intro Clip)</h4>
                    <p className="mt-0.5 text-[10px] text-brand-muted">Channel intro, ကြော်ငြာ သို့မဟုတ် sec video clip တင်ထားနိုင်ပါတယ် (Optional)</p>
                  </div>
                  {openingClipName ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (openingClipUrl) URL.revokeObjectURL(openingClipUrl);
                        setOpeningClipName(null);
                        setOpeningClipUrl(null);
                      }}
                      className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/20"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-white/20 bg-white/5 px-3 py-2.5 text-xs font-medium text-brand-foreground transition hover:border-[var(--alice-primary)]/60 hover:bg-[var(--alice-primary)]/10">
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (!file) return;
                      if (openingClipUrl) URL.revokeObjectURL(openingClipUrl);
                      setOpeningClipName(file.name);
                      setOpeningClipUrl(URL.createObjectURL(file));
                    }}
                  />
                  <span>{openingClipName ? `Selected: ${openingClipName}` : "Upload Intro / Theme Video (MP4, MOV, WebM)"}</span>
                </label>
                {openingClipUrl ? (
                  <video src={openingClipUrl} controls className="max-h-36 w-full rounded-lg border border-white/10 bg-black object-contain" />
                ) : null}
              </div>
              {(mode === "AI" || mode === "PRO") ? (
                <label className="block space-y-1 text-xs sm:col-span-2 lg:col-span-4">
                  <span className="text-brand-muted">ဇာတ်သိမ်းပုံစံ / Ending style</span>
                  <select
                    value={look.outroText === "" ? "none" : (look.endingStyle ?? "human-nature")}
                    onChange={(event) => {
                      const val = event.target.value;
                      if (val === "none") {
                        onChange({ ...look, outroText: "" });
                      } else {
                        onChange({
                          ...look,
                          endingStyle: val as Look["endingStyle"],
                          ...(look.outroText === "" ? { outroText: undefined } : {}),
                        });
                      }
                    }}
                    className="w-full rounded-md border border-brand-border bg-brand-surface px-2 py-2 text-brand-foreground"
                  >
                    <option value="none">Ending / Outro မထည့်ဘူး (No Ending)</option>
                    {ENDING_STYLES.map((style) => <option key={style} value={style}>{ENDING_STYLE_LABELS[style].my} / {ENDING_STYLE_LABELS[style].en}</option>)}
                  </select>
                </label>
              ) : null}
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
              <label className="flex items-center gap-2 text-xs text-brand-muted sm:col-span-2">
                <input type="checkbox" checked={look.doNotDisturbAutoRetry} onChange={(e) => onChange({ ...look, doNotDisturbAutoRetry: e.target.checked })} className="h-4 w-4 accent-rose-500" />
                <span>{t["studio.doNotDisturbEnabled"]}</span>
              </label>
              {look.doNotDisturbAutoRetry ? <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">Automatic retry limit ({look.maxAutoRetries})</span>
                <input type="range" min={0} max={3} step={1} value={look.maxAutoRetries} onChange={(e) => onChange({ ...look, maxAutoRetries: Number(e.target.value) })} className="w-full accent-rose-500" />
              </label> : null}
              <label className="flex items-center gap-2 text-xs text-brand-muted sm:col-span-2">
                <input type="checkbox" checked={look.skipSilentOrBgmSegments} onChange={(e) => onChange({ ...look, skipSilentOrBgmSegments: e.target.checked })} className="h-4 w-4 accent-rose-500" />
                <span>{t["studio.skipBgmSegments"]}</span>
              </label>
              {advancedContent ? <div className="space-y-3 sm:col-span-2 lg:col-span-4">{advancedContent}</div> : null}
            </div> : null}

            {activeTab === "Voice & BGM" && mode !== "SUBTITLE" ? (
              <div id="look-voice-bgm" role="tabpanel" tabIndex={0} className="studio-subcard w-full min-w-0 space-y-3 p-3.5">
                <h3 className="text-xs font-semibold text-brand-foreground">Voice &amp; BGM</h3>
                {lang === "my" ? (
                  <details data-testid="voice-mood-presets" className="rounded-xl border border-white/10 bg-black/20 p-2.5">
                    <summary className="cursor-pointer select-none text-xs font-semibold text-brand-muted hover:text-brand-foreground">
                      Burmese Voice Mood Presets (Optional — Genre / Narration tone ကို အဓိက သုံးပါ)
                    </summary>
                    <div className="mt-2.5 space-y-2">
                    <div className="grid gap-2 sm:grid-cols-2">
                      {VOICE_MOOD_PRESETS.map((preset) => {
                        const selected = look.voiceMoodPreset === preset.id;
                        return (
                          <article key={preset.id} className={`rounded-xl border p-3 ${selected ? "border-[var(--alice-primary)]/60 bg-[var(--alice-primary)]/10" : "border-white/10 bg-black/25"}`}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h5 className="text-xs font-semibold text-brand-foreground">{preset.label}</h5>
                                <p className="mt-1 text-[10px] leading-relaxed text-brand-muted">{preset.description}</p>
                                <p className="mt-1 font-mono text-[10px] text-brand-muted">rate {preset.rateLabel} · pitch {preset.pitchLabel}</p>
                              </div>
                              <button type="button" aria-pressed={selected} onClick={() => selectVoiceMood(preset)} className="shrink-0 rounded-lg border border-[var(--alice-primary)]/45 bg-[var(--alice-primary)]/10 px-2.5 py-1.5 text-[10px] font-semibold text-brand-foreground">{selected ? "Selected" : "Select"}</button>
                            </div>
                            <button type="button" onClick={() => void previewVoiceMood(preset)} className="mt-2 rounded-lg border border-white/15 bg-black/30 px-2.5 py-1.5 text-[10px] font-semibold text-brand-foreground hover:border-[var(--alice-primary)]/50">{previewingMoodId === preset.id ? "■ Stop sample" : "▶ Sample Preview"}</button>
                          </article>
                        );
                      })}
                    </div>
                  
                    </div>
                  </details>
                ) : null}
                <div className="grid w-full min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-2 sm:col-span-2">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-brand-muted">{t["studio.bgmFreeLabel"]}</span>
                      {suggestedBgm && suggestedBgm !== "none" ? (
                        <span className="max-w-full whitespace-normal break-words rounded bg-[var(--alice-accent)]/20 px-1.5 py-0.5 text-[10px] leading-relaxed text-[var(--alice-link)]">
                          {t["studio.bgmSuggestedBadge"]}
                        </span>
                      ) : null}
                    </div>
                    <div className="grid w-full min-w-0 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                      <select
                        value={normalizedBgm}
                        onChange={(e) => {
                          stopBgmPreview();
                          onChange({
                            ...look,
                            bgm: { ...look.bgm, preset: e.target.value as Look["bgm"]["preset"] },
                          });
                        }}
                        className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
                      >
                        {GENRE_BGM_PRESETS.map((b) => (
                          <option key={b} value={b}>{bgmPresetLabel(b)}</option>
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

                  <label className="block min-w-0 space-y-1 text-xs">
                    <span className="text-brand-muted">{t["studio.bgmVolumeLabel"]} ({Math.round(look.bgm.volume * 100)}%)</span>
                    <input
                      type="range" min={0} max={0.6} step={0.05} value={look.bgm.volume}
                      onChange={(e) => onChange({ ...look, bgm: { ...look.bgm, volume: Number(e.target.value) } })}
                      className="mt-2 w-full accent-rose-500"
                    />
                  </label>

                  <label className="block min-w-0 space-y-1 text-xs">
                    <span className="text-brand-muted">{t["studio.origAudioLabel"]}</span>
                    <select
                      value={look.originalAudio}
                      onChange={(e) => onChange({ ...look, originalAudio: e.target.value as Look["originalAudio"] })}
                      className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
                    >
                      {ORIGINAL_AUDIO.map((oa) => <option key={oa} value={oa}>{audioOptionLabel(oa)}</option>)}
                    </select>
                  </label>
                </div>

                {normalizedBgm !== "none" ? (
                  <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-brand-muted">
                    <input
                      type="checkbox"
                      checked={look.bgm.autoDuck !== false}
                      onChange={(e) => onChange({ ...look, bgm: { ...look.bgm, autoDuck: e.target.checked } })}
                      className="h-4 w-4 shrink-0 accent-rose-500"
                    />
                    <span className="min-w-0 leading-relaxed">{t["studio.bgmAutoDuckLabel"]}</span>
                  </label>
                ) : null}
              </div>
            ) : null}

            {activeTab === "Overlay & Logo" ? <>
            <div id="look-overlay-logo" role="tabpanel" tabIndex={0} className="studio-subcard w-full min-w-0 grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
              <h3 className="text-xs font-semibold text-brand-foreground sm:col-span-2">Overlay &amp; Logo</h3>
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
                  className="studio-input !py-1.5 w-full min-w-0 truncate pr-8"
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
                <select className="studio-input !py-1.5 w-full min-w-0 truncate pr-8" value={look.logo.mask} onChange={(e) => onChange({ ...look, logo: { ...look.logo, mask: e.target.value as Look["logo"]["mask"] } })}>{LOGO_MASKS.map((mask) => <option key={mask} value={mask}>{t[mask === "original" ? "look.logoMaskOriginal" : mask === "circle" ? "look.logoMaskCircle" : "look.logoMaskSquare"]}</option>)}</select>
              </label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.logoSize"]} ({look.logo.sizePct}%)</span><input type="range" min="4" max="40" value={look.logo.sizePct} onChange={(e) => onChange({ ...look, logo: { ...look.logo, sizePct: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.logoX"]} ({look.logo.xPct}%)</span><input type="range" min="0" max="100" value={look.logo.xPct} onChange={(e) => onChange({ ...look, logo: { ...look.logo, xPct: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.logoY"]} ({look.logo.yPct}%)</span><input type="range" min="0" max="100" value={look.logo.yPct} onChange={(e) => onChange({ ...look, logo: { ...look.logo, yPct: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
            </div>

            <div data-testid="overlay-blur-box-card" className="studio-subcard w-full min-w-0 space-y-3 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-brand-foreground">
                  Add Blur Box <span className="font-normal text-brand-muted">(မူရင်း စာတန်း Blur / Cover Box)</span>
                </div>
                <label className="flex items-center gap-2 text-xs text-brand-muted">
                  <input
                    type="checkbox"
                    checked={Boolean(look.blurSourceSubs)}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      onChange({
                        ...look,
                        blurSourceSubs: enabled,
                        ...(enabled ? {
                          blurSourceSubsStyle: look.blurSourceSubsStyle ?? "blur",
                          blurBandHeight: look.blurSourceSubsStyle ? look.blurBandHeight : 12,
                        } : {}),
                        captionStyle: {
                          ...look.captionStyle,
                          ...(enabled ? {} : { subOverBlur: false }),
                        },
                      });
                    }}
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span>{look.blurSourceSubs ? "On" : "Off"}</span>
                </label>
              </div>
              {look.blurSourceSubs ? (
                <div className="grid w-full min-w-0 gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
                  <div className="space-y-1.5 text-xs sm:col-span-2">
                    <span className="text-brand-muted">Style Mode / ပုံစံ</span>
                    <div className="flex flex-wrap gap-2">
                      {([ ["blur", "Blur · frosted"], ["solid", "Solid Cover Box"] ] as const).map(([style, label]) => (
                        <button key={style} type="button" aria-pressed={(look.blurSourceSubsStyle ?? "blur") === style} onClick={() => onChange({ ...look, blurSourceSubsStyle: style })} className={`rounded-lg border px-3 py-1.5 text-xs ${(look.blurSourceSubsStyle ?? "blur") === style ? "border-[var(--alice-primary)]/55 bg-[var(--alice-primary)]/15 text-brand-foreground" : "border-white/15 bg-black/30 text-brand-muted"}`}>{label}</button>
                      ))}
                    </div>
                  </div>
                  <label className="block min-w-0 space-y-1.5 text-xs">
                    <span className="flex items-center justify-between gap-2 text-brand-muted">
                      <span>Vertical Position · Bottom Offset %</span>
                      <span className="shrink-0 tabular-nums text-brand-muted">{Math.round(100 - blurBandY - blurBandHeight)}%</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, 98 - blurBandHeight)}
                      step={1}
                      value={Math.round(100 - blurBandY - blurBandHeight)}
                      onChange={(e) => {
                        const bottomOffset = Number(e.target.value);
                        onChange({ ...look, blurBandY: Math.max(0, 100 - bottomOffset - blurBandHeight) });
                      }}
                      className="w-full touch-pan-x accent-rose-500"
                    />
                  </label>
                  <label className="block min-w-0 space-y-1.5 text-xs">
                    <span className="flex items-center justify-between gap-2 text-brand-muted">
                      <span>Box Height %</span>
                      <span className="shrink-0 tabular-nums text-brand-muted">{blurBandHeight}%</span>
                    </span>
                    <input
                      type="range"
                      min={2}
                      max={Math.max(30, Math.min(100, 100 - blurBandY))}
                      step={1}
                      value={blurBandHeight}
                      onChange={(e) => onChange({ ...look, blurBandHeight: Number(e.target.value) })}
                      className="w-full touch-pan-x accent-rose-500"
                    />
                  </label>
                </div>
              ) : null}
            </div>

            <div className="studio-subcard w-full min-w-0 grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
              <label className="flex items-center gap-2 text-xs text-brand-muted"><input type="checkbox" checked={look.frameBorder.enabled} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, enabled: e.target.checked } })} className="h-4 w-4 accent-rose-500" /><span>{t["look.frameBorder"]}</span></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.borderColor"]}</span><div className="flex items-center gap-2"><input type="color" value={look.frameBorder.color} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, color: e.target.value.toUpperCase() } })} className="h-9 min-w-0 flex-1 rounded border border-white/15 bg-black" />{FRAME_BORDER_COLORS.map((color) => <button key={color} type="button" title={t[color === "#FACC15" ? "look.borderGold" : color === "#FFFFFF" ? "look.borderWhite" : color === "#E11D48" ? "look.borderCrimson" : "look.borderCyan"]} aria-label={t[color === "#FACC15" ? "look.borderGold" : color === "#FFFFFF" ? "look.borderWhite" : color === "#E11D48" ? "look.borderCrimson" : "look.borderCyan"]} onClick={() => onChange({ ...look, frameBorder: { ...look.frameBorder, color } })} className="aspect-square h-7 w-7 shrink-0 rounded-full border border-white/30" style={{ backgroundColor: color }} />)}</div></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.borderWidth"]} ({look.frameBorder.width}px)</span><input type="range" min="2" max="16" value={look.frameBorder.width} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, width: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
              <label className="block space-y-1 text-xs"><span className="text-brand-muted">{t["look.borderInset"]} ({look.frameBorder.inset}px)</span><input type="range" min="0" max="24" value={look.frameBorder.inset} onChange={(e) => onChange({ ...look, frameBorder: { ...look.frameBorder, inset: Number(e.target.value) } })} className="w-full accent-rose-500" /></label>
            </div>

            <div className="grid w-full min-w-0 gap-3 sm:grid-cols-2">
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
            </> : null}
          </>
        ) : null}
      </div>

    </div>
  );
}
