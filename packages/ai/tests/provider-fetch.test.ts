import { describe, expect, it } from "vitest";
import { fetchWithProviderTimeout } from "../src/provider-fetch";

describe("AI provider fetch timeout", () => {
  it("turns a slow provider fetch into a timeout error", async () => {
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        }, { once: true });
      });

    await expect(fetchWithProviderTimeout(slowFetch, "https://provider.invalid", {}, 250)).rejects.toMatchObject({
      name: "ProviderTimeoutError",
    });
  });

  it("preserves a caller abort instead of treating it as a provider timeout", async () => {
    const controller = new AbortController();
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        }, { once: true });
      });
    const pending = fetchWithProviderTimeout(
      slowFetch,
      "https://provider.invalid",
      { signal: controller.signal },
      1000,
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
