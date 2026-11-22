import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { hashPassword, verifyPassword } from "@alice/core/passwords";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

const changePasswordSchema = z.object({
  current: z.string().max(200).optional().default(""),
  next: z.string().max(200),
});

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const body = await parseJson(request, changePasswordSchema);

    if (body.next.length < 8) {
      throw new ApiError("WEAK_PASSWORD", "Password must be at least 8 characters.");
    }

    const user = await prisma.user.findUnique({ where: { id: ctx.user.id } });
    if (!user) {
      throw new ApiError("AUTH_REQUIRED", "Please sign in first.");
    }

    if (user.passwordHash) {
      if (!body.current || !(await verifyPassword(user.passwordHash, body.current))) {
        throw new ApiError("INVALID_CREDENTIALS", "Email or password is incorrect.");
      }
    }

    const nextHash = await hashPassword(body.next);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: nextHash },
    });

    // Revoke other active sessions after password change.
    await prisma.session.deleteMany({
      where: { userId: user.id, NOT: { id: ctx.sessionId } },
    });

    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
