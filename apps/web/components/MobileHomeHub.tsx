"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import {
  IconChevronRight,
  IconFilm,
  IconImage,
  IconMic,
  IconSearch,
  IconSparkles,
  IconSubtitles,
} from "./Icons";

type MeResponse = {
  user: { credits: number; role: "USER" | "ADMIN"; planId: string } | null;
};

const featuredTools = [
  {
    href: "/studio?mode=AI",
    titleKey: "hub.home.recap.title",
    descriptionKey: "hub.home.recap.desc",
    icon: IconFilm,
    testId: "hub-feature-recap",
  },
  {
    href: "/studio?mode=SUBTITLE",
    titleKey: "hub.home.translator.title",
    descriptionKey: "hub.home.translator.desc",
    icon: IconSubtitles,
    testId: "hub-feature-translator",
  },
  {
    href: "/tools/voice",
    titleKey: "hub.home.voice.title",
    descriptionKey: "hub.home.voice.desc",
    icon: IconMic,
    testId: "hub-feature-voice",
  },
] as const;

const creativeTools = [
  {
    href: "/tools/analyzer",
    titleKey: "hub.home.analyzer.title",
    descriptionKey: "hub.home.analyzer.desc",
    icon: IconSearch,
    testId: "hub-creative-analyzer",
  },
  {
    href: "/tools/thumbnail",
    titleKey: "hub.home.thumbnail.title",
    descriptionKey: "hub.home.thumbnail.desc",
    icon: IconImage,
    testId: "hub-creative-thumbnail",
  },
  {
    href: "/tools/story",
    titleKey: "hub.home.story.title",
    descriptionKey: "hub.home.story.desc",
    icon: IconSparkles,
    testId: "hub-creative-story",
  },
  {
    href: "/tools/content",
    titleKey: "hub.home.content.title",
    descriptionKey: "hub.home.content.desc",
    icon: IconFilm,
    testId: "hub-creative-content",
  },
] as const;

export function MobileHomeHub({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [account, setAccount] = useState<MeResponse["user"]>(null);

  useEffect(() => {
    let active = true;
    void apiFetch<MeResponse>("/api/auth/me").then((result) => {
      if (active && result.ok) setAccount(result.data.user ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  const credits =
    account?.role === "ADMIN" ? t["common.unlimited"] : account?.credits ?? t["hub.home.freeCredits"];
  const status = account ? t["hub.home.accountReady"] : t["hub.home.freeReady"];

  return (
    <div className="mx-auto max-w-5xl space-y-6" data-testid="mobile-home-hub">
      <section className="hub-hero-gradient relative overflow-hidden rounded-[1.75rem] p-5 shadow-xl sm:p-7">
        <div className="pointer-events-none absolute -right-8 -top-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl space-y-2">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-white/12 px-3 py-1 text-[11px] font-semibold text-white">
              <span className="h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_10px_rgba(110,231,183,0.8)]" />
              {status}
            </span>
            <p className="pt-1 text-xs font-semibold uppercase tracking-[0.16em] text-white/75">
              {t["hub.home.eyebrow"]}
            </p>
            <h1 className="text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
              {t["hub.home.title"]}
            </h1>
            <p className="max-w-lg text-sm leading-relaxed text-white/80">
              {t["hub.home.subtitle"]}
            </p>
          </div>
          <div className="relative flex min-w-[130px] flex-1 items-center justify-between gap-4 rounded-2xl border border-white/25 bg-black/10 px-4 py-3 sm:max-w-[220px]">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-white/70">
                {t["hub.home.creditsLabel"]}
              </p>
              <p className="mt-1 text-xl font-bold tabular-nums text-white">{credits}</p>
            </div>
            <a
              href="/plans"
              aria-label={t["hub.home.viewPlans"]}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/35 bg-white/15 text-white transition hover:bg-white/25"
            >
              <IconChevronRight className="h-5 w-5" />
            </a>
          </div>
        </div>
      </section>

      <section className="space-y-3" aria-labelledby="featured-tools-heading">
        <div className="flex items-end justify-between gap-3 px-1">
          <div>
            <p className="hub-card-muted text-xs font-semibold uppercase tracking-[0.15em]">
              {t["hub.home.toolsEyebrow"]}
            </p>
            <h2 id="featured-tools-heading" className="mt-1 text-lg font-bold text-[var(--alice-fg)]">
              {t["hub.home.featured"]}
            </h2>
          </div>
          <a href="/help" className="text-xs font-semibold text-[var(--alice-primary)] hover:underline">
            {t["nav.help"]} →
          </a>
        </div>
        <div className="grid gap-3">
          {featuredTools.map((tool, index) => {
            const Icon = tool.icon;
            return (
              <a
                key={tool.testId}
                href={tool.href}
                data-testid={tool.testId}
                className="hub-feature-card group flex min-h-[92px] items-center gap-4 rounded-2xl p-4 sm:p-5"
              >
                <span className="hub-icon-tile flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl">
                  <Icon className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-bold leading-snug text-[var(--alice-fg)]">
                    {t[tool.titleKey]}
                  </span>
                  <span className="hub-card-muted mt-1 block text-xs leading-relaxed">
                    {t[tool.descriptionKey]}
                  </span>
                </span>
                <IconChevronRight className="h-5 w-5 shrink-0 text-[var(--alice-primary)] transition-transform group-hover:translate-x-1" />
                {index === 0 ? <span className="sr-only">{t["hub.home.recommended"]}</span> : null}
              </a>
            );
          })}
        </div>
      </section>

      <section className="space-y-3 pb-2" aria-labelledby="more-tools-heading">
        <div className="px-1">
          <p className="hub-card-muted text-xs font-semibold uppercase tracking-[0.15em]">
            {t["hub.home.toolsEyebrow"]}
          </p>
          <h2 id="more-tools-heading" className="mt-1 text-lg font-bold text-[var(--alice-fg)]">
            {t["hub.home.more"]}
          </h2>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {creativeTools.map((tool) => {
            const Icon = tool.icon;
            return (
              <a
                key={tool.testId}
                href={tool.href}
                data-testid={tool.testId}
                className="hub-creative-card flex aspect-square min-h-[150px] flex-col justify-between rounded-2xl p-4"
              >
                <span className="hub-icon-tile flex h-11 w-11 items-center justify-center rounded-xl">
                  <Icon className="h-5 w-5" />
                </span>
                <span>
                  <span className="block text-sm font-bold leading-snug text-[var(--alice-fg)]">
                    {t[tool.titleKey]}
                  </span>
                  <span className="hub-card-muted mt-1 line-clamp-2 block text-[11px] leading-relaxed">
                    {t[tool.descriptionKey]}
                  </span>
                </span>
              </a>
            );
          })}
        </div>
      </section>
    </div>
  );
}
