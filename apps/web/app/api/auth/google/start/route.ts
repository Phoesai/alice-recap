import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import {
  OAUTH_STATE_COOKIE,
  randomBase64Url,
  resolveAppBaseUrl,
  sanitizeRedirectPath,
  signOAuthCookie,
} from "@/lib/auth";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { isSecureRequest } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const cfg = env();
    const origin = resolveAppBaseUrl(request, cfg.APP_URL).replace(/\/+$/, "");
    if (!cfg.GOOGLE_CLIENT_ID || !cfg.GOOGLE_CLIENT_SECRET) {
      if ((request.headers.get("accept") ?? "").includes("text/html")) {
        return NextResponse.redirect(new URL("/login?error=google_not_configured", origin), 302);
      }
      throw new ApiError("NOT_IMPLEMENTED", "Google sign-in is not configured yet.");
    }

    const redirect = sanitizeRedirectPath(request.nextUrl.searchParams.get("redirect"));
    const state = randomBase64Url(24);
    const codeVerifier = randomBase64Url(32);
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");

    const callbackUrl = new URL("/api/auth/google/callback", origin).toString();
    const googleUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    googleUrl.searchParams.set("client_id", cfg.GOOGLE_CLIENT_ID);
    googleUrl.searchParams.set("redirect_uri", callbackUrl);
    googleUrl.searchParams.set("response_type", "code");
    googleUrl.searchParams.set("scope", "openid email profile");
    googleUrl.searchParams.set("state", state);
    googleUrl.searchParams.set("code_challenge", codeChallenge);
    googleUrl.searchParams.set("code_challenge_method", "S256");
    googleUrl.searchParams.set("prompt", "select_account");

    const signed = signOAuthCookie({
      state,
      codeVerifier,
      redirect,
      exp: Date.now() + 10 * 60 * 1000,
    });

    const response = NextResponse.redirect(googleUrl.toString(), 302);
    response.cookies.set(OAUTH_STATE_COOKIE, signed, {
      httpOnly: true,
      secure: isSecureRequest(request),
      sameSite: "lax",
      path: "/",
      maxAge: 600,
    });
    return response;
  } catch (err) {
    console.error("[auth/google/start] OAuth initiation failed", {
      name: err instanceof Error ? err.name : "UnknownError",
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    return jsonError(err, undefined, { includeSafeDetail: true });
  }
}
