import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { resolveProviderOrThrow, saveValidatedUserKey } from "@/lib/keys";

export const dynamic = "force-dynamic";

const putKeySchema = z.object({
  key: z.string().trim().min(8).max(512),
});

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { provider: rawProvider } = await context.params;
    const provider = resolveProviderOrThrow(rawProvider);
    const body = await parseJson(request, putKeySchema);

    const summary = await saveValidatedUserKey({
      userId: ctx.user.id,
      provider,
      rawKey: body.key,
    });

    return NextResponse.json(
      { provider: provider.toLowerCase(), ...summary },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { provider: rawProvider } = await context.params;
    const provider = resolveProviderOrThrow(rawProvider);

    await prisma.userKey.deleteMany({
      where: {
        userId: ctx.user.id,
        provider,
      },
    });

    return NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
