"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";

type DemoModeId = "AI" | "PRO" | "DUBBING" | "SUBTITLE";
type GreetingAudioStatus = "ready" | "speaking" | "muted";

type ModePreset = {
  id: DemoModeId;
  label: Record<Locale, string>;
  badge: string;
  outputSummary: Record<Locale, string>;
};

const DAY_VIDEO_SRC = "/demo/alice-welcome-day.mp4";
const NIGHT_VIDEO_SRC = "/demo/alice-welcome-night.mp4";
const GREETING_LINE = "Welcome to ALICE Recap Studio!";

const WINDOW_STYLES = {
  day: {
    casing:
      "border-[#815238] shadow-[inset_0_0_0_2px_rgba(255,244,220,0.82),inset_0_0_20px_rgba(71,35,17,0.36)]",
    innerTrim: "border-[#fff0cb]/80",
    drape: "from-[#704536]/75 via-[#91614b]/25 to-transparent",
    sillTop:
      "border-[#f6dcad] bg-gradient-to-b from-[#fff0c7] via-[#d7a06b] to-[#9b6644]",
    sillFront: "border-[#68412c] bg-[#815238]",
  },
  night: {
    casing:
      "border-slate-400/80 shadow-[inset_0_0_0_2px_rgba(226,232,240,0.42),inset_0_0_22px_rgba(2,6,23,0.9)]",
    innerTrim: "border-slate-100/55",
    drape: "from-slate-900/80 via-slate-800/35 to-transparent",
    sillTop:
      "border-slate-300/80 bg-gradient-to-b from-slate-300 via-slate-500 to-slate-700",
    sillFront: "border-slate-400/70 bg-slate-800",
  },
} as const;

const MODE_PRESETS: readonly ModePreset[] = [
  {
    id: "AI",
    label: { en: "AI Recap", my: "AI Recap" },
    badge: "1080p · Burmese TTS",
    outputSummary: {
      en: "Full Burmese narration + smart frame-lock + burned captions",
      my: "မြန်မာဇာတ်ကြောင်းပြောအသံ + Smart Sync + မြန်မာစာတန်းထိုး အပြည့်အစုံ",
    },
  },
  {
    id: "PRO",
    label: { en: "PRO Cuts", my: "PRO ဖြတ်ညှပ်" },
    badge: "9:16 Reels · Hook Ready",
    outputSummary: {
      en: "Auto highlight cuts + 9:16 title hook + 60s TikTok split parts",
      my: "အကောင်းဆုံးအခန်း ရွေးဖြတ် + 9:16 ခေါင်းစဉ် + TikTok ၆၀ စက္ကန့် အပိုင်းခွဲ",
    },
  },
  {
    id: "DUBBING",
    label: { en: "Dubbing", my: "အသံထပ်" },
    badge: "Multi-Speaker Dub",
    outputSummary: {
      en: "Male/Female speaker roles + original BGM ducking",
      my: "ကျား/မ ဇာတ်ကောင်အသံခွဲ + နောက်ခံတေးသံ အလိုအလျောက် ညှိပေးမှု",
    },
  },
  {
    id: "SUBTITLE",
    label: { en: "Subtitle", my: "စာတန်းထိုး" },
    badge: "0.5 cr/min · .mp4 + .srt",
    outputSummary: {
      en: "Auto transcript + glossary-locked Burmese translation + .srt",
      my: "အလိုအလျောက် စာသားဖမ်း + နာမည်ထိန်း ဘာသာပြန် + .srt ဖိုင်",
    },
  },
];

const COPY: Record<
  Locale,
  {
    statusLive: string;
    waveBtn: string;
    speakingLabel: string;
    soundReadyLabel: string;
    soundMutedLabel: string;
    stageAction: string;
    modeSwitcherLabel: string;
    startCta: string;
    hubCta: string;
  }
> = {
  en: {
    statusLive: "ALICE Studio Assistant",
    waveBtn: "Wave & Greet",
    speakingLabel: "Speaking...",
    soundReadyLabel: "Tap to hear ALICE",
    soundMutedLabel: "Muted",
    stageAction: "Play ALICE's wave and greeting",
    modeSwitcherLabel: "Preview ALICE Studio modes",
    startCta: "Start a recap",
    hubCta: "Browse tools",
  },
  my: {
    statusLive: "ALICE Studio လက်ထောက်",
    waveBtn: "နှုတ်ဆက်မည်",
    speakingLabel: "စကားပြောနေသည်...",
    soundReadyLabel: "ALICE အသံနားထောင်ရန် နှိပ်ပါ",
    soundMutedLabel: "အသံပိတ်ထားသည်",
    stageAction: "ALICE ၏ နှုတ်ဆက်မှုကို ဖွင့်ရန်",
    modeSwitcherLabel: "ALICE Studio မုဒ်များကို ကြည့်ရန်",
    startCta: "Recap စတင်ဖန်တီးမယ်",
    hubCta: "Tool များကို ကြည့်မယ်",
  },
};

export function HeroInteractive({ locale }: { locale: Locale }) {
  const copy = COPY[locale];
  const [selectedMode, setSelectedMode] = useState<DemoModeId>("AI");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [soundStatus, setSoundStatus] = useState<GreetingAudioStatus>("ready");
  const [isNight, setIsNight] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const greetingCueArmedRef = useRef(false);

  const activePreset =
    MODE_PRESETS.find((item) => item.id === selectedMode) ?? MODE_PRESETS[0]!;
  const videoSrc = isNight ? NIGHT_VIDEO_SRC : DAY_VIDEO_SRC;
  const windowStyle = isNight ? WINDOW_STYLES.night : WINDOW_STYLES.day;
  const soundStatusLabel =
    soundStatus === "speaking"
      ? copy.speakingLabel
      : soundStatus === "muted"
        ? copy.soundMutedLabel
        : copy.soundReadyLabel;
  const soundIndicatorClass =
    soundStatus === "speaking"
      ? "bg-emerald-500"
      : soundStatus === "muted"
        ? "bg-[var(--alice-muted)]"
        : "bg-[var(--alice-primary)]";

  useEffect(() => {
    const root = document.documentElement;
    const darkModeMedia = window.matchMedia("(prefers-color-scheme: dark)");
    const updateTheme = () => {
      const theme = root.dataset.theme ?? root.dataset.brandTheme;
      const lightThemes = ["coral-cream", "urban-chic", "terracotta-amber", "light"];
      const darkThemes = ["midnight-crimson", "obsidian-gold", "cobalt-gold", "dark"];
      const usesNightTheme = darkThemes.includes(theme ?? "")
        ? true
        : lightThemes.includes(theme ?? "")
          ? false
          : root.classList.contains("dark") ||
            root.style.colorScheme === "dark" ||
            window.getComputedStyle(root).colorScheme === "dark" ||
            darkModeMedia.matches;

      setIsNight(usesNightTheme);
    };

    updateTheme();
    const observer = new MutationObserver(updateTheme);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme", "data-brand-theme", "class", "style"],
    });
    darkModeMedia.addEventListener("change", updateTheme);

    return () => {
      observer.disconnect();
      darkModeMedia.removeEventListener("change", updateTheme);
    };
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
      audio.currentTime = 0;
      greetingCueArmedRef.current = false;
      setIsSpeaking(false);
      setSoundStatus("ready");
    }
  }, [videoSrc]);

  useEffect(() => {
    return () => {
      videoRef.current?.pause();
      audioRef.current?.pause();
    };
  }, []);

  function triggerGreeting() {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!video || !audio) {
      return;
    }

    setIsSpeaking(false);
    setSoundStatus("ready");
    video.muted = true;
    audio.pause();
    greetingCueArmedRef.current = true;
    video.currentTime = 1.4;
    audio.currentTime = 0;

    void video.play().catch(() => {
      greetingCueArmedRef.current = false;
      audio.pause();
      setIsSpeaking(false);
      setSoundStatus("muted");
    });
  }

  function handleVideoTimeUpdate() {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!greetingCueArmedRef.current || !video || !audio || video.currentTime < 4.25) return;

    greetingCueArmedRef.current = false;
    audio.currentTime = 0;
    void audio.play().catch(() => {
      setIsSpeaking(false);
      setSoundStatus("muted");
    });
  }

  function handleVideoError() {
    greetingCueArmedRef.current = false;
    setIsSpeaking(false);
    setSoundStatus("muted");
  }

  return (
    <div data-testid="hero-interactive" className="flex min-w-0 flex-col gap-3">
      <style>{`
        @keyframes aliceSoundBar {
          0%, 100% { transform: scaleY(0.3); }
          50% { transform: scaleY(1); }
        }
        @media (prefers-reduced-motion: reduce) {
          .alice-sound-bar { animation: none !important; }
        }
      `}</style>

      <div
        data-testid="hero-interactive-stage"
        className="mx-auto w-full max-w-[520px] bg-transparent p-0"
      >
        <button
          type="button"
          onClick={triggerGreeting}
          aria-label={copy.stageAction}
          className={`relative mx-auto block aspect-[3/4] w-full max-w-[380px] overflow-hidden rounded-t-[999px] rounded-b-xl bg-transparent p-0 shadow-[0_12px_28px_rgba(16,24,40,0.22)] transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--alice-primary)] focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--alice-bg)] ${
            isNight ? "ring-2 ring-slate-400/40" : "ring-2 ring-[#f2d5a5]"
          }`}
        >
          <video
            key={videoSrc}
            ref={videoRef}
            src={videoSrc}
            autoPlay
            loop
            muted
            playsInline
            preload="auto"
            onError={handleVideoError}
            onTimeUpdate={handleVideoTimeUpdate}
            aria-hidden="true"
            tabIndex={-1}
            className="block h-full w-full object-cover object-top"
          />
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 rounded-t-[999px] rounded-b-xl border-[12px] ${windowStyle.casing}`}
          />
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-[13px] rounded-t-[999px] rounded-b-[10px] border ${windowStyle.innerTrim} shadow-[inset_0_0_18px_rgba(5,12,23,0.32)]`}
          />
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute left-[12px] top-[20%] h-[38%] w-5 rounded-r-full bg-gradient-to-r ${windowStyle.drape}`}
          />
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute right-[12px] top-[20%] h-[38%] w-5 rounded-l-full bg-gradient-to-l ${windowStyle.drape}`}
          />
        </button>

        <div
          aria-hidden="true"
          className="pointer-events-none relative mx-auto -mt-[2px] h-6 w-full max-w-[398px]"
        >
          <span
            className={`absolute inset-x-1 top-0 h-3 rounded-sm border shadow-[0_3px_5px_rgba(0,0,0,0.18)] ${windowStyle.sillTop}`}
          />
          <span
            className={`absolute inset-x-0 bottom-0 h-2 rounded-b-lg border shadow-[0_6px_10px_rgba(0,0,0,0.18)] ${windowStyle.sillFront}`}
          />
          <span className="absolute inset-x-[8%] top-[2px] h-px bg-white/55" />
        </div>

        <audio
          ref={audioRef}
          src="/demo/alice-welcome.mp3"
          preload="auto"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onPlay={() => {
            setIsSpeaking(true);
            setSoundStatus("speaking");
          }}
          onEnded={() => {
            setIsSpeaking(false);
            setSoundStatus("muted");
          }}
          onError={() => {
            setIsSpeaking(false);
            setSoundStatus("muted");
          }}
        />

        <div className="mx-auto mt-2 flex w-full max-w-[520px] flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[var(--alice-fg)]">
              {copy.statusLive}
            </span>
            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--alice-border)] bg-[var(--alice-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--alice-muted)]"
            >
              <span className={`h-2 w-2 rounded-full ${soundIndicatorClass}`} />
              {soundStatusLabel}
            </span>
          </div>

          <button
            type="button"
            onClick={triggerGreeting}
            className="studio-btn-secondary min-h-11 px-3 py-2 text-sm"
          >
            {copy.waveBtn}
          </button>
        </div>

        <div className="mx-auto mt-2 w-full max-w-[520px] rounded-xl border border-[var(--alice-border)] bg-[var(--alice-surface)] px-3 py-2.5 text-[var(--alice-fg)] shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
            <span className="text-xs font-bold text-[var(--alice-primary)]">
              ALICE · {activePreset.label[locale]}
            </span>

            {isSpeaking ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--alice-fg)]">
                <span className="inline-flex h-3 items-end gap-0.5" aria-hidden="true">
                  <span
                    className="alice-sound-bar h-3 w-0.5 bg-[var(--alice-primary)]"
                    style={{ animation: "aliceSoundBar 0.45s ease-in-out infinite" }}
                  />
                  <span
                    className="alice-sound-bar h-2 w-0.5 bg-[var(--alice-primary)]"
                    style={{ animation: "aliceSoundBar 0.35s ease-in-out 0.1s infinite" }}
                  />
                  <span
                    className="alice-sound-bar h-3 w-0.5 bg-[var(--alice-primary)]"
                    style={{ animation: "aliceSoundBar 0.5s ease-in-out 0.2s infinite" }}
                  />
                </span>
                {copy.speakingLabel}
              </span>
            ) : (
              <span className="text-[11px] font-medium text-[var(--alice-muted)]">
                {activePreset.badge}
              </span>
            )}
          </div>

          <p className="mt-1 text-sm font-semibold leading-snug">
            “{GREETING_LINE}”
          </p>
          <p className="mt-1 text-xs leading-snug text-[var(--alice-muted)]">
            {activePreset.outputSummary[locale]}
          </p>
        </div>
      </div>

      <div
        role="group"
        aria-label={copy.modeSwitcherLabel}
        data-testid="hero-scene-selector"
        className="mx-auto grid w-full max-w-[520px] grid-cols-2 gap-2 sm:grid-cols-4"
      >
        {MODE_PRESETS.map((preset) => {
          const active = preset.id === selectedMode;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => setSelectedMode(preset.id)}
              className={`min-h-11 rounded-lg border px-2.5 py-2 text-xs font-semibold transition ${
                active
                  ? "border-[var(--alice-primary)] bg-[var(--alice-primary)] text-[var(--alice-primary-fg)] shadow-sm"
                  : "studio-btn-secondary"
              }`}
            >
              {preset.label[locale]}
            </button>
          );
        })}
      </div>

      <div className="mx-auto grid w-full max-w-[520px] grid-cols-1 gap-2 sm:grid-cols-2">
        <a href="/studio" className="studio-btn-primary min-h-11 w-full !px-3 !py-2 text-sm">
          {copy.startCta}
        </a>
        <a href="/hub" className="studio-btn-secondary min-h-11 w-full !px-3 !py-2 text-sm">
          {copy.hubCta}
        </a>
      </div>
    </div>
  );
}
