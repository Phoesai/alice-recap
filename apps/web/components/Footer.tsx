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
    <footer className={`border-t border-white/[0.07] bg-black/20 ${className}`}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 text-xs text-white/45 sm:px-6">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-gradient-to-br from-rose-500 to-fuchsia-600 text-[10px] font-bold text-white">
            A
          </span>
          <span className="font-medium text-white/75">{t["app.name"]}</span>
          <span className="text-white/25">·</span>
          <span>MY / EN</span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <a href="/hub" className="hover:text-white/80">
            {t["nav.hub"]}
          </a>
          <a href="/studio" className="hover:text-white/80">
            {t["nav.studio"]}
          </a>
          <a href="/plans" className="hover:text-white/80">
            {t["nav.plans"]}
          </a>
          <a href="/manual" className="hover:text-white/80">
            {t["nav.manual"]}
          </a>
          <a href="/library" className="hover:text-white/80">
            {t["nav.library"]}
          </a>
          <a href="/api/health" className="font-mono text-[11px] hover:text-white/80">
            /api/health
          </a>
        </div>
      </div>
    </footer>
  );
}
