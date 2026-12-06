"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import {
  ChevronRight,
  Film,
  Image as ImageIcon,
  Layers,
  Mic,
  Music,
  Search,
  Scissors,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { CREATOR_TOOLS, type CreatorToolId } from "@/lib/tool-registry";
import { SurfaceBadge, SurfaceCard } from "./ui/theme-surfaces";

type MeResponse = {
  user: { credits: number; role: "USER" | "ADMIN"; planId: string } | null;
};

const toolIcons: Record<CreatorToolId, LucideIcon> = {
  studio: Film,
  "music-video": Music,
  splitter: Scissors,
  analyzer: Search,
  voices: Mic,
  thumbnail: ImageIcon,
  images: Sparkles,
  creator: Sparkles,
  story: Sparkles,
  library: Layers,
};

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
    <div className="mx-auto max-w-5xl space-y-8 pb-6" data-testid="mobile-home-hub">
      {/* Hero Card */}
      <SurfaceCard
        tone="primary"
        density="normal"
        className="relative overflow-hidden rounded-[1.5rem] shadow-lg"
      >
        <div className="relative flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-xl space-y-2">
            <SurfaceBadge tone="accent">
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {status}
            </SurfaceBadge>
            <p className="alice-highlight-on-surface pt-1 text-xs font-bold uppercase tracking-[0.14em]">
              {t["hub.home.eyebrow"]}
            </p>
            <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
              {t["hub.home.title"]}
            </h1>
            <p className="max-w-lg text-sm leading-relaxed opacity-90">
              {t["hub.home.subtitle"]}
            </p>
          </div>

          <a
            href="/plans"
            aria-label={t["hub.home.viewPlans"]}
            className="alice-surface-accent flex min-w-[155px] items-center justify-between gap-3 rounded-2xl border px-4 py-3 transition hover:brightness-105"
          >
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] opacity-80">
                {t["hub.home.creditsLabel"]}
              </p>
              <p className="mt-0.5 text-xl font-extrabold tabular-nums">{credits}</p>
            </div>
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-current/25">
              <ChevronRight className="h-5 w-5" />
            </span>
          </a>
        </div>
      </SurfaceCard>

      <section className="space-y-3" aria-labelledby="all-tools-heading">
        <div className="px-1">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-brand-muted">
            {t["hub.home.toolsEyebrow"]}
          </p>
          <h2 id="all-tools-heading" className="mt-0.5 text-lg font-bold text-brand-foreground">
            {t["nav.allTools"]}
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {CREATOR_TOOLS.map((tool) => {
            const Icon = toolIcons[tool.id];
            return (
              <a
                key={tool.id}
                href={tool.href}
                data-testid={`hub-tool-card-${tool.id}`}
                className="hub-creative-card group flex h-full min-w-0 items-center justify-between gap-4 rounded-2xl p-4 hover:border-[var(--alice-primary)] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--alice-primary)]"
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <span
                    data-tool-category={tool.category}
                    className="hub-icon-tile flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                  >
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <span className="block text-[15px] font-bold leading-snug text-brand-foreground">
                      {translate(locale, tool.i18nTitleKey)}
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-brand-muted">
                      {translate(locale, tool.i18nDescKey)}
                    </span>
                    <span className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="studio-subcard rounded-full px-2 py-0.5 text-[10px] font-medium">
                        {translate(locale, `hub.category.${tool.category}`)}
                      </span>
                      <span className="alice-status-pill rounded-full px-2 py-0.5 text-[10px] font-semibold">
                        {tool.badge}
                      </span>
                    </span>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--alice-link)] transition-transform group-hover:translate-x-1" />
              </a>
            );
          })}
        </div>
      </section>
    </div>
  );
}