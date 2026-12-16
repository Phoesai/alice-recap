import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: [
      { find: /^@\/(.*)$/, replacement: path.resolve(__dirname, "apps/web/$1") },
      {
        find: /^next\/server$/,
        replacement: path.resolve(__dirname, "apps/web/node_modules/next/server.js"),
      },
      { find: /^zod$/, replacement: path.resolve(__dirname, "apps/web/node_modules/zod") },
      { find: /^@alice\/db$/, replacement: path.resolve(__dirname, "packages/db/src/index.ts") },
      {
        find: /^@alice\/core\/i18n\/(.*\.json)$/,
        replacement: path.resolve(__dirname, "packages/core/i18n/$1"),
      },
      {
        find: /^@alice\/core\/(errors|credit|look|i18n|passwords|upload|pipeline|render|payments|crypto|admin-bootstrap|manual|ops|subtitle-split|ai-gateway|ai-gateway-server|theme|glossary)$/,
        replacement: path.resolve(__dirname, "packages/core/src/$1.ts"),
      },
      { find: /^@alice\/core$/, replacement: path.resolve(__dirname, "packages/core/src/index.ts") },
      { find: /^@alice\/ai$/, replacement: path.resolve(__dirname, "packages/ai/src/index.ts") },
      {
        find: /^@alice\/pipeline$/,
        replacement: path.resolve(__dirname, "packages/pipeline/src/index.ts"),
      },
    ],
  },
  test: {
    include: [
      "packages/**/tests/**/*.{test,spec}.ts",
      "apps/**/tests/**/*.{test,spec}.ts",
      "tests/**/*.{test,spec}.ts",
    ],
    environment: "node",
    globals: false,
    testTimeout: 15000,
    env: {
      AI_MOCK: "true",
      PAYMENTS_MOCK: "false",
    },
  },
});
