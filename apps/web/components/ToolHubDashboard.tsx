"use client";

import { useEffect, useMemo, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { dictionary, translate } from "@/lib/i18n";
import {
  CREATOR_TOOLS,
  filterToolsByCategory,
  getRecentTools,
  recordRecentTool,
  TOOL_CATEGORIES,
  type CreatorTool,
  type CreatorToolId,
  type ToolCategory,
} from "@/lib/tool-registry";
import {
  IconCheck,
  IconExternalLink,
  IconFilm,
  IconGrid,
  IconImage,
  IconLayers,
  IconMic,
  IconMusic,
  IconScissors,
  IconSearch,
  IconSparkles,
} from "./Icons";
import { ScrollReveal, SpotlightCard } from "./ui/MotionPrimitives";

function ToolIcon({ id, className }: { id: CreatorToolId; className?: string }) {
  switch (id) {
    case "studio":
      return <IconFilm className={className} />;
    case "music-video":
      return <IconMusic className={className} />;
    case "splitter":
      return <IconScissors className={className} />;
    case "analyzer":
      return <IconSearch className={className} />;
    case "voices":
      return <IconMic className={className} />;
    case "thumbnail":
      return <IconImage className={className} />;
    case "images":
      return <IconSparkles className={className} />;
    case "creator":
      return <IconSparkles className={className} />;
    case "library":
      return <IconLayers className={className} />;
  }
}

function badgeColorClass(badge: CreatorTool["badge"]): string {
  if (badge === "$0") {
    return "alice-accent-chip";
  }
  if (badge === "BYOK") {
    return "alice-surface-light";
  }
  return "alice-surface-primary";
}

function categoryIconTint(category: ToolCategory): string {
  switch (category) {
    case "video":
      return "alice-surface-primary";
    case "audio":
      return "alice-surface-accent";
    case "visual":
      return "alice-surface-light";
    case "workspace":
      return "studio-subcard";
  }
}

export function ToolHubDashboard({
  locale,
  initialCategory = "all",
  initialRecentTools,
}: {
  locale: Locale;
  initialCategory?: ToolCategory | "all";
  initialRecentTools?: CreatorTool[];
}) {
  const t = dictionary(locale);
  const [category, setCategory] = useState<ToolCategory | "all">(initialCategory);
  const [recentTools, setRecentTools] = useState<CreatorTool[]>(initialRecentTools ?? []);

  useEffect(() => {
    if (initialRecentTools === undefined) {
      setRecentTools(getRecentTools());
    }
  }, [initialRecentTools]);

  const visibleTools = useMemo(() => filterToolsByCategory(category), [category]);

  function handleLaunch(toolId: CreatorToolId) {
    recordRecentTool(toolId);
    setRecentTools(getRecentTools());
  }

  return (
    <div className="space-y-5 overflow-x-hidden pb-6">
      {/* Header Hero */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="alice-surface-primary inline-flex h-9 w-9 items-center justify-center rounded-xl">
              <IconGrid className="h-4 w-4" />
            </span>
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
              {t["hub.title"]}
            </h1>
            <span className="alice-accent-chip inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold">
              <IconCheck className="h-3 w-3" />
              {t["hub.statusFreeReady"]}
            </span>
          </div>
          <p className="hub-card-muted max-w-2xl text-xs leading-relaxed sm:text-sm">
            {t["hub.subtitle"]}
          </p>
        </div>

        <a
          href="/studio"
          onClick={() => handleLaunch("studio")}
          className="studio-btn-primary min-h-[44px] w-full sm:w-auto"
        >
          <IconFilm className="h-4 w-4" />
          <span>{t["nav.studio"]}</span>
        </a>
      </div>

      {/* Quick 4-Step Creator Workflow Strip (Purposeful 4-color contrast cards) */}
      <section
        data-testid="hub-workflow-strip"
        className="studio-card space-y-2.5 p-4"
      >
        <p className="hub-card-muted text-[11px] font-semibold uppercase tracking-wider">
          {t["hub.workflowTitle"]}
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <a
            href="/creator"
            onClick={() => handleLaunch("creator")}
            className="alice-surface-primary flex min-h-[44px] items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition hover:brightness-110"
          >
            <span>{t["hub.workflowStep1"]}</span>
            <span className="alice-highlight-on-surface font-mono text-[10px]">/creator →</span>
          </a>

          <div className="alice-surface-accent flex min-h-[44px] items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold">
            <span className="truncate">{t["hub.workflowStep2"]}</span>
            <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
              <a
                href="/images"
                onClick={() => handleLaunch("images")}
                className="rounded-md border border-current/25 px-2 py-0.5 hover:opacity-85"
              >
                /images
              </a>
              <span>→</span>
              <a
                href="/thumbnail"
                onClick={() => handleLaunch("thumbnail")}
                className="rounded-md border border-current/25 px-2 py-0.5 hover:opacity-85"
              >
                /thumbnail
              </a>
            </div>
          </div>

          <a
            href="/tools/voice"
            onClick={() => handleLaunch("voices")}
            className="alice-surface-light flex min-h-[44px] items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition hover:opacity-95"
          >
            <span>{t["hub.workflowStep3"]}</span>
            <span className="alice-highlight-on-surface font-mono text-[10px]">/tools/voice →</span>
          </a>

          <a
            href="/studio"
            onClick={() => handleLaunch("studio")}
            className="studio-subcard flex min-h-[44px] items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition hover:brightness-105"
          >
            <span>{t["hub.workflowStep4"]}</span>
            <span className="font-mono text-[10px] opacity-80">/studio ✓</span>
          </a>
        </div>
      </section>

      {/* Recently Used Tools Row */}
      {recentTools.length > 0 ? (
        <section
          data-testid="hub-recent-tools"
          className="studio-card space-y-2 p-3.5"
        >
          <p className="hub-card-muted text-[11px] font-semibold uppercase tracking-wider">
            {t["hub.recentTitle"]}
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {recentTools.map((tool) => (
              <a
                key={tool.id}
                href={tool.href}
                onClick={() => handleLaunch(tool.id)}
                className="studio-subcard flex min-h-[42px] items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition hover:brightness-105"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${categoryIconTint(tool.category)}`}
                  >
                    <ToolIcon id={tool.id} className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate">{translate(locale, tool.i18nTitleKey)}</span>
                </span>
                <IconExternalLink className="hub-card-muted h-3.5 w-3.5 shrink-0" />
              </a>
            ))}
          </div>
        </section>
      ) : null}

      {/* Category Filter Tabs */}
      <div
        data-testid="hub-category-filters"
        className="flex flex-wrap items-center gap-2"
        role="tablist"
        aria-label={t["hub.title"]}
      >
        <button
          type="button"
          role="tab"
          aria-selected={category === "all"}
          data-testid="hub-filter-all"
          onClick={() => setCategory("all")}
          className={`min-h-[40px] rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition ${
            category === "all"
              ? "alice-surface-primary"
              : "studio-subcard opacity-85 hover:opacity-100"
          }`}
        >
          {t["hub.filterAll"]} ({CREATOR_TOOLS.length})
        </button>

        {TOOL_CATEGORIES.map((cat) => {
          const active = category === cat;
          const catCount = CREATOR_TOOLS.filter((tool) => tool.category === cat).length;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`hub-filter-${cat}`}\n              onClick={() => setCategory(cat)}
              className={`min-h-[40px] rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition ${
                active
                  ? "alice-surface-primary"
                  : "studio-subcard opacity-85 hover:opacity-100"
              }`}
            >
              {translate(locale, `hub.category.${cat}`)} ({catCount})
            </button>
          );
        })}
      </div>

      <SpotlightCard className="rounded-2xl">
        <article data-testid="hub-capcut-editor-card" className="studio-card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <h2 className="text-sm font-bold">Quick Timeline Editor &amp; CapCut Web</h2>
            <p className="hub-card-muted max-w-3xl text-xs leading-relaxed">
              Edit aspect ratio, logo blur boxes, Burmese subtitles, and audio balance directly in ALICE Recap, or open in CapCut Web.
            </p>
          </div>
          <div className="flex flex-wrap shrink-0 gap-2">
            <a href="/editor" className="studio-btn-primary inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 !px-3.5 !text-xs">
              Open Quick Timeline Editor
            </a>
            <a href="https://www.capcut.com/editor" target="_blank" rel="noopener noreferrer" className="studio-subcard inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-xl border px-3.5 text-xs font-semibold hover:brightness-110">
              CapCut Web <IconExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </article>
      </SpotlightCard>

      {/* Compact Responsive Tool Grid */}
      <ScrollReveal>
      <div
        data-testid="hub-tools-grid"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      >
        {visibleTools.map((tool) => (
          <SpotlightCard key={tool.id} className="h-full rounded-2xl">
          <article
            data-testid={`hub-tool-card-${tool.id}`}
            className="studio-card alice-card-hover flex h-full flex-col justify-between gap-3 p-3.5"
          >
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <span
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border ${categoryIconTint(tool.category)}`}
                >
                  <ToolIcon id={tool.id} className="h-4 w-4" />
                </span>
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <span className="studio-subcard rounded-full px-2 py-0.5 text-[10px] font-medium">
                    {translate(locale, `hub.category.${tool.category}`)}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeColorClass(tool.badge)}`}
                  >
                    {translate(locale, `hub.badge.${tool.badge}`)}
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <h2 className="text-sm font-bold leading-snug">
                  {translate(locale, tool.i18nTitleKey)}
                </h2>
                <p lang={locale} className="hub-card-muted line-clamp-2 text-xs leading-relaxed">
                  {translate(locale, tool.i18nDescKey)}
                </p>
              </div>
            </div>

            <div className="space-y-2 border-t border-[var(--alice-border)] pt-2.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="hub-card-muted font-semibold">{t["hub.nextLabel"]}</span>
                {tool.nextSteps.map((next) => (
                  <a
                    key={next.toolId}
                    href={next.href}
                    onClick={() => handleLaunch(next.toolId)}
                    className="studio-subcard rounded-md px-1.5 py-0.5 font-medium hover:brightness-110"
                  >
                    {translate(locale, next.i18nTitleKey)}
                  </a>
                ))}
              </div>

              <a
                href={tool.href}
                onClick={() => handleLaunch(tool.id)}
                className="studio-btn-primary flex min-h-[40px] w-full items-center justify-between !px-3.5 !text-xs"
              >
                <span>{t["hub.launchBtn"]}</span>
                <IconExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </article>
          </SpotlightCard>
        ))}
      </div>
      </ScrollReveal>
    </div>
  );
}
