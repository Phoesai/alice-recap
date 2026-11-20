import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import my from "../i18n/my.json";
import th from "../i18n/th.json";
import { ERROR_STATUS } from "../src/errors";

type LocaleDict = Record<string, unknown> & { errors: Record<string, string> };

describe("i18n 3-locale parity & error mapping (Q18 / §16.1)", () => {
  const dicts: Array<[string, LocaleDict]> = [
    ["en", en as LocaleDict],
    ["my", my as LocaleDict],
    ["th", th as LocaleDict],
  ];

  it("keeps identical top-level and error keys across en, my, and th with non-empty values", () => {
    const baseTopKeys = Object.keys(en).sort();
    const baseErrKeys = Object.keys((en as LocaleDict).errors).sort();

    for (const [name, dict] of dicts) {
      expect(Object.keys(dict).sort(), `${name} top-level keys`).toEqual(baseTopKeys);
      expect(Object.keys(dict.errors).sort(), `${name} error keys`).toEqual(baseErrKeys);

      for (const k of baseTopKeys) {
        if (k === "errors") continue;
        const val = dict[k];
        expect(typeof val, `${name}.${k}`).toBe("string");
        expect((val as string).trim().length, `${name}.${k} non-empty`).toBeGreaterThan(0);
      }

      for (const errCode of Object.keys(ERROR_STATUS)) {
        expect(typeof dict.errors[errCode], `${name}.errors.${errCode}`).toBe("string");
        expect(dict.errors[errCode]!.trim().length).toBeGreaterThan(0);
      }
    }
  });
});
