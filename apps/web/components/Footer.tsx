import type { Locale } from "@alice/core/i18n";
import { dictionary } from "@/lib/i18n";

export function Footer({
  locale,
  className = "pb-20 md:pb-0",
}: {
  locale: Locale;
  className?: string;
}) {
  const t = dictionary(locale);

  return (
    <footer className={`alice-app-footer border-t ${className}`}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 text-xs sm:px-6">
        <div className="flex items-center gap-2.5">
          <span
            className="inline-flex h-5 w-5 items-center justify-center rounded-md text-[10px] font-bold text-brand-foreground"
            style={{ background: "linear-gradient(135deg, var(--alice-primary), var(--alice-accent))" }}
          >
            A
          </span>
          <span className="font-medium text-[var(--alice-fg)]">{t["app.name"]}</span>
          <span className="opacity-40">·</span>
          <span>MY / EN</span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <a href="/hub" className="transition hover:text-[var(--alice-primary)]">
            {t["nav.hub"]}
          </a>
          <a href="/studio" className="transition hover:text-[var(--alice-primary)]">
            {t["nav.studio"]}
          </a>
          <a href="/plans" className="transition hover:text-[var(--alice-primary)]">
            {t["nav.plans"]}
          </a>
          <a href="/help" className="transition hover:text-[var(--alice-primary)]">
            {t["nav.help"]}
          </a>
          <a href="/manual" className="transition hover:text-[var(--alice-primary)]">
            {t["nav.manual"]}
          </a>
          <a href="/library" className="transition hover:text-[var(--alice-primary)]">
            {t["nav.library"]}
          </a>
          <a href="/api/health" className="font-mono text-[11px] transition hover:text-[var(--alice-primary)]">
            /api/health
          </a>
        </div>
      </div>
    </footer>
  );
}
