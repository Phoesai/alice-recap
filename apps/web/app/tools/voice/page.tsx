import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { VoiceoverStudio } from "@/components/VoiceoverStudio";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Burmese Voiceover & Voice Design",
  description: "Write, clean and synthesize Burmese or English voiceovers, then audition narrator voices.",
};

export default async function ToolVoicePage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return (
    <div className="mx-auto w-full max-w-5xl">
      <VoiceoverStudio locale={locale} />
    </div>
  );
}
