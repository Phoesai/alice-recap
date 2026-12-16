import { afterEach, describe, expect, it, vi } from "vitest";
import { R2Client } from "../src/r2-client";

describe("R2 in-memory read guard", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("refuses hundred-megabyte object reads before buffering and points callers to streaming APIs", async () => {
    const cancel = vi.fn(async () => undefined);
    const body = new ReadableStream<Uint8Array>({ cancel });
    globalThis.fetch = vi.fn(async () => new Response(body, {
      status: 200,
      headers: { "content-length": String(100 * 1024 * 1024) },
    })) as typeof fetch;

    const client = new R2Client({
      bucket: "test",
      endpoint: "https://r2.example.test",
      accessKeyId: "test-access",
      secretAccessKey: "test-secret",
      region: "auto",
    });

    await expect(client.getObject("jobs/large/source.mp4"))
      .rejects.toThrow(/too large to buffer.*downloadToFile or getObjectStream/i);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
