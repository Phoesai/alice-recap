import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { isAdminEmail } from "@alice/core/credit";
import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { ApiError } from "@alice/core/errors";
import {
  OAUTH_STATE_COOKIE,
  attachAuthCookies,
  createSessionAndRotate,
  readCookie,
  recordAuthLog,
  resolveAppBaseUrl,
  sanitizeRedirectPath,
  verifyOAuthCookie,
} from "@/lib/auth";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { clientIpFromHeaders } from "@/lib/rate-limit";
import { isSecureRequest } from "@/lib/session";

export const dynamic = "force-dynamic";

type GoogleTokenResponse = {
  access_token?: string;
  error?: string;
};

type GoogleUserInfo = {
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
};

export async function GET(request: NextRequest) {
  try {
    const cfg = env();
    const origin = resolveAppBaseUrl(request, cfg.APP_URL).replace(/\/+$/, "");
    if (!cfg.GOOGLE_CLIENT_ID || !cfg.GOOGLE_CLIENT_SECRET) {
      throw new ApiError("NOT_IMPLEMENTED", "Google sign-in is not configured yet.");
    }

    const code = request.nextUrl.searchParams.get("code");
    const state = request.nextUrl.searchParams.get("state");
    const oauthError = request.nextUrl.searchParams.get("error");
    if (oauthError) {
      if ((request.headers.get("accept") ?? "").includes("text/html")) {
        return NextResponse.redirect(new URL("/login?error=google_cancelled", origin), 302);
      }
      throw new ApiError("AUTH_INVALID", "Google sign-in was cancelled.");
    }

    const cookiePayload = verifyOAuthCookie(readCookie(request, OAUTH_STATE_COOKIE));
    if (!code || !state || !cookiePayload) {
      throw new ApiError("AUTH_INVALID", "Invalid OAuth state.");
    }

    const a = Buffer.from(state, "utf8");
    const b = Buffer.from(cookiePayload.state, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ApiError("AUTH_INVALID", "Invalid OAuth state.");
    }

    const callbackUrl = new URL("/api/auth/google/callback", origin).toString();
    const tokenRes = await fetchWithPublicDnsPinning("https://oauth2.googleapis.com/token", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: cfg.GOOGLE_CLIENT_ID,
        client_secret: cfg.GOOGLE_CLIENT_SECRET,
        redirect_uri: callbackUrl,
        grant_type: "authorization_code",
        code_verifier: cookiePayload.codeVerifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!tokenRes.ok) {
      throw new ApiError("AUTH_INVALID", "Google authentication failed.");
    }
    const tokens = (await tokenRes.json()) as GoogleTokenResponse;
    if (!tokens.access_token) {
      throw new ApiError("AUTH_INVALID", "Google authentication failed.");
    }

    const userRes = await fetchWithPublicDnsPinning("https://openidconnect.googleapis.com/v1/userinfo", {
      redirect: "error",
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });

    if (!userRes.ok) {
      throw new ApiError("AUTH_INVALID", "Could not read Google profile.");
    }
    const profile = (await userRes.json()) as GoogleUserInfo;
    if (!profile.email || profile.email_verified !== true) {
      throw new ApiError("AUTH_INVALID", "Google account email is not verified.");
    }

    const email = profile.email.toLowerCase();
    const shouldBeAdmin = isAdminEmail(email, cfg.ADMIN_EMAILS);
    let user = await prisma.user.findUnique({ where: { email } });

    if (!user) {
      user = await prisma.user.create({
        data: {
          email,
          emailVerified: new Date(),
          name: profile.name ?? null,
          avatarUrl: profile.picture ?? null,
          role: shouldBeAdmin ? "ADMIN" : "USER",
          planId: shouldBeAdmin ? "studio" : "free",
          credits: 0,
          signupIp: clientIpFromHeaders(request.headers),
        },
      });
      await prisma.funnelEvent
        .create({ data: { userId: user.id, step: "signup", meta: { method: "google" } } })
        .catch(() => {});
    } else {
      if (user.banned) {
        await recordAuthLog({
          step: "auth:login_failed",
          userId: user.id,
          email,
          method: "google",
          role: user.role,
          success: false,
          reason: "ACCOUNT_BANNED",
          request,
        });
        throw new ApiError("ACCOUNT_BANNED", "This account has been suspended.");
      }
      if (
        !user.emailVerified ||
        (!user.name && profile.name) ||
        (!user.avatarUrl && profile.picture) ||
        (shouldBeAdmin && (user.role !== "ADMIN" || user.planId !== "studio"))
      ) {
        user = await prisma.user.update({
          where: { id: user.id },
          data: {
            emailVerified: user.emailVerified ?? new Date(),
            name: user.name ?? profile.name ?? null,
            avatarUrl: user.avatarUrl ?? profile.picture ?? null,
            ...(shouldBeAdmin ? { role: "ADMIN", planId: "studio" } : {}),
          },
        });
      }
    }

    const { sessionId, csrfToken } = await createSessionAndRotate(request, user.id);
    await recordAuthLog({
      step: "auth:login_google",
      userId: user.id,
      email: user.email,
      method: "google",
      role: user.role,
      success: true,
      request,
    });
    const dest = new URL(sanitizeRedirectPath(cookiePayload.redirect), origin);
    const response = NextResponse.redirect(dest.toString(), 302);
    response.cookies.set(OAUTH_STATE_COOKIE, "", {
      httpOnly: true,
      secure: isSecureRequest(request),
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
    return attachAuthCookies(response, sessionId, csrfToken, request);
  } catch (err) {
    console.error("[auth/google/callback] OAuth callback failed", {
      name: err instanceof Error ? err.name : "UnknownError",
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    return jsonError(err, undefined, { includeSafeDetail: true });
  }
}
