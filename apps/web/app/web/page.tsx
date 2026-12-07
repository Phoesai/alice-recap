import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { WebAiBridge } from "@/components/WebAiBridge";

export const dynamic = "force-dynamic";

export default async function WebAiBridgePage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return <WebAiBridge locale={locale} />;
}
