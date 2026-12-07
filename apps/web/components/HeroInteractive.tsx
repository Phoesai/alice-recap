"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import { useThemePreferences } from "./ThemeProvider";
import { translate } from "@/lib/i18n";
import { HERO_AUDIO_SYNC_SECONDS, HERO_STATIC_ART_SRC, HERO_VIDEO_FALLBACK_SRC, heroVideoSourceForTheme, nextHeroVideoFallback } from "@/lib/hero-video";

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
  const t = (key: string) => translate(locale, key);
  const [activeIdx, setActiveIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);
  const { preferences } = useThemePreferences();
  const preferredVideoSrc = heroVideoSourceForTheme(preferences.brandTheme);
  const [activeVideoSrc, setActiveVideoSrc] = useState(preferredVideoSrc);
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoHasData, setVideoHasData] = useState(false);
  const [videoPlaybackBlocked, setVideoPlaybackBlocked] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioStartedRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!autoPlay) return;
    const timer = setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % HERO_SCENES.length);
    }, 3200);
    return () => clearInterval(timer);
  }, [autoPlay]);

  useEffect(() => {
    setActiveVideoSrc(preferredVideoSrc);
    setVideoFailed(false);
    setVideoHasData(false);
    setVideoPlaybackBlocked(false);
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.currentTime = 0;
    audioStartedRef.current = false;
  }, [preferredVideoSrc]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      audioRef.current?.pause();
    };
  }, []);

  function handleVideoError() {
    setVideoHasData(false);
    setVideoPlaybackBlocked(false);
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.currentTime = 0;
    audioStartedRef.current = false;
    const next = nextHeroVideoFallback(activeVideoSrc);
    if (next) {
      setActiveVideoSrc(next);
      return;
    }
    setVideoFailed(true);
    setAudioEnabled(false);
  }

  function retryHeroVideo() {
    const video = videoRef.current;
    if (!video) return;
    void video.play().then(() => {
      setVideoPlaybackBlocked(false);
      setVideoHasData(true);
    }).catch(() => {
      setVideoPlaybackBlocked(true);
      setVideoHasData(false);
    });
  }

  function startSyncedAudio() {
    const audio = audioRef.current;
    if (!audio) return;
    audioStartedRef.current = true;
    audio.currentTime = 0;
    void audio.play().catch(() => {
      audioStartedRef.current = false;
      setAudioBlocked(true);
      setAudioEnabled(false);
    });
  }

  function handleVideoTimeUpdate() {
    const video = videoRef.current;
    if (!video || !audioEnabled) return;
    if (video.currentTime < 1 && audioStartedRef.current) {
      audioRef.current?.pause();
      if (audioRef.current) audioRef.current.currentTime = 0;
      audioStartedRef.current = false;
    }
    if (video.currentTime >= HERO_AUDIO_SYNC_SECONDS && !audioStartedRef.current) {
      startSyncedAudio();
    }
  }

  function handleAudioToggle() {
    if (audioEnabled) {
      audioRef.current?.pause();
      audioStartedRef.current = false;
      setAudioEnabled(false);
      setAudioBlocked(false);
      return;
    }
    setAudioBlocked(false);
    setAudioEnabled(true);
    if ((videoRef.current?.currentTime ?? 0) >= HERO_AUDIO_SYNC_SECONDS) {
      startSyncedAudio();
    }
  }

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
            {videoFailed ? null : (
              <video
                key={activeVideoSrc}
                ref={videoRef}
                data-testid="hero-mascot-video"
                data-video-src={activeVideoSrc}
                src={activeVideoSrc}
                poster={HERO_STATIC_ART_SRC}
                autoPlay
                loop
                muted
                playsInline
                preload="auto"
                onError={handleVideoError}
                onLoadedData={() => setVideoHasData(true)}
                onPlaying={() => { setVideoHasData(true); setVideoPlaybackBlocked(false); }}
                onTimeUpdate={handleVideoTimeUpdate}
                onCanPlay={(event) => {
                  void event.currentTarget.play().then(() => {
                    setVideoPlaybackBlocked(false);
                  }).catch(() => {
                    setVideoPlaybackBlocked(true);
                    setVideoHasData(false);
                  });
                }}
                className="absolute inset-0 h-full w-full object-contain"
              />
            )}
            {!videoHasData || videoFailed ? (
              <img
                data-testid="hero-static-alice"
                src={HERO_STATIC_ART_SRC}
                alt={videoFailed ? (locale === "my" ? "အဲလစ် မတ်စ်ကော့" : "Alice mascot") : ""}
                aria-hidden={!videoFailed}
                className="absolute inset-0 z-[1] h-full w-full object-cover"
              />
            ) : null}
            {videoPlaybackBlocked && !videoFailed ? (
              <button
                type="button"
                onClick={retryHeroVideo}
                className="absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-full border border-white/35 bg-black/75 px-4 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur transition hover:bg-black/90"
                data-testid="hero-video-retry"
              >
                {t("hero.playVideo")}
              </button>
            ) : null}
            <audio ref={audioRef} src="/demo/alice-welcome.mp3" preload="auto" data-testid="hero-welcome-audio" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/10" />
            <div className="relative z-10 flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center">
              <span className="rounded-full border border-[var(--alice-primary)]/40 bg-black/45 px-3 py-1 text-[11px] font-semibold text-white">
                {scene.badge}
              </span>
              <p className="text-base font-semibold text-white drop-shadow-lg">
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
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleAudioToggle}
                aria-pressed={audioEnabled}
                className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-brand-muted hover:text-brand-foreground"
                data-testid="hero-audio-toggle"
              >
                {audioEnabled ? t("hero.audioOn") : audioBlocked ? t("hero.audioBlocked") : t("hero.audioOff")}
              </button>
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
      </div>
    </section>
  );
}
