import { getLocaleFromCookies } from "@/lib/i18n";
import { ImageStudio } from "@/components/ImageStudio";

export const dynamic = "force-dynamic";

export default async function ImagesPage() {
  const locale = await getLocaleFromCookies();
  return <ImageStudio locale={locale} />;
}
