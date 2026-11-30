import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { Footer } from "@/components/Footer";
import { UnifiedNav } from "@/components/UnifiedNav";
import "./globals.css";

export const metadata: Metadata = {
  title: "ALICE Recap — AI Video Recap & Subtitle Studio",
  description: "Burmese and English recaps and subtitles from any video.",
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

  return (
    <html lang={locale} className="dark">
      <body className="flex min-h-screen flex-col antialiased selection:bg-rose-500/30 selection:text-rose-100">
        <UnifiedNav initialLocale={locale} />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-24 sm:px-6 sm:py-10 md:pb-10">
          {children}
        </main>
        <Footer locale={locale} className="pb-20 md:pb-0" />
      </body>
    </html>
  );
}
