"use client";

import { useEffect, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import {
  CAPTION_POSITIONS,
  CLIP_GRADES,
  FRAME_BGS,
  LOGO_CORNERS,
  QUALITIES,
  RATIOS,
  type Look,
} from "@alice/core/look";
import { sanitizeMovieTitle, type MovieContext } from "@alice/core/pipeline";
import { FONTS_CATALOG } from "@alice/core/render";
import { ensureCsrfToken } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { CSRF_HEADER } from "@/lib/session";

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
  movieTitle?: string | null;
  movieContext?: MovieContext | null;
  proClipCount?: number | null;
}) {
  const t = dictionary(locale);
  const [posterUploading, setPosterUploading] = useState(false);
  const [posterError, setPosterError] = useState<string | null>(null);
  const [logoImageError, setLogoImageError] = useState<string | null>(null);
  const [hooksGenerating, setHooksGenerating] = useState(false);
  const [hookVariation, setHookVariation] = useState(0);
  const [aiCoverPrompt, setAiCoverPrompt] = useState("");
  const [aiCoverGenerating, setAiCoverGenerating] = useState(false);
  const [aiCoverProvider, setAiCoverProvider] = useState<string | null>(null);
  const autoHooksKeyRef = useRef<string | null>(null);
  const lookRef = useRef(look);
  lookRef.current = look;

  const fontList =
    fonts && fonts.length > 0
      ? fonts
      : FONTS_CATALOG.map((f) => ({ id: f.id, label: f.label, family: f.family }));
  const isPosterBg = look.layout === "fb_poster_bg";
  const frameBg = look.frameBg ?? "crop";
  const blurStrength = look.blurStrength ?? 14;
  const frameDim = look.frameDim ?? 0.38;
  const isBlurFill = !isPosterBg && frameBg === "blur_fill";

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

  const activeVerticalPct =
    typeof look.captionStyle.verticalPct === "number"
      ? Math.max(8, Math.min(92, look.captionStyle.verticalPct))
      : defaultVerticalPct(look.captionStyle.position, isPosterBg);
  const blurBandY = Math.max(0, Math.min(98, look.blurBandY ?? 78));
  const blurBandHeight = Math.max(2, Math.min(100 - blurBandY, look.blurBandHeight ?? 18));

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

  function handleUploadLogoImage(file: File | null) {
    if (!file) return;
    setLogoImageError(null);
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setLogoImageError(t["studio.logoImageInvalid"]);
      return;
    }
    if (file.size > 1024 * 1024) {
      setLogoImageError(t["studio.logoImageTooLarge"]);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string" || !reader.result.startsWith("data:image/")) {
        setLogoImageError(t["studio.logoImageReadFailed"]);
        return;
      }
      onChange({
        ...look,
        logo: { ...look.logo, enabled: true, imageKey: reader.result },
      });
    };
    reader.onerror = () => setLogoImageError(t["studio.logoImageReadFailed"]);
    reader.readAsDataURL(file);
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

  return (
    <div data-testid="look-editor" className="min-w-0">
      <div className="min-w-0 space-y-4">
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
                  !isPosterBg ? "bg-[var(--alice-primary)]/15 text-brand-foreground" : "text-brand-muted hover:text-brand-foreground"
                }`}
              >
                {t["look.layoutStandard"]}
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

          {!isPosterBg ? (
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
                      className="whitespace-normal rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-left text-[11px] font-medium leading-snug text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20 disabled:opacity-50"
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
                  className="whitespace-normal rounded-lg border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 px-2.5 py-1 text-left text-[11px] font-medium leading-snug text-[var(--alice-link)] hover:bg-[var(--alice-accent)]/20 disabled:opacity-50"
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

              <label className="block min-w-0 w-full space-y-1 text-xs">
                <span className="text-brand-muted">{t["look.bgMode"]}</span>
                <select
                  value={fb.bgMode}
                  onChange={(e) =>
                    patchFbPoster({ bgMode: e.target.value as Look["fbPoster"]["bgMode"] })
                  }
                  className="studio-input !py-1.5 min-w-0 w-full"
                >
                  <option value="auto_blur">{t["look.bgAutoBlur"]}</option>
                  <option value="poster_image">{t["look.bgPosterImage"]}</option>
                  <option value="ai_cover">{t["look.bgAiCover"]}</option>
                </select>
              </label>

              <label className="block min-w-0 w-full space-y-1 text-xs">
                <span className="text-brand-muted">{t["look.clipGrade"]}</span>
                <select
                  value={fb.clipGrade}
                  onChange={(e) =>
                    patchFbPoster({ clipGrade: e.target.value as Look["fbPoster"]["clipGrade"] })
                  }
                  className="studio-input !py-1.5 min-w-0 w-full"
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
          <label className="block min-w-0 w-full space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.ratioLabel"]}</span>
            <select
              disabled={isPosterBg}
              value={isPosterBg ? "9:16" : look.ratio}
              onChange={(e) => onChange({ ...look, ratio: e.target.value as Look["ratio"] })}
              className="studio-input !py-1.5 min-w-0 w-full disabled:opacity-60"
            >
              {RATIOS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>

          <label className="block min-w-0 w-full space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.qualityLabel"]}</span>
            <select
              value={look.quality}
              onChange={(e) => onChange({ ...look, quality: e.target.value as Look["quality"] })}
              className="studio-input !py-1.5 min-w-0 w-full"
            >
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q === "720p" ? t["studio.qualityBalanced"] : t["studio.qualityHigh"]}
                </option>
              ))}
            </select>
          </label>

          <label className="block min-w-0 w-full space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.fontLabel"]}</span>
            <select
              value={look.fontId}
              onChange={(e) => onChange({ ...look, fontId: e.target.value })}
              className="studio-input !py-1.5 min-w-0 w-full"
            >
              {fontList.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block min-w-0 w-full space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.subSizeLabel"]}</span>
            <select
              value={String(look.captionStyle.size)}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: { ...look.captionStyle, size: Number(e.target.value) },
                })
              }
              className="studio-input !py-1.5 min-w-0 w-full"
            >
              <option value="80">S (80%)</option>
              <option value="100">M (100%)</option>
              <option value="135">L (135%)</option>
              <option value="160">XL (160%)</option>
            </select>
          </label>

          <label className="block min-w-0 w-full space-y-1 text-xs">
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
              className="studio-input !py-1.5 min-w-0 w-full"
            >
              {CAPTION_POSITIONS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>

          <label className="block min-w-0 w-full space-y-1 text-xs">
            <span className="text-brand-muted">{t["studio.maxLinesLabel"]}</span>
            <select
              value={String(look.captionStyle.maxLines)}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: { ...look.captionStyle, maxLines: Number(e.target.value) },
                })
              }
              className="studio-input !py-1.5 min-w-0 w-full"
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
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-brand-muted">
              {t["look.captionYLabel"]} ({activeVerticalPct}%)
            </span>
            <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
              {[
                { label: t["look.captionPresetTop"], pct: 12 },
                { label: t["look.captionPresetCenter"], pct: 50 },
                { label: t["look.captionPresetReels"], pct: 74 },
                { label: t["look.captionPresetBottom"], pct: 86 },
              ].map((preset) => (
                <button
                  key={preset.pct}
                  type="button"
                  onClick={() => setCaptionVerticalPct(preset.pct)}
                  className={`min-h-9 w-full min-w-0 whitespace-normal rounded-lg border px-2.5 py-1 text-left text-[11px] leading-snug transition ${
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
            onChange={(e) => setCaptionVerticalPct(Number(e.target.value))}
            className="w-full touch-pan-x accent-rose-500"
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
                onChange={(e) => onChange({ ...look, blurSourceSubs: e.target.checked })}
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
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            <div className="studio-subcard grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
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

              <label className="block min-w-0 w-full space-y-1 text-xs">
                <span className="text-brand-muted">{t["studio.logoCornerLabel"]}</span>
                <select
                  value={look.logo.corner}
                  onChange={(e) =>
                    onChange({
                      ...look,
                      logo: { ...look.logo, corner: e.target.value as Look["logo"]["corner"] },
                    })
                  }
                  className="studio-input !py-1.5 min-w-0 w-full"
                >
                  {LOGO_CORNERS.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-2 sm:col-span-2">
                <label className="block space-y-1 text-xs">
                  <span className="text-brand-muted">{t["studio.logoImageUploadLabel"]}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    data-testid="look-logo-image-input"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0] ?? null;
                      e.currentTarget.value = "";
                      handleUploadLogoImage(file);
                    }}
                    className="studio-input !py-1.5"
                  />
                </label>
                {logoImageError ? (
                  <p role="alert" className="text-[11px] text-[var(--alice-link)]">
                    {logoImageError}
                  </p>
                ) : null}
                {look.logo.imageKey ? (
                  <div
                    data-testid="look-logo-image-preview"
                    className="flex flex-wrap items-center gap-3"
                  >
                    <div className="flex h-14 w-24 items-center justify-center rounded-lg border border-white/15 bg-[var(--alice-surface-raised)] p-1.5">
                      <img
                        src={look.logo.imageKey}
                        alt={t["studio.logoImageUploadLabel"]}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <button
                      type="button"
                      data-testid="look-logo-image-remove"
                      onClick={() => {
                        setLogoImageError(null);
                        onChange({ ...look, logo: { ...look.logo, imageKey: null } });
                      }}
                      className="studio-btn-secondary !px-2.5 !py-1 !text-[11px]"
                    >
                      {t["studio.logoImageRemove"]}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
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

    </div>
  );
}
