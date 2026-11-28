import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { CreatorStudio } from "@/components/CreatorStudio";
import type { CreatorMode } from "@/lib/creator-prompts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Story & Content Prompt Maker",
  description:
    "Generate Character Bibles, scene-by-scene AI video prompts, Facebook posts, and TikTok scripts in Burmese or English.",
};

function firstString(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

export default async function CreatorPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const query = await searchParams;
  const rawMode = firstString(query.mode);
  const initialMode: CreatorMode = rawMode === "social" ? "social" : "story";
  const initialTopic = firstString(query.topic) ?? "";

  return (
    <div className="mx-auto max-w-6xl">
      <CreatorStudio
        locale={locale}
        initialMode={initialMode}
        initialTopic={initialTopic}
      />
    </div>
  );
}
