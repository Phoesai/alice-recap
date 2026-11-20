import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import {
  ADMIN_RESTORE_COOKIE,
  attachAuthCookies,
  createSessionAndRotate,
  readCookie,
  toPublicUser,
  verifyAdminRestoreCookie,
} from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { isSecureRequest } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const payload = verifyAdminRestoreCookie(readCookie(request, ADMIN_RESTORE_COOKIE));
    if (!payload) {
      throw new ApiError("FORBIDDEN", "No valid admin restore session.");
    }

    const adminUser = await prisma.user.findUnique({ where: { id: payload.adminUserId } });
    if (!adminUser || adminUser.role !== "ADMIN" || adminUser.banned) {
      throw new ApiError("FORBIDDEN", "Admin account unavailable.");
    }

    const { sessionId, csrfToken } = await createSessionAndRotate(request, adminUser.id);
    await prisma.funnelEvent.create({
      data: {
        userId: adminUser.id,
        step: "audit:admin_restore",
        meta: { restoredAt: new Date().toISOString() },
      },
    });

    const response = NextResponse.json(
      { ok: true, user: toPublicUser(adminUser), adminTesting: false },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
    response.cookies.set(ADMIN_RESTORE_COOKIE, "", {
      httpOnly: true,
      secure: isSecureRequest(request),
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
    return attachAuthCookies(response, sessionId, csrfToken, request);
  } catch (err) {
    return jsonError(err);
  }
}
