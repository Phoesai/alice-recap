import { describe, expect, it, vi } from "vitest";
import { resolveViaCobalt } from "@/lib/pure-http-resolver";

describe("Cobalt pure-HTTP resolver", () => {
  it("resolves a safe direct media URL and preserves metadata", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          url: "https://cdn.example.test/video.mp4",
          title: "A test video",
          duration: 42,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const resolved = await resolveViaCobalt({
      url: "https://youtube.com/watch?v=abcdefghijk",
      apiUrl: "https://resolver.example.test/",
      fetchImpl,
    });

    expect(resolved).toMatchObject({
      streamUrl: "https://cdn.example.test/video.mp4",
      title: "A test video",
      durationSeconds: 42,
      source: "cobalt",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://resolver.example.test",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("rejects unsafe resolver endpoints and unsafe returned URLs", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(
      resolveViaCobalt({ url: "https://youtube.com/watch?v=abcdefghijk", apiUrl: "http://127.0.0.1:3000", fetchImpl }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();

    fetchImpl.mockResolvedValue(
      new Response(JSON.stringify({ url: "ftp://cdn.example.test/private" }), { status: 200 }),
    );
    await expect(
      resolveViaCobalt({ url: "https://youtube.com/watch?v=abcdefghijk", apiUrl: "https://resolver.example.test", fetchImpl }),
    ).resolves.toBeNull();
  });
});
