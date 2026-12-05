import { describe, expect, it } from "vitest";
import { GET, OPTIONS } from "../app/api/worker/local-health/route";

describe("GET /api/worker/local-health", () => {
  it("returns 200 with CORS headers and capability booleans", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("GET");

    const body = (await res.json()) as {
      ok: boolean;
      mode: string;
      hostname: string;
      hasYtDlp: boolean;
      hasFfmpeg: boolean;
      hasGpuNvenc: boolean;
    };

    expect(body.ok).toBe(true);
    expect(["cloud", "local-pc"]).toContain(body.mode);
    expect(typeof body.hostname).toBe("string");
    expect(typeof body.hasYtDlp).toBe("boolean");
    expect(typeof body.hasFfmpeg).toBe("boolean");
    expect(typeof body.hasGpuNvenc).toBe("boolean");
  });

  it("handles OPTIONS preflight with 204 and CORS headers", async () => {
    const res = await OPTIONS();
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});
