import { describe, expect, it } from "vitest";
import type { WebpackConfigContext } from "next/dist/server/config-shared";
import nextConfig from "../next.config.mjs";

describe("Prisma Worker WebAssembly bundling", () => {
  it("uses Prisma's edge-light loader instead of webpack's Node fs-based WASM loader", () => {
    const mockConfig: Parameters<NonNullable<typeof nextConfig.webpack>>[0] = {
      resolve: { alias: {} as Record<string, string> },
      experiments: { topLevelAwait: true },
    };
    const mockContext: WebpackConfigContext = {
      dir: process.cwd(),
      dev: false,
      isServer: true,
      buildId: "test-build",
      config: {} as WebpackConfigContext["config"],
      defaultLoaders: { babel: {} },
      totalPages: 0,
      webpack: {},
      nextRuntime: "edge",
    };

    expect(typeof nextConfig.webpack).toBe("function");
    if (!nextConfig.webpack) throw new Error("Expected webpack config hook");
    nextConfig.webpack(mockConfig, mockContext);

    expect(mockConfig.experiments).toEqual({
      topLevelAwait: true,
      asyncWebAssembly: true,
    });
    expect(mockConfig.resolve.alias["#wasm-engine-loader$"]).toMatch(
      /\.prisma\/client\/wasm-edge-light-loader\.mjs$/,
    );
    expect(mockConfig.resolve.alias["#wasm-engine-loader$"]).not.toContain(
      "wasm-worker-loader.mjs",
    );
  });
});
