import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { AuthForm } from "@/components/AuthForm";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  const cfg = env();
  const googleEnabled = Boolean(cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET);
  const sp = await searchParams;

  return (
    <AuthForm
      mode="register"
      locale={locale}
      googleEnabled={googleEnabled}
      initialError={sp.error ?? null}
    />
  );
}
