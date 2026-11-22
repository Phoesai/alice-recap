import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { hashPassword } from "@alice/core/passwords";
import {
  ADMIN_RESTORE_COOKIE,
  attachAuthCookies,
  createSessionAndRotate,
  requireAdmin,
  signAdminRestoreCookie,
  toPublicUser,
} from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { isSecureRequest } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);

    const qaEmail = "qa-user@alice.local";
    let testUser = await prisma.user.findUnique({ where: { email: qaEmail } });
    if (!testUser) {
      testUser = await prisma.user.create({
        data: {
          email: qaEmail,
          name: "QA Normal User",
          passwordHash: await hashPassword("QaUserOnly123!"),
          role: "USER",
          planId: "free",
          credits: 0,
        },
      });
    } else if (testUser.role !== "USER" || testUser.banned) {
      testUser = await prisma.user.update({
        where: { id: testUser.id },
        data: { role: "USER", banned: false },
      });
    }

    await prisma.funnelEvent.create({
      data: {
        userId: admin.user.id,
        step: "audit:admin_test_as_user",
        meta: { testUserId: testUser.id, testEmail: testUser.email },
      },
    });

    const { sessionId, csrfToken } = await createSessionAndRotate(request, testUser.id);
    const restoreToken = signAdminRestoreCookie(admin.user.id);

    const response = NextResponse.json(
      {
        ok: true,
        user: toPublicUser(testUser),
        adminTesting: true,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );

    response.cookies.set(ADMIN_RESTORE_COOKIE, restoreToken, {
      httpOnly: true,
      secure: isSecureRequest(request),
      sameSite: "lax",
      path: "/",
      maxAge: 30 * 60,
    });
    return attachAuthCookies(response, sessionId, csrfToken, request);
  } catch (err) {
    return jsonError(err);
  }
}
