"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import { useThemePreferences } from "./ThemeProvider";
import { BRAND_THEME_META } from "@alice/core/theme";
import { translate } from "@/lib/i18n";
import { MagneticButton } from "./ui/MotionPrimitives";
import { HERO_AUDIO_SYNC_SECONDS, HERO_STATIC_ART_SRC, heroVideoSourceForTheme, nextHeroVideoFallback } from "@/lib/hero-video";

export function HeroInteractive({ locale }: { locale: Locale }) {
  const t = (key: string) => translate(locale, key);
  const { preferences } = useThemePreferences();
  const preferredVideoSrc = heroVideoSourceForTheme(preferences.brandTheme);
  const isLightTheme = BRAND_THEME_META[preferences.brandTheme].mode === "light";
  const [activeVideoSrc, setActiveVideoSrc] = useState(preferredVideoSrc);
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoHasData, setVideoHasData] = useState(false);
  const [videoPlaybackBlocked, setVideoPlaybackBlocked] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioStartedRef = useRef(false);

  useEffect(() => {
    setActiveVideoSrc(preferredVideoSrc);
    setVideoFailed(false);
    setVideoHasData(false);
    setVideoPlaybackBlocked(false);
    setAudioEnabled(false);
    setAudioBlocked(false);
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.currentTime = 0;
    audioStartedRef.current = false;
  }, [preferredVideoSrc]);

  useEffect(() => {
    return () => {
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
    if (videoFailed || (videoRef.current?.currentTime ?? 0) >= HERO_AUDIO_SYNC_SECONDS) {
      startSyncedAudio();
    }
  }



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
              ? "အဲလစ်ရဲ့ နွေးထွေးတဲ့ ကြိုဆိုသံကို နားထောင်ပြီး ဗီဒီယိုများကို မြန်မာ Recap၊ အသံပြန်သွင်းမှုနှင့် စာတန်းများအဖြစ် ဖန်တီးလိုက်ပါ။"
              : "Meet Alice in her cozy cottage window. Listen to her welcome, then turn videos into Burmese recaps, dubs, and subtitles."}
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <MagneticButton>
              <a href="/studio" className="studio-btn-primary text-xs sm:text-sm">
                {locale === "my" ? "Studio ဖွင့်မည် →" : "Open Studio →"}
              </a>
            </MagneticButton>
            <a href="/hub" className="studio-btn-secondary text-xs sm:text-sm">
              {locale === "my" ? "Tool များကြည့်မည်" : "Explore All Tools"}
            </a>
          </div>
        </div>

        {/* Cottage window mascot */}
        <div className="min-w-0 lg:col-span-6">
          <div
            data-testid="hero-cottage-window"
            aria-label={locale === "my" ? "အဲလစ်၏ ပြတင်းပေါက်" : "Alice at her cottage window"}
            className="alice-media-stage relative mx-auto aspect-[4/5] w-full max-w-[360px] overflow-hidden rounded-2xl border-[10px] shadow-[0_18px_42px_rgba(31,18,12,0.35)]"
            style={{
              borderColor: isLightTheme ? "#9A6845" : "#694833",
              backgroundColor: isLightTheme ? "#C79A67" : "#3B2924",
              boxShadow: isLightTheme
                ? "0 18px 42px rgba(81,47,26,.28), inset 0 0 0 2px rgba(255,235,198,.42)"
                : "0 18px 42px rgba(0,0,0,.5), inset 0 0 0 2px rgba(242,199,148,.18)",
            }}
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
                className="absolute inset-0 z-0 h-full w-full object-cover object-top"
              />
            )}
            {!videoHasData || videoFailed ? (
              <img
                data-testid="hero-static-alice"
                src={HERO_STATIC_ART_SRC}
                alt={videoFailed ? (locale === "my" ? "အဲလစ် မတ်စ်ကော့" : "Alice mascot") : ""}
                aria-hidden={!videoFailed}
                className="absolute inset-0 z-[1] h-full w-full object-cover object-top"
              />
            ) : null}

            {/* Soft cottage mullions: low contrast so Alice's face remains clear. */}
            <div data-testid="hero-window-mullions" aria-hidden="true" className="pointer-events-none absolute inset-0 z-10">
              <div
                className="absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2"
                style={{ background: "linear-gradient(90deg, rgba(45,27,18,.32), rgba(255,235,203,.3), rgba(45,27,18,.32))", opacity: isLightTheme ? 0.22 : 0.28 }}
              />
              <div
                className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2"
                style={{ background: "linear-gradient(180deg, rgba(45,27,18,.32), rgba(255,235,203,.3), rgba(45,27,18,.32))", opacity: isLightTheme ? 0.22 : 0.28 }}
              />
              <div className="absolute inset-0 rounded-md shadow-[inset_0_8px_18px_rgba(0,0,0,.16),inset_0_-12px_20px_rgba(0,0,0,.22)]" />
              <div className="absolute inset-x-0 bottom-0 h-[4%] bg-gradient-to-b from-white/10 to-black/20 shadow-[0_-3px_8px_rgba(0,0,0,.18)]" />
            </div>

            {videoPlaybackBlocked && !videoFailed ? (
              <button
                type="button"
                onClick={retryHeroVideo}
                className="absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/35 bg-black/75 px-4 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur transition hover:bg-black/90"
                data-testid="hero-video-retry"
              >
                {t("hero.playVideo")}
              </button>
            ) : null}

            <audio ref={audioRef} src="/demo/alice-welcome.mp3" preload="auto" data-testid="hero-welcome-audio" />
            <button
              type="button"
              onClick={handleAudioToggle}
              aria-pressed={audioEnabled}
              aria-label={audioEnabled ? t("hero.audioOn") : t("hero.audioOff")}
              title={audioBlocked ? t("hero.audioBlocked") : undefined}
              className="absolute bottom-3 right-3 z-20 inline-flex min-h-9 items-center gap-1.5 rounded-full border border-white/25 bg-black/75 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur transition hover:bg-black/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--alice-link)]"
              data-testid="hero-audio-toggle"
            >
              {audioEnabled ? t("hero.audioOn") : t("hero.audioOff")}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
