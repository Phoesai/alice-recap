import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { ManualWorkspace } from "@/components/ManualWorkspace";

export const dynamic = "force-dynamic";

export default async function ManualPage({
  searchParams,
}: {
  searchParams: Promise<{ job?: string }>;
}) {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const sp = await searchParams;
  return <ManualWorkspace locale={locale} initialJobId={sp.job ?? null} />;
}
