/**
 * Runtime env access. Server-only — never import this from a client component.
 */
import { z } from "zod";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  REDIS_URL: z.preprocess(emptyToUndefined, z.string().optional()),
  UPSTASH_REDIS_REST_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  UPSTASH_REDIS_REST_TOKEN: z.preprocess(emptyToUndefined, z.string().optional()),
  SESSION_SECRET: z.string().min(16).default("dev-only-session-secret-change-me"),
  ENCRYPTION_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  GOOGLE_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().optional()),
  GOOGLE_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().optional()),
  ADMIN_EMAILS: z.preprocess(emptyToUndefined, z.string().optional()),
  AI_MOCK: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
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
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(1024),
  MAX_VIDEO_MINUTES: z.coerce.number().int().positive().default(15),
  FREE_MAX_VIDEO_MINUTES: z.coerce.number().int().positive().default(10),
});

export type Env = z.infer<typeof envSchema>;

export function env(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error("Invalid environment:", parsed.error.flatten().fieldErrors);
    throw new Error("Invalid environment configuration");
  }
  return parsed.data;
}
