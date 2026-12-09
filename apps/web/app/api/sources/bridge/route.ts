import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { canonicalizeMediaUrl, isAllowedSourceUrl } from "@alice/core/upload";
import { LOCAL_SOLO_USER_ID, requireLocalSoloOrAuth } from "@/lib/auth";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { startLinkSourceDownload, toPublicSourceRecord } from "@/lib/link-sources";

export const dynamic = "force-dynamic";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-Relay-Secret",
  "Cache-Control": "no-store",
};

const bridgeSchema = z.object({
  url: z.string().trim().url().max(2048),
  mode: z.enum(["AI", "PRO", "SUBTITLE", "MANUAL", "DUBBING"]).optional(),
});

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(request: NextRequest) {
  try {
    const requiredSecret = process.env.LOCAL_BRIDGE_SECRET?.trim() || "";
    if (process.env.NODE_ENV === "production" && !requiredSecret) {
      return NextResponse.json(
        {
          error: "LOCAL_BRIDGE_SECRET is required in production.",
          code: "LOCAL_BRIDGE_SECRET_REQUIRED",
        },
        { status: 503, headers: CORS_HEADERS },
      );
    }
    if (requiredSecret) {
      const provided = request.headers.get("X-Relay-Secret") ?? "";
      if (provided !== requiredSecret) {
        throw new ApiError("AUTH_REQUIRED", "Invalid Local PC Bridge secret.");
      }
    }

    const parsed = bridgeSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError("VALIDATION_FAILED", "Provide a valid video link URL for Local PC Bridge.");
    }

    if (!isAllowedSourceUrl(parsed.data.url)) {
      throw new ApiError(
        "LINK_UNREACHABLE",
        "Unsupported video platform link. Use YouTube, TikTok, Instagram, Facebook, Bilibili, or RedNote.",
      );
    }

    let userId = LOCAL_SOLO_USER_ID;
    let maxLenMin = ADMIN_UNLIMITED_MAX_LEN_MIN;
    try {
      const ctx = await requireLocalSoloOrAuth(request);
      userId = ctx.user.id;
      maxLenMin = isUnlimitedAdmin(ctx.user)
        ? ADMIN_UNLIMITED_MAX_LEN_MIN
        : ctx.wallet.maxLenMin;
    } catch (authErr) {
      // Allow zero-login bridge handoff when this server itself is running locally on loopback.
      const reqHost = request.nextUrl.hostname;
      if (!isLoopbackHost(reqHost) && process.env.NODE_ENV === "production") {
        throw authErr;
      }
    }

    const e = env();
    const canonicalUrl = canonicalizeMediaUrl(parsed.data.url);
    const created = await startLinkSourceDownload({
      userId,
      url: canonicalUrl,
      maxLenMin,
      aiMock: e.AI_MOCK,
      initialLogs: [
        {
          ts: new Date().toISOString(),
          level: "info",
          step: "init",
          detail: "Received handoff from Cloud Studio -> Local PC Bridge...",
        },
      ],
    });

    const origin = request.nextUrl.origin;
    const studioParams = new URLSearchParams({
      sourceTab: "link",
      url: canonicalUrl,
    });
    if (parsed.data.mode) {
      studioParams.set("mode", parsed.data.mode);
    }

    return NextResponse.json(
      {
        ok: true,
        sourceId: created.sourceId,
        source: toPublicSourceRecord(created),
        studioUrl: `${origin}/studio?${studioParams.toString()}`,
      },
      { status: 202, headers: CORS_HEADERS },
    );
  } catch (err) {
    const res = jsonError(err);
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      res.headers.set(k, v);
    }
    return res;
  }
}
