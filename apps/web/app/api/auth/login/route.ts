import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { isAdminEmail } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { hashPassword, needsRehash, verifyPassword } from "@alice/core/passwords";
import {
  attachAuthCookies,
  createSessionAndRotate,
  isPrismaConnectivityError,
  recordAuthLog,
  toPublicUser,
} from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(200),
  deviceId: z.string().max(128).optional(),
  deviceFp: z.string().max(128).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const body = await parseJson(request, loginSchema);
    const email = body.email.toLowerCase();

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.passwordHash) {
      await recordAuthLog({
        step: "auth:login_failed",
        userId: user?.id ?? null,
        email,
        method: "password",
        success: false,
        reason: "INVALID_CREDENTIALS",
        deviceId: body.deviceId,
        deviceFp: body.deviceFp,
        request,
      });
      throw new ApiError("INVALID_CREDENTIALS", "Email or password is incorrect.");
    }

    const ok = await verifyPassword(user.passwordHash, body.password);
    if (!ok) {
      await recordAuthLog({
        step: "auth:login_failed",
        userId: user.id,
        email,
        method: "password",
        role: user.role,
        success: false,
        reason: "INVALID_CREDENTIALS",
        deviceId: body.deviceId,
        deviceFp: body.deviceFp,
        request,
      });
      throw new ApiError("INVALID_CREDENTIALS", "Email or password is incorrect.");
    }

    if (user.banned) {
      await recordAuthLog({
        step: "auth:login_failed",
        userId: user.id,
        email,
        method: "password",
        role: user.role,
        success: false,
        reason: "ACCOUNT_BANNED",
        deviceId: body.deviceId,
        deviceFp: body.deviceFp,
        request,
      });
      throw new ApiError("ACCOUNT_BANNED", "This account has been suspended.");
    }

    const cfg = env();
    // Password possession alone does not prove control of an allowlisted email;
    // only verified identities may be promoted by ADMIN_EMAILS.
    const shouldBeAdmin = Boolean(user.emailVerified) && isAdminEmail(user.email, cfg.ADMIN_EMAILS);
    const updates: {
      passwordHash?: string;
      deviceId?: string;
      deviceFp?: string;
      role?: "ADMIN";
      planId?: string;
    } = {};
    if (needsRehash(user.passwordHash)) {
      const upgraded = await hashPassword(body.password);
      if (!upgraded.startsWith("scrypt$")) {
        updates.passwordHash = upgraded;
      }
    }
    if (body.deviceId && body.deviceId !== user.deviceId) updates.deviceId = body.deviceId;
    if (body.deviceFp && body.deviceFp !== user.deviceFp) updates.deviceFp = body.deviceFp;
    if (shouldBeAdmin && user.role !== "ADMIN") updates.role = "ADMIN";
    if (shouldBeAdmin && user.planId !== "studio") updates.planId = "studio";

    let activeUser = user;
    if (Object.keys(updates).length > 0) {
      activeUser = await prisma.user.update({ where: { id: user.id }, data: updates });
    }

    const { sessionId, csrfToken } = await createSessionAndRotate(request, activeUser.id);
    await recordAuthLog({
      step: "auth:login",
      userId: activeUser.id,
      email: activeUser.email,
      method: "password",
      role: activeUser.role,
      success: true,
      deviceId: body.deviceId ?? activeUser.deviceId,
      deviceFp: body.deviceFp ?? activeUser.deviceFp,
      request,
    });
    const response = NextResponse.json(
      { user: toPublicUser(activeUser) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
    return attachAuthCookies(response, sessionId, csrfToken, request);
  } catch (err) {
    if (isPrismaConnectivityError(err)) {
      console.error("[auth:login] Prisma unavailable", {
        name: err instanceof Error ? err.name : "UnknownError",
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
      return NextResponse.json(
        {
          error: "Authentication is temporarily unavailable. Please try again shortly.",
          code: "AUTH_SERVICE_UNAVAILABLE",
        },
        { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "3" } },
      );
    }
    return jsonError(err, undefined, { includeSafeDetail: true });
  }
}
