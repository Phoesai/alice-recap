import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { AccountPanel } from "@/components/AccountPanel";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);

  return <AccountPanel locale={locale} />;
}
