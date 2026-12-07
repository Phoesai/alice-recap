import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FallbackAttributionPill, isFallbackAttribution } from "../components/FallbackAttributionPill";

describe("honest fallback attribution", () => {
  it.each(["mock", "procedural-fallback", "offline-dictionary"])("marks %s output as not live AI", (provider) => {
    expect(isFallbackAttribution(undefined, provider)).toBe(true);
    const html = renderToStaticMarkup(React.createElement(FallbackAttributionPill, { provider }));
    expect(html).toContain("Not Live AI");
  });

  it("does not label a standard live provider as fallback unless failover occurred", () => {
    expect(renderToStaticMarkup(React.createElement(FallbackAttributionPill, { keySource: "byok", provider: "gemini" }))).toBe("");
    expect(renderToStaticMarkup(React.createElement(FallbackAttributionPill, { keySource: "server", provider: "gemini", fallbackUsed: true }))).toContain("AI Provider Fallback Used");
  });
});
