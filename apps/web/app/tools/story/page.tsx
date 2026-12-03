import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { CreatorStudio } from "@/components/CreatorStudio";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "ALICE Recap — Story Prompt Maker",
  description: "Create a storyboard, consistent character bible, and narration in Burmese or English.",
};

export default async function StoryToolPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <div className="mx-auto w-full max-w-6xl"><CreatorStudio locale={locale} initialMode="story" /></div>;
}
