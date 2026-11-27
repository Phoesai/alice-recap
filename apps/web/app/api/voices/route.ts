import { NextResponse, type NextRequest } from "next/server";
import { VOICES_CATALOG } from "@alice/core/render";
import { prisma } from "@alice/db";
import { getAuthContext } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const lang = request.nextUrl.searchParams.get("lang")?.trim().toLowerCase();
  const builtinVoices = lang
    ? VOICES_CATALOG.filter((v) => v.lang === lang)
    : VOICES_CATALOG;

  const ctx = await getAuthContext(request).catch(() => null);
  const voiceProfiles =
    ctx?.user?.id && typeof (prisma as { userVoiceProfile?: { findMany?: unknown } }).userVoiceProfile?.findMany === "function"
      ? await prisma.userVoiceProfile
          .findMany({
            where: { userId: ctx.user.id },
            orderBy: { createdAt: "desc" },
          })
          .catch(() => [])
      : [];

  return NextResponse.json(
    { voices: builtinVoices, voiceProfiles },
    {
      status: 200,
      headers: { "Cache-Control": ctx ? "private, no-store" : "public, max-age=300" },
    },
  );
}
