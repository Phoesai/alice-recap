"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import {
  ChevronRight,
  Film,
  Globe,
  Image as ImageIcon,
  Layers,
  Mic,
  Music,
  Scissors,
  Search,
  Sparkles,
  Subtitles,
} from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import { dictionary } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SurfaceBadge, SurfaceCard } from "./ui/theme-surfaces";
import { ScrollReveal, SpotlightCard } from "./ui/MotionPrimitives";

type MeResponse = {
  user: { credits: number; role: "USER" | "ADMIN"; planId: string } | null;
};

const featuredTools = [
  {
    href: "/studio?mode=AI",
    titleKey: "hub.home.recap.title",
    descriptionKey: "hub.home.recap.desc",
    icon: Film,
    iconSurface: "alice-surface-primary",
    testId: "hub-feature-recap",
  },
  {
    href: "/studio?mode=SUBTITLE",
    titleKey: "hub.home.translator.title",
    descriptionKey: "hub.home.translator.desc",
    icon: Subtitles,
    iconSurface: "alice-surface-accent",
    testId: "hub-feature-translator",
  },
  {
    href: "/tools/voice",
    titleKey: "hub.home.voice.title",
    descriptionKey: "hub.home.voice.desc",
    icon: Mic,
    iconSurface: "alice-surface-light",
    testId: "hub-feature-voice",
  },
] as const;

const creativeTools = [
  {
    href: "/tools/analyzer",
    titleKey: "hub.home.analyzer.title",
    descriptionKey: "hub.home.analyzer.desc",
    icon: Search,
    tone: "primary" as const,
    iconChip: "alice-surface-accent",
    testId: "hub-creative-analyzer",
  },
  {
    href: "/tools/thumbnail",
    titleKey: "hub.home.thumbnail.title",
    descriptionKey: "hub.home.thumbnail.desc",
    icon: ImageIcon,
    tone: "accent" as const,
    iconChip: "alice-surface-light",
    testId: "hub-creative-thumbnail",
  },
  {
    href: "/tools/story",
    titleKey: "hub.home.story.title",
    descriptionKey: "hub.home.story.desc",
    icon: Sparkles,
    tone: "inverted" as const,
    iconChip: "alice-surface-primary",
    testId: "hub-creative-story",
  },
  {
    href: "/tools/content",
    titleKey: "hub.home.content.title",
    descriptionKey: "hub.home.content.desc",
    icon: Film,
    tone: "default" as const,
    iconChip: "alice-surface-primary",
    testId: "hub-creative-content",
  },
  {
    href: "/music-video",
    titleKey: "hub.tool.music-video.title",
    descriptionKey: "hub.tool.music-video.desc",
    titleFallback: "Music Video Studio",
    descFallback: "Create looping music videos and visualizers from audio tracks.",
    icon: Music,
    tone: "accent" as const,
    iconChip: "alice-surface-light",
    testId: "hub-creative-music-video",
  },
  {
    href: "/splitter",
    titleKey: "hub.tool.splitter.title",
    descriptionKey: "hub.tool.splitter.desc",
    titleFallback: "Video Splitter",
    descFallback: "Cut long videos into 1-min Reels or custom parts in your browser.",
    icon: Scissors,
    tone: "primary" as const,
    iconChip: "alice-surface-accent",
    testId: "hub-creative-splitter",
  },
  {
    href: "/images",
    titleKey: "hub.tool.images.title",
    descriptionKey: "hub.tool.images.desc",
    titleFallback: "AI Image Generator",
    descFallback: "Generate thumbnails, posters, and scene art with AI prompts.",
    icon: Sparkles,
    tone: "default" as const,
    iconChip: "alice-surface-primary",
    testId: "hub-creative-images",
  },
  {
    href: "/web",
    titleKey: "hub.tool.web.title",
    descriptionKey: "hub.tool.web.desc",
    titleFallback: "Web AI Bridge",
    descFallback: "Copy prompts and jump directly to Gemini Web, ChatGPT, Fish Audio & Vidu.",
    icon: Globe,
    tone: "inverted" as const,
    iconChip: "alice-surface-primary",
    testId: "hub-creative-web",
  },
  {
    href: "/library",
    titleKey: "hub.tool.library.title",
    descriptionKey: "hub.tool.library.desc",
    titleFallback: "Library & Jobs",
    descFallback: "Browse past recaps, downloads, scripts, and active job history.",
    icon: Layers,
    tone: "default" as const,
    iconChip: "alice-surface-primary",
    testId: "hub-creative-library",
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
    <div className="mx-auto max-w-5xl space-y-6 pb-6" data-testid="mobile-home-hub">
      {/* Hero Card: Primary Surface (#0248C1 + White/Gold in Dark | #EC6426 + Cream/Amber in Light) */}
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

      {/* Featured Core Workflows: Compact High-Contrast Rows */}
      <ScrollReveal>
      <section className="space-y-3" aria-labelledby="featured-tools-heading">
        <div className="flex items-end justify-between gap-3 px-1">
          <div>
            <p className="text-brand-muted text-xs font-semibold uppercase tracking-[0.14em]">
              {t["hub.home.toolsEyebrow"]}
            </p>
            <h2 id="featured-tools-heading" className="mt-0.5 text-lg font-bold text-brand-foreground">
              {t["hub.home.featured"]}
            </h2>
          </div>
          <a
            href="/help"
            className="text-xs font-bold text-[var(--alice-link)] hover:underline"
          >
            {t["nav.help"]} →
          </a>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {featuredTools.map((tool, index) => {
            const Icon = tool.icon;
            return (
              <SpotlightCard key={tool.testId} className="h-full rounded-2xl">
              <a
                href={tool.href}
                data-testid={tool.testId}
                className="hub-feature-card alice-card-hover group flex h-full items-center gap-3.5 rounded-2xl p-4"
              >
                <span
                  className={cn(
                    "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border",
                    tool.iconSurface,
                  )}
                >
                  <Icon className="h-5 w-5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-bold leading-snug text-brand-foreground">
                    {("titleFallback" in tool && typeof tool.titleFallback === "string" ? tool.titleFallback : String(t[tool.titleKey as keyof typeof t] ?? tool.titleKey))}
                  </span>
                  <span className="text-brand-muted mt-0.5 line-clamp-2 block text-xs leading-relaxed">
                    {("descFallback" in tool && typeof tool.descFallback === "string" ? tool.descFallback : String(t[tool.descriptionKey as keyof typeof t] ?? tool.descriptionKey))}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--alice-link)] transition-transform group-hover:translate-x-1" />
                {index === 0 ? <span className="sr-only">{t["hub.home.recommended"]}</span> : null}
              </a>
              </SpotlightCard>
            );
          })}
        </div>
      </section>
      </ScrollReveal>

      {/* Creative Suite: Compact 4-Color & Color-Theory Paired Cards (No empty square boxes) */}
      <ScrollReveal>
      <section className="space-y-3" aria-labelledby="more-tools-heading">
        <div className="px-1">
          <p className="text-brand-muted text-xs font-semibold uppercase tracking-[0.14em]">
            {t["hub.home.toolsEyebrow"]}
          </p>
          <h2 id="more-tools-heading" className="mt-0.5 text-lg font-bold text-brand-foreground">
            {t["hub.home.more"]}
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {creativeTools.map((tool) => {
            const Icon = tool.icon;
            const isDefaultTone = tool.tone === "default";
            return (
              <SpotlightCard key={tool.testId} className="h-full rounded-2xl">
              <a
                href={tool.href}
                data-testid={tool.testId}
                className="group block h-full rounded-2xl focus-visible:outline-none"
              >
                <SurfaceCard
                  tone={tool.tone}
                  density="normal"
                  className="alice-card-hover flex h-full items-center justify-between gap-4"
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <span
                      className={cn(
                        "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border",
                        tool.iconChip,
                      )}
                    >
                      <Icon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <span className="block text-[15px] font-bold leading-snug">
                        {("titleFallback" in tool && typeof tool.titleFallback === "string" ? tool.titleFallback : String(t[tool.titleKey as keyof typeof t] ?? tool.titleKey))}
                      </span>
                      <span
                        className={cn(
                          "mt-0.5 line-clamp-2 block text-xs leading-relaxed",
                          isDefaultTone ? "text-brand-muted" : "opacity-85",
                        )}
                      >
                        {("descFallback" in tool && typeof tool.descFallback === "string" ? tool.descFallback : String(t[tool.descriptionKey as keyof typeof t] ?? tool.descriptionKey))}
                      </span>
                    </div>
                  </div>
                  <ChevronRight
                    className={cn(
                      "h-5 w-5 shrink-0 transition-transform group-hover:translate-x-1",
                      isDefaultTone ? "text-[var(--alice-link)]" : "opacity-90",
                    )}
                  />
                </SurfaceCard>
              </a>
              </SpotlightCard>
            );
          })}
        </div>
      </section>
      </ScrollReveal>

      <SurfaceCard tone="default" density="normal" className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" data-testid="mobile-hub-capcut-editor-card">
        <div className="space-y-1">
          <h2 className="text-sm font-bold">{t["hub.home.capcut.title"]} (CapCut Web)</h2>
          <p className="text-brand-muted text-xs leading-relaxed">{t["hub.home.capcut.desc"]}</p>
        </div>
        <div className="flex flex-wrap shrink-0 gap-2">
          <a href="/editor" className="studio-btn-primary inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 !px-3.5 !text-xs">
            Quick Timeline Editor <ChevronRight className="h-4 w-4" />
          </a>
          <a href="https://www.capcut.com/editor" target="_blank" rel="noopener noreferrer" className="studio-subcard inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-xl border px-3.5 text-xs font-semibold hover:brightness-110">
            {t["hub.home.capcut.open"]} <ChevronRight className="h-4 w-4" />
          </a>
        </div>
      </SurfaceCard>
    </div>
  );
}
