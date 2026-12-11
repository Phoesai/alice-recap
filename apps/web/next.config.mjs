import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webEnvPath = path.resolve(__dirname, ".env");
const rootEnvPath = path.resolve(__dirname, "../../.env");

// If apps/web/.env is absent, fall back to monorepo root .env so `pnpm dev:web` works directly.
if (!fs.existsSync(webEnvPath) && fs.existsSync(rootEnvPath)) {
  const lines = fs.readFileSync(rootEnvPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const requireFromDb = createRequire(path.resolve(__dirname, "../../packages/db/package.json"));
const prismaClientEntry = requireFromDb.resolve("@prisma/client");
const prismaTracingIncludes = [
  "../../node_modules/.prisma/client/**/*",
  "../../packages/db/node_modules/.prisma/client/**/*",
  "../../packages/db/prisma/**/*",
  "../../node_modules/@prisma/client/**/*",
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.NEXT_STANDALONE === "1" ? { output: "standalone" } : {}),
  outputFileTracingIncludes: {
    "/api/**": prismaTracingIncludes,
    // The root redirect validates the persistent session before routing to Studio.
    "/": prismaTracingIncludes,
    "/api/admin/audit-report": ["../../docs/CRITICAL_HONEST_AUDIT_REPORT.md"],
  },
  reactStrictMode: true,
  // Workspace packages ship TypeScript sources; Next compiles them.
  transpilePackages: ["@alice/core", "@alice/db", "@alice/ai", "@alice/pipeline"],
  // Keep Prisma native query engine out of the Next.js webpack bundle (pnpm monorepo fix).
  serverExternalPackages: ["@prisma/client", "prisma"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/demo/:path*",
        headers: [{ key: "Accept-Ranges", value: "bytes" }],
      },
    ];
  },
  experimental: {
    // Long-running route handlers (upload chunks, render callbacks) need room beyond Next's 10MB default.
    serverActions: { bodySizeLimit: "20mb" },
    middlewareClientMaxBodySize: "20mb",
  },
  webpack: (config, { isServer }) => {
    if (isServer) {
      const prev = config.externals ?? [];
      config.externals = [
        ...(Array.isArray(prev) ? prev : [prev]),
        ({ request }, callback) => {
          if (request === "@prisma/client" || request === "@prisma/client/default") {
            return callback(null, `commonjs ${prismaClientEntry}`);
          }
          callback();
        },
      ];
    }
    return config;
  },
};

export default nextConfig;
