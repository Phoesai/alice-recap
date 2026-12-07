"use client";

import { useEffect, useState } from "react";
import type { Locale } from "@alice/core/i18n";
import { dictionary, translate } from "@/lib/i18n";

const GUIDE_DISMISSED_KEY = "alice:studio:guide:minimized:v1";

export function AliceMascotGuideCard({ step, mode, locale }: { step: number; mode: string; locale: Locale }) {
  const t = dictionary(locale);
  const safeStep = Math.max(1, Math.min(6, Math.floor(step)));
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try { setCollapsed(window.localStorage.getItem(GUIDE_DISMISSED_KEY) === "true"); } catch { /* storage can be disabled */ }
  }, []);

  function toggle() {
    setCollapsed((prev) => {
      const next = !prev;
      try { window.localStorage.setItem(GUIDE_DISMISSED_KEY, String(next)); } catch { /* storage can be disabled */ }
      return next;
    });
  }

  const modeKey = ["AI", "PRO", "DUBBING", "SUBTITLE", "MANUAL"].includes(mode) ? mode : "AI";
  return (
    <aside data-testid="alice-mascot-guide" className="rounded-2xl border border-[var(--alice-accent)]/45 bg-[var(--alice-surface-raised)] p-3.5 sm:p-4">
      <div className="flex items-start gap-3">
        <div aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--alice-accent)]/40 bg-[var(--alice-primary)]/15 text-xl">🐱</div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold text-brand-foreground">{t["studio.guideBadge"]}<span className="ml-2 rounded-full border border-white/10 px-2 py-0.5 text-[10px] font-medium text-brand-muted">{safeStep}/6</span></p>
            <button type="button" aria-expanded={!collapsed} onClick={toggle} className="rounded-lg border border-white/15 px-2 py-1 text-[10px] font-medium text-brand-muted transition hover:border-[var(--alice-primary)]/40 hover:text-brand-foreground">
              {collapsed ? t["studio.guideExpand"] : t["studio.guideCollapse"]}
            </button>
          </div>
          {!collapsed ? (
            <div className="mt-1.5 space-y-1">
              <h2 className="text-sm font-semibold text-brand-foreground">{translate(locale, `studio.guide.step${safeStep}.title`)}</h2>
              <p className="text-xs leading-relaxed text-brand-muted">{translate(locale, `studio.guide.step${safeStep}.body`)}</p>
              <p className="border-t border-white/10 pt-1.5 text-[11px] leading-relaxed text-[var(--alice-link)]">{translate(locale, `studio.guide.mode.${modeKey}`)}</p>
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
