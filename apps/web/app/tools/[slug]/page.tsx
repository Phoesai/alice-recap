import { notFound, redirect } from "next/navigation";

export const dynamic = "force-dynamic";

const TOOL_DESTINATIONS: Record<string, string> = {
  voice: "/tools/voice",
  analyzer: "/tools/analyzer",
  thumbnail: "/thumbnail",
  story: "/creator?mode=story",
  content: "/creator?mode=social",
};

export default async function ToolAliasPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const destination = TOOL_DESTINATIONS[slug];
  if (!destination) notFound();
  redirect(destination);
}
