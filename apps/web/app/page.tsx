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
    { id: "AI", badge: "1 credit / min", icon: IconSparkles, desc: t["studio.modeDesc.AI"] },
    { id: "PRO", badge: "Visual Recap", icon: IconFilm, desc: t["studio.modeDesc.PRO"] },
    { id: "DUBBING", badge: "1 credit / min", icon: IconMic, desc: t["studio.modeDesc.DUBBING"] },
    { id: "SUBTITLE", badge: "0.5 credit / min", icon: IconLayers, desc: t["studio.modeDesc.SUBTITLE"] },
    { id: "MANUAL", badge: "Free · BYOK", icon: IconKey, desc: t["studio.modeDesc.MANUAL"] },
  ];

  const painPoints = [
    { title: t["landing.pain1Title"], desc: t["landing.pain1Desc"], icon: IconFilm },
    { title: t["landing.pain2Title"], desc: t["landing.pain2Desc"], icon: IconCheck },
    { title: t["landing.pain3Title"], desc: t["landing.pain3Desc"], icon: IconSparkles },
  ];

  const steps = [
    { label: t["studio.step1"], icon: IconFilm },
    { label: t["studio.step2"], icon: IconSparkles },
    { label: t["studio.step3"], icon: IconMic },
    { label: t["studio.step4"], icon: IconSliders },
    { label: t["studio.step5"], icon: IconPlay },
  ];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-16 pb-8">
      <FunnelPing step="visit" path="/" />

      {/* Hero Section with Upgraded Visual Hierarchy + Interactive Demo Showcase */}
      <section className="grid grid-cols-1 items-center gap-10 pt-2 lg:grid-cols-12 lg:gap-12">
        <div className="min-w-0 space-y-6 lg:col-span-7">
          <div className="alice-status-pill inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold">
            <span className="h-2 w-2 shrink-0 rounded-full bg-brand-primary" />
            <span>{t["landing.heroPill"]}</span>
          </div>

          <h1 className="text-3xl font-extrabold tracking-tight text-brand-foreground sm:text-5xl sm:leading-[1.15]">
            {t["landing.heroHeadline"]}
          </h1>

          <p className="max-w-xl text-sm leading-relaxed text-brand-muted sm:text-base sm:leading-7">
            {t["landing.heroPain"]}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <a href="/studio" className="studio-btn-primary !px-5 !py-2.5">
              <IconSparkles className="h-4 w-4 shrink-0" />
              <span>{t["landing.ctaStart"]}</span>
            </a>
            {googleEnabled ? (
              <a
                href="/api/auth/google/start?redirect=/studio"
                className="studio-btn-secondary !px-4 !py-2.5 text-sm"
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

        <div className="min-w-0 overflow-hidden lg:col-span-5">
          {/* Reserved HeroInteractive.tsx slot */}
          <LandingShowcase locale={locale} />
        </div>
      </section>

      {/* Creator Pain-Point -> Solution Bento */}
      <section className="space-y-5">
        <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-muted">
          {t["landing.painSectionTitle"]}
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {painPoints.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="hub-feature-card min-w-0 space-y-3 p-6">
                <span className="hub-icon-tile inline-flex h-10 w-10 items-center justify-center rounded-xl">
                  <Icon className="h-4 w-4" />
                </span>
                <h3 className="text-base font-semibold leading-snug text-brand-foreground">
                  {item.title}
                </h3>
                <p className="text-xs leading-relaxed text-brand-muted sm:text-sm">
                  {item.desc}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 5 Modes Bento */}
      <section className="space-y-5">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-muted">
            {t["studio.modeLabel"]}
          </h2>
          <a
            href="/register"
            className="shrink-0 text-xs font-semibold text-[var(--alice-link)] hover:underline"
          >
            {t["auth.signup"]} →
          </a>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {modeCards.map((m) => {
            const Icon = m.icon;
            return (
              <a
                key={m.id}
                href="/studio"
                className="hub-creative-card group flex min-w-0 flex-col p-5 hover:border-[var(--alice-primary)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="hub-icon-tile inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="alice-status-pill shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold">
                    {m.badge}
                  </span>
                </div>
                <h3 className="mt-4 text-base font-bold text-brand-foreground">{m.id}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-brand-muted">{m.desc}</p>
              </a>
            );
          })}
        </div>
      </section>

      {/* 5-step Studio Workflow Strip */}
      <section className="studio-card p-5 sm:p-6">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {steps.map((s, idx) => {
            const Icon = s.icon;
            return (
              <div
                key={s.label}
                className="studio-subcard flex min-w-0 items-center gap-3 px-3.5 py-3"
              >
                <span className="hub-icon-tile flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <p className="font-mono text-[10px] font-semibold text-brand-muted">
                    0{idx + 1}
                  </p>
                  <p className="truncate text-xs font-semibold text-brand-foreground">
                    {s.label}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}