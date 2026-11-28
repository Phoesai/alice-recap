import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { ThumbnailCreator } from "@/components/ThumbnailCreator";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Thumbnail Creator",
  description:
    "Create mobile- and desktop-friendly Burmese & English movie recap thumbnails in your browser.",
};

function firstString(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

export default async function ThumbnailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const query = await searchParams;

  return (
    <div className="mx-auto max-w-7xl">
      <ThumbnailCreator
        locale={locale}
        initialParams={{
          title: firstString(query.title),
          badge: firstString(query.badge),
          ratio: firstString(query.ratio),
        }}
      />
    </div>
  );
}
