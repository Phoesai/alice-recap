import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { VoiceStudio } from "@/components/VoiceStudio";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Voice Cloning & TTS Studio",
  description:
    "Audition Burmese & English narrator voices line-by-line in ~1 second before rendering full voiceovers.",
};

export default async function VoicesPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);

  return (
    <div className="mx-auto max-w-5xl">
      <VoiceStudio locale={locale} />
    </div>
  );
}
