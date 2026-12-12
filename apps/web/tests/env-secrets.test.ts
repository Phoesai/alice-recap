import { spawnSync } from "node:child_process";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@alice/db", () => ({ prisma: {} }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({
    env: {
      DATABASE_URL: "postgresql://worker.example/db",
      SESSION_SECRET: "worker-session-secret-0123456789abcdef",
      ADMIN_EMAILS: "CloudAdmin@example.com",
      GOOGLE_CLIENT_ID: "worker-client-id",
      GOOGLE_CLIENT_SECRET: "worker-client-secret",
      APP_URL: "https://worker.example///",
    },
  }),
}));

import { register } from "../instrumentation";
import { DEV_SESSION_SECRET, env, isServerFfmpegEnabled, runtimeEnv, validateProductionSecrets } from "../lib/env";
import { getEncryptionSecret } from "../lib/keys";

const VALID_PROD_SESSION = "prod-session-secret-0123456789abcdef-valid";
const VALID_PROD_ENCRYPTION = "prod-encryption-key-fedcba9876543210-valid";

const TRACKED_KEYS = [
  "NODE_ENV",
  "SESSION_SECRET",
  "ENCRYPTION_KEY",
  "NEXT_RUNTIME",
  "NEXT_PHASE",
] as const;

const envMap = process.env as Record<string, string | undefined>;

describe("production secret fail-fast validation", () => {
  const saved: Record<string, string | undefined> = {};

  it("enables server FFmpeg by default and disables it only for an explicit false value", () => {
    expect(isServerFfmpegEnabled({})).toBe(true);
    expect(isServerFfmpegEnabled({ ENABLE_SERVER_FFMPEG: "false" })).toBe(false);
    expect(isServerFfmpegEnabled({ ENABLE_SERVER_FFMPEG: "FALSE" })).toBe(false);
    expect(isServerFfmpegEnabled({ ENABLE_SERVER_FFMPEG: "true" })).toBe(true);
  });

  beforeEach(() => {
    for (const key of TRACKED_KEYS) {
      saved[key] = envMap[key];
    }
  });

  afterEach(() => {
    for (const key of TRACKED_KEYS) {
      if (saved[key] === undefined) {
        delete envMap[key];
      } else {
        envMap[key] = saved[key];
      }
    }
  });

  it("fails immediately in production when SESSION_SECRET is missing, empty, short, or default", () => {
    envMap.NODE_ENV = "production";
    envMap.ENCRYPTION_KEY = VALID_PROD_ENCRYPTION;

    delete envMap.SESSION_SECRET;
    expect(() => env()).toThrow(/SESSION_SECRET/);

    envMap.SESSION_SECRET = "   ";
    expect(() => env()).toThrow(/SESSION_SECRET/);

    envMap.SESSION_SECRET = "short-secret-under-32-chars";
    expect(() => env()).toThrow(/at least 32 characters/);

    envMap.SESSION_SECRET = DEV_SESSION_SECRET;
    expect(() => env()).toThrow(/hardcoded default/);

    envMap.SESSION_SECRET = "change-me-32chars-minimum-length";
    expect(() => validateProductionSecrets(process.env)).toThrow(/hardcoded default/);
  });

  it("fails immediately in production when ENCRYPTION_KEY is missing, empty, default, or matches SESSION_SECRET", () => {
    envMap.NODE_ENV = "production";
    envMap.SESSION_SECRET = VALID_PROD_SESSION;

    delete envMap.ENCRYPTION_KEY;
    expect(() => env()).toThrow(/ENCRYPTION_KEY/);
    expect(() => getEncryptionSecret()).toThrow(/ENCRYPTION_KEY/);

    envMap.ENCRYPTION_KEY = "   ";
    expect(() => env()).toThrow(/ENCRYPTION_KEY/);

    envMap.ENCRYPTION_KEY = VALID_PROD_SESSION;
    expect(() => env()).toThrow(/must not match or fall back to SESSION_SECRET/);

    envMap.ENCRYPTION_KEY = "dev-only-encryption-key-change-me";
    expect(() => env()).toThrow(/hardcoded default/);

    envMap.ENCRYPTION_KEY = "change-me-32-bytes-base64-0123456789ab";
    expect(() => validateProductionSecrets(process.env)).toThrow(/hardcoded default/);
  });

  it("succeeds in production when SESSION_SECRET and ENCRYPTION_KEY are properly configured", () => {
    envMap.NODE_ENV = "production";
    envMap.SESSION_SECRET = VALID_PROD_SESSION;
    envMap.ENCRYPTION_KEY = VALID_PROD_ENCRYPTION;

    const cfg = env();
    expect(cfg.NODE_ENV).toBe("production");
    expect(cfg.SESSION_SECRET).toBe(VALID_PROD_SESSION);
    expect(cfg.ENCRYPTION_KEY).toBe(VALID_PROD_ENCRYPTION);
    expect(getEncryptionSecret()).toBe(VALID_PROD_ENCRYPTION);
  });

  it("validates secrets on Next.js server startup via instrumentation register()", async () => {
    envMap.NODE_ENV = "production";
    envMap.NEXT_RUNTIME = "nodejs";
    delete envMap.NEXT_PHASE;
    delete envMap.SESSION_SECRET;
    delete envMap.ENCRYPTION_KEY;

    await expect(register()).rejects.toThrow(/Fatal startup configuration error/);

    // Build phase skips runtime boot check so `next build` succeeds without runtime secrets
    envMap.NEXT_PHASE = "phase-production-build";
    await expect(register()).resolves.toBeUndefined();

    // Runtime boot succeeds once valid secrets are supplied
    delete envMap.NEXT_PHASE;
    envMap.SESSION_SECRET = VALID_PROD_SESSION;
    envMap.ENCRYPTION_KEY = VALID_PROD_ENCRYPTION;
    await expect(register()).resolves.toBeUndefined();
  });

  it("aborts scripts/render-start.mjs immediately on production boot with missing or default secrets", () => {
    const scriptPath = path.resolve(__dirname, "../../../scripts/render-start.mjs");
    const res = spawnSync(process.execPath, [scriptPath], {
      env: {
        PATH: process.env.PATH ?? "",
        NODE_ENV: "production",
        SESSION_SECRET: DEV_SESSION_SECRET,
      },
      encoding: "utf8",
      timeout: 5_000,
    });

    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("Fatal startup configuration error");
    expect(res.stderr).toContain("SESSION_SECRET");
    expect(res.stderr).toContain("ENCRYPTION_KEY");
  });

  it("falls back to OpenNext Cloudflare env values when Worker secrets are absent from process.env", () => {
    const keys = ["NODE_ENV", "DATABASE_URL", "SESSION_SECRET", "ADMIN_EMAILS", "APP_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
    const saved = new Map(keys.map((key) => [key, process.env[key]]));
    try {
      for (const key of keys) delete envMap[key];
      envMap.NODE_ENV = "test";
      vi.stubGlobal("WebSocketPair", class WebSocketPair {});

      const cfg = env();
      expect(cfg.DATABASE_URL).toBe("postgresql://worker.example/db");
      expect(cfg.SESSION_SECRET).toBe("worker-session-secret-0123456789abcdef");
      expect(cfg.ADMIN_EMAILS).toBe("CloudAdmin@example.com");
      expect(cfg.GOOGLE_CLIENT_ID).toBe("worker-client-id");
      expect(cfg.GOOGLE_CLIENT_SECRET).toBe("worker-client-secret");
      expect(cfg.APP_URL).toBe("https://worker.example///");
      expect(runtimeEnv().NODE_ENV).toBe("test");
    } finally {
      vi.unstubAllGlobals();
      for (const [key, value] of saved) {
        if (value === undefined) delete envMap[key];
        else envMap[key] = value;
      }
    }
  });

  it("preserves local development and test defaults when NODE_ENV !== production", () => {
    for (const mode of ["development", "test"] as const) {
      envMap.NODE_ENV = mode;
      delete envMap.SESSION_SECRET;
      delete envMap.ENCRYPTION_KEY;

      const cfg = env();
      expect(cfg.NODE_ENV).toBe(mode);
      expect(cfg.SESSION_SECRET).toBe(DEV_SESSION_SECRET);
      expect(cfg.ENCRYPTION_KEY).toBeUndefined();
      expect(getEncryptionSecret()).toBe(DEV_SESSION_SECRET);
    }
  });
});
