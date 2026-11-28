import { createHash, createHmac } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { hashPassword } from "@alice/core/passwords";
import { encodeRfc3986, resetStorageForTests } from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return { prisma: createMockPrisma() };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as uploadListGET, POST as uploadInitPOST } from "@/app/api/sources/upload/route";
import { POST as uploadPresignPOST } from "@/app/api/sources/upload/presign/route";
import {
  GET as uploadItemGET,
  PUT as uploadItemPUT,
} from "@/app/api/sources/upload/[sourceId]/route";
import { POST as uploadCompletePOST } from "@/app/api/sources/upload/[sourceId]/complete/route";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";
import { uploadSourcePrepared } from "@/lib/upload";

const CSRF = "0123456789abcdef0123456789abcdef";
const TEST_ACCESS_KEY = "test-r2-direct-access";
const TEST_SECRET_KEY = "test-r2-direct-secret-for-sigv4-only";
const TEST_BUCKET = "alice-direct-bucket";
const TEST_REGION = "auto";

type StoredObj = {
  body: Buffer;
  contentType: string;
  etag: string;
  lastModified: Date;
};

function buildFakeMp4(size: number): Uint8Array {
  const buf = new Uint8Array(size);
  buf[0] = 0x00;
  buf[1] = 0x00;
  buf[2] = 0x00;
  buf[3] = 0x18;
  buf[4] = 0x66; // f
  buf[5] = 0x74; // t
  buf[6] = 0x79; // y
  buf[7] = 0x70; // p
  buf[8] = 0x6d; // m
  buf[9] = 0x70; // p
  buf[10] = 0x34; // 4
  buf[11] = 0x32; // 2
  for (let i = 12; i < size; i += 1) buf[i] = i % 251;
  return buf;
}

function buildFakeWav(size: number): Uint8Array {
  const buf = new Uint8Array(size);
  // RIFF....WAVE
  buf[0] = 0x52;
  buf[1] = 0x49;
  buf[2] = 0x46;
  buf[3] = 0x46;
  buf[8] = 0x57;
  buf[9] = 0x41;
  buf[10] = 0x56;
  buf[11] = 0x45;
  for (let i = 12; i < size; i += 1) buf[i] = (i * 7) % 251;
  return buf;
}

function deriveSigningKey(secret: string, dateStamp: string, region: string): Buffer {
  const kDate = createHmac("sha256", `AWS4${secret}`).update(dateStamp).digest();
  const kRegion = createHmac("sha256", kDate).update(region).digest();
  const kService = createHmac("sha256", kRegion).update("s3").digest();
  return createHmac("sha256", kService).update("aws4_request").digest();
}

function verifySigV4Header(req: http.IncomingMessage, url: URL, body: Buffer): boolean {
  const auth = req.headers.authorization;
  if (!auth) return false;
  const m =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request,\s*SignedHeaders=([^,]+),\s*Signature=([0-9a-f]+)$/.exec(
      auth,
    );
  if (!m) return false;
  const [, ak, dateStamp, region, signedHeadersRaw, providedSig] = m;
  if (ak !== TEST_ACCESS_KEY || region !== TEST_REGION) return false;
  const amzDate = String(req.headers["x-amz-date"] ?? "");
  const payloadHash = String(req.headers["x-amz-content-sha256"] ?? "");
  if (!amzDate || !payloadHash) return false;
  if (payloadHash !== "UNSIGNED-PAYLOAD") {
    const actualHash = createHash("sha256").update(body).digest("hex");
    if (actualHash !== payloadHash) return false;
  }
  const signedHeaderNames = signedHeadersRaw!.split(";");
  const canonicalHeaders = signedHeaderNames
    .map((h) => `${h}:${String(req.headers[h] ?? "").trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const canonicalQuery = [...url.searchParams.entries()]
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonicalRequest = [
    req.method!.toUpperCase(),
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersRaw,
    payloadHash,
  ].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const expectedSig = createHmac("sha256", deriveSigningKey(TEST_SECRET_KEY, dateStamp!, region!))
    .update(stringToSign)
    .digest("hex");
  return expectedSig === providedSig;
}

function verifySigV4PresignedQuery(req: http.IncomingMessage, url: URL): boolean {
  const sig = url.searchParams.get("X-Amz-Signature");
  const cred = url.searchParams.get("X-Amz-Credential");
  const amzDate = url.searchParams.get("X-Amz-Date");
  const signedHeaders = url.searchParams.get("X-Amz-SignedHeaders");
  if (!sig || !cred || !amzDate || !signedHeaders) return false;
  const parts = cred.split("/");
  if (parts[0] !== TEST_ACCESS_KEY) return false;
  const dateStamp = parts[1]!;
  const region = parts[2]!;
  const scope = `${dateStamp}/${region}/s3/aws4_request`;

  const qp = [...url.searchParams.entries()]
    .filter(([k]) => k !== "X-Amz-Signature")
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");

  const canonicalRequest = [
    req.method!.toUpperCase(),
    url.pathname,
    qp,
    `host:${req.headers.host}\n`,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const expectedSig = createHmac("sha256", deriveSigningKey(TEST_SECRET_KEY, dateStamp, region))
    .update(stringToSign)
    .digest("hex");
  return expectedSig === sig;
}

async function createMockR2Server() {
  const objects = new Map<string, StoredObj>();
  let presignedPutCalls = 0;

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    const body = Buffer.concat(chunks);
    const fullUrl = new URL(req.url ?? "/", `http://${req.headers.host}`);

    const isPresigned = fullUrl.searchParams.has("X-Amz-Signature");
    const authOk = isPresigned
      ? verifySigV4PresignedQuery(req, fullUrl)
      : verifySigV4Header(req, fullUrl, body);
    if (!authOk) {
      res.writeHead(403, { "Content-Type": "application/xml" });
      res.end("<Error><Code>SignatureDoesNotMatch</Code></Error>");
      return;
    }

    const prefix = `/${encodeRfc3986(TEST_BUCKET)}`;
    if (!fullUrl.pathname.startsWith(prefix)) {
      res.writeHead(404);
      res.end();
      return;
    }

    const rawRel = fullUrl.pathname.slice(prefix.length).replace(/^\/+/, "");
    const key = rawRel
      .split("/")
      .filter(Boolean)
      .map((seg) => decodeURIComponent(seg))
      .join("/");

    if (req.method === "GET" && fullUrl.searchParams.get("list-type") === "2") {
      const listPrefix = fullUrl.searchParams.get("prefix") ?? "";
      const matching = [...objects.entries()].filter(([k]) =>
        listPrefix ? k.startsWith(listPrefix) : true,
      );
      const xmlItems = matching
        .map(
          ([k, obj]) =>
            `<Contents><Key>${k}</Key><LastModified>${obj.lastModified.toISOString()}</LastModified><ETag>"${obj.etag}"</ETag><Size>${obj.body.byteLength}</Size></Contents>`,
        )
        .join("");
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${xmlItems}</ListBucketResult>`);
      return;
    }

    if (req.method === "PUT" && req.headers["x-amz-copy-source"]) {
      const copyHeader = String(req.headers["x-amz-copy-source"]).replace(/^\/+/, "");
      const bucketPrefix = `${encodeRfc3986(TEST_BUCKET)}/`;
      const srcEncoded = copyHeader.startsWith(bucketPrefix)
        ? copyHeader.slice(bucketPrefix.length)
        : copyHeader;
      const srcKey = srcEncoded
        .split("/")
        .filter(Boolean)
        .map((seg) => decodeURIComponent(seg))
        .join("/");
      const srcObj = objects.get(srcKey);
      if (!srcObj) {
        res.writeHead(404);
        res.end();
        return;
      }
      objects.set(key, {
        body: Buffer.from(srcObj.body),
        contentType: String(req.headers["content-type"] ?? srcObj.contentType),
        etag: srcObj.etag,
        lastModified: new Date(),
      });
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end("<CopyObjectResult></CopyObjectResult>");
      return;
    }

    if (req.method === "PUT") {
      if (isPresigned) presignedPutCalls += 1;
      const etag = createHash("md5").update(body).digest("hex");
      objects.set(key, {
        body,
        contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
        etag,
        lastModified: new Date(),
      });
      res.writeHead(200, {
        ETag: `"${etag}"`,
        "Access-Control-Allow-Origin": "*",
      });
      res.end();
      return;
    }

    if (req.method === "HEAD") {
      const found = objects.get(key);
      if (!found) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Length": String(found.body.byteLength),
        "Content-Type": found.contentType,
        ETag: `"${found.etag}"`,
      });
      res.end();
      return;
    }

    if (req.method === "GET") {
      const found = objects.get(key);
      if (!found) {
        res.writeHead(404);
        res.end();
        return;
      }
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d+-\d*$/.test(rangeHeader)) {
        const total = found.body.byteLength;
        const [sRaw, eRaw] = rangeHeader.replace("bytes=", "").split("-");
        const start = Math.max(0, Number.parseInt(sRaw ?? "0", 10) || 0);
        const end = Math.min(total - 1, eRaw ? Number.parseInt(eRaw, 10) : total - 1);
        const slice = found.body.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Length": String(slice.byteLength),
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Type": found.contentType,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        "Content-Length": String(found.body.byteLength),
        "Content-Type": found.contentType,
      });
      res.end(found.body);
      return;
    }

    if (req.method === "DELETE") {
      objects.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(405);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    getPresignedPutCalls: () => presignedPutCalls,
    reset: () => {
      objects.clear();
      presignedPutCalls = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function mkSession(email: string, credits = 20) {
  const user = await mockPrisma.user.create({
    data: {
      email,
      passwordHash: await hashPassword("Password123!"),
      role: "USER",
      planId: "starter",
      credits,
    },
  });
  const sid = createHash("sha256").update(email + Math.random()).digest("hex");
  await mockPrisma.session.create({
    data: {
      id: sid,
      userId: user.id,
      ip: "127.0.0.1",
      userAgent: "vitest",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return { user, sid };
}

function makeDirectAndApiFetch(
  sid: string,
  r2Endpoint: string,
  opts?: { failDirectPutNetwork?: boolean },
) {
  const cookieHeader = `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`;
  let chunkPutCount = 0;
  const realFetch = globalThis.fetch;

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input.toString();
    if (rawUrl.startsWith(r2Endpoint)) {
      if (opts?.failDirectPutNetwork) {
        throw new TypeError("Failed to fetch (simulated CORS block)");
      }
      return realFetch(rawUrl, init);
    }

    const url = rawUrl.startsWith("http") ? rawUrl : `http://localhost:3000${rawUrl}`;
    const u = new URL(url);
    const headers = new Headers(init?.headers);
    headers.set("Cookie", cookieHeader);
    const req = new NextRequest(url, {
      method: init?.method ?? "GET",
      headers,
      body: init?.body as BodyInit | null | undefined,
    });

    if (u.pathname === "/api/sources/upload/presign") {
      return uploadPresignPOST(req);
    }
    if (u.pathname === "/api/sources/upload") {
      if ((init?.method ?? "GET").toUpperCase() === "POST") return uploadInitPOST(req);
      return uploadListGET(req);
    }

    const completeMatch = u.pathname.match(/^\/api\/sources\/upload\/([^/]+)\/complete$/);
    if (completeMatch) {
      const sourceId = decodeURIComponent(completeMatch[1]!);
      return uploadCompletePOST(req, { params: Promise.resolve({ sourceId }) });
    }

    const itemMatch = u.pathname.match(/^\/api\/sources\/upload\/([^/]+)$/);
    if (itemMatch) {
      const sourceId = decodeURIComponent(itemMatch[1]!);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET") return uploadItemGET(req, { params: Promise.resolve({ sourceId }) });
      if (method === "PUT") {
        chunkPutCount += 1;
        return uploadItemPUT(req, { params: Promise.resolve({ sourceId }) });
      }
    }

    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  return { fetchImpl, getChunkPutCount: () => chunkPutCount };
}

describe("Direct Browser-to-Cloudflare-R2 Presigned PUT Upload & Fallback", () => {
  let r2Server: Awaited<ReturnType<typeof createMockR2Server>>;
  let tmpStorage: string;
  const savedEnv = {
    STORAGE_DRIVER: process.env.STORAGE_DRIVER,
    STORAGE_ROOT: process.env.STORAGE_ROOT,
    R2_BUCKET: process.env.R2_BUCKET,
    R2_ENDPOINT: process.env.R2_ENDPOINT,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_REGION: process.env.R2_REGION,
    AI_MOCK: process.env.AI_MOCK,
  };

  function enableR2Env() {
    process.env.STORAGE_DRIVER = "r2";
    process.env.STORAGE_ROOT = tmpStorage;
    process.env.R2_BUCKET = TEST_BUCKET;
    process.env.R2_ENDPOINT = r2Server.endpoint;
    process.env.R2_ACCESS_KEY_ID = TEST_ACCESS_KEY;
    process.env.R2_SECRET_ACCESS_KEY = TEST_SECRET_KEY;
    process.env.R2_REGION = TEST_REGION;
    resetStorageForTests();
  }

  function enableLocalEnv() {
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_ROOT = tmpStorage;
    delete process.env.R2_BUCKET;
    delete process.env.R2_ENDPOINT;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    resetStorageForTests();
  }

  beforeAll(async () => {
    r2Server = await createMockR2Server();
  });

  beforeEach(async () => {
    mockPrisma.__reset();
    r2Server.reset();
    tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), "alice-r2-direct-"));
    process.env.AI_MOCK = "true";
    enableR2Env();
  });

  afterEach(async () => {
    if (tmpStorage) {
      await fs.rm(tmpStorage, { recursive: true, force: true }).catch(() => {});
    }
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetStorageForTests();
    await r2Server.close();
  });

  it("enforces auth, CSRF, MIME allowlist, file size, and duration limits on POST /api/sources/upload/presign", async () => {
    const { sid } = await mkSession("presign-val@example.com");

    // 1. Unauthenticated -> 401 (with CSRF cookie set so auth check triggers cleanly)
    const noAuth = await uploadPresignPOST(
      new NextRequest("http://localhost:3000/api/sources/upload/presign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ fileName: "clip.mp4", size: 1024, contentType: "video/mp4" }),
      }),
    );
    expect(noAuth.status).toBe(401);

    // 2. Missing CSRF -> 403
    const noCsrf = await uploadPresignPOST(
      new NextRequest("http://localhost:3000/api/sources/upload/presign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
        },
        body: JSON.stringify({ fileName: "clip.mp4", size: 1024, contentType: "video/mp4" }),
      }),
    );
    expect(noCsrf.status).toBe(403);

    // 3. Disallowed MIME -> 415 SOURCE_UNSUPPORTED
    const badMime = await uploadPresignPOST(
      new NextRequest("http://localhost:3000/api/sources/upload/presign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ fileName: "evil.html", size: 1024, contentType: "text/html" }),
      }),
    );
    expect(badMime.status).toBe(415);
    expect(((await badMime.json()) as { code: string }).code).toBe("SOURCE_UNSUPPORTED");

    // 4. Oversized upload -> 413 UPLOAD_SIZE_EXCEEDED
    const tooBig = await uploadPresignPOST(
      new NextRequest("http://localhost:3000/api/sources/upload/presign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({
          fileName: "huge.mp4",
          size: 2 * 1024 * 1024 * 1024,
          contentType: "video/mp4",
        }),
      }),
    );
    expect(tooBig.status).toBe(413);
    expect(((await tooBig.json()) as { code: string }).code).toBe("UPLOAD_SIZE_EXCEEDED");

    // 5. Duration exceeds plan limit (starter = 15 min) -> 402 PLAN_LIMIT_VIDEO_LENGTH
    const tooLong = await uploadPresignPOST(
      new NextRequest("http://localhost:3000/api/sources/upload/presign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({
          fileName: "long.mp4",
          size: 4096,
          contentType: "video/mp4",
          durationSeconds: 3600,
        }),
      }),
    );
    expect(tooLong.status).toBe(402);
    expect(((await tooLong.json()) as { code: string }).code).toBe("PLAN_LIMIT_VIDEO_LENGTH");
  });

  it("uploads video & extracted audio directly from browser to R2 via presigned PUT without touching server chunk endpoint", async () => {
    const { user, sid } = await mkSession("direct-r2@example.com", 30);
    const mp4Bytes = buildFakeMp4(32_768);
    const mp4Blob = new Blob([mp4Bytes], { type: "video/mp4" });
    const { fetchImpl, getChunkPutCount } = makeDirectAndApiFetch(sid, r2Server.endpoint);

    const readyVideo = await uploadSourcePrepared({
      sourceMeta: { name: "movie-direct.mp4", size: mp4Bytes.byteLength, lastModified: 1700000000000 },
      payload: mp4Blob,
      sourceKind: "VIDEO",
      durationSeconds: 120,
      fetchImpl,
      getCsrfToken: async () => CSRF,
    });

    expect(readyVideo.status).toBe("READY");
    expect(readyVideo.format).toBe("mp4");
    expect(readyVideo.bytes).toBe(mp4Bytes.byteLength);
    expect(getChunkPutCount()).toBe(0);
    expect(r2Server.getPresignedPutCalls()).toBe(1);
    expect(r2Server.objects.has(`sources/${user.id}/${readyVideo.sourceId}.mp4`)).toBe(true);

    // Preview streaming & job creation both work seamlessly off the direct-uploaded R2 object
    const previewRes = await uploadItemGET(
      new NextRequest(
        `http://localhost:3000/api/sources/upload/${readyVideo.sourceId}?preview=1`,
        {
          headers: {
            Cookie: `${SESSION_COOKIE}=${sid}`,
            Range: "bytes=0-15",
          },
        },
      ),
      { params: Promise.resolve({ sourceId: readyVideo.sourceId }) },
    );
    expect(previewRes.status).toBe(206);

    const jobRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({
          mode: "SUBTITLE",
          sourceKind: "VIDEO",
          sourceName: "movie-direct.mp4",
          sourceSize: mp4Bytes.byteLength,
          sourceSeconds: 120,
          preparedSourceId: readyVideo.sourceId,
          lang: "my",
        }),
      }),
    );
    expect(jobRes.status).toBe(201);

    // Also verifies client-extracted 16kHz mono WAV (audio-only path) uploads directly to R2 cleanly
    const wavBytes = buildFakeWav(8_192);
    const wavBlob = new Blob([wavBytes], { type: "audio/wav" });
    const readyAudio = await uploadSourcePrepared({
      sourceMeta: { name: "movie-audio-only.mp4", size: wavBytes.byteLength, lastModified: 1700000001000 },
      payload: wavBlob,
      sourceKind: "AUDIO",
      durationSeconds: 90,
      fetchImpl,
      getCsrfToken: async () => CSRF,
    });
    expect(readyAudio.status).toBe("READY");
    expect(readyAudio.sourceKind).toBe("AUDIO");
    expect(readyAudio.format).toBe("wav");
    expect(r2Server.getPresignedPutCalls()).toBe(2);
    expect(getChunkPutCount()).toBe(0);
  });

  it("rejects spoofed bytes and cross-user IDOR completion in POST /api/sources/upload/[sourceId]/complete", async () => {
    const userA = await mkSession("r2-idor-a@example.com");
    const userB = await mkSession("r2-idor-b@example.com");

    const spoofedBytes = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    const { fetchImpl } = makeDirectAndApiFetch(userA.sid, r2Server.endpoint);

    // Spoofed file claiming video/mp4 MIME uploads to R2, then /complete inspects 64B header & rejects!
    await expect(
      uploadSourcePrepared({
        sourceMeta: { name: "spoofed.mp4", size: spoofedBytes.byteLength, lastModified: 1700000002000 },
        payload: new Blob([spoofedBytes], { type: "video/mp4" }),
        sourceKind: "VIDEO",
        fetchImpl,
        getCsrfToken: async () => CSRF,
      }),
    ).rejects.toMatchObject({
      name: "UploadClientError",
      code: "SOURCE_UNSUPPORTED",
    });

    // Spoofed object must also have been deleted from R2
    const remainingMedia = [...r2Server.objects.keys()].filter((k) => k.endsWith(".mp4"));
    expect(remainingMedia).toHaveLength(0);

    // IDOR check: User B cannot call /complete on User A's presigned source
    const presignRes = await uploadPresignPOST(
      new NextRequest("http://localhost:3000/api/sources/upload/presign", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE}=${userA.sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
        body: JSON.stringify({ fileName: "owned.mp4", size: 2048, contentType: "video/mp4" }),
      }),
    );
    expect(presignRes.status).toBe(200);
    const { source } = (await presignRes.json()) as { source: { sourceId: string } };

    const idorComplete = await uploadCompletePOST(
      new NextRequest(`http://localhost:3000/api/sources/upload/${source.sourceId}/complete`, {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE}=${userB.sid}; ${CSRF_COOKIE}=${CSRF}`,
          [CSRF_HEADER]: CSRF,
        },
      }),
      { params: Promise.resolve({ sourceId: source.sourceId }) },
    );
    expect(idorComplete.status).toBe(404);
  });

  it("falls back cleanly to chunked server upload when STORAGE_DRIVER=local or direct R2 PUT hits CORS/network block", async () => {
    const { sid } = await mkSession("fallback@example.com");
    const mp4Bytes = buildFakeMp4(16_384);

    // 1. Local driver -> /presign returns directUpload=false -> chunked PUT succeeds
    enableLocalEnv();
    const localFetch = makeDirectAndApiFetch(sid, r2Server.endpoint);
    const localResult = await uploadSourcePrepared({
      sourceMeta: { name: "local-fallback.mp4", size: mp4Bytes.byteLength, lastModified: 1700000003000 },
      payload: new Blob([mp4Bytes], { type: "video/mp4" }),
      sourceKind: "VIDEO",
      fetchImpl: localFetch.fetchImpl,
      getCsrfToken: async () => CSRF,
    });
    expect(localResult.status).toBe("READY");
    expect(localResult.format).toBe("mp4");
    expect(localFetch.getChunkPutCount()).toBeGreaterThan(0);

    // 2. R2 active, but direct browser PUT throws network/CORS error -> falls back cleanly to chunked server upload
    enableR2Env();
    const corsBlockedFetch = makeDirectAndApiFetch(sid, r2Server.endpoint, {
      failDirectPutNetwork: true,
    });
    const corsFallbackResult = await uploadSourcePrepared({
      sourceMeta: { name: "cors-fallback.mp4", size: mp4Bytes.byteLength, lastModified: 1700000004000 },
      payload: new Blob([mp4Bytes], { type: "video/mp4" }),
      sourceKind: "VIDEO",
      fetchImpl: corsBlockedFetch.fetchImpl,
      getCsrfToken: async () => CSRF,
    });
    expect(corsFallbackResult.status).toBe("READY");
    expect(corsFallbackResult.format).toBe("mp4");
    expect(corsFallbackResult.bytes).toBe(mp4Bytes.byteLength);
    expect(corsBlockedFetch.getChunkPutCount()).toBeGreaterThan(0);
    expect(r2Server.getPresignedPutCalls()).toBe(0);
  });
});
