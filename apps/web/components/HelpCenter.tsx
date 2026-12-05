import type { Locale } from "@alice/core/i18n";
import { dictionary } from "@/lib/i18n";
import { IconChevronRight, IconPlay, IconSparkles } from "./Icons";

const tutorials = [
  { number: "01", key: "recap", href: "/studio?mode=AI" },
  { number: "02", key: "voiceGenerator", href: "/tools/voice" },
  { number: "03", key: "analyzer", href: "/tools/analyzer" },
  { number: "04", key: "translator", href: "/studio?mode=SUBTITLE" },
  { number: "05", key: "thumbnail", href: "/tools/thumbnail" },
  { number: "06", key: "story", href: "/tools/story" },
  { number: "07", key: "voiceDesign", href: "/tools/voice?design=1" },
  { number: "08", key: "content", href: "/tools/content" },
] as const;

export function HelpCenter({ locale }: { locale: Locale }) {
  const t = dictionary(locale);

  return (
    <div className="mx-auto max-w-5xl space-y-8 pb-6" data-testid="help-center">
      <header className="help-page-card overflow-hidden rounded-[1.75rem] p-5 sm:p-8">
        <div className="flex items-start gap-4">
          <span className="help-icon-tile flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl">
            <IconSparkles className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className="help-card-muted text-xs font-semibold uppercase tracking-[0.16em]">
              {t["help.eyebrow"]}
            </p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-brand-foreground sm:text-3xl">
              {t["help.title"]}
            </h1>
            <p className="help-card-muted mt-2 max-w-2xl text-sm leading-relaxed">
              {t["help.subtitle"]}
            </p>
          </div>
        </div>
      </header>

      <section className="space-y-4" aria-labelledby="help-tutorials-heading">
        <div className="px-1">
          <p className="help-card-muted text-xs font-semibold uppercase tracking-[0.15em]">
            {t["help.tutorials.eyebrow"]}
          </p>
          <h2 id="help-tutorials-heading" className="mt-1 text-lg font-bold text-brand-foreground">
            {t["help.tutorials.title"]}
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {tutorials.map((tutorial) => (
            <a
              key={tutorial.number}
              href={tutorial.href}
              data-testid={`help-tutorial-${tutorial.number}`}
              className="help-tutorial-card group flex min-h-[116px] min-w-0 items-center gap-4 rounded-2xl p-4 hover:border-[var(--alice-primary)] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--alice-primary)]"
            >
              <span className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-brand-border bg-[var(--alice-surface-raised)]">
                <span className="font-mono text-2xl font-black tracking-tight tabular-nums text-[var(--alice-link)]">
                  {tutorial.number}
                </span>
                <span className="help-icon-tile absolute bottom-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full shadow-md">
                  <IconPlay className="ml-0.5 h-3 w-3 fill-current" />
                </span>
              </span>

              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold leading-snug text-brand-foreground">
                  {t[`help.tutorial.${tutorial.key}.title`]}
                </span>
                <span className="help-card-muted mt-1 line-clamp-2 block text-xs leading-relaxed">
                  {t[`help.tutorial.${tutorial.key}.desc`]}
                </span>
                <span className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--alice-link)]">
                  <span>{t["help.tutorial.open"]}</span>
                  <IconChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                </span>
              </span>
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}