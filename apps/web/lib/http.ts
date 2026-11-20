import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { ApiError, toApiErrorBody } from "@alice/core/errors";

export function jsonError(err: unknown, requestId?: string): NextResponse {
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
  if (status >= 500) {
    console.error("[api:error]", {
      requestId: requestId ?? null,
      code: body.code,
      message: err instanceof Error ? err.message : "unknown",
    });
  }
  return NextResponse.json(body, {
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
