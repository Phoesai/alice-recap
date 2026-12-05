import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireLocalSoloOrAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError, parseJson } from "@/lib/http";
import { MAX_COOKIE_TEXT_BYTES } from "@/lib/source-cookies";
import {
  getStreamResolverSummary,
  saveStreamResolverSettings,
} from "@/lib/stream-resolver-config";

export const dynamic = "force-dynamic";

const putSchema = z.object({
  streamResolverUrl: z.string().max(2048).optional().nullable(),
  relaySecret: z.string().max(512).optional().nullable(),
  clearRelaySecret: z.boolean().optional(),
  youtubeCookies: z.string().max(MAX_COOKIE_TEXT_BYTES).optional().nullable(),
  clearYoutubeCookies: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireLocalSoloOrAuth(request);
    const summary = await getStreamResolverSummary(ctx.user.id);
    return NextResponse.json(
      { streamResolver: summary },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const body = await parseJson(request, putSchema);
    const summary = await saveStreamResolverSettings(ctx.user.id, body);
    return NextResponse.json(
      { streamResolver: summary },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireLocalSoloOrAuth(request);
    const summary = await saveStreamResolverSettings(ctx.user.id, {
      streamResolverUrl: "",
      clearRelaySecret: true,
      clearYoutubeCookies: true,
    });
    return NextResponse.json(
      { streamResolver: summary },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return jsonError(err);
  }
}
