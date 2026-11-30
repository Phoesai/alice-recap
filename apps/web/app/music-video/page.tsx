import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { MusicVideoStudio } from "@/components/MusicVideoStudio";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Hip-Hop Music Video Studio",
  description:
    "Client-side Hip-Hop Music Video Studio with 808 DSP, ITU-R BS.1770-4 LUFS normalization, 22 bilingual moods, and 1080p MP4 WebCodecs export.",
};

export default async function MusicVideoPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);

  return (
    <div className="mx-auto max-w-7xl">
      <MusicVideoStudio locale={locale} />
    </div>
  );
}
