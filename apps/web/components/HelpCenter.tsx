import type { Locale } from "@alice/core/i18n";
import { dictionary } from "@/lib/i18n";
import { IconChevronRight, IconExternalLink, IconPlay, IconSparkles } from "./Icons";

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

const socialChannels = [
  { key: "facebook", mark: "f", color: "#1877F2" },
  { key: "youtube", mark: "▶", color: "#FF0033" },
  { key: "tiktok", mark: "♪", color: "#151515" },
  { key: "telegram", mark: "➤", color: "#229ED9" },
] as const;

export function HelpCenter({ locale }: { locale: Locale }) {
  const t = dictionary(locale);

  return (
    <div className="mx-auto max-w-5xl space-y-8" data-testid="help-center">
      <header className="hub-page-card overflow-hidden rounded-[1.75rem] p-5 sm:p-8">
        <div className="flex items-start gap-4">
          <span className="hub-icon-tile flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl">
            <IconSparkles className="h-5 w-5" />
          </span>
          <div>
            <p className="hub-card-muted text-xs font-semibold uppercase tracking-[0.16em]">
              {t["help.eyebrow"]}
            </p>
            <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-[var(--alice-fg)] sm:text-3xl">
              {t["help.title"]}
            </h1>
            <p className="hub-card-muted mt-2 max-w-2xl text-sm leading-relaxed">
              {t["help.subtitle"]}
            </p>
          </div>
        </div>
      </header>

      <section className="space-y-3" aria-labelledby="help-tutorials-heading">
        <div className="px-1">
          <p className="hub-card-muted text-xs font-semibold uppercase tracking-[0.15em]">
            {t["help.tutorials.eyebrow"]}
          </p>
          <h2 id="help-tutorials-heading" className="mt-1 text-lg font-bold text-[var(--alice-fg)]">
            {t["help.tutorials.title"]}
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {tutorials.map((tutorial) => (
            <a
              key={tutorial.number}
              href={tutorial.href}
              data-testid={`help-tutorial-${tutorial.number}`}
              className="help-tutorial-card group flex min-h-[112px] items-center gap-4 rounded-2xl p-4"
            >
              <span className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-[color-mix(in_srgb,var(--alice-primary)_12%,var(--alice-surface))]">
                <span className="text-2xl font-black tracking-tight text-[var(--alice-primary)]">
                  {tutorial.number}
                </span>
                <span className="absolute bottom-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--alice-primary)] text-brand-foreground shadow-md">
                  <IconPlay className="h-3 w-3 fill-current" />
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-[var(--alice-fg)]">
                  {t[`help.tutorial.${tutorial.key}.title`]}
                </span>
                <span className="hub-card-muted mt-1 block text-xs leading-relaxed">
                  {t[`help.tutorial.${tutorial.key}.desc`]}
                </span>
                <span className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--alice-primary)]">
                  {t["help.tutorial.open"]}
                  <IconChevronRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
                </span>
              </span>
            </a>
          ))}
        </div>
      </section>

      <section className="space-y-3 pb-3" aria-labelledby="help-social-heading">
        <div className="px-1">
          <p className="hub-card-muted text-xs font-semibold uppercase tracking-[0.15em]">
            {t["help.social.eyebrow"]}
          </p>
          <h2 id="help-social-heading" className="mt-1 text-lg font-bold text-[var(--alice-fg)]">
            {t["help.social.title"]}
          </h2>
          <p className="hub-card-muted mt-1 text-xs">{t["help.social.subtitle"]}</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {socialChannels.map((channel) => (
            <article
              key={channel.key}
              data-testid={`help-social-${channel.key}`}
              className="help-social-card flex min-h-[100px] items-center gap-3 rounded-2xl p-4"
            >
              <span
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-lg font-black text-brand-foreground shadow-sm"
                style={{ background: channel.color }}
                aria-hidden="true"
              >
                {channel.mark}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-[var(--alice-fg)]">
                  {t[`help.social.${channel.key}`]}
                </span>
                <span className="hub-card-muted mt-1 block text-[11px] leading-relaxed">
                  {t["help.social.linkSoon"]}
                </span>
              </span>
              <IconExternalLink className="h-4 w-4 shrink-0 text-[var(--alice-muted)]" />
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
