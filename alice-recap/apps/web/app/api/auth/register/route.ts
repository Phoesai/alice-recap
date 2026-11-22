import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { isAdminEmail } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { normaliseLocale } from "@alice/core/i18n";
import { hashPassword } from "@alice/core/passwords";
import { attachAuthCookies, createSessionAndRotate, recordAuthLog, toPublicUser } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import { clientIpFromHeaders } from "@/lib/rate-limit";

const registerSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().max(200),
  name: z.string().trim().min(1).max(80).optional(),
  locale: z.string().optional(),
  deviceId: z.string().max(128).optional(),
  deviceFp: z.string().max(128).optional(),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const body = await parseJson(request, registerSchema);

    if (body.password.length < 8) {
      throw new ApiError("WEAK_PASSWORD", "Password must be at least 8 characters.");
    }

    const email = body.email.toLowerCase();
    if (isAdminEmail(email, env().ADMIN_EMAILS)) {
      throw new ApiError("EMAIL_TAKEN", "This email is already registered.");
    }
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ApiError("EMAIL_TAKEN", "This email is already registered.");
    }

    const passwordHash = await hashPassword(body.password);
    const locale = normaliseLocale(body.locale);
    const signupIp = clientIpFromHeaders(request.headers);

    const user = await prisma.user.create({
      data: {
        email,
        name: body.name ?? null,
        passwordHash,
        role: "USER",
        planId: "free",
        credits: 0,
        locale,
        deviceId: body.deviceId ?? null,
        deviceFp: body.deviceFp ?? null,
        signupIp,
      },
    });

    await prisma.funnelEvent
      .create({ data: { userId: user.id, step: "signup", meta: { method: "password" } } })
      .catch(() => {});

    const { sessionId, csrfToken } = await createSessionAndRotate(request, user.id);
    await recordAuthLog({
      step: "auth:register",
      userId: user.id,
      email: user.email,
      method: "password",
      role: user.role,
      success: true,
      deviceId: body.deviceId,
      deviceFp: body.deviceFp,
      request,
    });
    const response = NextResponse.json(
      { user: toPublicUser(user) },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
    return attachAuthCookies(response, sessionId, csrfToken, request);
  } catch (err) {
    return jsonError(err);
  }
}
