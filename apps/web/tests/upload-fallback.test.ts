import { describe, expect, it, vi } from "vitest";
import { uploadSourcePrepared, type PreparedUploadSource } from "@/lib/upload";

function uploadSource(sourceId: string, status: PreparedUploadSource["status"]): PreparedUploadSource {
  return {
    sourceId,
    kind: "UPLOAD",
    sourceKind: "VIDEO",
    status,
    platform: "Upload",
    title: "clip.mp4",
    url: "",
    durationSeconds: 12,
    bytes: status === "READY" ? 4 : null,
    totalBytes: 4,
    receivedBytes: status === "READY" ? 4 : 0,
    format: status === "READY" ? "mp4" : null,
  };
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("direct R2 upload fallback", () => {
  it("starts a fresh chunk session after direct PUT failure and reaches READY", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "/api/sources/upload/presign") {
        return jsonResponse({
          directUpload: true,
          source: uploadSource("src-presigned", "UPLOADING"),
          uploadUrl: "https://r2.example.test/signed-put",
          headers: { "Content-Type": "video/mp4" },
        });
      }
      if (url === "https://r2.example.test/signed-put") return jsonResponse({ error: "blocked" }, 403);
      if (url === "/api/sources/upload") {
        return jsonResponse({ source: uploadSource("src-fresh-chunk", "UPLOADING"), chunkSize: 1024 }, 201);
      }
      if (url.startsWith("/api/sources/upload/src-fresh-chunk?offset=")) {
        return jsonResponse({
          received: 4,
          status: "READY",
          source: uploadSource("src-fresh-chunk", "READY"),
        });
      }
      throw new Error(`Unexpected upload request: ${url}`);
    });

    const result = await uploadSourcePrepared({
      sourceMeta: { name: "clip.mp4", size: 4, lastModified: 1 },
      payload: new Blob([new Uint8Array([0, 0, 0, 0])], { type: "video/mp4" }),
      sourceKind: "VIDEO",
      getCsrfToken: async () => "csrf-test",
      fetchImpl: fetchImpl as typeof fetch,
      sleepImpl: async () => {},
    });

    expect(result.sourceId).toBe("src-fresh-chunk");
    expect(result.status).toBe("READY");
    const fallbackInit = calls.find((call) => call.url === "/api/sources/upload");
    expect(JSON.parse(String(fallbackInit?.init?.body))).toMatchObject({ forceNewSession: true });
    expect(calls.some((call) => call.url.includes("src-fresh-chunk?offset="))).toBe(true);
    expect(calls.some((call) => call.url.includes("src-presigned?offset="))).toBe(false);
    expect(calls.some((call) => call.url.includes("src-fresh-chunk") && call.init?.method === "PUT")).toBe(true);
  });

  it("matches the uploaded audio filename and content type to the encoded WebM payload", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const audioSource = { ...uploadSource("src-audio", "READY"), sourceKind: "AUDIO" as const, title: "clip.webm" };
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url === "/api/sources/upload/presign") return jsonResponse({
        directUpload: true,
        source: { ...audioSource, status: "UPLOADING", bytes: null, receivedBytes: 0 },
        uploadUrl: "https://r2.example.test/audio-put",
        headers: { "Content-Type": "audio/webm" },
      });
      if (url === "https://r2.example.test/audio-put") return new Response(null, { status: 200 });
      if (url === "/api/sources/upload/src-audio/complete") return jsonResponse({ source: audioSource });
      throw new Error(`Unexpected upload request: ${url}`);
    });

    const result = await uploadSourcePrepared({
      sourceMeta: { name: "clip.mp4", size: 4, lastModified: 1 },
      payload: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: "audio/webm;codecs=opus" }),
      sourceKind: "AUDIO",
      getCsrfToken: async () => "csrf-test",
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.sourceId).toBe("src-audio");
    const presignBody = JSON.parse(String(requests[0]?.init?.body));
    expect(presignBody).toMatchObject({ fileName: "clip.webm", contentType: "audio/webm" });
    const putRequest = requests.find((request) => request.url === "https://r2.example.test/audio-put");
    expect(new Headers(putRequest?.init?.headers).get("Content-Type")).toBe("audio/webm");
  });

  it("returns an already-READY init result without sending chunks", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/sources/upload/presign") return jsonResponse({ directUpload: false });
      if (url === "/api/sources/upload") {
        return jsonResponse({ source: uploadSource("src-ready", "READY"), chunkSize: 1024 }, 201);
      }
      throw new Error(`Unexpected upload request: ${url}`);
    });

    const result = await uploadSourcePrepared({
      sourceMeta: { name: "clip.mp4", size: 4, lastModified: 1 },
      payload: new Blob([new Uint8Array([0, 0, 0, 0])], { type: "video/mp4" }),
      sourceKind: "VIDEO",
      getCsrfToken: async () => "csrf-test",
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result.status).toBe("READY");
    expect(calls.some((url) => url.includes("?offset="))).toBe(false);
  });
});
