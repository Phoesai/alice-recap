import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { UnifiedNav } from "@/components/UnifiedNav";
import { dictionary } from "@/lib/i18n";
import "./globals.css";

export const metadata: Metadata = {
  title: "ALICE Recap — AI Video Recap & Subtitle Studio",
  description: "Burmese, Thai and English recaps and subtitles from any video.",
  applicationName: "ALICE Recap",
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: "#07080c",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const t = dictionary(locale);

  return (
    <html lang={locale} className="dark">
      <body className="flex min-h-screen flex-col antialiased selection:bg-rose-500/30 selection:text-rose-100">
        <UnifiedNav initialLocale={locale} />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-24 sm:px-6 sm:py-10 md:pb-10">
          {children}
        </main>
        <footer className="border-t border-white/[0.07] bg-black/20 pb-20 md:pb-0">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 text-xs text-white/45 sm:px-6">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-gradient-to-br from-rose-500 to-fuchsia-600 text-[10px] font-bold text-white">
                A
              </span>
              <span className="font-medium text-white/75">{t["app.name"]}</span>
              <span className="text-white/25">·</span>
              <span>MY / TH / EN</span>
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
      </body>
    </html>
  );
}
