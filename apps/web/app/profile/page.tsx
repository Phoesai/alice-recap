import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { AccountPanel } from "@/components/AccountPanel";
import { ThemeQuickControls } from "@/components/ThemeQuickControls";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  return (
    <div className="mx-auto w-full max-w-2xl space-y-5">
      <div className="flex justify-end">
        <ThemeQuickControls />
      </div>
      <AccountPanel locale={locale} />
    </div>
  );
}
