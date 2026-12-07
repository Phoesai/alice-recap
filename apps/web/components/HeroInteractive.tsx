"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";

type HeroScene = {
  id: string;
  labelEn: string;
  labelMy: string;
  captionEn: string;
  captionMy: string;
  badge: string;
};

const HERO_SCENES: readonly HeroScene[] = [
  {
    id: "ingest",
    labelEn: "1. Upload or Link",
    labelMy: "၁။ ဗီဒီယိုထည့်သွင်း",
    captionEn: "16kHz Browser Audio Fast-Path · Zero cloud OOM",
    captionMy: "Browser မှ Audio ခွဲထုတ်ပြီး အမြန်ပို့ဆောင်ပေးသည်",
    badge: "Fast-Path",
  },
  {
    id: "script",
    labelEn: "2. Burmese Script",
    labelMy: "၂။ မြန်မာစာတန်း",
    captionEn: "Natural Burmese recap & subtitle translation",
    captionMy: "သဘာဝကျသော မြန်မာစာတန်းနှင့် ဇာတ်လမ်းအကျဉ်း",
    badge: "AI / BYOK",
  },
  {
    id: "voice",
    labelEn: "3. TTS Voiceover",
    labelMy: "၃။ အသံသွင်းခြင်း",
    captionEn: "Freeze-Only Smart Sync · 1.0x natural action speed",
    captionMy: "Freeze-Only Smart Sync ဖြင့် 1.0x ပုံမှန်အမြန်နှုန်း",
    badge: "1.0x Sync",
  },
  {
    id: "export",
    labelEn: "4. 9:16 Export",
    labelMy: "၄။ MP4 / .srt ထုတ်ယူ",
    captionEn: "Full MP4, .mp3 + .srt, or instant script bundle",
    captionMy: "MP4 ဗီဒီယို သို့မဟုတ် .mp3 + .srt အမြန်ထုတ်ယူ",
    badge: "WebCodecs",
  },
];

export function HeroInteractive({ locale }: { locale: Locale }) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!autoPlay) return;
    const timer = setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % HERO_SCENES.length);
    }, 3200);
    return () => clearInterval(timer);
  }, [autoPlay]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "touch") return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / rect.width));
    const nextIdx = Math.floor(ratio * HERO_SCENES.length);
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      setAutoPlay(false);
      setActiveIdx(nextIdx);
    });
  }

  const scene = HERO_SCENES[activeIdx] ?? HERO_SCENES[0]!;

  return (
    <section
      data-testid="hero-interactive"
      className="studio-card overflow-hidden p-5 sm:p-7"
    >
      <div className="grid items-center gap-6 lg:grid-cols-12">
        {/* Left Copy + CTAs */}
        <div className="space-y-4 lg:col-span-6 min-w-0">
          <span className="inline-flex items-center rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1 text-[11px] font-semibold text-[var(--alice-link)]">
            {locale === "my" ? "ALICE Recap Studio" : "ALICE Recap Studio · Cloud + Local"}
          </span>
          <h1 className="text-2xl font-bold tracking-tight text-brand-foreground sm:text-3xl leading-[1.25]">
            {locale === "my"
              ? "ဗီဒီယို Recap နှင့် မြန်မာစာတန်းများကို မိနစ်ပိုင်းအတွင်း ဖန်တီးပါ"
              : "Turn Any Video into Burmese Recaps, Dubs & Subtitles in Minutes"}
          </h1>
          <p className="text-sm text-brand-muted leading-relaxed">
            {locale === "my"
              ? "Browser မှ Audio ခွဲထုတ်ခြင်း၊ Freeze-Only Smart Sync နှင့် .mp3 + .srt အမြန်ထုတ်ယူခြင်းတို့ကို တစ်နေရာတည်းတွင် အသုံးပြုနိုင်ပါသည်။"
              : "Move your cursor across the preview stage to scrub through the pipeline — from 16kHz browser audio extraction to WebCodecs 9:16 export."}
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a href="/studio" className="studio-btn-primary text-xs sm:text-sm">
              {locale === "my" ? "Studio ဖွင့်မည် →" : "Open Studio →"}
            </a>
            <a href="/hub" className="studio-btn-secondary text-xs sm:text-sm">
              {locale === "my" ? "Tool များကြည့်မည်" : "Explore All Tools"}
            </a>
          </div>
        </div>

        {/* Right Interactive Scrubbing Stage */}
        <div className="space-y-3 lg:col-span-6 min-w-0">
          <div
            onPointerMove={handlePointerMove}
            className="alice-media-stage relative aspect-video w-full overflow-hidden rounded-2xl border border-white/15 bg-zinc-950 select-none"
          >
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center">
              <span className="rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/20 px-3 py-1 text-[11px] font-semibold text-[var(--alice-link)]">
                {scene.badge}
              </span>
              <p className="text-base font-semibold text-white">
                {locale === "my" ? scene.labelMy : scene.labelEn}
              </p>
            </div>

            <div className="alice-media-scrim pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-4 pt-10">
              <p className="alice-media-caption text-center text-xs font-medium text-white leading-[1.6]">
                {locale === "my" ? scene.captionMy : scene.captionEn}
              </p>
            </div>
          </div>

          {/* Mobile/Touch Scene Pills + Auto-Play Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {HERO_SCENES.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setAutoPlay(false);
                    setActiveIdx(idx);
                  }}
                  className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                    activeIdx === idx
                      ? "border-[var(--alice-primary)]/50 bg-[var(--alice-primary)]/20 text-brand-foreground"
                      : "border-white/10 bg-white/5 text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {idx + 1}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setAutoPlay((v) => !v)}
              className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-brand-muted hover:text-brand-foreground"
            >
              {autoPlay ? "Auto-play: On" : "Auto-play: Off"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
