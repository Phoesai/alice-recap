import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { ApiError, ERROR_CODES, ERROR_STATUS, isErrorCode, toApiErrorBody } from "../src/errors.js";

describe("error contract", () => {
  it("has a status for every code", () => {
    for (const code of ERROR_CODES) expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
  });
  it("has a translation for every code in every locale", () => {
    for (const locale of ["my", "en"]) {
      const dict = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), (process.cwd().endsWith("core") ? "i18n" : "packages/core/i18n") + "", `${locale}.json`), "utf8"),
      ) as { errors: Record<string, string> };
      for (const code of ERROR_CODES) {
        expect(dict.errors[code], `${locale}:${code}`).toBeTruthy();
      }
    }
  });
  it("serialises ApiError into the wire envelope", () => {
    const err = new ApiError("INSUFFICIENT_CREDITS", "not enough", { need: 10, have: 5 });
    const { body, status } = toApiErrorBody(err);
    expect(status).toBe(402);
    expect(body).toEqual({ error: "not enough", code: "INSUFFICIENT_CREDITS", details: { need: 10, have: 5 } });
  });
  it("never leaks internals for unknown errors", () => {
    const { body, status } = toApiErrorBody(new Error("db password is alice"));
    expect(status).toBe(500);
    expect(body).toEqual({ error: "Something went wrong.", code: "INTERNAL" });
  });
  it("validates codes", () => {
    expect(isErrorCode("MAINTENANCE")).toBe(true);
    expect(isErrorCode("NOT_A_CODE")).toBe(false);
  });
});
