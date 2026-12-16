import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, type Locale } from "@alice/core/i18n";
import { DEFAULT_APP_PREFERENCES, normalizeAppPreferences } from "@alice/core/theme";
import { Footer } from "@/components/Footer";
import { ThemeProvider } from "@/components/ThemeProvider";
import { UnifiedNav } from "@/components/UnifiedNav";
import { InstallAppBanner } from "@/components/pwa/InstallAppBanner";
import "./globals.css";

export const metadata: Metadata = {
  title: "ALICE Recap — AI Video Recap & Subtitle Studio",
  description: "Burmese and English recaps and subtitles from any video.",
  applicationName: "ALICE Recap",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "ALICE Recap",
  },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { url: "/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
    apple: "/apple-touch-icon.png",
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: "#e11d48",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Read the persisted locale on the server so navigation/footer labels and page props
  // agree immediately after switching languages.
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get(LOCALE_COOKIE)?.value;
  const locale: Locale = cookieLocale === "en" ? "en" : "my";
  const initialPreferences = normalizeAppPreferences({
    ...DEFAULT_APP_PREFERENCES,
    language: locale,
  });

  return (
    <html
      lang={locale}
      data-brand-theme={initialPreferences.brandTheme}
    >
      <body className="flex min-h-screen flex-col antialiased">
        <ThemeProvider initialPreferences={initialPreferences}>
          <UnifiedNav initialLocale={locale} />
          <InstallAppBanner />
          <main className="alice-app-main mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-24 sm:px-6 sm:py-10 md:pb-10">
            {children}
          </main>
          <Footer locale={locale} className="alice-app-footer pb-20 md:pb-0" />
        </ThemeProvider>
      </body>
    </html>
  );
}
