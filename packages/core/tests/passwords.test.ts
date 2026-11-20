import { describe, expect, it } from "vitest";
import { hashPassword, needsRehash, verifyPassword } from "../src/passwords.js";

describe("password hashing", () => {
  it("hashes and verifies matching and non-matching passwords", async () => {
    const hash = await hashPassword("ChangeMe123!");
    expect(hash).not.toContain("ChangeMe123!");
    expect(await verifyPassword(hash, "ChangeMe123!")).toBe(true);
    expect(await verifyPassword(hash, "wrong-password")).toBe(false);
    expect(await verifyPassword("malformed", "ChangeMe123!")).toBe(false);
  });

  it("marks scrypt fallback hashes for upgrade when argon2 becomes available", async () => {
    const hash = await hashPassword("secret1234");
    expect(needsRehash(hash)).toBe(hash.startsWith("scrypt$1$"));
  });
});
