import { NextResponse, type NextRequest } from "next/server";
import {
  ADMIN_RESTORE_COOKIE,
  getAuthContext,
  getSystemFlags,
  isPrismaConnectivityError,
  readCookie,
  verifyAdminRestoreCookie,
} from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { CSRF_COOKIE, csrfCookieOptions, isSecureRequest, randomToken } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const [ctx, flags] = await Promise.all([
      getAuthContext(request, { allowOfflineDevFallback: true }),
      getSystemFlags(),
    ]);
    const existingCsrf = readCookie(request, CSRF_COOKIE);
    const middlewareCsrf = request.headers.get("x-alice-csrf") ?? undefined;
    const csrf =
      existingCsrf && existingCsrf.length >= 32
        ? existingCsrf
        : middlewareCsrf && middlewareCsrf.length >= 32
          ? middlewareCsrf
          : randomToken(32);

    const restorePayload = verifyAdminRestoreCookie(readCookie(request, ADMIN_RESTORE_COOKIE));
    const adminTesting = Boolean(restorePayload && ctx?.user && ctx.user.role !== "ADMIN");

    const response = NextResponse.json(
      {
        user: ctx?.user ?? null,
        wallet: ctx?.wallet ?? null,
        flags,
        csrf,
        adminTesting,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );

    if (!existingCsrf && !middlewareCsrf) {
      response.cookies.set(CSRF_COOKIE, csrf, csrfCookieOptions(isSecureRequest(request)));
    }

    return response;
  } catch (err) {
    if (isPrismaConnectivityError(err)) {
      console.error("[auth:me] Prisma unavailable");
      return NextResponse.json(
        {
          error: "Authentication is temporarily unavailable. Please try again shortly.",
          code: "AUTH_SERVICE_UNAVAILABLE",
        },
        { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "3" } },
      );
    }
    return jsonError(err);
  }
}
