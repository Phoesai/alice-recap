import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";

export const dynamic = "force-dynamic";

type AuthMeta = {
  email?: string | null;
  method?: string | null;
  role?: string | null;
  success?: boolean;
  reason?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  deviceId?: string | null;
  deviceFp?: string | null;
  chatId?: string | null;
  username?: string | null;
};

function matchesSearch(q: string, values: Array<string | null | undefined>): boolean {
  if (!q) return true;
  return values.some((v) => (v ?? "").toLowerCase().includes(q));
}

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const sp = request.nextUrl.searchParams;
    const q = (sp.get("q") ?? "").trim().toLowerCase();
    const type = (sp.get("type") ?? "all").trim().toLowerCase();
    const limit = Math.min(200, Math.max(1, Number.parseInt(sp.get("limit") ?? "100", 10) || 100));

    const now = new Date();
    const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [rawEvents, activeSessions] = await Promise.all([
      prisma.funnelEvent.findMany({
        where: { step: { startsWith: "auth:" } },
        orderBy: { at: "desc" },
        take: 500,
      }),
      prisma.session.findMany({
        where: { expiresAt: { gt: now } },
        include: { user: true },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
    ]);

    const userIds = [
      ...new Set(rawEvents.map((e) => e.userId).filter((x): x is string => Boolean(x))),
    ];
    const users =
      userIds.length > 0
        ? await prisma.user.findMany({ where: { id: { in: userIds } }, take: 500 })
        : [];
    const userById = new Map(users.map((u) => [u.id, u]));

    let logins24h = 0;
    let failed24h = 0;
    const unique24h = new Set<string>();

    const allEvents = rawEvents.map((ev) => {
      const meta = ((ev.meta as AuthMeta | null) ?? {}) as AuthMeta;
      const user = ev.userId ? userById.get(ev.userId) : undefined;
      const email = user?.email ?? meta.email ?? null;
      const success =
        typeof meta.success === "boolean" ? meta.success : ev.step !== "auth:login_failed";

      if (ev.at >= last24h) {
        if (ev.step === "auth:login_failed" || !success) {
          failed24h += 1;
        } else if (ev.step !== "auth:logout") {
          logins24h += 1;
          const uniqKey = ev.userId ?? email;
          if (uniqKey) unique24h.add(uniqKey);
        }
      }

      return {
        id: ev.id,
        step: ev.step,
        userId: ev.userId,
        email,
        name: user?.name ?? null,
        role: (user?.role ?? meta.role ?? null) as "USER" | "ADMIN" | null,
        planId: user?.planId ?? null,
        banned: user?.banned ?? false,
        method: meta.method ?? "password",
        success,
        reason: meta.reason ?? null,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
        deviceId: meta.deviceId ?? null,
        chatId: meta.chatId ?? null,
        at: ev.at.toISOString(),
      };
    });

    const filteredEvents = allEvents
      .filter((ev) => {
        if (type === "failed" && ev.success && ev.step !== "auth:login_failed") return false;
        if (type === "success" && (!ev.success || ev.step === "auth:login_failed")) return false;
        return matchesSearch(q, [ev.email, ev.name, ev.ip, ev.userAgent, ev.step, ev.method, ev.reason]);
      })
      .slice(0, limit);

    const mappedSessions = activeSessions
      .map((s) => ({
        id: s.id,
        userId: s.userId,
        email: s.user.email,
        name: s.user.name,
        role: s.user.role,
        planId: s.user.planId,
        banned: s.user.banned,
        ip: s.ip,
        userAgent: s.userAgent,
        createdAt: s.createdAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
      }))
      .filter((s) => matchesSearch(q, [s.email, s.name, s.ip, s.userAgent, s.role]));

    return NextResponse.json(
      {
        summary: {
          activeSessions: activeSessions.length,
          logins24h,
          failed24h,
          uniqueUsers24h: unique24h.size,
        },
        sessions: mappedSessions,
        events: filteredEvents,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

const revokeSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
});

export async function DELETE(request: NextRequest) {
  try {
    verifyCsrf(request);
    const admin = await requireAdmin(request);

    const spSessionId = request.nextUrl.searchParams.get("sessionId")?.trim();
    const sessionId = spSessionId
      ? spSessionId
      : (await parseJson(request, revokeSchema)).sessionId;

    if (!sessionId) {
      throw new ApiError("VALIDATION_FAILED", "sessionId is required.");
    }
    if (sessionId === admin.sessionId) {
      throw new ApiError("VALIDATION_FAILED", "Cannot revoke your own active admin session.");
    }

    const target = await prisma.session.findUnique({
      where: { id: sessionId },
      include: { user: true },
    });
    const res = await prisma.session.deleteMany({ where: { id: sessionId } });

    await prisma.funnelEvent.create({
      data: {
        userId: admin.user.id,
        step: "audit:admin_session_revoke",
        meta: {
          revokedSessionId: sessionId.slice(0, 12),
          targetUserId: target?.userId ?? null,
          targetEmail: target?.user?.email ?? null,
          deletedCount: res.count,
        },
      },
    });

    return NextResponse.json(
      { ok: true, revoked: res.count > 0 },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
