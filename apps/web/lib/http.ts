import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { ApiError, toApiErrorBody } from "@alice/core/errors";

export function jsonError(
  err: unknown,
  requestId?: string,
  opts?: { includeSafeDetail?: boolean },
): NextResponse {
  if (err instanceof ZodError) {
    const apiErr = new ApiError("VALIDATION_FAILED", "Please check the information you entered.", {
      issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
    return NextResponse.json(apiErr.toBody(), {
      status: apiErr.status,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const { body, status } = toApiErrorBody(err);
  const message = err instanceof Error ? err.message : String(err ?? "unknown");
  if (status >= 500) {
    console.error("[api:error]", {
      requestId: requestId ?? null,
      code: body.code,
      name: err instanceof Error ? err.name : "UnknownError",
      message,
      stack: err instanceof Error ? err.stack : undefined,
    });
  }

  const responseBody =
    opts?.includeSafeDetail && status === 500 && body.code === "INTERNAL"
      ? {
          ...body,
          detail: `${err instanceof Error ? err.name : "UnknownError"}: ${message}`
            .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[database-url]")
            .replace(/((?:password|secret|token)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]")
            .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
            .slice(0, 300),
        }
      : body;

  return NextResponse.json(responseBody, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function parseJson<T>(request: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ApiError("VALIDATION_FAILED", "Invalid JSON body.");
  }
  return schema.parse(raw);
}
