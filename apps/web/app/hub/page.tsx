import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { MobileHomeHub } from "@/components/MobileHomeHub";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Home Hub",
  description:
    "A mobile-first creative workspace for movie recaps, subtitles, Burmese voiceover, and creator tools.",
};

export default async function HubPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <MobileHomeHub locale={locale} />;
}
