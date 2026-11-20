import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { clearAuthCookies, readCookie } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { SESSION_COOKIE } from "@/lib/session";

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);

    const sessionId = readCookie(request, SESSION_COOKIE);
    if (sessionId) {
      await prisma.session.deleteMany({ where: { id: sessionId } }).catch(() => {});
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
