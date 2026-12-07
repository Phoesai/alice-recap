"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import { dictionary } from "@/lib/i18n";
import { IconFilm, IconMic, IconPlay, IconSparkles } from "./Icons";
import { HeroParallaxLayer } from "./ui/MotionPrimitives";

type DemoVoice = {
  id: string;
  label: string;
  lang: "my" | "en";
  cues: Array<{ start: number; end: number; text: string }>;
};

const DEMO_VOICES: readonly DemoVoice[] = [
  {
    id: "my-nilar",
    label: "Nilar · မြန်မာ (မ)",
    lang: "my",
    cues: [
      {
        start: 0,
        end: 5,
        text: "ညသန်းခေါင်ယံ မိုးသည်းထန်နေတဲ့ မြို့ဟောင်းထဲမှာ စုံထောက် ကိုဂျွန်ဟာ လျှို့ဝှက်တံခါးတစ်ချပ်ကို တွေ့လိုက်ရပါတယ်။",
      },
      {
        start: 5,
        end: 10.5,
        text: "တံခါးနောက်ကွယ်က စာအုပ်ဟောင်းထဲမှာတော့ မြို့တစ်မြို့လုံးကို ပြောင်းလဲစေမယ့် လျှို့ဝှက်ချက် ရှိနေခဲ့တာပါ။",
      },
    ],
  },
  {
    id: "my-thiha",
    label: "Thiha · မြန်မာ (ကျား)",
    lang: "my",
    cues: [
      {
        start: 0,
        end: 5,
        text: "ညသန်းခေါင်ယံ မိုးသည်းထန်နေတဲ့ မြို့ဟောင်းထဲမှာ စုံထောက် ကိုဂျွန်ဟာ လျှို့ဝှက်တံခါးတစ်ချပ်ကို တွေ့လိုက်ရပါတယ်။",
      },
      {
        start: 5,
        end: 10.5,
        text: "တံခါးနောက်ကွယ်က စာအုပ်ဟောင်းထဲမှာတော့ မြို့တစ်မြို့လုံးကို ပြောင်းလဲစေမယ့် လျှို့ဝှက်ချက် ရှိနေခဲ့တာပါ။",
      },
    ],
  },
  {
    id: "en-jenny",
    label: "Jenny · English (F)",
    lang: "en",
    cues: [
      {
        start: 0,
        end: 5,
        text: "In a rain-soaked alley past midnight, a lone detective uncovers a glowing iron door.",
      },
      {
        start: 5,
        end: 10.5,
        text: "Behind it lies an ancient archive holding the secret that could rewrite the city's fate.",
      },
    ],
  },
  {
    id: "en-guy",
    label: "Guy · English (M)",
    lang: "en",
    cues: [
      {
        start: 0,
        end: 5,
        text: "When the rain settles over the old quarter at midnight, one detective finds a hidden door.",
      },
      {
        start: 5,
        end: 10.5,
        text: "Behind that iron door lies a ledger capable of changing the entire city.",
      },
    ],
  },
];

export function LandingShowcase({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [viewMode, setViewMode] = useState<"recap" | "original">("recap");
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>(
    locale === "en" ? "en-jenny" : "my-nilar",
  );
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(10);

  const activeVoice =
    DEMO_VOICES.find((v) => v.id === selectedVoiceId) ?? DEMO_VOICES[0]!;

  const activeCue =
    viewMode === "recap"
      ? activeVoice.cues.find((c) => currentTime >= c.start && currentTime <= c.end)?.text ??
        activeVoice.cues[0]!.text
      : null;

  useEffect(() => {
    const v = videoRef.current;
    const a = audioRef.current;
    if (!v) return;

    const onTimeUpdate = () => {
      setCurrentTime(v.currentTime || 0);
      if (Number.isFinite(v.duration) && v.duration > 0) {
        setDuration(v.duration);
      }
    };
    const onEnded = () => {
      setPlaying(false);
      if (a) {
        a.pause();
        a.currentTime = 0;
      }
    };

    v.addEventListener("timeupdate", onTimeUpdate);
    v.addEventListener("ended", onEnded);
    return () => {
      v.removeEventListener("timeupdate", onTimeUpdate);
      v.removeEventListener("ended", onEnded);
    };
  }, []);

  async function togglePlay(forceRestart = false) {
    const v = videoRef.current;
    const a = audioRef.current;
    if (!v) return;

    if (playing && !forceRestart) {
      v.pause();
      a?.pause();
      setPlaying(false);
      return;
    }

    try {
      if (forceRestart) {
        v.currentTime = 0;
        if (a) a.currentTime = 0;
      }
      await v.play();
      if (a && viewMode === "recap" && !muted) {
        a.currentTime = v.currentTime;
        await a.play().catch(() => {});
      }
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  }

  function handleSelectMode(next: "recap" | "original") {
    const v = videoRef.current;
    const a = audioRef.current;
    const resumeTime = v?.currentTime ?? 0;
    const wasPlaying = playing;

    setViewMode(next);
    if (a && next === "original") {
      a.pause();
    }
    requestAnimationFrame(() => {
      const nv = videoRef.current;
      if (!nv) return;
      nv.currentTime = resumeTime < 9.5 ? resumeTime : 0;
      if (wasPlaying) {
        void nv.play().catch(() => {});
        if (next === "recap" && audioRef.current && !muted) {
          audioRef.current.currentTime = nv.currentTime;
          void audioRef.current.play().catch(() => {});
        }
      }
    });
  }

  function handleSelectVoice(voiceId: string) {
    setSelectedVoiceId(voiceId);
    setViewMode("recap");
    requestAnimationFrame(() => {
      const a = audioRef.current;
      const v = videoRef.current;
      if (a) {
        a.src = `/api/demo/voice?voiceId=${encodeURIComponent(voiceId)}`;
        a.load();
      }
      if (v) {
        v.currentTime = 0;
        void v.play().catch(() => {});
      }
      if (a && !muted) {
        void a.play().catch(() => {});
      }
      setPlaying(true);
    });
  }

  function handleToggleMute() {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (audioRef.current) {
      audioRef.current.muted = nextMuted;
      if (!nextMuted && playing && viewMode === "recap") {
        audioRef.current.currentTime = videoRef.current?.currentTime ?? 0;
        void audioRef.current.play().catch(() => {});
      }
    }
  }

  function handleSeek(pct: number) {
    const target = Math.max(0, Math.min(duration, duration * pct));
    if (videoRef.current) videoRef.current.currentTime = target;
    if (audioRef.current) audioRef.current.currentTime = target;
    setCurrentTime(target);
  }

  const progressPct = Math.min(100, Math.max(0, (currentTime / Math.max(1, duration)) * 100));

  return (
    <div className="landing-showcase studio-card relative overflow-hidden p-5">
      <HeroParallaxLayer speed={0.08} className="pointer-events-none absolute -right-6 top-10 z-0 h-28 w-28 rounded-full bg-[var(--alice-primary)]/10 blur-2xl" />
      {/* Header chrome */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--alice-border)] pb-3 text-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-pressed={viewMode === "recap"}
            onClick={() => handleSelectMode("recap")}
            className="alice-theme-segment rounded-lg px-2.5 py-1 text-[11px] font-medium transition"
          >
            {t["landing.demoTabRecap"]}
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "original"}
            onClick={() => handleSelectMode("original")}
            className="alice-theme-segment rounded-lg px-2.5 py-1 text-[11px] font-medium transition"
          >
            {t["landing.demoTabOriginal"]}
          </button>
        </div>

        <span className="alice-status-pill rounded-full px-2.5 py-0.5 text-[10px] font-medium">
          {t["landing.demoBadge"]}
        </span>
      </div>

      {/* Player + Specs */}
      <div className="mt-4 grid items-start gap-4 sm:grid-cols-[170px_1fr]">
        {/* Real playable 9:16 demo video container */}
        <div className="relative mx-auto w-[168px] space-y-2">
          <div className="group relative aspect-[9/16] w-full overflow-hidden rounded-xl border border-[var(--alice-border)] bg-[var(--alice-bg)] shadow-2xl">
            <video
              ref={videoRef}
              src={viewMode === "recap" ? "/demo/recap-demo.webm" : "/demo/original-clip.webm"}
              poster="/demo/scene-1.jpg"
              playsInline
              muted
              preload="metadata"
              className="h-full w-full object-cover"
              onClick={() => void togglePlay(false)}
            />
            <audio
              ref={audioRef}
              src={`/api/demo/voice?voiceId=${encodeURIComponent(selectedVoiceId)}`}
              preload="none"
              muted={muted}
            />

            {/* Synced ASS-style live caption overlay */}
            {activeCue ? (
              <div className="alice-landing-caption pointer-events-none absolute inset-x-2 bottom-7 rounded-lg px-2 py-1.5 text-center text-[10px] font-semibold leading-snug shadow backdrop-blur-sm">
                {activeCue}
              </div>
            ) : null}

            {/* Play / Pause Overlay Button */}
            <button
              type="button"
              onClick={() => void togglePlay(false)}
              aria-label={playing ? "Pause demo" : "Play demo"}
              className={`alice-landing-scrim absolute inset-0 flex items-center justify-center transition ${
                playing ? "bg-transparent opacity-0 group-hover:opacity-100" : ""
              }`}
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--alice-border)] bg-[var(--alice-primary)] text-[var(--alice-primary-contrast)] shadow-lg">
                {playing ? (
                  <span className="flex gap-1">
                    <span className="h-3.5 w-1 rounded bg-[var(--alice-primary-contrast)]" />
                    <span className="h-3.5 w-1 rounded bg-[var(--alice-primary-contrast)]" />
                  </span>
                ) : (
                  <IconPlay className="ml-0.5 h-5 w-5" />
                )}
              </span>
            </button>

            {/* Bottom scrubber */}
            <div className="absolute inset-x-2 bottom-2 flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Seek demo timeline"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pct = (e.clientX - rect.left) / Math.max(1, rect.width);
                  handleSeek(pct);
                }}
                className="alice-landing-timeline h-1.5 flex-1 overflow-hidden rounded-full"
              >
                <span
                  className="block h-full bg-[var(--alice-accent)]"
                  style={{ width: `${progressPct}%` }}
                />
              </button>
              <button
                type="button"
                onClick={handleToggleMute}
                className="rounded bg-[var(--alice-bg)] px-1.5 py-0.5 font-mono text-[9px] text-[var(--alice-fg)]"
              >
                {muted ? "MUTE" : "VOL"}
              </button>
            </div>
          </div>

          <p className="text-center font-mono text-[10px] text-[var(--alice-muted)]">
            {currentTime.toFixed(1)}s / {duration.toFixed(0)}s
          </p>
        </div>

        {/* Interactive Voice Sample Switcher + Real Export Breakdown */}
        <div className="space-y-3 text-xs">
          <div className="studio-subcard space-y-2 p-3">
            <div className="flex items-center justify-between text-[11px] text-[var(--alice-muted)]">
              <span className="flex items-center gap-1.5 font-medium text-[var(--alice-fg)]">
                <IconMic className="h-3.5 w-3.5 text-[var(--alice-primary)]" />
                {t["landing.demoVoicesLabel"]}
              </span>
              <span className="alice-status-pill rounded-full px-2 py-0.5 font-mono text-[10px]">Edge TTS</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {DEMO_VOICES.map((v) => {
                const active = selectedVoiceId === v.id && viewMode === "recap";
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => handleSelectVoice(v.id)}
                    aria-pressed={active}
                    className="alice-theme-segment w-full rounded-lg px-2 py-1.5 text-left text-[11px] transition"
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="studio-subcard space-y-1.5 p-3">
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--alice-muted)]">
              <IconSparkles className="h-3.5 w-3.5 text-[var(--alice-accent)]" />
              <span>{t["landing.demoPipelineLabel"]}</span>
            </div>
            <p className="font-medium text-[var(--alice-fg)]">{t["landing.demoPipelineStats"]}</p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              <span className="studio-subcard rounded px-2 py-0.5 text-[10px]">BGM + @ALICE</span>
              <span className="studio-subcard rounded px-2 py-0.5 text-[10px]">1-Min Split Parts</span>
              <span className="studio-subcard rounded px-2 py-0.5 text-[10px]">Script Review</span>
            </div>
          </div>

          <div className="studio-subcard flex flex-wrap items-center justify-between gap-2 p-3 min-w-0">
            <span className="flex items-center gap-1.5 text-[var(--alice-muted)]">
              <IconFilm className="h-3.5 w-3.5 shrink-0 text-[var(--alice-primary)]" />
              {t["landing.demoExportLabel"]}
            </span>
            <span className="min-w-0 break-words font-mono text-[11px] font-medium text-[var(--alice-fg)]">
              MP4 · Part 1..N · SRT
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
