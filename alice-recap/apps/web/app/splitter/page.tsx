import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { VideoSplitter } from "@/components/VideoSplitter";

export const dynamic = "force-dynamic";

export default async function SplitterPage() {
  const cookieStore = await cookies();
  const locale = normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value);

  return (
    <div className="mx-auto max-w-6xl">
      <VideoSplitter locale={locale} />
    </div>
  );
}
