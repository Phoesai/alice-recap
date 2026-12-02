import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { HelpCenter } from "@/components/HelpCenter";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Help Center",
  description: "Tutorials and official community channels for ALICE Recap creator tools.",
};

export default async function HelpPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <HelpCenter locale={locale} />;
}
