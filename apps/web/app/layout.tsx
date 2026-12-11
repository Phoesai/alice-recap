import type { Metadata, Viewport } from "next";
import { DEFAULT_APP_PREFERENCES } from "@alice/core/theme";
import { Footer } from "@/components/Footer";
import { ThemeProvider } from "@/components/ThemeProvider";
import { UnifiedNav } from "@/components/UnifiedNav";
import "./globals.css";

export const metadata: Metadata = {
  title: "ALICE Recap — AI Video Recap & Subtitle Studio",
  description: "Burmese and English recaps and subtitles from any video.",
  applicationName: "ALICE Recap",
  manifest: "/manifest.webmanifest",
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
  themeColor: "#0248C1",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Keep the root layout statically renderable; ThemeProvider restores saved preferences client-side.
  const initialPreferences = DEFAULT_APP_PREFERENCES;
  const locale = initialPreferences.language;

  return (
    <html
      lang={locale}
      data-brand-theme={initialPreferences.brandTheme}
    >
      <body className="flex min-h-screen flex-col antialiased">
        <ThemeProvider initialPreferences={initialPreferences}>
          <UnifiedNav initialLocale={locale} />
          <main className="alice-app-main mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-24 sm:px-6 sm:py-10 md:pb-10">
            {children}
          </main>
          <Footer locale={locale} className="alice-app-footer pb-20 md:pb-0" />
        </ThemeProvider>
      </body>
    </html>
  );
}
