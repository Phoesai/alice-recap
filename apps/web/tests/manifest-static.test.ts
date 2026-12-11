import { describe, expect, it } from "vitest";
import manifest, { dynamic } from "@/app/manifest";

describe("static PWA manifest", () => {
  it("is statically rendered with valid app metadata and no request-derived values", () => {
    expect(dynamic).toBe("force-static");
    const value = manifest();
    expect(value).toMatchObject({
      id: "/",
      name: "ALICE Recap",
      short_name: "ALICE",
      start_url: "/hub",
      scope: "/",
      display: "standalone",
    });
    expect(value.icons?.map((icon) => icon.src)).toContain("/icon.svg");
  });
});
