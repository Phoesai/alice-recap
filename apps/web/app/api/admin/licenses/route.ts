import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAdmin } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { approveLicense } from "@/lib/license/policy";
import { jsonError, parseJson } from "@/lib/http";

const bodySchema = z.object({ userId: z.string().min(1), action: z.enum(["approve", "suspend", "reset-devices"]), plan: z.enum(["PASS_30D", "LIFETIME"]).optional() });
export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    await requireAdmin(request);
    const body = await parseJson(request, bodySchema);
    if (body.action === "reset-devices") {
      const user = await prisma.user.update({ where: { id: body.userId }, data: { registeredDevices: [] } });
      return NextResponse.json({ ok: true, registeredDevices: user.registeredDevices });
    }
    if (body.action === "suspend") {
      const user = await prisma.user.update({ where: { id: body.userId }, data: { licenseStatus: "SUSPENDED" } });
      return NextResponse.json({ ok: true, licenseStatus: user.licenseStatus });
    }
    const user = await prisma.user.update({ where: { id: body.userId }, data: approveLicense(body.plan ?? "PASS_30D") });
    return NextResponse.json({ ok: true, licenseStatus: user.licenseStatus, licensePlan: user.licensePlan, licenseExpiresAt: user.licenseExpiresAt });
  } catch (error) { return jsonError(error); }
}
