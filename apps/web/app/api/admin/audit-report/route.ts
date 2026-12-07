import { readFile } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

const REPORT_FILENAME = "ALICE_Recap_Critical_Audit_Report.md";
const REPORT_SOURCE = "CRITICAL_HONEST_AUDIT_REPORT.md";

async function readAuditReport(): Promise<string> {
  const candidates = [
    path.resolve(process.cwd(), "docs", REPORT_SOURCE),
    path.resolve(process.cwd(), "../../docs", REPORT_SOURCE),
  ];

  for (const candidate of candidates) {
    try {
      return await readFile(candidate, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  throw new Error("Critical audit report file is missing from the deployment.");
}

export async function GET(request: NextRequest) {
  try {
    await requireAdmin(request);
    const report = await readAuditReport();
    return new Response(report, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${REPORT_FILENAME}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return jsonError(error);
  }
}
