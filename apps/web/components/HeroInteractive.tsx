"use client";

import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from "react";
import Image from "next/image";
import type { Locale } from "@alice/core/i18n";

type HeroScene = {
  id: string;
  image: string;
  progress: number;
  title: Record<Locale, string>;
  caption: Record<Locale, string>;
};

const HERO_SCENES: readonly HeroScene[] = [
  {
    id: "clue",
    image: "/demo/scene-1.jpg",
    progress: 0.18,
    title: { en: "Find the clue", my: "သဲလွန်စကို ရှာဖွေပါ" },
    caption: {
      en: "In a rain-soaked alley, a detective finds a hidden door.",
      my: "မိုးထဲက လမ်းကြားမှာ စုံထောက်တစ်ယောက် လျှို့ဝှက်တံခါးကို တွေ့လိုက်ပါတယ်။",
    },
  },
  {
    id: "reveal",
    image: "/demo/scene-2.jpg",
    progress: 0.72,
    title: { en: "Reveal the story", my: "ဇာတ်လမ်းကို ဖော်ထုတ်ပါ" },
    caption: {
      en: "An old archive holds the secret that could change the city.",
      my: "မြို့တစ်မြို့လုံးကို ပြောင်းလဲစေနိုင်တဲ့ လျှို့ဝှက်ချက်ကို စာအုပ်ဟောင်းထဲမှာ တွေ့ရပါတယ်။",
    },
  },
];

const HERO_COPY: Record<
  Locale,
  {
    mediaLabel: string;
    sceneSelector: string;
    scrub: string;
    autoPlay: string;
    on: string;
    off: string;
    start: string;
    tools: string;
    playError: string;
  }
> = {
  en: {
    mediaLabel: "Recap preview",
    sceneSelector: "Choose a recap scene",
    scrub: "Scrub the recap",
    autoPlay: "Auto-play",
    on: "On",
    off: "Off",
    start: "Start a recap",
    tools: "Browse tools",
    playError: "Preview playback could not start. Choose a scene or scrub the recap.",
  },
  my: {
    mediaLabel: "Recap အစမ်းကြည့်ရန်",
    sceneSelector: "Recap ဇာတ်ဝင်ခန်း ရွေးပါ",
    scrub: "Recap ကို ရွှေ့ကြည့်ပါ",
    autoPlay: "အလိုအလျောက် ဖွင့်မည်",
    on: "ဖွင့်ထား",
    off: "ပိတ်ထား",
    start: "Recap စတင်ဖန်တီးမယ်",
    tools: "Tool များကို ကြည့်မယ်",
    playError: "အစမ်းဗီဒီယို ဖွင့်မရပါ။ ဇာတ်ဝင်ခန်းရွေးပါ သို့မဟုတ် Recap ကို ရွှေ့ကြည့်ပါ။",
  },
};

function formatTime(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  return `0:${String(safeSeconds).padStart(2, "0")}`;
}

export function HeroInteractive({ locale }: { locale: Locale }) {
  const copy = HERO_COPY[locale];
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const pendingProgressRef = useRef(18);
  const touchScrubbingRef = useRef(false);
  const activeSceneRef = useRef(0);
  const [activeSceneIndex, setActiveSceneIndex] = useState(0);
  const [scrubPercent, setScrubPercent] = useState(18);
  const [currentTime, setCurrentTime] = useState(1.8);
  const [duration, setDuration] = useState(10);
  const [autoPlay, setAutoPlay] = useState(false);
  const [playError, setPlayError] = useState(false);
  const activeScene = HERO_SCENES[activeSceneIndex]!;

  function applyScrubPercent(nextPercent: number) {
    const clampedPercent = Math.min(100, Math.max(0, nextPercent));
    const nextSceneIndex =
      clampedPercent < 50 ? 0 : HERO_SCENES.length - 1;
    const video = videoRef.current;

    pendingProgressRef.current = clampedPercent;
    activeSceneRef.current = nextSceneIndex;
    setScrubPercent(clampedPercent);
    setActiveSceneIndex(nextSceneIndex);

    if (video && video.readyState >= 1 && Number.isFinite(video.duration)) {
      const nextTime = (video.duration * clampedPercent) / 100;
      video.currentTime = nextTime;
      setCurrentTime(nextTime);
    }
  }

  function scheduleScrub(nextPercent: number) {
    pendingProgressRef.current = Math.min(100, Math.max(0, nextPercent));
    if (animationFrameRef.current !== null) return;

    animationFrameRef.current = window.requestAnimationFrame(() => {
      animationFrameRef.current = null;
      applyScrubPercent(pendingProgressRef.current);
    });
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch" && !touchScrubbingRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    scheduleScrub(((event.clientX - rect.left) / rect.width) * 100);
  }

  function handleRangeChange(event: ChangeEvent<HTMLInputElement>) {
    scheduleScrub(Number(event.currentTarget.value));
  }

  function handleSelectScene(index: number) {
    const scene = HERO_SCENES[index];
    if (!scene) return;
    scheduleScrub(scene.progress * 100);
  }

  async function toggleAutoPlay() {
    const video = videoRef.current;
    if (!video) return;

    setPlayError(false);
    if (autoPlay) {
      video.pause();
      setAutoPlay(false);
      return;
    }

    try {
      await video.play();
      setAutoPlay(true);
    } catch {
      setAutoPlay(false);
      setPlayError(true);
    }
  }

  useEffect(
    () => () => {
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
      }
      videoRef.current?.pause();
    },
    [],
  );

  return (
    <div data-testid="hero-interactive" className="flex min-w-0 flex-col gap-2">
      <div className="alice-media-stage relative order-2 mx-auto aspect-[4/5] max-h-[600px] w-full max-w-[520px] touch-pan-y lg:order-1">
        <video
          ref={videoRef}
          src="/demo/recap-demo.webm"
          poster={HERO_SCENES[0]!.image}
          muted
          playsInline
          preload="metadata"
          loop
          aria-hidden="true"
          tabIndex={-1}
          className="absolute inset-0 h-full w-full object-contain"
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            if (Number.isFinite(video.duration) && video.duration > 0) {
              setDuration(video.duration);
              const startTime = (video.duration * pendingProgressRef.current) / 100;
              video.currentTime = startTime;
              setCurrentTime(startTime);
            }
          }}
          onTimeUpdate={(event) => {
            const video = event.currentTarget;
            if (!Number.isFinite(video.duration) || video.duration <= 0) return;
            const nextPercent = (video.currentTime / video.duration) * 100;
            const nextSceneIndex = nextPercent < 50 ? 0 : HERO_SCENES.length - 1;
            setCurrentTime(video.currentTime);
            setScrubPercent(nextPercent);
            if (activeSceneRef.current !== nextSceneIndex) {
              activeSceneRef.current = nextSceneIndex;
              setActiveSceneIndex(nextSceneIndex);
            }
          }}
          onPlay={() => {
            setAutoPlay(true);
            setPlayError(false);
          }}
          onPause={() => setAutoPlay(false)}
          onError={() => {
            setAutoPlay(false);
            setPlayError(true);
          }}
        />

        <div
          role="group"
          aria-label={copy.mediaLabel}
          data-testid="hero-interactive-stage"
          className="absolute inset-0 z-10 cursor-ew-resize touch-pan-y"
          onPointerDown={(event) => {
            if (event.pointerType === "touch") touchScrubbingRef.current = true;
            handlePointerMove(event);
          }}
          onPointerMove={handlePointerMove}
          onPointerUp={() => {
            touchScrubbingRef.current = false;
          }}
          onPointerCancel={() => {
            touchScrubbingRef.current = false;
          }}
        >
          <div className="alice-media-scrim absolute inset-x-0 bottom-0 z-10 h-2/3" aria-hidden="true" />
          <div className="absolute inset-x-4 top-4 z-20 flex items-center justify-between gap-2 text-[13px] text-white">
            <span className="rounded-md bg-black/75 px-2.5 py-1.5 font-semibold">
              ALICE Recap
            </span>
            <span className="rounded-md bg-black/75 px-2.5 py-1.5 font-mono tabular-nums">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>
          <p className="alice-media-caption pointer-events-none absolute inset-x-4 bottom-5 z-20 text-center text-sm sm:text-base">
            {activeScene.caption[locale]}
          </p>
        </div>
      </div>

      <div className="order-3 mx-auto w-full max-w-[520px] space-y-3 lg:order-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label={copy.sceneSelector}
            className="flex min-w-0 flex-wrap gap-2"
            data-testid="hero-scene-selector"
          >
            {HERO_SCENES.map((scene, index) => (
              <button
                key={scene.id}
                type="button"
                aria-pressed={activeSceneIndex === index}
                onClick={() => handleSelectScene(index)}
                className={`studio-btn-secondary min-h-11 !justify-start !rounded-lg !gap-2 !px-2.5 !py-1.5 !text-left !text-xs ${
                  activeSceneIndex === index
                    ? "border-[var(--alice-primary)] bg-[var(--alice-primary)]/15"
                    : ""
                }`}
              >
                <Image
                  src={scene.image}
                  alt=""
                  width={48}
                  height={85}
                  className="h-8 w-6 shrink-0 rounded object-cover"
                />
                <span>{scene.title[locale]}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-pressed={autoPlay}
            onClick={() => void toggleAutoPlay()}
            className="studio-btn-secondary min-h-11 !rounded-lg !px-3 !py-2 !text-xs"
          >
            <span>{copy.autoPlay}</span>
            <span className="alice-status-pill rounded-md px-2 py-1 font-semibold">
              {autoPlay ? copy.on : copy.off}
            </span>
          </button>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-3 text-[13px] text-brand-muted">
            <label htmlFor="hero-recap-scrub">{copy.scrub}</label>
            <span className="shrink-0 tabular-nums">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>
          <input
            id="hero-recap-scrub"
            type="range"
            min="0"
            max="100"
            step="1"
            value={Math.round(scrubPercent)}
            aria-valuetext={activeScene.title[locale]}
            onChange={handleRangeChange}
            className="h-11 w-full cursor-ew-resize touch-pan-y accent-[var(--alice-primary)]"
          />
        </div>

        {playError ? (
          <p role="status" className="text-[13px] leading-relaxed text-brand-muted">
            {copy.playError}
          </p>
        ) : null}
      </div>

      <div className="order-1 mx-auto grid w-full max-w-[520px] grid-cols-1 gap-2 sm:grid-cols-2 lg:order-3">
        <a href="/studio" className="studio-btn-primary min-h-11 w-full !px-3 !py-2 text-sm">
          {copy.start}
        </a>
        <a href="/hub" className="studio-btn-secondary min-h-11 w-full !px-3 !py-2 text-sm">
          {copy.tools}
        </a>
      </div>
    </div>
  );
}
