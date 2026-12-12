import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const requireFromDb = createRequire(path.resolve(__dirname, "../../packages/db/package.json"));
// Prisma Client 6.19.3's ./wasm import condition points to wasm.mjs, which is
// absent from the published package. Its require condition resolves to wasm.js.
const prismaWasmCommonJsEntry = requireFromDb.resolve("@prisma/client/wasm");
// The generated Worker loader uses a bare .wasm import. Webpack's Node-targeted
// async-WASM runtime reads that chunk with fs.readFile, which unenv does not support.
// Prisma's edge-light loader uses the WebAssembly.Module form instead, avoiding the
// Node fs runtime in both Next and OpenNext's workerd bundle.
const prismaEdgeLightWasmLoader = path.resolve(
  path.dirname(prismaWasmCommonJsEntry),
  "../../.prisma/client/wasm-edge-light-loader.mjs",
);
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

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.NEXT_STANDALONE === "1" ? { output: "standalone" } : {}),
  reactStrictMode: true,
  images: { unoptimized: true },
  // Workspace packages ship TypeScript sources; Next compiles them.
  transpilePackages: ["@alice/core", "@alice/db", "@alice/ai", "@alice/pipeline", "@prisma/client"],
  // Keep the Prisma CLI external; do not externalize @prisma/client because
  // its /wasm driver-adapter entry must be bundled into the Cloudflare Worker.
  serverExternalPackages: ["prisma"],
  webpack(config) {
    config.experiments = {
      ...(config.experiments ?? {}),
      asyncWebAssembly: true,
    };
    config.resolve.alias = {
      ...config.resolve.alias,
      "@prisma/client/wasm$": prismaWasmCommonJsEntry,
      "#wasm-engine-loader$": prismaEdgeLightWasmLoader,
    };
    return config;
  },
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
};

export default nextConfig;
