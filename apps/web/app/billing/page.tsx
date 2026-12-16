import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { WalletPanel } from "@/components/WalletPanel";

export const dynamic = "force-dynamic";

export default async function BillingPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <WalletPanel locale={locale} />;
}
