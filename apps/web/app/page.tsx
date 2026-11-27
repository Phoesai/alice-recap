import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { FunnelPing } from "@/components/FunnelPing";
import {
  IconCheck,
  IconFilm,
  IconKey,
  IconLayers,
  IconMic,
  IconPlay,
  IconSliders,
  IconSparkles,
} from "@/components/Icons";
import { LandingShowcase } from "@/components/LandingShowcase";
import { env } from "@/lib/env";
import { dictionary } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const t = dictionary(locale);
  const cfg = env();
  const googleEnabled = Boolean(cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET);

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
      badge: "Visual Recap",
      accent: "from-amber-500/20 to-orange-500/5 border-amber-500/30",
      icon: IconFilm,
      iconColor: "text-amber-400",
      desc: t["studio.modeDesc.PRO"],
    },
    {
      id: "DUBBING",
      badge: "1 credit / min",
      accent: "from-violet-500/20 to-indigo-500/5 border-violet-500/30",
      icon: IconMic,
      iconColor: "text-violet-400",
      desc: t["studio.modeDesc.DUBBING"],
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

  const painPoints = [
    {
      title: t["landing.pain1Title"],
      desc: t["landing.pain1Desc"],
      icon: IconFilm,
      color: "text-amber-300 bg-amber-500/15 border-amber-500/30",
    },
    {
      title: t["landing.pain2Title"],
      desc: t["landing.pain2Desc"],
      icon: IconCheck,
      color: "text-emerald-300 bg-emerald-500/15 border-emerald-500/30",
    },
    {
      title: t["landing.pain3Title"],
      desc: t["landing.pain3Desc"],
      icon: IconSparkles,
      color: "text-fuchsia-300 bg-fuchsia-500/15 border-fuchsia-500/30",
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

      {/* Hero Section with Pain-Point Copy + Real Interactive Demo Showcase */}
      <section className="grid items-center gap-10 lg:grid-cols-[1.15fr_0.95fr]">
        <div className="space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-rose-500/30 bg-rose-500/10 px-3.5 py-1 text-xs font-medium text-rose-200">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
            <span>{t["landing.heroPill"]}</span>
          </div>

          <h1 className="bg-gradient-to-br from-white via-white to-white/70 bg-clip-text text-3xl font-bold tracking-tight text-transparent sm:text-5xl sm:leading-[1.18]">
            {t["landing.heroHeadline"]}
          </h1>

          <p className="max-w-xl text-sm leading-relaxed text-white/70 sm:text-base">
            {t["landing.heroPain"]}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a href="/studio" className="studio-btn-primary !px-5 !py-2.5">
              <IconSparkles className="h-4 w-4" />
              <span>{t["landing.ctaStart"]}</span>
            </a>
            {googleEnabled ? (
              <a
                href="/api/auth/google/start?redirect=/studio"
                className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 shadow-md transition hover:bg-white/90"
              >
                <span>{t["auth.signupGoogle"]}</span>
              </a>
            ) : null}
            <a href="/splitter" className="studio-btn-secondary !px-4 !py-2.5">
              {t["landing.ctaSplitter"]}
            </a>
            <a href="/settings#telegram" className="studio-btn-secondary !px-4 !py-2.5">
              {t["landing.ctaTelegram"]}
            </a>
          </div>
        </div>

        <LandingShowcase locale={locale} />
      </section>

      {/* Creator Pain-Point -> Solution Bento */}
      <section className="space-y-4">
        <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-white/45">
          {t["landing.painSectionTitle"]}
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          {painPoints.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="studio-card space-y-3 p-5">
                <span
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border ${item.color}`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <h3 className="text-sm font-semibold leading-snug text-white">{item.title}</h3>
                <p className="text-xs leading-relaxed text-white/65">{item.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 5 Modes Bento */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-white/45">
            {t["studio.modeLabel"]}
          </h2>
          <a href="/register" className="text-xs font-medium text-rose-400 hover:text-rose-300">
            {t["auth.signup"]} →
          </a>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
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
