"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";

type DemoModeId = "AI" | "PRO" | "DUBBING" | "SUBTITLE";
type GreetingAudioStatus = "ready" | "speaking" | "muted";

type ModePreset = {
  id: DemoModeId;
  label: Record<Locale, string>;
  badge: string;
  speech: Record<Locale, string>;
  outputSummary: Record<Locale, string>;
};

const GREETING_VIDEO_START = 1.4;
const GREETING_AUDIO_START = 4.25;

const MODE_PRESETS: readonly ModePreset[] = [
  {
    id: "AI",
    label: { en: "AI Recap", my: "AI Recap" },
    badge: "1080p · Burmese TTS",
    speech: {
      en: "Hi! Drop any movie link—I'll write the Burmese story, voice it, and sync every scene automatically!",
      my: "မင်္ဂလာပါ! ဇာတ်ကား Link ထည့်လိုက်ရုံနဲ့ မြန်မာဇာတ်ညွှန်းရေး၊ အသံသွင်းပြီး အရုပ်နဲ့ အလိုအလျောက် ချိန်ပေးမယ်နော်!",
    },
    outputSummary: {
      en: "Full Burmese narration + smart frame-lock + burned captions",
      my: "မြန်မာဇာတ်ကြောင်းပြောအသံ + Smart Sync + မြန်မာစာတန်းထိုး အပြည့်အစုံ",
    },
  },
  {
    id: "PRO",
    label: { en: "PRO Cuts", my: "PRO ဖြတ်ညှပ်" },
    badge: "9:16 Reels · Hook Ready",
    speech: {
      en: "PRO mode picks the best climax scenes, adds a viral 9:16 hook, and slices 60s TikTok parts for you!",
      my: "PRO Mode က အကောင်းဆုံး ဇာတ်ဝင်ခန်းတွေကို ရွေးဖြတ်ပြီး TikTok ၁ မိနစ်စာ အပိုင်းလေးတွေ ခွဲထုတ်ပေးပါတယ်!",
    },
    outputSummary: {
      en: "Auto highlight cuts + 9:16 title hook + 60s TikTok split parts",
      my: "အကောင်းဆုံးအခန်း ရွေးဖြတ် + 9:16 ခေါင်းစဉ် + TikTok ၆၀ စက္ကန့် အပိုင်းခွဲ",
    },
  },
  {
    id: "DUBBING",
    label: { en: "Dubbing", my: "အသံထပ်" },
    badge: "Multi-Speaker Dub",
    speech: {
      en: "Want character voices? I match male and female dialogue timing with smooth original audio ducking!",
      my: "ဇာတ်ကောင်အလိုက် ကျား/မ အသံခွဲပြီး မူရင်းနောက်ခံအသံနဲ့ ညီအောင် အသံထပ်ပေးနိုင်ပါတယ်!",
    },
    outputSummary: {
      en: "Male/Female speaker roles + original BGM ducking",
      my: "ကျား/မ ဇာတ်ကောင်အသံခွဲ + နောက်ခံတေးသံ အလိုအလျောက် ညှိပေးမှု",
    },
  },
  {
    id: "SUBTITLE",
    label: { en: "Subtitle", my: "စာတန်းထိုး" },
    badge: "0.5 cr/min · .mp4 + .srt",
    speech: {
      en: "Just need clean Burmese subtitles? I transcribe, translate with your glossary, and export .mp4 + .srt fast!",
      my: "မြန်မာစာတန်းထိုး သီးသန့်လိုချင်ရင် နာမည်တွေ မလွဲစေဘဲ .mp4 နဲ့ .srt ဖိုင် အမြန်ထုတ်ပေးမယ်!",
    },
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
    outputLabel: string;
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
    outputLabel: "Output",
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
    outputLabel: "ထွက်ရှိမည့်ပုံစံ",
    startCta: "Recap စတင်ဖန်တီးမယ်",
    hubCta: "Tool များကို ကြည့်မယ်",
  },
};

export function HeroInteractive({ locale }: { locale: Locale }) {
  const copy = COPY[locale];
  const [selectedMode, setSelectedMode] = useState<DemoModeId>("AI");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [soundStatus, setSoundStatus] = useState<GreetingAudioStatus>("ready");
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const speechCueFrameRef = useRef<number | null>(null);
  const speechCuePendingRef = useRef(false);
  const pendingGreetingStartRef = useRef(false);

  const activePreset =
    MODE_PRESETS.find((item) => item.id === selectedMode) ?? MODE_PRESETS[0]!;
  const soundStatusLabel =
    soundStatus === "speaking"
      ? copy.speakingLabel
      : soundStatus === "muted"
        ? copy.soundMutedLabel
        : copy.soundReadyLabel;
  const soundIndicatorClass =
    soundStatus === "speaking"
      ? "bg-emerald-400"
      : soundStatus === "muted"
        ? "bg-amber-300"
        : "bg-white";

  useEffect(() => {
    return () => {
      speechCuePendingRef.current = false;
      if (speechCueFrameRef.current !== null) {
        window.cancelAnimationFrame(speechCueFrameRef.current);
      }
      videoRef.current?.pause();
      audioRef.current?.pause();
    };
  }, []);

  function stopSpeechCueWatcher() {
    if (speechCueFrameRef.current !== null) {
      window.cancelAnimationFrame(speechCueFrameRef.current);
      speechCueFrameRef.current = null;
    }
  }

  function playGreetingAudio() {
    const audio = audioRef.current;
    if (!audio) {
      setSoundStatus("muted");
      return;
    }

    audio.currentTime = 0;
    void audio.play().catch(() => {
      setIsSpeaking(false);
      setSoundStatus("muted");
    });
  }

  function watchForSpeechCue() {
    if (!speechCuePendingRef.current) {
      speechCueFrameRef.current = null;
      return;
    }

    const video = videoRef.current;
    if (!video || video.ended || video.paused) {
      speechCuePendingRef.current = false;
      speechCueFrameRef.current = null;
      return;
    }

    if (video.currentTime >= GREETING_AUDIO_START) {
      speechCuePendingRef.current = false;
      speechCueFrameRef.current = null;
      playGreetingAudio();
      return;
    }

    speechCueFrameRef.current = window.requestAnimationFrame(watchForSpeechCue);
  }

  function startVideoGreeting() {
    const video = videoRef.current;
    if (!video) {
      return;
    }

    pendingGreetingStartRef.current = false;
    stopSpeechCueWatcher();
    speechCuePendingRef.current = true;

    try {
      video.currentTime = GREETING_VIDEO_START;
    } catch {
      speechCuePendingRef.current = false;
      setSoundStatus("muted");
      return;
    }

    void video.play().then(
      () => {
        if (speechCuePendingRef.current) {
          speechCueFrameRef.current = window.requestAnimationFrame(watchForSpeechCue);
        }
      },
      () => {
        speechCuePendingRef.current = false;
        setSoundStatus("muted");
      },
    );
  }

  function triggerGreeting() {
    stopSpeechCueWatcher();
    speechCuePendingRef.current = false;
    pendingGreetingStartRef.current = false;
    audioRef.current?.pause();
    if (audioRef.current) {
      audioRef.current.currentTime = 0;
    }
    setIsSpeaking(false);
    setSoundStatus("ready");

    const video = videoRef.current;
    if (!video) {
      return;
    }

    if (video.readyState < HTMLMediaElement.HAVE_METADATA) {
      pendingGreetingStartRef.current = true;
      return;
    }

    startVideoGreeting();
  }

  function handleVideoLoadedMetadata() {
    if (pendingGreetingStartRef.current) {
      startVideoGreeting();
    }
  }

  function handleVideoError() {
    pendingGreetingStartRef.current = false;
    speechCuePendingRef.current = false;
    stopSpeechCueWatcher();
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
        className="alice-media-stage relative mx-auto w-full max-w-[520px] overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-b from-[#17233b] via-[#1f2942] to-[#111522] p-4 shadow-xl touch-pan-y"
      >
        <div className="relative z-20 flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 rounded-full border border-amber-300/30 bg-black/55 px-3 py-1 text-xs font-semibold text-amber-200">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            {copy.statusLive}
          </span>

          <button
            type="button"
            onClick={triggerGreeting}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--alice-accent)]"
          >
            {copy.waveBtn}
          </button>
        </div>

        <button
          type="button"
          onClick={triggerGreeting}
          aria-label={copy.stageAction}
          className="relative mx-auto mt-3 block h-[360px] w-full max-w-[320px] overflow-hidden rounded-xl border border-white/15 bg-[#07090e] p-0 text-left shadow-md transition duration-200 hover:border-white/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--alice-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[#07090e]"
        >
          <video
            ref={videoRef}
            src="/demo/alice-welcome.mp4"
            autoPlay
            loop
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={handleVideoLoadedMetadata}
            onError={handleVideoError}
            aria-hidden="true"
            tabIndex={-1}
            className="h-full w-full object-cover object-top"
          />
          <span
            aria-hidden="true"
            className="alice-media-scrim absolute inset-x-0 bottom-0 h-20"
          />
          <span className="alice-media-caption absolute bottom-3 left-3 inline-flex items-center gap-2 text-xs">
            <span className={`h-2 w-2 rounded-full ${soundIndicatorClass}`} />
            {soundStatusLabel}
          </span>
        </button>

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

        <div className="relative z-20 mt-3 rounded-xl border border-white/15 bg-black/75 p-3.5 text-white backdrop-blur-md">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold tracking-wide text-amber-300">
              ALICE · {activePreset.label[locale]}
            </span>

            {isSpeaking ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                <span className="inline-flex h-3 items-end gap-0.5" aria-hidden="true">
                  <span
                    className="alice-sound-bar h-3 w-0.5 bg-emerald-400"
                    style={{ animation: "aliceSoundBar 0.45s ease-in-out infinite" }}
                  />
                  <span
                    className="alice-sound-bar h-2 w-0.5 bg-emerald-400"
                    style={{ animation: "aliceSoundBar 0.35s ease-in-out 0.1s infinite" }}
                  />
                  <span
                    className="alice-sound-bar h-3 w-0.5 bg-emerald-400"
                    style={{ animation: "aliceSoundBar 0.5s ease-in-out 0.2s infinite" }}
                  />
                </span>
                {copy.speakingLabel}
              </span>
            ) : (
              <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-white/85">
                {activePreset.badge}
              </span>
            )}
          </div>

          <p className="text-sm leading-relaxed text-white/95">
            “{activePreset.speech[locale]}”
          </p>

          <p className="mt-2 border-t border-white/10 pt-2 text-xs text-amber-200/90">
            <span className="font-semibold">{copy.outputLabel}:</span>{" "}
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
              className={`min-h-10 rounded-lg border px-2.5 py-2 text-xs font-semibold transition ${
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
