"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import { dictionary, translate } from "@/lib/i18n";
import type { RenderOverrideMode } from "@/lib/studio-draft";
import { IconCheck, IconLayers, IconSliders, IconSparkles } from "./Icons";

export type RenderEnginePickerProps = {
  locale: Locale;
  value: RenderOverrideMode;
  onChange: (next: RenderOverrideMode) => void;
  isLinkSource?: boolean;
  compact?: boolean;
};

type EngineOption = {
  id: RenderOverrideMode;
  labelKey: string;
  descKey: string;
  pillKey?: string;
};

const ENGINE_OPTIONS: readonly EngineOption[] = [
  {
    id: "auto",
    labelKey: "studio.renderEngineAutoTitle",
    descKey: "studio.renderEngineAutoDesc",
    pillKey: "studio.renderEnginePillFastest",
  },
  {
    id: "webcodecs",
    labelKey: "studio.renderEngineWebCodecsTitle",
    descKey: "studio.renderEngineWebCodecsDesc",
    pillKey: "studio.renderEnginePillNoUpload",
  },
  {
    id: "wasm",
    labelKey: "studio.renderEngineWasmTitle",
    descKey: "studio.renderEngineWasmDesc",
    pillKey: "studio.renderEnginePillCompatible",
  },
  {
    id: "server",
    labelKey: "studio.renderEngineServerTitle",
    descKey: "studio.renderEngineServerDesc",
    pillKey: "studio.renderEnginePillReliable",
  },
];

export function RenderEnginePicker({
  locale,
  value,
  onChange,
  isLinkSource = false,
  compact = false,
}: RenderEnginePickerProps) {
  const t = dictionary(locale);
  const [hasWebCodecs, setHasWebCodecs] = useState<boolean | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const supported =
      typeof (window as unknown as { VideoEncoder?: unknown }).VideoEncoder === "function" &&
      typeof (window as unknown as { AudioEncoder?: unknown }).AudioEncoder === "function";
    setHasWebCodecs(supported);
  }, []);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconSliders className="h-3.5 w-3.5 text-[var(--alice-link)]" />
          <span className="text-xs font-medium text-brand-muted">
            {t["studio.renderEngineTitle"]}
          </span>
        </div>
        {hasWebCodecs !== null ? (
          <span
            className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
              hasWebCodecs
                ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                : "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
            }`}
          >
            {hasWebCodecs
              ? t["studio.renderEngineHwReady"]
              : t["studio.renderEngineHwMissing"]}
          </span>
        ) : null}
      </div>

      {isLinkSource ? (
        <p className="rounded-lg border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1.5 text-[11px] text-[var(--alice-link)]">
          {t["studio.renderEngineLinkNote"]}
        </p>
      ) : null}

      <div
        role="radiogroup"
        aria-label={t["studio.renderEngineTitle"]}
        className={`grid gap-2 ${compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-4"}`}
      >
        {ENGINE_OPTIONS.map((opt) => {
          const active = value === opt.id;
          const disabledByLink = isLinkSource && (opt.id === "webcodecs" || opt.id === "wasm");
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabledByLink}
              onClick={() => onChange(opt.id)}
              className={`group flex flex-col justify-between rounded-xl border p-3 text-left transition ${
                active
                  ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground shadow-[0_0_0_1px_rgba(244,63,94,0.25)]"
                  : "border-white/10 bg-black/35 text-brand-muted hover:border-white/25 hover:bg-white/[0.04]"
              } disabled:cursor-not-allowed disabled:opacity-45`}
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    {opt.id === "auto" ? (
                      <IconSparkles className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                    ) : (
                      <IconLayers className="h-3.5 w-3.5 text-[var(--alice-link)]" />
                    )}
                    {translate(locale, opt.labelKey)}
                  </span>
                  {active ? <IconCheck className="h-3.5 w-3.5 shrink-0 text-[var(--alice-link)]" /> : null}
                </div>
                {opt.pillKey ? (
                  <span className="inline-block rounded-full border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] text-brand-muted">
                    {translate(locale, opt.pillKey)}
                  </span>
                ) : null}
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-brand-muted">
                {translate(locale, opt.descKey)}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
