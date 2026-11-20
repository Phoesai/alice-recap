import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { FunnelPing } from "@/components/FunnelPing";
import {
  IconFilm,
  IconKey,
  IconLayers,
  IconMic,
  IconPlay,
  IconSliders,
  IconSparkles,
} from "@/components/Icons";
import { dictionary } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const t = dictionary(locale);

  const modeCards = [
    {
      id: "AI",
      badge: "1 credit / min",
      accent: "from-rose-500/20 to-fuchsia-500/5 border-rose-500/30",
      icon: IconSparkles,
      iconColor: "text-rose-400",
      desc: t["studio.modeDesc.AI"],
    },
    {
      id: "PRO",
      badge: "Priority",
      accent: "from-amber-500/20 to-orange-500/5 border-amber-500/30",
      icon: IconFilm,
      iconColor: "text-amber-400",
      desc: t["studio.modeDesc.PRO"],
    },
    {
      id: "SUBTITLE",
      badge: "0.5 credit / min",
      accent: "from-sky-500/20 to-cyan-500/5 border-sky-500/30",
      icon: IconLayers,
      iconColor: "text-sky-400",
      desc: t["studio.modeDesc.SUBTITLE"],
    },
    {
      id: "MANUAL",
      badge: "Free · BYOK",
      accent: "from-emerald-500/20 to-teal-500/5 border-emerald-500/30",
      icon: IconKey,
      iconColor: "text-emerald-400",
      desc: t["studio.modeDesc.MANUAL"],
    },
  ];

  const steps = [
    { label: t["studio.step1"], icon: IconFilm },
    { label: t["studio.step2"], icon: IconSparkles },
    { label: t["studio.step3"], icon: IconMic },
    { label: t["studio.step4"], icon: IconSliders },
    { label: t["studio.step5"], icon: IconPlay },
  ];

  return (
    <div className="space-y-14 pb-6">
      <FunnelPing step="visit" path="/" />

      {/* Hero Section */}
      <section className="grid items-center gap-10 lg:grid-cols-[1.25fr_0.9fr]">
        <div className="space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-rose-500/30 bg-rose-500/10 px-3.5 py-1 text-xs font-medium text-rose-200">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
            <span>ALICE Studio v1 · MY / TH / EN</span>
          </div>

          <h1 className="bg-gradient-to-br from-white via-white to-white/65 bg-clip-text text-3xl font-bold tracking-tight text-transparent sm:text-5xl sm:leading-[1.15]">
            {t["app.tagline"]}
          </h1>

          <p className="max-w-xl text-sm leading-relaxed text-white/65 sm:text-base">
            {t["free.manualOnly"]} · {t["upload.resumable"]}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a href="/studio" className="studio-btn-primary !px-5 !py-2.5">
              <IconSparkles className="h-4 w-4" />
              <span>{t["nav.studio"]}</span>
            </a>
            <a href="/plans" className="studio-btn-secondary !px-4 !py-2.5">
              {t["nav.plans"]}
            </a>
            <a href="/manual" className="studio-btn-secondary !px-4 !py-2.5">
              {t["nav.manual"]}
            </a>
          </div>
        </div>

        {/* Studio Preview Showcase Card */}
        <div className="studio-card relative overflow-hidden p-5">
          <div className="flex items-center justify-between border-b border-white/10 pb-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
              <span className="ml-2 font-mono text-[11px] text-white/50">9:16 · 1080p</span>
            </div>
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-medium text-emerald-200">
              WebCodecs → WASM → Server
            </span>
          </div>

          <div className="mt-4 grid items-center gap-4 sm:grid-cols-[150px_1fr]">
            <div className="relative mx-auto aspect-[9/16] w-[145px] overflow-hidden rounded-xl border border-white/15 bg-gradient-to-br from-slate-900 via-rose-950/70 to-black shadow-2xl">
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(244,63,94,0.28),transparent_65%)]" />
              <div className="absolute left-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[9px] font-medium text-white/80">
                @alice
              </div>
              <div className="absolute inset-x-2 bottom-4 rounded-md bg-black/65 px-2 py-1 text-center text-[10px] font-semibold leading-snug text-amber-300 backdrop-blur">
                မင်္ဂလာပါ — ဇာတ်လမ်းအကျဉ်း
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <div className="studio-subcard p-3">
                <p className="text-[11px] text-white/45">STT + Translate + TTS</p>
                <p className="mt-1 font-medium text-white">Groq · Gemini · Edge TTS</p>
              </div>
              <div className="studio-subcard p-3">
                <p className="text-[11px] text-white/45">Exports</p>
                <p className="mt-1 font-medium text-white">MP4 · SRT · 3:4 Thumb · PostKit</p>
              </div>
              <div className="studio-subcard flex items-center justify-between p-3">
                <span className="text-white/60">locale</span>
                <span className="rounded bg-white/10 px-2 py-0.5 font-mono uppercase text-white">
                  {locale}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4 Modes Bento */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-white/45">
            {t["studio.modeLabel"]}
          </h2>
          <a href="/register" className="text-xs font-medium text-rose-400 hover:text-rose-300">
            {t["auth.signup"]} →
          </a>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {modeCards.map((m) => {
            const Icon = m.icon;
            return (
              <a
                key={m.id}
                href="/studio"
                className={`group rounded-2xl border bg-gradient-to-b p-5 transition hover:-translate-y-0.5 ${m.accent}`}
              >
                <div className="flex items-center justify-between">
                  <span className={`inline-flex h-9 w-9 items-center justify-center rounded-xl bg-black/40 ${m.iconColor}`}>
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="rounded-full border border-white/15 bg-black/40 px-2.5 py-0.5 text-[10px] font-medium text-white/80">
                    {m.badge}
                  </span>
                </div>
                <h3 className="mt-4 text-base font-semibold text-white">{m.id}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-white/65">{m.desc}</p>
              </a>
            );
          })}
        </div>
      </section>

      {/* 5-step studio workflow strip */}
      <section className="studio-card p-6">
        <div className="grid gap-3 sm:grid-cols-5">
          {steps.map((s, idx) => {
            const Icon = s.icon;
            return (
              <div
                key={s.label}
                className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-black/30 px-3.5 py-3"
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-300">
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <p className="text-[10px] font-mono text-white/40">0{idx + 1}</p>
                  <p className="truncate text-xs font-medium text-white/85">{s.label}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
