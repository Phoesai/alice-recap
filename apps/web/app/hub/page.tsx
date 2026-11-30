import type { Metadata } from "next";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { ToolHubDashboard } from "@/components/ToolHubDashboard";
import { TOOL_CATEGORIES, type ToolCategory } from "@/lib/tool-registry";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ALICE Recap — Creator Tool Hub",
  description:
    "Unified dashboard connecting all 8 ALICE Recap video, audio, visual, and workspace tools.",
};

function firstString(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

export default async function HubPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const query = await searchParams;
  const rawCat = firstString(query.category);
  const initialCategory: ToolCategory | "all" =
    rawCat && (TOOL_CATEGORIES as readonly string[]).includes(rawCat)
      ? (rawCat as ToolCategory)
      : "all";

  return (
    <div className="mx-auto max-w-7xl">
      <ToolHubDashboard locale={locale} initialCategory={initialCategory} />
    </div>
  );
}
