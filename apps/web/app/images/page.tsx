import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { ImageStudio } from "@/components/ImageStudio";

export const dynamic = "force-dynamic";

export default async function ImagesPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);

  return <ImageStudio locale={locale} />;
}
