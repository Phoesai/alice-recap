import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

const patchUserSchema = z.object({
  banned: z.boolean().optional(),
  role: z.enum(["USER", "ADMIN"]).optional(),
  beta: z.boolean().optional(),
  planId: z.string().trim().min(1).max(32).optional(),
  note: z.string().trim().max(240).optional(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);
    const { id } = await context.params;
    const body = await parseJson(request, patchUserSchema);

    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) {
      throw new ApiError("NOT_FOUND", "User not found.");
    }

    if (target.id === admin.user.id) {
      if (body.banned === true) {
        throw new ApiError("VALIDATION_FAILED", "You cannot ban your own admin account.");
      }
      if (body.role === "USER") {
        throw new ApiError("VALIDATION_FAILED", "You cannot remove your own admin role.");
      }
    }

    if (body.planId) {
      const plan = await prisma.plan.findUnique({ where: { id: body.planId } });
      if (!plan) {
        throw new ApiError("VALIDATION_FAILED", "Unknown plan id.");
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.user.update({
        where: { id: target.id },
        data: {
          banned: body.banned !== undefined ? body.banned : target.banned,
          role: body.role !== undefined ? body.role : target.role,
          ...(body.role === "ADMIN" ? { licenseStatus: "ACTIVE", licensePlan: "LIFETIME", licenseExpiresAt: null } : body.role === "USER" && target.role === "ADMIN" ? { licenseStatus: "PENDING", licensePlan: "NONE", licenseExpiresAt: null } : {}),
          beta: body.beta !== undefined ? body.beta : target.beta,
          planId: body.planId !== undefined ? body.planId : target.planId,
        },
      });

      if (body.banned === true) {
        await tx.session.deleteMany({ where: { userId: target.id } });
      }

      await tx.funnelEvent.create({
        data: {
          userId: admin.user.id,
          step: "audit:admin_user_update",
          meta: {
            targetUserId: target.id,
            targetEmail: target.email,
            changes: {
              banned: body.banned,
              role: body.role,
              beta: body.beta,
              planId: body.planId,
            },
            note: body.note ?? "",
          },
        },
      });

      return next;
    });

    return NextResponse.json(
      {
        user: {
          id: updated.id,
          email: updated.email,
          name: updated.name,
          role: updated.role,
          planId: updated.planId,
          credits: updated.credits,
          banned: updated.banned,
          beta: updated.beta,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
