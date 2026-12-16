import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type NextRequest, type NextResponse } from "next/server";
import { prisma } from "@alice/db";
import { ADMIN_UNLIMITED_MAX_LEN_MIN, isUnlimitedAdmin } from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { env, isLocalSoloModeEnabled, runtimeEnv } from "@/lib/env";
import { clientIpFromHeaders } from "@/lib/rate-limit";
import {
  CSRF_COOKIE,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  csrfCookieOptions,
  isSecureRequest,
  randomToken,
  sessionCookieOptions,
} from "@/lib/session";
import { effectiveLicenseStatus, registerDevice, type RegisteredDevice } from "@/lib/license/policy";

export type PublicUser = {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  role: "USER" | "ADMIN";
  planId: string;
  credits: number;
  beta: boolean;
  locale: string;
  emailVerified: Date | null;
  prefs: unknown;
  licenseStatus: "PENDING" | "ACTIVE" | "EXPIRED" | "SUSPENDED";
  licensePlan: "NONE" | "PASS_30D" | "LIFETIME";
  licenseExpiresAt: Date | null;
  registeredDevices: unknown;
};

export type WalletSummary = {
  credits: number;
  planId: string;
  maxLenMin: number;
  manualOnly: boolean;
  perDay: number | null;
  unlimited: boolean;
};

export type SystemFlags = {
  maintenance: boolean;
  banner: string;
};

export type AuthContext = {
  sessionId: string;
  user: PublicUser;
  wallet: WalletSummary;
};

export function toPublicUser(user: {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  role: "USER" | "ADMIN";
  planId: string;
  credits: number;
  beta: boolean;
  locale: string;
  emailVerified: Date | null;
  prefs: unknown;
  licenseStatus: PublicUser["licenseStatus"];
  licensePlan: PublicUser["licensePlan"];
  licenseExpiresAt: Date | null;
  registeredDevices: unknown;
}): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    role: user.role,
    planId: user.planId,
    credits: user.credits,
    beta: user.beta,
    locale: user.locale,
    emailVerified: user.emailVerified,
    prefs: user.prefs,
    licenseStatus: effectiveLicenseStatus(user, new Date()),
    licensePlan: user.licensePlan,
    licenseExpiresAt: user.licenseExpiresAt,
    registeredDevices: user.registeredDevices,
  };
}

export function readCookie(request: NextRequest | Request, name: string): string | undefined {
  if ("cookies" in request && typeof request.cookies?.get === "function") {
    return request.cookies.get(name)?.value;
  }
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return undefined;
}

export async function getSystemFlags(): Promise<SystemFlags> {
  try {
    const row = await prisma.setting.findUnique({ where: { key: "maintenance" } });
    const val = (row?.value ?? {}) as { on?: boolean; message?: string };
    return {
      maintenance: Boolean(val.on),
      banner: typeof val.message === "string" ? val.message : "",
    };
  } catch {
    return { maintenance: false, banner: "" };
  }
}

export async function requireNotMaintenance(): Promise<void> {
  const flags = await getSystemFlags();
  if (flags.maintenance) {
    throw new ApiError("MAINTENANCE", flags.banner || "We are doing maintenance. Please try again shortly.");
  }
}

export const LOCAL_SOLO_USER_ID = "local_solo_user";

export const LOCAL_SOLO_AUTH_CONTEXT: AuthContext = {
  sessionId: "local-solo-session-0000000000000000",
  user: {
    id: LOCAL_SOLO_USER_ID,
    email: "local@localhost",
    name: "Local Solo Creator",
    avatarUrl: null,
    role: "ADMIN",
    planId: "pro",
    credits: 999,
    beta: false,
    locale: "en",
    emailVerified: null,
    prefs: null,
    licenseStatus: "ACTIVE",
    licensePlan: "LIFETIME",
    licenseExpiresAt: null,
    registeredDevices: [],
  },
  wallet: {
    credits: 999,
    planId: "pro",
    maxLenMin: ADMIN_UNLIMITED_MAX_LEN_MIN,
    manualOnly: false,
    perDay: null,
    unlimited: true,
  },
};

export function isPrismaConnectivityError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    if (typeof err === "string") {
      return /P1001|P1002|P1003|Can't reach database server|ECONNREFUSED|PrismaClientInitializationError/i.test(
        err,
      );
    }
    return false;
  }
  const obj = err as {
    code?: unknown;
    errorCode?: unknown;
    name?: unknown;
    message?: unknown;
  };
  const code = typeof obj.code === "string" ? obj.code : typeof obj.errorCode === "string" ? obj.errorCode : "";
  if (["P1001", "P1002", "P1003", "ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN"].includes(code)) {
    return true;
  }
  const name = typeof obj.name === "string" ? obj.name : "";
  if (name === "PrismaClientInitializationError") {
    return true;
  }
  const msg = typeof obj.message === "string" ? obj.message : "";
  return /P1001|P1002|P1003|Can't reach database server|PrismaClientInitializationError|ECONNREFUSED|database system is starting|Connection terminated unexpectedly/i.test(
    msg,
  );
}

export async function getAuthContext(
  request: NextRequest | Request,
  opts?: { allowOfflineDevFallback?: boolean },
): Promise<AuthContext | null> {
  const isProduction = runtimeEnv().NODE_ENV?.trim().toLowerCase() === "production";
  const soloMode = !isProduction && isLocalSoloModeEnabled();
  const canOfflineFallback =
    !isProduction && (soloMode || Boolean(opts?.allowOfflineDevFallback));

  const sessionId = readCookie(request, SESSION_COOKIE);
  if (!sessionId || sessionId.length < 32) {
    if (soloMode) return LOCAL_SOLO_AUTH_CONTEXT;
    if (canOfflineFallback && typeof prisma?.session?.findUnique === "function") {
      try {
        await prisma.session.findUnique({ where: { id: "__local_solo_probe__" } });
      } catch (probeErr) {
        if (isPrismaConnectivityError(probeErr)) {
          return LOCAL_SOLO_AUTH_CONTEXT;
        }
      }
    }
    return null;
  }

  try {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: { user: true },
    });

    if (!session) {
      return soloMode ? LOCAL_SOLO_AUTH_CONTEXT : null;
    }

    if (session.expiresAt.getTime() <= Date.now()) {
      await prisma.session.deleteMany({ where: { id: sessionId } }).catch(() => {});
      return soloMode ? LOCAL_SOLO_AUTH_CONTEXT : null;
    }

    if (session.user.banned) {
      await prisma.session.deleteMany({ where: { id: sessionId } }).catch(() => {});
      throw new ApiError("ACCOUNT_BANNED", "This account has been suspended.");
    }

    const licenseStatus = effectiveLicenseStatus(session.user, new Date());
    if (licenseStatus === "EXPIRED" && session.user.licenseStatus !== "EXPIRED") {
      await prisma.user.update({ where: { id: session.user.id }, data: { licenseStatus: "EXPIRED" } }).catch(() => {});
    }
    const presentedDevice = request.headers.get("x-alice-device-id")?.trim();
    if (presentedDevice && session.user.role !== "ADMIN" && licenseStatus === "ACTIVE") {
      const stored = Array.isArray(session.user.registeredDevices) ? session.user.registeredDevices as RegisteredDevice[] : [];
      const result = registerDevice(stored, presentedDevice, request.headers.get("user-agent") ?? "Browser");
      if (!result.ok) throw new ApiError("DEVICE_LIMIT_REACHED", "Device limit reached (max 2 devices). Contact Admin to reset devices.");
      await prisma.user.update({ where: { id: session.user.id }, data: { registeredDevices: result.devices } }).catch(() => {});
    }

    const plan = await prisma.plan.findUnique({ where: { id: session.user.planId } });
    const unlimited = isUnlimitedAdmin(session.user);

    return {
      sessionId: session.id,
      user: toPublicUser(session.user),
      wallet: {
        credits: session.user.credits,
        planId: session.user.planId,
        maxLenMin: unlimited
          ? Math.max(plan?.maxLenMin ?? 15, ADMIN_UNLIMITED_MAX_LEN_MIN)
          : (plan?.maxLenMin ?? 10),
        manualOnly: unlimited ? false : (plan?.manualOnly ?? true),
        perDay: unlimited ? null : (plan?.perDay ?? 3),
        unlimited,
      },
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (
      soloMode ||
      (!isProduction && isPrismaConnectivityError(err))
    ) {
      return LOCAL_SOLO_AUTH_CONTEXT;
    }
    throw err;
  }
}

export async function requireLocalSoloOrAuth(
  request: NextRequest | Request,
): Promise<AuthContext> {
  const ctx = await getAuthContext(request, { allowOfflineDevFallback: true });
  if (!ctx) {
    throw new ApiError("AUTH_REQUIRED", "Please sign in first.");
  }
  return ctx;
}

export async function requireAuth(request: NextRequest | Request): Promise<AuthContext> {
  const ctx = await getAuthContext(request);
  if (!ctx) {
    throw new ApiError("AUTH_REQUIRED", "Please sign in first.");
  }
  return ctx;
}

export async function requireActiveLicense(request: NextRequest | Request): Promise<AuthContext> {
  const ctx = await requireLocalSoloOrAuth(request);
  if (ctx.user.role === "ADMIN") return ctx;
  const status = effectiveLicenseStatus(ctx.user, new Date());
  if (status !== "ACTIVE") {
    const expired = status === "EXPIRED";
    const message = expired
      ? "License expired — contact Admin to activate. / လိုင်စင်သက်တမ်းကုန်ဆုံးပါပြီ — Admin ကို ဆက်သွယ်ပါ။"
      : "License pending — contact Admin to activate. / လိုင်စင်အတည်ပြုရန် စောင့်ဆိုင်းနေပါသည် — Admin ကို ဆက်သွယ်ပါ။";
    throw new ApiError(expired ? "LICENSE_EXPIRED" : "LICENSE_REQUIRED", message, { licenseStatus: status });
  }

  const userAgent = request.headers.get("user-agent") ?? "unknown-client";
  const presentedDevice = request.headers.get("x-alice-device-id")?.trim() ||
    `legacy-${createHash("sha256").update(userAgent).digest("hex").slice(0, 32)}`;
  if (presentedDevice.length > 200) {
    throw new ApiError("AUTH_REQUIRED", "A registered device is required.");
  }
  const stored = Array.isArray(ctx.user.registeredDevices)
    ? ctx.user.registeredDevices as RegisteredDevice[]
    : [];
  const result = registerDevice(stored, presentedDevice, request.headers.get("user-agent") ?? "Browser");
  if (!result.ok) {
    throw new ApiError("DEVICE_LIMIT_REACHED", "Device limit reached (max 2 devices). Contact Admin to reset devices.");
  }
  try {
    await prisma.user.update({ where: { id: ctx.user.id }, data: { registeredDevices: result.devices } });
  } catch {
    throw new ApiError("INTERNAL", "Could not register this device. Please retry.");
  }
  ctx.user.registeredDevices = result.devices;
  return ctx;
}

export async function requireAdmin(request: NextRequest | Request): Promise<AuthContext> {
  const ctx = await requireAuth(request);
  if (ctx.user.role !== "ADMIN") {
    throw new ApiError("FORBIDDEN", "You do not have permission to do this.");
  }
  return ctx;
}

/**
 * Always creates a brand-new session ID and removes any prior session cookie
 * carried on the request (session fixation protection, plan §15.2).
 */
export async function createSessionAndRotate(
  request: NextRequest | Request,
  userId: string,
): Promise<{ sessionId: string; csrfToken: string }> {
  const oldSessionId = readCookie(request, SESSION_COOKIE);
  if (oldSessionId) {
    await prisma.session.deleteMany({ where: { id: oldSessionId } }).catch(() => {});
  }

  const sessionId = randomToken(32);
  const csrfToken = randomToken(32);
  const ip = clientIpFromHeaders(request.headers);
  const userAgent = request.headers.get("user-agent")?.slice(0, 255) ?? null;

  await prisma.session.create({
    data: {
      id: sessionId,
      userId,
      ip,
      userAgent,
      expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
    },
  });

  return { sessionId, csrfToken };
}

export function attachAuthCookies(
  response: NextResponse,
  sessionId: string,
  csrfToken: string,
  request?: NextRequest | Request,
): NextResponse {
  const isSecure = isSecureRequest(request);
  response.cookies.set(SESSION_COOKIE, sessionId, sessionCookieOptions(isSecure));
  response.cookies.set(CSRF_COOKIE, csrfToken, csrfCookieOptions(isSecure));
  return response;
}

export function clearAuthCookies(
  response: NextResponse,
  request?: NextRequest | Request,
): NextResponse {
  const isSecure = isSecureRequest(request);
  response.cookies.set(SESSION_COOKIE, "", {
    ...sessionCookieOptions(isSecure),
    maxAge: 0,
  });
  response.cookies.set(CSRF_COOKIE, randomToken(32), csrfCookieOptions(isSecure));
  return response;
}

export type AuthLogAction =
  | "auth:login"
  | "auth:login_google"
  | "auth:login_failed"
  | "auth:register"
  | "auth:logout"
  | "auth:telegram_pair";

export async function recordAuthLog(params: {
  step: AuthLogAction;
  userId?: string | null;
  email?: string | null;
  method: "password" | "google" | "telegram" | "session";
  role?: "USER" | "ADMIN" | null;
  success: boolean;
  reason?: string;
  deviceId?: string | null;
  deviceFp?: string | null;
  request?: NextRequest | Request;
}): Promise<void> {
  try {
    const ip = params.request ? clientIpFromHeaders(params.request.headers) : null;
    const userAgent = params.request?.headers.get("user-agent")?.slice(0, 255) ?? null;
    await prisma.funnelEvent.create({
      data: {
        userId: params.userId ?? null,
        step: params.step,
        meta: {
          email: params.email ?? null,
          method: params.method,
          role: params.role ?? null,
          success: params.success,
          ...(params.reason ? { reason: params.reason } : {}),
          ...(ip ? { ip } : {}),
          ...(userAgent ? { userAgent } : {}),
          ...(params.deviceId ? { deviceId: params.deviceId } : {}),
          ...(params.deviceFp ? { deviceFp: params.deviceFp } : {}),
        },
      },
    });
  } catch {
    // Non-blocking audit log write
  }
}

// ── Google OAuth signed PKCE state cookie ────────────────────────────────

export const OAUTH_STATE_COOKIE = "alice_oauth";

export type OAuthStatePayload = {
  state: string;
  codeVerifier: string;
  redirect: string;
  exp: number;
};

export function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return "/";
  }
  return raw;
}

export function resolveAppBaseUrl(request: NextRequest, configuredAppUrl: string): string {
  const cleanConfigured = configuredAppUrl.replace(/\/+$/, "");
  if (
    cleanConfigured &&
    !cleanConfigured.includes("localhost") &&
    !cleanConfigured.includes("127.0.0.1")
  ) {
    return cleanConfigured;
  }
  const renderUrl = process.env.RENDER_EXTERNAL_URL?.trim().replace(/\/+$/, "");
  if (renderUrl) return renderUrl;

  const fwdHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = fwdHost || request.headers.get("host")?.trim();
  if (host && !host.startsWith("localhost") && !host.startsWith("127.0.0.1")) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
    return `${proto}://${host}`;
  }
  try {
    const reqUrl = new URL(request.url);
    if (
      reqUrl.hostname &&
      reqUrl.hostname !== "localhost" &&
      reqUrl.hostname !== "127.0.0.1"
    ) {
      return reqUrl.origin;
    }
  } catch {
    // ignore malformed URL
  }
  return cleanConfigured || "http://localhost:3000";
}

export function signOAuthCookie(payload: OAuthStatePayload): string {
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", env().SESSION_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

export function verifyOAuthCookie(token: string | undefined): OAuthStatePayload | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", env().SESSION_SECRET).update(data).digest("base64url");

  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as OAuthStatePayload;
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp < Date.now()) return null;
    if (typeof parsed.state !== "string" || typeof parsed.codeVerifier !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function randomBase64Url(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

// ── Admin "Test as normal user" signed restore cookie (M7 §14.1) ──────────

export const ADMIN_RESTORE_COOKIE = "alice_admin_restore";

type AdminRestorePayload = {
  adminUserId: string;
  exp: number;
};

export function signAdminRestoreCookie(adminUserId: string, ttlMs = 30 * 60 * 1000): string {
  const payload: AdminRestorePayload = { adminUserId, exp: Date.now() + ttlMs };
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", env().SESSION_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

export function verifyAdminRestoreCookie(token: string | undefined): AdminRestorePayload | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", env().SESSION_SECRET).update(data).digest("base64url");

  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as AdminRestorePayload;
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp < Date.now()) return null;
    if (typeof parsed.adminUserId !== "string" || !parsed.adminUserId) return null;
    return parsed;
  } catch {
    return null;
  }
}
