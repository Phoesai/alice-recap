"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@alice/core/i18n";

type DemoModeId = "AI" | "PRO" | "DUBBING" | "SUBTITLE";

type ModePreset = {
  id: DemoModeId;
  label: Record<Locale, string>;
  badge: string;
  speech: Record<Locale, string>;
  outputSummary: Record<Locale, string>;
};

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
    outputLabel: string;
    startCta: string;
    hubCta: string;
    mascotAlt: string;
  }
> = {
  en: {
    statusLive: "ALICE Studio Assistant",
    waveBtn: "Wave & Greet",
    speakingLabel: "Speaking...",
    outputLabel: "Output",
    startCta: "Start a recap",
    hubCta: "Browse tools",
    mascotAlt: "Animated ALICE Recap mascot waving and welcoming visitors",
  },
  my: {
    statusLive: "ALICE Studio လက်ထောက်",
    waveBtn: "နှုတ်ဆက်မည်",
    speakingLabel: "စကားပြောနေသည်...",
    outputLabel: "ထွက်ရှိမည့်ပုံစံ",
    startCta: "Recap စတင်ဖန်တီးမယ်",
    hubCta: "Tool များကို ကြည့်မယ်",
    mascotAlt: "ALICE Recap ဇာတ်ကောင်လေး လက်ဝှေ့ယမ်း ကြိုဆိုနေပုံ",
  },
};

export function HeroInteractive({ locale }: { locale: Locale }) {
  const copy = COPY[locale];
  const [selectedMode, setSelectedMode] = useState<DemoModeId>("AI");
  const [isWaving, setIsWaving] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(true);

  const activePreset =
    MODE_PRESETS.find((item) => item.id === selectedMode) ?? MODE_PRESETS[0]!;

  useEffect(() => {
    setIsWaving(true);
    setIsSpeaking(true);
    const waveTimer = window.setTimeout(() => setIsWaving(false), 2600);
    const speakTimer = window.setTimeout(() => setIsSpeaking(false), 3800);
    return () => {
      window.clearTimeout(waveTimer);
      window.clearTimeout(speakTimer);
    };
  }, [selectedMode]);

  function triggerGreeting() {
    setIsWaving(false);
    setIsSpeaking(false);
    window.requestAnimationFrame(() => {
      setIsWaving(true);
      setIsSpeaking(true);
    });
  }

  return (
    <div data-testid="hero-interactive" className="flex min-w-0 flex-col gap-3">
      <style>{`
        @keyframes aliceFloat {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-5px); }
        }
        @keyframes aliceHairSway {
          0%, 100% { transform: rotate(0deg); }
          50% { transform: rotate(2.4deg); }
        }
        @keyframes aliceHairSwayAlt {
          0%, 100% { transform: rotate(0deg); }
          50% { transform: rotate(-2.2deg); }
        }
        @keyframes aliceHandWave {
          0% { transform: rotate(0deg); }
          18% { transform: rotate(-22deg); }
          36% { transform: rotate(12deg); }
          54% { transform: rotate(-20deg); }
          72% { transform: rotate(10deg); }
          100% { transform: rotate(0deg); }
        }
        @keyframes aliceBlink {
          0%, 92%, 100% { transform: scaleY(1); }
          95% { transform: scaleY(0.08); }
        }
        @keyframes aliceMouthTalk {
          0%, 100% { transform: scaleY(0.35) scaleX(0.95); }
          30% { transform: scaleY(1) scaleX(1.05); }
          60% { transform: scaleY(0.55) scaleX(0.98); }
          85% { transform: scaleY(0.92) scaleX(1.02); }
        }
        @keyframes aliceSoundBar {
          0%, 100% { transform: scaleY(0.3); }
          50% { transform: scaleY(1); }
        }
        .alice-mascot-float {
          animation: aliceFloat 4.2s ease-in-out infinite;
        }
        .alice-hair-left {
          transform-origin: 145px 108px;
          animation: aliceHairSway 3.6s ease-in-out infinite;
        }
        .alice-hair-right {
          transform-origin: 215px 108px;
          animation: aliceHairSwayAlt 3.9s ease-in-out infinite;
        }
        .alice-arm-wave {
          transform-origin: 222px 218px;
          animation: aliceHandWave 1.4s ease-in-out 2;
        }
        .alice-arm-idle {
          transform-origin: 222px 218px;
          animation: aliceHairSwayAlt 4.5s ease-in-out infinite;
        }
        .alice-eye-blink {
          transform-origin: center 136px;
          animation: aliceBlink 4.4s ease-in-out infinite;
        }
        .alice-mouth-speaking {
          transform-origin: 180px 163px;
          animation: aliceMouthTalk 0.42s ease-in-out infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .alice-mascot-float,
          .alice-hair-left,
          .alice-hair-right,
          .alice-arm-wave,
          .alice-arm-idle,
          .alice-eye-blink,
          .alice-mouth-speaking {
            animation: none !important;
          }
        }
      `}</style>

      {/* Mascot Stage */}
      <div
        data-testid="hero-interactive-stage"
        className="alice-media-stage relative mx-auto w-full max-w-[520px] overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-b from-[#17233b] via-[#1f2942] to-[#111522] p-4 shadow-xl touch-pan-y"
      >
        {/* Top Status Header (Single clean row, zero overlap) */}
        <div className="relative z-20 flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 rounded-full border border-amber-300/30 bg-black/55 px-3 py-1 text-xs font-semibold text-amber-200">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            {copy.statusLive}
          </span>

          <button
            type="button"
            onClick={triggerGreeting}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-white transition hover:bg-white/20"
          >
            <span aria-hidden="true">👋</span>
            <span>{copy.waveBtn}</span>
          </button>
        </div>

        {/* Animated SVG Anime Mascot */}
        <div className="relative mx-auto mt-1 flex items-center justify-center">
          {/* Soft golden sun/meadow halo */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute h-56 w-56 rounded-full bg-amber-300/15 blur-2xl"
          />

          <svg
            viewBox="0 0 360 320"
            role="img"
            aria-label={copy.mascotAlt}
            className="alice-mascot-float relative z-10 h-[250px] w-full max-w-[330px] sm:h-[275px]"
          >
            <defs>
              <linearGradient id="aliceSkyGlow" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#fde68a" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#60a5fa" stopOpacity="0.04" />
              </linearGradient>
              <linearGradient id="aliceHairGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#fde047" />
                <stop offset="55%" stopColor="#facc15" />
                <stop offset="100%" stopColor="#eab308" />
              </linearGradient>
              <linearGradient id="aliceDressGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#2563eb" />
                <stop offset="100%" stopColor="#1e3a8a" />
              </linearGradient>
              <linearGradient id="aliceSkinGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#ffedd5" />
                <stop offset="100%" stopColor="#fed7aa" />
              </linearGradient>
            </defs>

            {/* Subtle background meadow arc */}
            <circle cx="180" cy="155" r="128" fill="url(#aliceSkyGlow)" />
            <path
              d="M42 276 Q180 246 318 276 L318 320 L42 320 Z"
              fill="#eab308"
              fillOpacity="0.16"
            />

            {/* Back golden hair */}
            <path
              d="M122 122 C108 175 112 238 128 274 C146 284 214 284 232 274 C248 238 252 175 238 122 Z"
              fill="url(#aliceHairGrad)"
              stroke="#ca8a04"
              strokeWidth="2"
            />

            {/* Left long hair lock */}
            <path
              className="alice-hair-left"
              d="M134 114 C118 164 116 218 124 256 C132 246 138 214 142 170 Z"
              fill="url(#aliceHairGrad)"
              stroke="#ca8a04"
              strokeWidth="1.8"
            />

            {/* Right long hair lock */}
            <path
              className="alice-hair-right"
              d="M226 114 C242 164 244 218 236 256 C228 246 222 214 218 170 Z"
              fill="url(#aliceHairGrad)"
              stroke="#ca8a04"
              strokeWidth="1.8"
            />

            {/* Left resting arm */}
            <g>
              <path
                d="M144 206 C126 224 120 248 126 268 L142 268 C142 250 146 232 156 218 Z"
                fill="url(#aliceDressGrad)"
                stroke="#172554"
                strokeWidth="2"
              />
              <circle
                cx="134"
                cy="270"
                r="8"
                fill="url(#aliceSkinGrad)"
                stroke="#d97706"
                strokeWidth="1.5"
              />
            </g>

            {/* Right waving arm */}
            <g className={isWaving ? "alice-arm-wave" : "alice-arm-idle"}>
              <path
                d="M216 206 C240 194 260 174 270 150 L284 158 C272 188 250 212 222 222 Z"
                fill="url(#aliceDressGrad)"
                stroke="#172554"
                strokeWidth="2"
              />
              {/* White cuff */}
              <rect
                x="265"
                y="146"
                width="17"
                height="9"
                rx="4"
                transform="rotate(26 265 146)"
                fill="#ffffff"
                stroke="#cbd5e1"
                strokeWidth="1.5"
              />
              {/* Waving hand */}
              <circle
                cx="280"
                cy="142"
                r="10"
                fill="url(#aliceSkinGrad)"
                stroke="#d97706"
                strokeWidth="1.5"
              />
              {/* Motion lines around waving hand */}
              {isWaving ? (
                <g stroke="#fde047" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M294 126 Q301 134 298 144" fill="none" />
                  <path d="M264 124 Q258 131 260 140" fill="none" />
                </g>
              ) : null}
            </g>

            {/* Torso & Blue Dress */}
            <path
              d="M146 196 L214 196 L232 296 L128 296 Z"
              fill="url(#aliceDressGrad)"
              stroke="#172554"
              strokeWidth="2.2"
            />

            {/* Crisp White Apron & Ruffles */}
            <path
              d="M158 196 L202 196 L216 296 L144 296 Z"
              fill="#f8fafc"
              stroke="#cbd5e1"
              strokeWidth="2"
            />
            {/* Apron waist bow */}
            <path
              d="M164 236 L196 236 L192 246 L168 246 Z"
              fill="#e2e8f0"
              stroke="#94a3b8"
              strokeWidth="1.5"
            />
            <path
              d="M180 242 L166 262 M180 242 L194 262"
              stroke="#f8fafc"
              strokeWidth="5"
              strokeLinecap="round"
            />

            {/* Collar & Blue Ribbon */}
            <path
              d="M164 194 L180 208 L196 194 Z"
              fill="#ffffff"
              stroke="#cbd5e1"
              strokeWidth="1.5"
            />
            <path d="M180 204 L174 222 L180 226 L186 222 Z" fill="#1d4ed8" />

            {/* Neck */}
            <rect
              x="172"
              y="174"
              width="16"
              height="24"
              rx="6"
              fill="url(#aliceSkinGrad)"
            />

            {/* Face */}
            <path
              d="M142 124 C142 96 218 96 218 124 C218 158 200 180 180 180 C160 180 142 158 142 124 Z"
              fill="url(#aliceSkinGrad)"
              stroke="#d97706"
              strokeWidth="1.8"
            />

            {/* Rosy cheeks */}
            <ellipse cx="155" cy="150" rx="7" ry="4" fill="#fb7185" fillOpacity="0.35" />
            <ellipse cx="205" cy="150" rx="7" ry="4" fill="#fb7185" fillOpacity="0.35" />

            {/* Eyes (Blinking group) */}
            <g className="alice-eye-blink">
              {/* Left Eye */}
              <ellipse cx="162" cy="136" rx="8.5" ry="10.5" fill="#1e3a8a" />
              <ellipse cx="162" cy="137" rx="6.5" ry="8" fill="#38bdf8" />
              <circle cx="162" cy="136" r="3.5" fill="#0f172a" />
              <circle cx="159" cy="132" r="2.6" fill="#ffffff" />
              <circle cx="165" cy="140" r="1.3" fill="#ffffff" />

              {/* Right Eye */}
              <ellipse cx="198" cy="136" rx="8.5" ry="10.5" fill="#1e3a8a" />
              <ellipse cx="198" cy="137" rx="6.5" ry="8" fill="#38bdf8" />
              <circle cx="198" cy="136" r="3.5" fill="#0f172a" />
              <circle cx="195" cy="132" r="2.6" fill="#ffffff" />
              <circle cx="201" cy="140" r="1.3" fill="#ffffff" />
            </g>

            {/* Eyebrows */}
            <path
              d="M153 122 Q162 119 170 122"
              fill="none"
              stroke="#a16207"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M190 122 Q198 119 207 122"
              fill="none"
              stroke="#a16207"
              strokeWidth="2"
              strokeLinecap="round"
            />

            {/* Cute nose */}
            <path
              d="M180 144 L178 149 L181 150"
              fill="none"
              stroke="#d97706"
              strokeWidth="1.6"
              strokeLinecap="round"
            />

            {/* Mouth (Animated lip-sync when speaking, warm smile when idle) */}
            {isSpeaking ? (
              <ellipse
                className="alice-mouth-speaking"
                cx="180"
                cy="163"
                rx="6.5"
                ry="5"
                fill="#f43f5e"
                stroke="#be123c"
                strokeWidth="1.4"
              />
            ) : (
              <path
                d="M173 161 Q180 168 187 161"
                fill="none"
                stroke="#be123c"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            )}

            {/* Golden front bangs */}
            <path
              d="M138 118 C144 92 216 92 222 118 C212 108 202 118 196 126 C192 114 184 114 180 128 C176 114 168 114 164 126 C158 118 148 108 138 118 Z"
              fill="url(#aliceHairGrad)"
              stroke="#ca8a04"
              strokeWidth="1.8"
            />

            {/* Straw Sun Hat & White Ribbon */}
            <ellipse
              cx="180"
              cy="92"
              rx="66"
              ry="14"
              fill="#f59e0b"
              stroke="#b45309"
              strokeWidth="2"
            />
            <path
              d="M142 90 C144 62 216 62 218 90 Z"
              fill="#fbbf24"
              stroke="#b45309"
              strokeWidth="2"
            />
            <path
              d="M144 85 Q180 91 216 85"
              fill="none"
              stroke="#ffffff"
              strokeWidth="4.5"
            />

            {/* Musical / Welcome Sparkle Note */}
            <g transform="translate(254, 72)">
              <circle
                cx="18"
                cy="18"
                r="18"
                fill="#0f172a"
                fillOpacity="0.65"
                stroke="#fde047"
                strokeOpacity="0.6"
                strokeWidth="1.5"
              />
              <path
                d="M15 24 L15 11 L24 9 L24 21"
                fill="none"
                stroke="#fb7185"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="12.5" cy="24" r="3" fill="#fb7185" />
              <circle cx="21.5" cy="21" r="3" fill="#fb7185" />
            </g>
          </svg>
        </div>

        {/* Speech Bubble Card */}
        <div className="relative z-20 mt-1 rounded-xl border border-white/15 bg-black/75 p-3.5 text-white backdrop-blur-md">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold tracking-wide text-amber-300">
              ALICE · {activePreset.label[locale]}
            </span>

            {isSpeaking ? (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                <span className="inline-flex h-3 items-end gap-0.5" aria-hidden="true">
                  <span
                    className="h-3 w-0.5 bg-emerald-400"
                    style={{ animation: "aliceSoundBar 0.45s ease-in-out infinite" }}
                  />
                  <span
                    className="h-2 w-0.5 bg-emerald-400"
                    style={{ animation: "aliceSoundBar 0.35s ease-in-out 0.1s infinite" }}
                  />
                  <span
                    className="h-3 w-0.5 bg-emerald-400"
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

      {/* Interactive Mode Switcher Pills */}
      <div
        role="group"
        aria-label="Preview ALICE Studio Modes"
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

      {/* Primary CTAs */}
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