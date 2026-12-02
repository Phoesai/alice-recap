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
    return "border-emerald-400/45 bg-emerald-500/15 text-emerald-200";
  }
  if (badge === "BYOK") {
    return "border-sky-400/45 bg-sky-500/15 text-sky-200";
  }
  return "border-rose-400/45 bg-rose-500/15 text-rose-200";
}

function categoryIconTint(category: ToolCategory): string {
  switch (category) {
    case "video":
      return "bg-rose-500/20 text-rose-300";
    case "audio":
      return "bg-emerald-500/20 text-emerald-300";
    case "visual":
      return "bg-fuchsia-500/20 text-fuchsia-300";
    case "workspace":
      return "bg-sky-500/20 text-sky-300";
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
    <div className="space-y-6 overflow-x-hidden pb-6">
      {/* Header Hero */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-6">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500/30 to-fuchsia-500/30 text-rose-200">
              <IconGrid className="h-4 w-4" />
            </span>
            <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
              {t["hub.title"]}
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200">
              <IconCheck className="h-3 w-3" />
              {t["hub.statusFreeReady"]}
            </span>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-white/70 sm:text-sm">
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

      {/* Quick 4-Step Creator Workflow Strip */}
      <section
        data-testid="hub-workflow-strip"
        className="studio-card space-y-3 p-4 sm:p-5"
      >
        <p className="text-[11px] font-semibold uppercase tracking-wider text-white/55">
          {t["hub.workflowTitle"]}
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <a
            href="/creator"
            onClick={() => handleLaunch("creator")}
            className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-fuchsia-400/30 bg-fuchsia-500/10 px-3.5 py-2.5 text-xs font-semibold text-fuchsia-100 transition hover:border-fuchsia-400/60 hover:bg-fuchsia-500/20"
          >
            <span>{t["hub.workflowStep1"]}</span>
            <span className="font-mono text-[10px] text-fuchsia-200/80">/creator →</span>
          </a>

          <div className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-100">
            <span className="truncate">{t["hub.workflowStep2"]}</span>
            <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
              <a
                href="/images"
                onClick={() => handleLaunch("images")}
                className="rounded-md bg-black/35 px-2 py-1 text-amber-200 hover:bg-black/60"
              >
                /images
              </a>
              <span className="text-amber-200/60">→</span>
              <a
                href="/thumbnail"
                onClick={() => handleLaunch("thumbnail")}
                className="rounded-md bg-black/35 px-2 py-1 text-amber-200 hover:bg-black/60"
              >
                /thumbnail
              </a>
            </div>
          </div>

          <a
            href="/tools/voice"
            onClick={() => handleLaunch("voices")}
            className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-emerald-100 transition hover:border-emerald-400/60 hover:bg-emerald-500/20"
          >
            <span>{t["hub.workflowStep3"]}</span>
            <span className="font-mono text-[10px] text-emerald-200/80">/tools/voice →</span>
          </a>

          <a
            href="/studio"
            onClick={() => handleLaunch("studio")}
            className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-rose-400/35 bg-rose-500/15 px-3.5 py-2.5 text-xs font-semibold text-rose-100 transition hover:border-rose-400/70 hover:bg-rose-500/25"
          >
            <span>{t["hub.workflowStep4"]}</span>
            <span className="font-mono text-[10px] text-rose-200/80">/studio ✓</span>
          </a>
        </div>
      </section>

      {/* Recently Used Tools Row (when alice_recent_tools_v1 has entries) */}
      {recentTools.length > 0 ? (
        <section
          data-testid="hub-recent-tools"
          className="studio-card space-y-2.5 p-4"
        >
          <p className="text-[11px] font-semibold uppercase tracking-wider text-white/55">
            {t["hub.recentTitle"]}
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {recentTools.map((tool) => (
              <a
                key={tool.id}
                href={tool.href}
                onClick={() => handleLaunch(tool.id)}
                className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-white transition hover:border-rose-400/50 hover:bg-white/[0.08]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${categoryIconTint(tool.category)}`}
                  >
                    <ToolIcon id={tool.id} className="h-3.5 w-3.5" />
                  </span>
                  <span className="truncate">{translate(locale, tool.i18nTitleKey)}</span>
                </span>
                <IconExternalLink className="h-3.5 w-3.5 shrink-0 text-white/45" />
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
          className={`min-h-[44px] rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
            category === "all"
              ? "border-rose-400/70 bg-rose-500/20 text-white"
              : "border-white/12 bg-white/[0.03] text-white/70 hover:text-white"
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
              data-testid={`hub-filter-${cat}`}
              onClick={() => setCategory(cat)}
              className={`min-h-[44px] rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                active
                  ? "border-rose-400/70 bg-rose-500/20 text-white"
                  : "border-white/12 bg-white/[0.03] text-white/70 hover:text-white"
              }`}
            >
              {translate(locale, `hub.category.${cat}`)} ({catCount})
            </button>
          );
        })}
      </div>

      {/* Responsive Tool Grid */}
      <div
        data-testid="hub-tools-grid"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      >
        {visibleTools.map((tool) => (
          <article
            key={tool.id}
            data-testid={`hub-tool-card-${tool.id}`}
            className="studio-card flex flex-col justify-between gap-4 p-4 transition hover:border-white/25"
          >
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <span
                  className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ${categoryIconTint(tool.category)}`}
                >
                  <ToolIcon id={tool.id} className="h-5 w-5" />
                </span>
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <span className="rounded-full border border-white/12 bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium text-white/65">
                    {translate(locale, `hub.category.${tool.category}`)}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badgeColorClass(tool.badge)}`}
                  >
                    {translate(locale, `hub.badge.${tool.badge}`)}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <h2 className="text-sm font-bold leading-snug text-white">
                  {translate(locale, tool.i18nTitleKey)}
                </h2>
                <p lang={locale} className="text-xs leading-relaxed text-white/65">
                  {translate(locale, tool.i18nDescKey)}
                </p>
              </div>
            </div>

            <div className="space-y-2.5 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="font-semibold text-white/45">{t["hub.nextLabel"]}</span>
                {tool.nextSteps.map((next) => (
                  <a
                    key={next.toolId}
                    href={next.href}
                    onClick={() => handleLaunch(next.toolId)}
                    className="rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-white/70 hover:border-white/30 hover:text-white"
                  >
                    {translate(locale, next.i18nTitleKey)}
                  </a>
                ))}
              </div>

              <a
                href={tool.href}
                onClick={() => handleLaunch(tool.id)}
                className="studio-btn-primary flex min-h-[44px] w-full items-center justify-between !px-3.5 !text-xs"
              >
                <span>{t["hub.launchBtn"]}</span>
                <IconExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
