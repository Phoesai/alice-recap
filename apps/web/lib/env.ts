/**
 * Runtime env access. Server-only — never import this from a client component.
 */
import { z } from "zod";
import { getSeedAdminBootstrapConfig } from "@alice/core/admin-bootstrap";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export const DEV_SESSION_SECRET = "dev-only-session-secret-change-me";
export const INSECURE_DEFAULT_SECRETS = new Set([
  DEV_SESSION_SECRET,
  "dev-only-encryption-key-change-me",
  "change-me-32chars-minimum-length",
  "change-me-32-bytes-base64-0123456789ab",
]);

export function isCloudflareWorkerRuntime(): boolean {
  return (
    typeof (globalThis as typeof globalThis & { WebSocketPair?: unknown }).WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers") ||
    process.env.CLOUDFLARE === "1" ||
    process.env.CF_PAGES === "1"
  );
}

/** Prefer process.env; fall back to OpenNext's request-bound Worker env. */
export function cloudflareExecutionContext(): { waitUntil?: (promise: Promise<unknown>) => void } | null {
  if (!isCloudflareWorkerRuntime()) return null;
  try { return getCloudflareContext({ async: false }).ctx; } catch { return null; }
}

export function runtimeEnv(): Record<string, string | undefined> {
  let cloudflareEnv: Record<string, unknown> = {};
  if (isCloudflareWorkerRuntime()) {
    try {
      cloudflareEnv = getCloudflareContext({ async: false }).env as Record<string, unknown>;
    } catch {
      // Local build/dev and non-request contexts use process.env only.
    }
  }

  const merged: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(cloudflareEnv)) {
    if (typeof value === "string" && value.trim()) merged[key] = value;
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string" && value.trim()) merged[key] = value;
  }
  return merged;
}

export function isServerFfmpegEnabled(
  rawEnv: Record<string, string | undefined> = runtimeEnv(),
): boolean {
  return rawEnv.ENABLE_SERVER_FFMPEG?.trim().toLowerCase() !== "false";
}

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export function validateProductionSecrets(
  rawEnv: Record<string, string | undefined> = runtimeEnv(),
): void {
  if (rawEnv.NODE_ENV !== "production") return;

  const issues: string[] = [];
  const localSolo = rawEnv.LOCAL_SOLO_MODE?.trim().toLowerCase();
  if (localSolo === "true" || localSolo === "1") {
    issues.push("LOCAL_SOLO_MODE must be disabled in production.");
  }
  try {
    getSeedAdminBootstrapConfig(rawEnv);
  } catch (error) {
    issues.push(error instanceof Error ? error.message : "SEED_ADMIN bootstrap credentials are invalid.");
  }

  const sessionSecret = rawEnv.SESSION_SECRET?.trim() ?? "";
  const encryptionKey = rawEnv.ENCRYPTION_KEY?.trim() || rawEnv.APP_SECRET?.trim() || "";

  if (!sessionSecret) {
    issues.push("SESSION_SECRET is missing or empty.");
  } else if (sessionSecret === DEV_SESSION_SECRET || INSECURE_DEFAULT_SECRETS.has(sessionSecret)) {
    issues.push("SESSION_SECRET cannot use a hardcoded default placeholder.");
  } else if (sessionSecret.length < 32) {
    issues.push("SESSION_SECRET must be at least 32 characters.");
  }

  if (!encryptionKey) {
    issues.push("ENCRYPTION_KEY or APP_SECRET is missing or empty.");
  } else if (INSECURE_DEFAULT_SECRETS.has(encryptionKey)) {
    issues.push("ENCRYPTION_KEY cannot use a hardcoded default placeholder.");
  } else if (sessionSecret && encryptionKey === sessionSecret) {
    issues.push("ENCRYPTION_KEY must not match or fall back to SESSION_SECRET.");
  }

  if (issues.length > 0) {
    throw new Error(
      `Fatal startup configuration error (NODE_ENV=production): ${issues.join(" ")}`,
    );
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  RENDER_WORKER_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  RENDER_WORKER_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  WORKER_SHARED_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  REDIS_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  INLINE_QUEUE: z.preprocess(emptyToUndefined, z.string().optional()),
  UPSTASH_REDIS_REST_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  UPSTASH_REDIS_REST_TOKEN: z.preprocess(emptyToUndefined, z.string().optional()),
  SESSION_SECRET: z.preprocess(
    emptyToUndefined,
    z.string().min(16).default(DEV_SESSION_SECRET),
  ),
  ENCRYPTION_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  APP_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  GOOGLE_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  GOOGLE_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  ADMIN_EMAILS: z.preprocess(emptyToUndefined, z.string().optional()),
  SEED_ADMIN_EMAIL: z.preprocess(emptyToUndefined, z.string().email().optional()),
  SEED_ADMIN_PASSWORD: z.preprocess(emptyToUndefined, z.string().optional()),
  AI_MOCK: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  LOCAL_SOLO_MODE: z
    .string()
    .optional()
    .transform((v) => v === "true" || v === "1"),
  PAYMENTS_MOCK: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  STRIPE_SECRET_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  STRIPE_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  TELEGRAM_BOT_TOKEN: z.preprocess(emptyToUndefined, z.string().optional()),
  TELEGRAM_BOT_USERNAME: z.preprocess(emptyToUndefined, z.string().optional()),
  TELEGRAM_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  CREDITS_PER_MINUTE: z.coerce.number().int().positive().default(1),
  FREE_JOBS_PER_DAY: z.coerce.number().int().positive().default(3),
  CONCURRENT_JOBS_PER_USER: z.coerce.number().int().positive().default(2),
  SOURCE_PREP_DAILY_LIMIT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().default(15),
  ),
  SOURCE_PREP_COOLDOWN_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().nonnegative().default(1500),
  ),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(1024),
  MAX_VIDEO_MINUTES: z.coerce.number().int().positive().default(15),
  FREE_MAX_VIDEO_MINUTES: z.coerce.number().int().positive().default(10),
});

export type Env = z.infer<typeof envSchema>;

export function isLocalSoloModeEnabled(
  rawEnv: Record<string, string | undefined> = runtimeEnv(),
): boolean {
  if (rawEnv.NODE_ENV?.trim().toLowerCase() === "production") return false;
  const val = rawEnv.LOCAL_SOLO_MODE?.trim().toLowerCase();
  return val === "true" || val === "1";
}

export function env(): Env {
  const rawEnv = runtimeEnv();
  validateProductionSecrets(rawEnv);
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    console.error("Invalid environment:", parsed.error.flatten().fieldErrors);
    throw new Error("Invalid environment configuration");
  }
  return parsed.data;
}
