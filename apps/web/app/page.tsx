import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { getAuthContext } from "@/lib/auth";
import { SESSION_COOKIE } from "@/lib/session";
import { FunnelPing } from "@/components/FunnelPing";
import { HeroInteractive } from "@/components/HeroInteractive";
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
import { BackToTopButton, MagneticButton, ScrollReveal, SpotlightCard } from "@/components/ui/MotionPrimitives";
import { env } from "@/lib/env";
import { dictionary } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const sessionId = cookieStore.get(SESSION_COOKIE)?.value;
  const authRequest = new Request("http://localhost/", {
    headers: {
      cookie: sessionId ? `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}` : "",
    },
  });
  let signedIn = false;
  try {
    signedIn = Boolean(await getAuthContext(authRequest));
  } catch {
    // An unavailable session store is not proof of an active login.
  }
  if (!signedIn) redirect("/login");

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
    <div className="space-y-14 pb-6">
      <FunnelPing step="visit" path="/" />

      <HeroInteractive locale={locale} />
      {/* Hero section with the primary studio CTA. */}
      <section className="grid items-center gap-10">
        <div className="space-y-6">
          <div className="alice-status-pill inline-flex items-center gap-2 rounded-full px-3.5 py-1 text-xs font-medium">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--alice-accent)]" />
            <span>{t["landing.heroPill"]}</span>
          </div>

          <h1 className="text-[var(--alice-fg)] text-3xl font-bold tracking-tight sm:text-5xl sm:leading-[1.18]">
            {t["landing.heroHeadline"]}
          </h1>

          <p className="max-w-xl text-sm leading-relaxed text-[var(--alice-muted)] sm:text-base">
            {t["landing.heroPain"]}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <MagneticButton>
              <a href="/studio" className="studio-btn-primary !px-5 !py-2.5">
                <IconSparkles className="h-4 w-4" />
                <span>{t["landing.ctaStart"]}</span>
              </a>
            </MagneticButton>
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
      </section>

      {/* Creator Pain-Point -> Solution Bento */}
      <ScrollReveal>
      <section className="space-y-4">
        <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--alice-muted)]">
          {t["landing.painSectionTitle"]}
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          {painPoints.map((item) => {
            const Icon = item.icon;
            return (
              <SpotlightCard key={item.title} className="h-full rounded-2xl">
              <div className="studio-card alice-card-hover h-full space-y-3 p-5">
                <span className="hub-icon-tile inline-flex h-9 w-9 items-center justify-center rounded-xl">
                  <Icon className="h-4 w-4" />
                </span>
                <h3 className="text-sm font-semibold leading-snug text-[var(--alice-fg)]">{item.title}</h3>
                <p className="text-xs leading-relaxed text-[var(--alice-muted)]">{item.desc}</p>
              </div>
              </SpotlightCard>
            );
          })}
        </div>
      </section>
      </ScrollReveal>

      {/* 5 Modes Bento */}
      <ScrollReveal>
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--alice-muted)]">
            {t["studio.modeLabel"]}
          </h2>
          <a href="/register" className="text-xs font-medium text-[var(--alice-primary)] hover:underline">
            {t["auth.signup"]} →
          </a>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {modeCards.map((m) => {
            const Icon = m.icon;
            return (
              <SpotlightCard key={m.id} tilt className="h-full rounded-2xl">
              <a
                href="/studio"
                className="studio-card alice-card-hover group block h-full rounded-2xl p-5"
              >
                <div className="flex items-center justify-between">
                  <span className="hub-icon-tile inline-flex h-9 w-9 items-center justify-center rounded-xl">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="alice-status-pill rounded-full px-2.5 py-0.5 text-[10px] font-medium">
                    {m.badge}
                  </span>
                </div>
                <h3 className="mt-4 text-base font-semibold text-[var(--alice-fg)]">{m.id}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--alice-muted)]">{m.desc}</p>
              </a>
              </SpotlightCard>
            );
          })}
        </div>
      </section>
      </ScrollReveal>

      {/* 5-step studio workflow strip */}
      <ScrollReveal>
      <section className="studio-card p-6">
        <div className="grid gap-3 sm:grid-cols-5">
          {steps.map((s, idx) => {
            const Icon = s.icon;
            return (
              <div
                key={s.label}
                className="studio-subcard flex items-center gap-3 px-3.5 py-3"
              >
                <span className="hub-icon-tile flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0">
                  <p className="text-[10px] font-mono text-[var(--alice-muted)]">0{idx + 1}</p>
                  <p className="truncate text-xs font-medium text-[var(--alice-fg)]">{s.label}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>
      </ScrollReveal>
      <BackToTopButton />
    </div>
  );
}
