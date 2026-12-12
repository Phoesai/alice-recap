import { describe, expect, it } from "vitest";
import nextConfig from "../next.config.mjs";

describe("Prisma Worker WebAssembly bundling", () => {
  it("uses Prisma's edge-light loader instead of webpack's Node fs-based WASM loader", () => {
    const webpackConfig = {
      resolve: { alias: {} as Record<string, string> },
      experiments: { topLevelAwait: true },
    };

    nextConfig.webpack(webpackConfig as never);

    expect(webpackConfig.experiments).toEqual({
      topLevelAwait: true,
      asyncWebAssembly: true,
    });
    expect(webpackConfig.resolve.alias["#wasm-engine-loader$"]).toMatch(
      /\.prisma\/client\/wasm-edge-light-loader\.mjs$/,
    );
    expect(webpackConfig.resolve.alias["#wasm-engine-loader$"]).not.toContain(
      "wasm-worker-loader.mjs",
    );
  });
});
