import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { PlansCheckout } from "@/components/PlansCheckout";

export const dynamic = "force-dynamic";

export default async function PlansPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <PlansCheckout locale={locale} />;
}
