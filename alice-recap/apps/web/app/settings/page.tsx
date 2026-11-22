import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { SettingsPanel } from "@/components/SettingsPanel";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <SettingsPanel locale={locale} />;
}
