import { cookies } from "next/headers";
import { LOCALE_COOKIE, normaliseLocale } from "@alice/core/i18n";
import { QuickTimelineEditor } from "@/components/editor/QuickTimelineEditor";

export const dynamic = "force-dynamic";

export default async function EditorPage({
  searchParams,
}: {
  searchParams: Promise<{ jobId?: string | string[] }>;
}) {
  const [cookieStore, params] = await Promise.all([cookies(), searchParams]);
  const jobId = Array.isArray(params.jobId) ? params.jobId[0] : params.jobId;
  return <QuickTimelineEditor locale={normaliseLocale(cookieStore.get(LOCALE_COOKIE)?.value)} initialJobId={jobId ?? null} />;
}
