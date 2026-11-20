import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { UsagePanel } from "@/components/UsagePanel";

export const dynamic = "force-dynamic";

export default async function UsagePage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <UsagePanel locale={locale} />;
}
