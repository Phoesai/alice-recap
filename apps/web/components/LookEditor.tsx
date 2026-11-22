"use client";

import { useState } from "react";
import { type Locale } from "@alice/core/i18n";
import {
  BGM_PRESETS,
  CAPTION_POSITIONS,
  CLIP_GRADES,
  LOGO_CORNERS,
  ORIGINAL_AUDIO,
  QUALITIES,
  RATIOS,
  type Look,
} from "@alice/core/look";
import { FONTS_CATALOG, resolveFontFamily } from "@alice/core/render";
import { ensureCsrfToken } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import { CSRF_HEADER } from "@/lib/session";

type FontOption = { id: string; label: string; family: string };

const SAMPLE_CAPTION_BY_LANG: Record<string, string> = {
  my: "မင်္ဂလာပါ — ဒီဇာတ်လမ်းရဲ့ အဓိကအချက်ကို ကြည့်ကြရအောင်",
  en: "Watch closely as the story takes an unexpected turn",
};

const ASPECT_CLASS_BY_RATIO: Record<Look["ratio"], string> = {
  "9:16": "aspect-[9/16] max-w-[215px]",
  "4:5": "aspect-[4/5] max-w-[240px]",
  "1:1": "aspect-square max-w-[260px]",
  "16:9": "aspect-video max-w-[360px]",
  original: "aspect-video max-w-[340px]",
};

export function LookEditor({
  locale,
  lang,
  look,
  onChange,
  fonts,
  compact = false,
}: {
  locale: Locale;
  lang: "my" | "en";
  look: Look;
  onChange: (next: Look) => void;
  fonts?: FontOption[];
  compact?: boolean;
}) {
  const t = dictionary(locale);
  const [posterUploading, setPosterUploading] = useState(false);
  const [posterError, setPosterError] = useState<string | null>(null);

  const fontList =
    fonts && fonts.length > 0
      ? fonts
      : FONTS_CATALOG.map((f) => ({ id: f.id, label: f.label, family: f.family }));
  const fontFamily = resolveFontFamily(look.fontId);

  const isPosterBg = look.layout === "fb_poster_bg";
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

  const sampleTextRaw = SAMPLE_CAPTION_BY_LANG[lang] ?? SAMPLE_CAPTION_BY_LANG.my!;
  const sampleText = look.captionStyle.uppercase ? sampleTextRaw.toUpperCase() : sampleTextRaw;
  const previewFontPx = Math.round((isPosterBg ? 10 : 13) * (look.captionStyle.size / 100));

  const posClass =
    look.captionStyle.position === "top"
      ? "top-4"
      : look.captionStyle.position === "middle"
        ? "top-1/2 -translate-y-1/2"
        : isPosterBg
          ? "bottom-[22%]"
          : "bottom-4";

  const logoPosClass =
    look.logo.corner === "tl"
      ? "top-2.5 left-2.5"
      : look.logo.corner === "tr"
        ? "top-2.5 right-2.5"
        : look.logo.corner === "bl"
          ? "bottom-2.5 left-2.5"
          : "bottom-2.5 right-2.5";

  function patchFbPoster(patch: Partial<Look["fbPoster"]>) {
    onChange({
      ...look,
      fbPoster: { ...fb, ...patch },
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
      const res = await fetch("/api/look/poster", {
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
        patchFbPoster({ bgMode: "poster_image", bgImagePath: json.bgImagePath });
      }
    } catch {
      setPosterError("Poster upload failed");
    } finally {
      setPosterUploading(false);
    }
  }

  const audioOptionLabel = (oa: Look["originalAudio"]) => {
    if (oa === "duck") return t["studio.origAudioDub"];
    if (oa === "keep") return t["studio.origAudioKeep"];
    return t["studio.origAudioMute"];
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[1.35fr_1fr]">
      <div className="space-y-4">
        {/* Layout Switcher: Standard Frame vs Facebook 9:16 Poster-Background Composite */}
        <div className="studio-subcard space-y-2.5 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white/80">{t["look.layoutLabel"]}</span>
            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-black/40 p-1 text-xs">
              <button
                type="button"
                onClick={() => onChange({ ...look, layout: "standard" })}
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  !isPosterBg ? "bg-rose-600 text-white" : "text-white/60 hover:text-white"
                }`}
              >
                {t["look.layoutStandard"]}
              </button>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...look,
                    layout: "fb_poster_bg",
                    ratio: "9:16",
                    fbPoster: {
                      ...fb,
                      hookLine1:
                        fb.hookLine1 ||
                        (lang === "my" ? "မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်းပိုင်း" : "YOU WON'T EXPECT THIS ENDING"),
                      titleTag: fb.titleTag || "Movie Recap (2026)",
                    },
                  })
                }
                className={`rounded-lg px-3 py-1.5 font-medium transition ${
                  isPosterBg
                    ? "bg-gradient-to-r from-amber-500 to-rose-600 text-white shadow-sm"
                    : "text-white/60 hover:text-white"
                }`}
              >
                {t["look.layoutFbPoster"]}
              </button>
            </div>
          </div>

          {isPosterBg ? (
            <div className="grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
              <label className="block space-y-1 text-xs sm:col-span-2">
                <span className="text-amber-300/90">{t["look.hookLine1"]}</span>
                <input
                  type="text"
                  maxLength={80}
                  value={fb.hookLine1}
                  onChange={(e) => patchFbPoster({ hookLine1: e.target.value })}
                  placeholder={lang === "my" ? "ဥပမာ - ဆုမဲပေါက်လို့ ပျော်ရွှင်နေတဲ့" : "Top attention headline..."}
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-rose-300/90">{t["look.hookLine2"]}</span>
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
                  placeholder="Lucky Strike (2026)"
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-white/65">{t["look.bgMode"]}</span>
                <select
                  value={fb.bgMode}
                  onChange={(e) =>
                    patchFbPoster({ bgMode: e.target.value as Look["fbPoster"]["bgMode"] })
                  }
                  className="studio-input !py-1.5"
                >
                  <option value="auto_blur">{t["look.bgAutoBlur"]}</option>
                  <option value="poster_image">{t["look.bgPosterImage"]}</option>
                </select>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-white/65">{t["look.clipGrade"]}</span>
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
                  <span className="block text-white/65">{t["look.uploadPoster"]}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,.jpg,.jpeg,.png"
                      disabled={posterUploading}
                      onChange={(e) => void handleUploadPoster(e.target.files?.[0] ?? null)}
                      className="flex-1 rounded-xl border border-dashed border-white/20 bg-black/40 p-2 text-xs text-white/80"
                    />
                    {fb.bgImagePath ? (
                      <button
                        type="button"
                        onClick={() => patchFbPoster({ bgImagePath: null, bgMode: "auto_blur" })}
                        className="rounded-lg border border-rose-500/35 px-2.5 py-1.5 text-xs text-rose-200"
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                  {posterUploading ? (
                    <p className="text-[11px] text-white/55">{t["common.loading"]}</p>
                  ) : null}
                  {posterError ? <p className="text-[11px] text-rose-300">{posterError}</p> : null}
                </div>
              ) : null}

              <label className="block space-y-1 text-xs">
                <span className="text-white/65">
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
                <span className="text-white/65">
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

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="block space-y-1 text-xs">
            <span className="text-white/65">{t["studio.ratioLabel"]}</span>
            <select
              disabled={isPosterBg}
              value={isPosterBg ? "9:16" : look.ratio}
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
            <span className="text-white/65">{t["studio.qualityLabel"]}</span>
            <select
              value={look.quality}
              onChange={(e) => onChange({ ...look, quality: e.target.value as Look["quality"] })}
              className="studio-input !py-1.5"
            >
              {QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-white/65">{t["studio.fontLabel"]}</span>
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

          <label className="block space-y-1 text-xs">
            <span className="text-white/65">{t["studio.subSizeLabel"]}</span>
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
            <span className="text-white/65">{t["studio.subPosLabel"]}</span>
            <select
              value={look.captionStyle.position}
              onChange={(e) =>
                onChange({
                  ...look,
                  captionStyle: {
                    ...look.captionStyle,
                    position: e.target.value as Look["captionStyle"]["position"],
                  },
                })
              }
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
            <span className="text-white/65">{t["studio.maxLinesLabel"]}</span>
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
            <span className="text-white/65">{t["studio.colorLabel"]}</span>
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
            <span className="text-white/65">{t["studio.strokeColorLabel"]}</span>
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
            <span className="text-white/65">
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

        {!compact ? (
          <>
            <div className="studio-subcard grid gap-3 p-3.5 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block space-y-1 text-xs">
                <span className="text-white/65">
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
                <span className="text-white/65">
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
                <span className="text-white/65">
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

              <label className="flex items-center gap-2 pt-3 text-xs text-white/85">
                <input
                  type="checkbox"
                  checked={look.mirror}
                  onChange={(e) => onChange({ ...look, mirror: e.target.checked })}
                  className="h-4 w-4 accent-rose-500"
                />
                <span>{t["studio.mirrorLabel"]}</span>
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block space-y-1 text-xs">
                <span className="text-white/65">{t["studio.bgmLabel"]}</span>
                <select
                  value={look.bgm.preset}
                  onChange={(e) =>
                    onChange({
                      ...look,
                      bgm: { ...look.bgm, preset: e.target.value as Look["bgm"]["preset"] },
                    })
                  }
                  className="studio-input !py-1.5"
                >
                  {BGM_PRESETS.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-white/65">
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
                <span className="text-white/65">{t["studio.origAudioLabel"]}</span>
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

            <div className="studio-subcard grid gap-3 p-3.5 sm:grid-cols-2 lg:grid-cols-4">
              <label className="flex items-center gap-2 text-xs text-white/85">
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
                <span className="text-white/65">{t["studio.logoTextLabel"]}</span>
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
                <span className="text-white/65">{t["studio.logoCornerLabel"]}</span>
                <select
                  value={look.logo.corner}
                  onChange={(e) =>
                    onChange({
                      ...look,
                      logo: { ...look.logo, corner: e.target.value as Look["logo"]["corner"] },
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

              <label className="flex items-center gap-2 text-xs text-white/85">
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
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="text-white/65">{t["studio.introTextLabel"]}</span>
                <input
                  type="text"
                  maxLength={120}
                  value={look.introText}
                  onChange={(e) => onChange({ ...look, introText: e.target.value })}
                  className="studio-input !py-1.5"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-white/65">{t["studio.outroTextLabel"]}</span>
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

      {/* Live Preview Canvas Panel */}
      <div className="studio-subcard flex flex-col items-center justify-center space-y-3 p-5">
        <div className="flex w-full items-center justify-between text-xs text-white/60">
          <span className="flex items-center gap-1.5 font-medium">
            <span className="h-2 w-2 rounded-full bg-rose-500" />
            {t["studio.livePreview"]}
          </span>
          <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-white/80">
            {isPosterBg ? `FB 9:16 · ${look.quality}` : `${look.ratio} · ${look.quality}`}
          </span>
        </div>

        <div
          className={`relative w-full overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-br from-slate-900 via-rose-950/60 to-black shadow-2xl ${
            isPosterBg ? ASPECT_CLASS_BY_RATIO["9:16"] : ASPECT_CLASS_BY_RATIO[look.ratio]
          }`}
        >
          {isPosterBg ? (
            <>
              {/* Poster / Auto-Blur Background Layer */}
              <div
                className="absolute inset-0 bg-gradient-to-b from-slate-700 via-amber-950/50 to-slate-900"
                style={{
                  filter: `blur(${Math.min(12, Math.round(fb.bgBlur / 2))}px)`,
                }}
              >
                {fb.bgMode === "poster_image" && fb.bgImagePath ? (
                  <img
                    src={`/api/look/poster?path=${encodeURIComponent(fb.bgImagePath)}`}
                    alt="Poster Background"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <img
                    src="/demo/scene-1.jpg"
                    alt="Auto Blur Preview"
                    className="h-full w-full object-cover opacity-80"
                  />
                )}
              </div>
              <div
                className="absolute inset-0 bg-black"
                style={{ opacity: Math.max(0.15, fb.bgDim) }}
              />

              {/* Top Hook Headlines + Movie Title Tag */}
              <div className="absolute inset-x-2 top-[8%] z-10 flex flex-col items-center space-y-1 text-center">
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
                <div className="absolute inset-x-2 top-[28.5%] z-10 flex justify-center">
                  <span
                    className="rounded bg-black/55 px-2 py-0.5 text-[10px] font-bold text-yellow-300 shadow"
                    style={{ fontFamily }}
                  >
                    {fb.titleTag}
                  </span>
                </div>
              ) : null}

              {/* Centered 16:9 Movie Clip Strip */}
              <div className="absolute inset-x-0 top-1/2 z-10 aspect-video -translate-y-1/2 overflow-hidden border-y border-white/15 bg-black">
                <img
                  src="/demo/scene-1.jpg"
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
                {look.logo.enabled || look.watermark ? (
                  <span className="absolute bottom-1 right-1.5 rounded bg-black/50 px-1.5 py-0.5 text-[8px] font-semibold text-white/85">
                    {look.logo.text.trim() || "ALICE"}
                  </span>
                ) : null}
              </div>
            </>
          ) : (
            <div
              className="absolute inset-0 flex items-center justify-center transition-transform duration-150"
              style={{
                transform: `scale(${look.zoom}) scaleX(${look.mirror ? -1 : 1})`,
              }}
            >
              <div className="h-28 w-28 rounded-full bg-rose-500/25 blur-2xl" />
              <div className="absolute text-[10px] font-mono uppercase tracking-widest text-white/30">
                {look.mirror ? "MIRRORED" : "ALICE CANVAS"}
              </div>
            </div>
          )}

          {look.introText.trim() ? (
            <div className="absolute left-2 top-2 z-20 rounded-md bg-black/70 px-2 py-0.5 text-[10px] text-amber-200">
              {look.introText}
            </div>
          ) : null}

          {!isPosterBg && (look.logo.enabled || look.watermark) ? (
            <div
              className={`absolute z-20 rounded-md bg-black/55 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur ${logoPosClass}`}
              style={{ opacity: look.logo.opacity }}
            >
              {look.logo.text.trim() || "ALICE Recap"}
            </div>
          ) : null}

          <div
            className={`absolute inset-x-3 z-20 text-center font-semibold leading-snug ${posClass}`}
            style={{
              fontFamily,
              fontSize: `${previewFontPx}px`,
              color: look.captionStyle.color,
              textShadow: `0 0 ${Math.max(1, look.captionStyle.strokeWidth)}px ${look.captionStyle.strokeColor}, 1px 1px 2px ${look.captionStyle.strokeColor}`,
            }}
          >
            {sampleText}
          </div>
        </div>

        <p className="text-[11px] text-white/50">
          {fontFamily} · {look.bgm.preset !== "none" ? `BGM: ${look.bgm.preset}` : audioOptionLabel(look.originalAudio)}
        </p>
      </div>
    </div>
  );
}
