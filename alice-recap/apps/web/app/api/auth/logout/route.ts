import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { clearAuthCookies, readCookie, recordAuthLog } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { SESSION_COOKIE } from "@/lib/session";

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);

    const sessionId = readCookie(request, SESSION_COOKIE);
    if (sessionId) {
      const existing = await prisma.session
        .findUnique({ where: { id: sessionId }, include: { user: true } })
        .catch(() => null);
      await prisma.session.deleteMany({ where: { id: sessionId } }).catch(() => {});
      if (existing?.user) {
        await recordAuthLog({
          step: "auth:logout",
          userId: existing.user.id,
          email: existing.user.email,
          method: "session",
          role: existing.user.role,
          success: true,
          request,
        });
      }
    }

    const response = NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
    return clearAuthCookies(response, request);
  } catch (err) {
    return jsonError(err);
  }
}
