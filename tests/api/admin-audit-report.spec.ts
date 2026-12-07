import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";

const { requireAdmin } = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireAdmin }));

import { GET } from "@/app/api/admin/audit-report/route";

describe("GET /api/admin/audit-report", () => {
  beforeEach(() => {
    requireAdmin.mockReset();
  });

  it("requires admin authorization", async () => {
    requireAdmin.mockRejectedValue(new ApiError("FORBIDDEN", "Admin access required."));
    const response = await GET(new NextRequest("http://localhost:3000/api/admin/audit-report"));
    expect(response.status).toBe(403);
    expect(requireAdmin).toHaveBeenCalledTimes(1);
  });

  it("returns the Markdown audit as a private attachment for an admin", async () => {
    requireAdmin.mockResolvedValue({ user: { id: "admin-1", role: "ADMIN" } });
    const response = await GET(new NextRequest("http://localhost:3000/api/admin/audit-report"));
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="ALICE_Recap_Critical_Audit_Report.md"',
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(body).toContain("## 1. Executive Verdict");
    expect(body).toContain("## 5. Concrete Fix Roadmap");
  });
});
