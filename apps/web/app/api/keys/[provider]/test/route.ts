import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { decryptApiKey } from "@alice/core/crypto";
import { ApiError } from "@alice/core/errors";
import { validateProviderApiKey } from "@alice/ai";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { getEncryptionSecret, providerErrorCode, resolveProviderOrThrow } from "@/lib/keys";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const { provider: rawProvider } = await context.params;
    const provider = resolveProviderOrThrow(rawProvider);

    const existing = await prisma.userKey.findUnique({
      where: {
        userId_provider: {
          userId: ctx.user.id,
          provider,
        },
      },
    });

    if (!existing) {
      throw new ApiError(providerErrorCode(provider), "No saved API key for this provider.");
    }

    const plainKey = decryptApiKey(existing.cipherText, getEncryptionSecret());
    const result = await validateProviderApiKey({
      provider,
      apiKey: plainKey,
      aiMock: env().AI_MOCK,
    });

    let lastTestedAt = existing.lastTestedAt;
    if (result.ok) {
      const updated = await prisma.userKey.update({
        where: { id: existing.id },
        data: { lastTestedAt: new Date() },
      });
      lastTestedAt = updated.lastTestedAt;
    }

    return NextResponse.json(
      {
        ok: result.ok,
        message: result.message ?? (result.ok ? "OK" : "Failed"),
        lastTestedAt,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
