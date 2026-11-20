import { describe, expect, it } from "vitest";
import { decryptApiKey, encryptApiKey, maskApiKeyLast4 } from "@alice/core/crypto";

describe("@alice/core/crypto (BYOK AES-256-GCM)", () => {
  it("encrypts and decrypts BYOK keys cleanly without leaking plaintext", () => {
    const secret = "test-encryption-key-32-bytes-minimum";
    const plain = "gsk_exampleUserKey9876543210";

    const { cipherText, last4 } = encryptApiKey(plain, secret);
    expect(last4).toBe("3210");
    expect(cipherText.startsWith("v1:")).toBe(true);
    expect(cipherText).not.toContain(plain);
    expect(decryptApiKey(cipherText, secret)).toBe(plain);
    expect(maskApiKeyLast4("ab")).toBe("**ab");
  });

  it("rejects wrong encryption secret or tampered ciphertext", () => {
    const { cipherText } = encryptApiKey("AIzaSyTestUserKey1234567890", "secret-A");
    expect(() => decryptApiKey(cipherText, "secret-B")).toThrow();

    const tampered = cipherText.slice(0, -2) + "AA";
    expect(() => decryptApiKey(tampered, "secret-A")).toThrow();
  });
});
