import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { AuthForm } from "@/components/AuthForm";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);
  let cfg: ReturnType<typeof env> | null = null;
  let configWarning: string | null = null;
  try { cfg = env(); } catch { configWarning = "Configuration warning: Google sign-in is disabled until server settings are valid. Password sign-in is still available."; }
  const googleEnabled = Boolean(cfg?.GOOGLE_CLIENT_ID && cfg?.GOOGLE_CLIENT_SECRET);
  const sp = await searchParams;

  return (
    <AuthForm
      mode="login"
      locale={locale}
      googleEnabled={googleEnabled}
      initialError={sp.error ?? configWarning ?? null}
    />
  );
}
