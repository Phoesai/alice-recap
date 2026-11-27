import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@alice/db";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { env } from "@/lib/env";
import { jsonError, parseJson } from "@/lib/http";
import {
  createTelegramPairToken,
  readTelegramPrefs,
  unlinkTelegramAccount,
  updateTelegramPreferences,
} from "@/lib/telegram";

export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("token") }),
  z.object({
    action: z.literal("prefs"),
    mode: z.enum(["AI", "PRO", "SUBTITLE", "MANUAL", "DUBBING"]).optional(),
    lang: z.enum(["my", "en"]).optional(),
  }),
]);

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const dbUser = await prisma.user.findUnique({ where: { id: ctx.user.id } });
    const telegram = readTelegramPrefs(dbUser?.prefs ?? ctx.user.prefs);
    const cfg = env();

    return NextResponse.json(
      {
        telegram,
        botUsername: cfg.TELEGRAM_BOT_USERNAME?.replace(/^@/, "") ?? null,
        configured: Boolean(cfg.TELEGRAM_BOT_TOKEN && cfg.TELEGRAM_WEBHOOK_SECRET),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const body = await parseJson(request, postSchema);

    if (body.action === "token") {
      const pair = await createTelegramPairToken(ctx.user.id);
      return NextResponse.json(pair, { status: 200, headers: { "Cache-Control": "no-store" } });
    }

    const updated = await updateTelegramPreferences(ctx.user.id, {
      mode: body.mode,
      lang: body.lang,
    });
    return NextResponse.json(
      { telegram: updated },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    await unlinkTelegramAccount(ctx.user.id);
    return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
