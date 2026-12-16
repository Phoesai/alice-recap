/**
 * ALICE Recap — single source of truth for API error codes (plan §7.2, N10).
 * The frontend translates every code via i18n `errors.<CODE>`.
 */
export const ERROR_CODES = [
  // auth
  "AUTH_REQUIRED",
  "AUTH_INVALID",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "RATE_LIMITED",
  "EMAIL_TAKEN",
  "WEAK_PASSWORD",
  "INVALID_CREDENTIALS",
  "ACCOUNT_BANNED",
  "LICENSE_REQUIRED",
  "LICENSE_EXPIRED",
  "DEVICE_LIMIT_REACHED",
  "BYOK_INVALID",
  "BYOK_QUOTA",
  "BYOK_LOCAL_ONLY",
  // credit / plan
  "INSUFFICIENT_CREDITS",
  "PLAN_LIMIT_VIDEO_LENGTH",
  "DAILY_LIMIT_REACHED",
  "PREP_QUOTA_EXCEEDED",
  "TOO_MANY_JOBS",
  "PLAN_MANUAL_ONLY",
  // upload
  "UPLOAD_SIZE_EXCEEDED",
  "UPLOAD_OFFSET_CONFLICT",
  "UPLOAD_INCOMPLETE",
  "UPLOAD_EMPTY_CHUNK",
  // job
  "JOB_NOT_FOUND",
  "JOB_NOT_READY",
  "JOB_CANCELLED",
  "JOB_EXPIRED",
  "RERENDER_UNAVAILABLE",
  // source
  "SOURCE_UNSUPPORTED",
  "SOURCE_FILE_MISSING",
  "SOURCE_TOO_LONG",
  "SOURCE_NO_AUDIO",
  "LINK_UNREACHABLE",
  "LINK_IP_BLOCKED",
  "CLOUD_IP_BLOCKED",
  // ai
  "STT_FAILED",
  "KEY_INVALID_GROQ",
  "KEY_INVALID_ASSEMBLYAI",
  "TRANSLATE_UNREACHABLE",
  "GEMINI_KEY_NEEDED",
  "RATE_LIMITED_PROVIDER",
  "TTS_FAILED",
  // render
  "RENDER_FAILED",
  "RENDER_UNSUPPORTED_BROWSER",
  "RENDER_OOM",
  // payments
  "PAYMENTS_DISABLED",
  "ORDER_NOT_FOUND",
  "ORDER_ALREADY_RESOLVED",
  "PROOF_REQUIRED",
  // misc
  "MAINTENANCE",
  "INTERNAL",
  "NOT_IMPLEMENTED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}

/** Default HTTP status per code — routes use this unless they need a specific one. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  AUTH_REQUIRED: 401,
  AUTH_INVALID: 403,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION_FAILED: 400,
  RATE_LIMITED: 429,
  EMAIL_TAKEN: 409,
  WEAK_PASSWORD: 400,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_BANNED: 403,
  LICENSE_REQUIRED: 403,
  LICENSE_EXPIRED: 403,
  DEVICE_LIMIT_REACHED: 403,
  BYOK_INVALID: 401,
  BYOK_QUOTA: 429,
  BYOK_LOCAL_ONLY: 410,
  INSUFFICIENT_CREDITS: 402,
  PLAN_LIMIT_VIDEO_LENGTH: 402,
  DAILY_LIMIT_REACHED: 429,
  PREP_QUOTA_EXCEEDED: 429,
  TOO_MANY_JOBS: 429,
  PLAN_MANUAL_ONLY: 402,
  UPLOAD_SIZE_EXCEEDED: 413,
  UPLOAD_OFFSET_CONFLICT: 409,
  UPLOAD_INCOMPLETE: 400,
  UPLOAD_EMPTY_CHUNK: 400,
  JOB_NOT_FOUND: 404,
  JOB_NOT_READY: 409,
  JOB_CANCELLED: 409,
  JOB_EXPIRED: 410,
  RERENDER_UNAVAILABLE: 409,
  SOURCE_UNSUPPORTED: 415,
  SOURCE_FILE_MISSING: 410,
  SOURCE_TOO_LONG: 400,
  SOURCE_NO_AUDIO: 422,
  LINK_UNREACHABLE: 422,
  LINK_IP_BLOCKED: 422,
  CLOUD_IP_BLOCKED: 422,
  STT_FAILED: 502,
  KEY_INVALID_GROQ: 400,
  KEY_INVALID_ASSEMBLYAI: 400,
  TRANSLATE_UNREACHABLE: 502,
  GEMINI_KEY_NEEDED: 400,
  RATE_LIMITED_PROVIDER: 503,
  TTS_FAILED: 502,
  RENDER_FAILED: 500,
  RENDER_UNSUPPORTED_BROWSER: 415,
  RENDER_OOM: 507,
  PAYMENTS_DISABLED: 503,
  ORDER_NOT_FOUND: 404,
  ORDER_ALREADY_RESOLVED: 409,
  PROOF_REQUIRED: 400,
  MAINTENANCE: 503,
  INTERNAL: 500,
  NOT_IMPLEMENTED: 501,
};

/** Error envelope (plan §7.1 / N10). */
export type ApiErrorBody = {
  error: string;
  code: ErrorCode;
  details?: Record<string, unknown>;
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "ApiError";
    this.code = code;
    this.status = ERROR_STATUS[code];
    if (details) this.details = details;
  }

  toBody(): ApiErrorBody {
    return this.details
      ? { error: this.message, code: this.code, details: this.details }
      : { error: this.message, code: this.code };
  }
}

/** Normalises anything thrown in a route into the wire format. */
export function toApiErrorBody(err: unknown): { body: ApiErrorBody; status: number } {
  if (err instanceof ApiError) {
    return { body: err.toBody(), status: err.status };
  }
  return {
    body: { error: "Something went wrong.", code: "INTERNAL" },
    status: 500,
  };
}
