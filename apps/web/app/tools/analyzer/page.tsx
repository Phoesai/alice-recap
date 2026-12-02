import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { VideoAnalyzerStudio } from "@/components/VideoAnalyzerStudio";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Video Analyzer & Character Replacement",
  description: "Analyze video scenes, inspect characters, and rewrite scene prompts with replacement character details.",
};

export default async function ToolAnalyzerPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return (
    <div className="mx-auto w-full max-w-6xl">
      <VideoAnalyzerStudio locale={locale} />
    </div>
  );
}
