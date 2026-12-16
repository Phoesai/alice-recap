import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const sp = request.nextUrl.searchParams;
    const q = (sp.get("q") ?? "").trim().toLowerCase();
    const page = Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(sp.get("limit") ?? "50", 10) || 50));

    const where = q
      ? {
          OR: [
            { email: { contains: q, mode: "insensitive" as const } },
            { name: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {};

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);

    const userIds = users.map((u) => u.id);
    const [jobs, sessions] =
      userIds.length > 0
        ? await Promise.all([
            prisma.job.findMany({ where: { userId: { in: userIds } }, take: 2000 }),
            prisma.session.findMany({ where: { userId: { in: userIds } }, take: 1000 }),
          ])
        : [[], []];

    const jobCounts = new Map<string, number>();
    const lastSeenByUser = new Map<string, number>();
    const lastIpByUser = new Map<string, { at: number; ip: string }>();

    for (const j of jobs) {
      jobCounts.set(j.userId, (jobCounts.get(j.userId) ?? 0) + 1);
      const t = j.createdAt instanceof Date ? j.createdAt.getTime() : 0;
      if (t > (lastSeenByUser.get(j.userId) ?? 0)) lastSeenByUser.set(j.userId, t);
    }
    for (const s of sessions) {
      const t = s.createdAt instanceof Date ? s.createdAt.getTime() : 0;
      if (t > (lastSeenByUser.get(s.userId) ?? 0)) lastSeenByUser.set(s.userId, t);
      if (s.ip) {
        const cur = lastIpByUser.get(s.userId);
        if (!cur || t >= cur.at) lastIpByUser.set(s.userId, { at: t, ip: s.ip });
      }
    }

    return NextResponse.json(
      {
        items: users.map((u) => {
          const lastMs = lastSeenByUser.get(u.id);
          return {
            id: u.id,
            email: u.email,
            name: u.name,
            role: u.role,
            planId: u.planId,
            credits: u.credits,
            licenseStatus: u.licenseStatus,
            licensePlan: u.licensePlan,
            licenseExpiresAt: u.licenseExpiresAt,
            registeredDevices: u.registeredDevices,
            banned: u.banned,
            beta: u.beta,
            jobsCount: jobCounts.get(u.id) ?? 0,
            lastLoginIp: lastIpByUser.get(u.id)?.ip ?? u.signupIp ?? null,
            lastSeenAt: lastMs ? new Date(lastMs).toISOString() : u.updatedAt.toISOString(),
            createdAt: u.createdAt,
          };
        }),
        total,
        page,
        limit,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
