import { createHash, createHmac } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DEFAULT_LOOK } from "@alice/core/look";
import { hashPassword } from "@alice/core/passwords";
import {
  clearTempStorageCache,
  encodeRfc3986,
  encodeRfc3986Path,
  getActiveStorageDriver,
  getStorageConfig,
  R2Client,
  resetStorageForTests,
  resolveStorageRoot,
  runJobPipeline,
  runRetentionSweep,
  storage,
} from "@alice/pipeline";
import type { MockPrisma } from "../helpers/mock-db";

vi.mock("@alice/db", async () => {
  const { createMockPrisma } = await import("../helpers/mock-db");
  return {
    prisma: createMockPrisma(),
    getRuntimeEnvValue: async (name: string) => process.env[name],
  };
});

import { prisma } from "@alice/db";
const mockPrisma = prisma as unknown as MockPrisma;

import { GET as healthGET } from "@/app/api/health/route";
import { POST as jobsPOST } from "@/app/api/jobs/route";
import { GET as downloadUrlGET } from "@/app/api/jobs/[id]/download-url/route";
import { GET as downloadGET } from "@/app/api/jobs/[id]/download/route";
import { GET as sourceUrlGET } from "@/app/api/jobs/[id]/source-url/route";
import { GET as sourceMediaGET } from "@/app/api/jobs/[id]/source-media/route";
import { POST as browserUploadPOST } from "@/app/api/jobs/[id]/browser-render/upload/route";
import { POST as browserCompletePOST } from "@/app/api/jobs/[id]/browser-render/complete/route";
import { POST as condensePOST } from "@/app/api/jobs/[id]/condense/route";
import { POST as rerenderPOST } from "@/app/api/jobs/[id]/rerender/route";
import { POST as reviewPOST } from "@/app/api/jobs/[id]/review/route";
import { GET as posterGET, POST as posterPOST } from "@/app/api/look/poster/route";
import { POST as cookiesPOST } from "@/app/api/sources/cookies/route";
import { GET as linkGET } from "@/app/api/sources/link/[sourceId]/route";
import { POST as linkCreatePOST } from "@/app/api/sources/link/route";
import { GET as prepGET, POST as prepPOST } from "@/app/api/sources/[sourceId]/prepare/route";
import { POST as uploadInitPOST } from "@/app/api/sources/upload/route";
import { GET as uploadItemGET, PUT as uploadItemPUT } from "@/app/api/sources/upload/[sourceId]/route";
import { readUserSourceCookies } from "@/lib/source-cookies";
import { __resetSourcePrepGuardsForTests } from "@/lib/source-prep";
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from "@/lib/session";

const CSRF = "feedfacecafebeef0011223344556677";
const TEST_ACCESS_KEY = "test-r2-access-key";
const TEST_SECRET_KEY = "test-r2-super-secret-key-for-sigv4-only";
const TEST_BUCKET = "alice-test-bucket";
const TEST_REGION = "auto";

type StoredObj = {
  body: Buffer;
  contentType: string;
  etag: string;
  lastModified: Date;
};

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function deriveSigningKey(secret: string, dateStamp: string, region: string): Buffer {
  const kDate = createHmac("sha256", `AWS4${secret}`).update(dateStamp).digest();
  const kRegion = createHmac("sha256", kDate).update(region).digest();
  const kService = createHmac("sha256", kRegion).update("s3").digest();
  return createHmac("sha256", kService).update("aws4_request").digest();
}

function verifySigV4Header(
  req: http.IncomingMessage,
  url: URL,
  body: Buffer,
): boolean {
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
  const multipartUploads = new Map<
    string,
    { key: string; contentType: string; parts: Map<number, { buf: Buffer; etag: string }> }
  >();

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    const body = Buffer.concat(chunks);
    const fullUrl = new URL(req.url ?? "/", `http://${req.headers.host}`);

    const authOk = fullUrl.searchParams.has("X-Amz-Signature")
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

    // ListObjectsV2
    if (req.method === "GET" && fullUrl.searchParams.get("list-type") === "2") {
      const listPrefix = fullUrl.searchParams.get("prefix") ?? "";
      const maxKeys = Number.parseInt(fullUrl.searchParams.get("max-keys") ?? "1000", 10) || 1000;
      const matching = [...objects.entries()]
        .filter(([k]) => (!listPrefix ? true : k.startsWith(listPrefix)))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, maxKeys);
      const xmlItems = matching
        .map(
          ([k, obj]) =>
            `<Contents><Key>${escapeXml(k)}</Key><LastModified>${obj.lastModified.toISOString()}</LastModified><ETag>"${obj.etag}"</ETag><Size>${obj.body.byteLength}</Size></Contents>`,
        )
        .join("");
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${xmlItems}</ListBucketResult>`,
      );
      return;
    }

    // CreateMultipartUpload
    if (req.method === "POST" && fullUrl.searchParams.has("uploads")) {
      const uploadId = `mp_${Math.random().toString(36).slice(2, 12)}`;
      multipartUploads.set(uploadId, {
        key,
        contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
        parts: new Map(),
      });
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(`<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
      return;
    }

    // CompleteMultipartUpload
    if (req.method === "POST" && fullUrl.searchParams.has("uploadId")) {
      const uploadId = fullUrl.searchParams.get("uploadId")!;
      const session = multipartUploads.get(uploadId);
      if (!session || session.key !== key) {
        res.writeHead(404);
        res.end();
        return;
      }
      const ordered = [...session.parts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, p]) => p.buf);
      const combined = Buffer.concat(ordered);
      const etag = createHash("md5").update(combined).digest("hex");
      objects.set(key, {
        body: combined,
        contentType: session.contentType,
        etag,
        lastModified: new Date(),
      });
      multipartUploads.delete(uploadId);
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(`<CompleteMultipartUploadResult><ETag>"${etag}"</ETag></CompleteMultipartUploadResult>`);
      return;
    }

    // UploadPart
    if (req.method === "PUT" && fullUrl.searchParams.has("uploadId")) {
      const uploadId = fullUrl.searchParams.get("uploadId")!;
      const partNumber = Number.parseInt(fullUrl.searchParams.get("partNumber") ?? "0", 10);
      const session = multipartUploads.get(uploadId);
      if (!session || partNumber < 1) {
        res.writeHead(404);
        res.end();
        return;
      }
      const etag = createHash("md5").update(body).digest("hex");
      session.parts.set(partNumber, { buf: body, etag });
      res.writeHead(200, { ETag: `"${etag}"` });
      res.end();
      return;
    }

    // AbortMultipartUpload
    if (req.method === "DELETE" && fullUrl.searchParams.has("uploadId")) {
      multipartUploads.delete(fullUrl.searchParams.get("uploadId")!);
      res.writeHead(204);
      res.end();
      return;
    }

    // CopyObject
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

    // PutObject
    if (req.method === "PUT") {
      const etag = createHash("md5").update(body).digest("hex");
      objects.set(key, {
        body,
        contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
        etag,
        lastModified: new Date(),
      });
      res.writeHead(200, { ETag: `"${etag}"` });
      res.end();
      return;
    }

    // HeadObject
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
        "Last-Modified": found.lastModified.toUTCString(),
      });
      res.end();
      return;
    }

    // GetObject (+ Range)
    if (req.method === "GET") {
      const found = objects.get(key);
      if (!found) {
        res.writeHead(404);
        res.end();
        return;
      }
      const extraHeaders: Record<string, string> = {};
      const disp = fullUrl.searchParams.get("response-content-disposition");
      if (disp) extraHeaders["Content-Disposition"] = disp;
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d+-\d*$/.test(rangeHeader)) {
        const total = found.body.byteLength;
        const [sRaw, eRaw] = rangeHeader.replace("bytes=", "").split("-");
        const start = Math.max(0, Number.parseInt(sRaw ?? "0", 10) || 0);
        const end = Math.min(
          total - 1,
          eRaw ? Number.parseInt(eRaw, 10) : total - 1,
        );
        const slice = found.body.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Length": String(slice.byteLength),
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Type": found.contentType,
          ETag: `"${found.etag}"`,
          ...extraHeaders,
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        "Content-Length": String(found.body.byteLength),
        "Content-Type": found.contentType,
        ETag: `"${found.etag}"`,
        "Last-Modified": found.lastModified.toUTCString(),
        ...extraHeaders,
      });
      res.end(found.body);
      return;
    }

    // DeleteObject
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
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function buildFakeMp4(size: number, seed = 11): Buffer {
  const buf = Buffer.alloc(size);
  buf[0] = 0x00;
  buf[1] = 0x00;
  buf[2] = 0x00;
  buf[3] = 0x18;
  buf.write("ftypmp42", 4, "ascii");
  for (let i = 12; i < size; i += 1) {
    buf[i] = (i * 17 + seed) % 251;
  }
  return buf;
}

function buildValidJpeg(): Buffer {
  return Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ]);
}

async function wipeContainerLocalDisk(): Promise<void> {
  await fs.rm(resolveStorageRoot(), { recursive: true, force: true }).catch(() => {});
  await clearTempStorageCache();
}

describe("Cloudflare R2 / S3 Object Storage Persistence & Disk-Wipe Survival", () => {
  let mockR2: Awaited<ReturnType<typeof createMockR2Server>>;
  let tempStorageRoot = "";
  let savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    mockR2 = await createMockR2Server();
    tempStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alice-r2-test-root-"));
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetStorageForTests();
    await mockR2.close();
    await fs.rm(tempStorageRoot, { recursive: true, force: true }).catch(() => {});
    await clearTempStorageCache();
  });

  beforeEach(async () => {
    mockPrisma.__reset();
    __resetSourcePrepGuardsForTests();
    mockR2.objects.clear();
    savedEnv = {
      STORAGE_DRIVER: process.env.STORAGE_DRIVER,
      STORAGE_ROOT: process.env.STORAGE_ROOT,
      R2_BUCKET: process.env.R2_BUCKET,
      R2_ENDPOINT: process.env.R2_ENDPOINT,
      R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
      R2_REGION: process.env.R2_REGION,
      R2_KEY_PREFIX: process.env.R2_KEY_PREFIX,
      AI_MOCK: process.env.AI_MOCK,
    };
    process.env.STORAGE_ROOT = tempStorageRoot;
    process.env.AI_MOCK = "true";
    process.env.STORAGE_DRIVER = "auto";
    process.env.R2_BUCKET = TEST_BUCKET;
    process.env.R2_ENDPOINT = mockR2.endpoint;
    process.env.R2_ACCESS_KEY_ID = TEST_ACCESS_KEY;
    process.env.R2_SECRET_ACCESS_KEY = TEST_SECRET_KEY;
    process.env.R2_REGION = TEST_REGION;
    delete process.env.R2_KEY_PREFIX;
    resetStorageForTests();
    await wipeContainerLocalDisk();
  });

  async function createAuthedUser(email: string, credits = 40) {
    const user = await mockPrisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword("Password123!"),
        role: "USER",
        planId: "creator",
        credits,
      },
    });
    const sid = createHash("sha256").update(`${email}-${Math.random()}`).digest("hex");
    await mockPrisma.session.create({
      data: {
        id: sid,
        userId: user.id,
        ip: "127.0.0.1",
        userAgent: "vitest",
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    return {
      user,
      sid,
      headers: {
        Cookie: `${SESSION_COOKIE}=${sid}; ${CSRF_COOKIE}=${CSRF}`,
        [CSRF_HEADER]: CSRF,
      },
    };
  }

  it("auto-detects R2 when all 4 R2_* vars exist, logs startup driver, and exposes storageDriver in /api/health without leaking secrets", async () => {
    const logSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      // 1. Auto-enabled R2
      expect(getActiveStorageDriver()).toBe("r2");
      expect(logSpy).toHaveBeenCalledWith(`[storage] Active driver: r2 (bucket=${TEST_BUCKET})`);

      const healthRes = await healthGET();
      expect(healthRes.status).toBe(200);
      const healthBodyText = await healthRes.text();
      const healthJson = JSON.parse(healthBodyText) as { ok: boolean; storageDriver: string };
      expect(healthJson.ok).toBe(true);
      expect(healthJson.storageDriver).toBe("r2");
      expect(healthBodyText).not.toContain(TEST_ACCESS_KEY);
      expect(healthBodyText).not.toContain(TEST_SECRET_KEY);
      expect(healthBodyText).not.toContain(TEST_BUCKET);
      expect(healthBodyText).not.toContain(mockR2.endpoint);

      // 2. Explicit STORAGE_DRIVER=r2 without credentials fails cleanly and health reports misconfigured
      process.env.STORAGE_DRIVER = "r2";
      delete process.env.R2_SECRET_ACCESS_KEY;
      resetStorageForTests();
      expect(() => getStorageConfig()).toThrow(/R2_SECRET_ACCESS_KEY/);
      const badHealth = await healthGET();
      const badJson = (await badHealth.json()) as { ok: boolean; storageDriver: string };
      expect(badJson.ok).toBe(false);
      expect(badJson.storageDriver).toBe("misconfigured");

      // 3. Local fallback when incomplete R2 creds and STORAGE_DRIVER=auto
      process.env.STORAGE_DRIVER = "auto";
      resetStorageForTests();
      expect(getActiveStorageDriver()).toBe("local");
      expect(logSpy).toHaveBeenCalledWith("[storage] Active driver: local (ephemeral)");

      const localHealth = await healthGET();
      const localJson = (await localHealth.json()) as { ok: boolean; storageDriver: string };
      expect(localJson.ok).toBe(true);
      expect(localJson.storageDriver).toBe("local");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("streams file-backed R2 uploads through bounded multipart chunks", async () => {
    const client = new R2Client({
      bucket: TEST_BUCKET,
      endpoint: mockR2.endpoint,
      accessKeyId: TEST_ACCESS_KEY,
      secretAccessKey: TEST_SECRET_KEY,
      region: TEST_REGION,
    });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alice-r2-stream-test-"));
    const filePath = path.join(dir, "video.mp4");
    const sample = buildFakeMp4(2 * 1024 * 1024, 31);
    try {
      await fs.writeFile(filePath, sample);
      expect(await client.putFile("jobs/streamed/video.mp4", filePath, { contentType: "video/mp4" })).toBe(sample.byteLength);
      expect(mockR2.objects.get("jobs/streamed/video.mp4")?.body.equals(sample)).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("supports AWS SigV4 presigned URLs, Range reads, CopyObject, and prefix cleanup via R2Client", async () => {
    const client = new R2Client({
      bucket: TEST_BUCKET,
      endpoint: mockR2.endpoint,
      accessKeyId: TEST_ACCESS_KEY,
      secretAccessKey: TEST_SECRET_KEY,
      region: TEST_REGION,
      keyPrefix: "tenant-alpha",
    });

    const sample = buildFakeMp4(8192, 42);
    await client.putObject("jobs/j1/output.mp4", sample, { contentType: "video/mp4" });
    expect(mockR2.objects.has("tenant-alpha/jobs/j1/output.mp4")).toBe(true);

    const range = await client.getObjectRange("jobs/j1/output.mp4", 100, 64);
    expect(range.equals(sample.subarray(100, 164))).toBe(true);

    await client.copyObject("jobs/j1/output.mp4", "jobs/j1/copy.mp4");
    const copied = await client.getObject("jobs/j1/copy.mp4");
    expect(copied.equals(sample)).toBe(true);

    const listed = await client.listObjectsV2("jobs/j1/");
    expect(listed.map((i) => i.key)).toEqual(["jobs/j1/copy.mp4", "jobs/j1/output.mp4"]);

    const presigned = client.presignGetUrl("jobs/j1/output.mp4", {
      expiresInSeconds: 300,
      filename: "my-video.mp4",
    });
    const signedRes = await fetch(presigned);
    expect(signedRes.status).toBe(200);
    expect(signedRes.headers.get("content-disposition")).toContain("my-video.mp4");
    expect(Buffer.from(await signedRes.arrayBuffer()).equals(sample)).toBe(true);

    const deletedCount = await client.deletePrefix("jobs/j1/");
    expect(deletedCount).toBe(2);
    expect(mockR2.objects.size).toBe(0);
  });

  it("persists Step 1 upload -> Step 2 prep -> Pipeline run -> Downloads -> Rerender across container disk wipes", async () => {
    const { user, headers } = await createAuthedUser("r2-e2e@alice.local", 50);
    const mp4Bytes = buildFakeMp4(300 * 1024, 7);
    const chunkA = mp4Bytes.subarray(0, 150 * 1024);
    const chunkB = mp4Bytes.subarray(150 * 1024);

    // 1. Step 1 Upload init + 2 chunks (out of order B then A to prove sparse assembly in R2!)
    const initRes = await uploadInitPOST(
      new NextRequest("http://localhost:3000/api/sources/upload", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: "r2-movie.mp4",
          size: mp4Bytes.byteLength,
          sourceKind: "VIDEO",
          durationSeconds: 135,
        }),
      }),
    );
    expect(initRes.status).toBe(201);
    const { source } = (await initRes.json()) as { source: { sourceId: string } };
    const sourceId = source.sourceId;

    // Upload chunk B first, then WIPE LOCAL DISK mid-upload to prove partial R2 chunk persistence!
    const putB = await uploadItemPUT(
      new NextRequest(`http://localhost:3000/api/sources/upload/${sourceId}?offset=${chunkA.byteLength}`, {
        method: "PUT",
        headers,
        body: new Uint8Array(chunkB),
      }),
      { params: Promise.resolve({ sourceId }) },
    );
    expect(putB.status).toBe(200);

    await wipeContainerLocalDisk();

    const putA = await uploadItemPUT(
      new NextRequest(`http://localhost:3000/api/sources/upload/${sourceId}?offset=0`, {
        method: "PUT",
        headers,
        body: new Uint8Array(chunkA),
      }),
      { params: Promise.resolve({ sourceId }) },
    );
    expect(putA.status).toBe(200);
    const putAJson = (await putA.json()) as { status: string };
    expect(putAJson.status).toBe("READY");

    // Verify zero leftover staging chunks remain in R2 and final media matches byte-for-byte
    const leftoverChunks = [...mockR2.objects.keys()].filter((k) => k.includes("/.chunks/"));
    expect(leftoverChunks).toHaveLength(0);
    expect(mockR2.objects.get(`sources/${user.id}/${sourceId}.mp4`)?.body.equals(mp4Bytes)).toBe(true);

    // Container disk wipe #1
    await wipeContainerLocalDisk();

    // Preview Range 206 & full 200 stream directly from R2 after local disk wipe
    const previewRange = await uploadItemGET(
      new NextRequest(`http://localhost:3000/api/sources/upload/${sourceId}?preview=1`, {
        headers: { ...headers, Range: "bytes=0-63" },
      }),
      { params: Promise.resolve({ sourceId }) },
    );
    expect(previewRange.status).toBe(206);
    expect(Buffer.from(await previewRange.arrayBuffer()).equals(mp4Bytes.subarray(0, 64))).toBe(true);

    // 2. Step 2 Prep -> wait READY -> verify artifacts in R2 -> WIPE LOCAL DISK #2
    const prepInit = await prepPOST(
      new NextRequest(`http://localhost:3000/api/sources/${sourceId}/prepare`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "AI", lang: "my", movieTitle: "R2 Movie" }),
      }),
      { params: Promise.resolve({ sourceId }) },
    );
    expect([200, 202]).toContain(prepInit.status);

    let prepReady = false;
    for (let i = 0; i < 40; i += 1) {
      const poll = await prepGET(
        new NextRequest(`http://localhost:3000/api/sources/${sourceId}/prepare`, { headers }),
        { params: Promise.resolve({ sourceId }) },
      );
      const data = (await poll.json()) as { prep?: { status: string; hasSrt: boolean } };
      if (data.prep?.status === "READY") {
        prepReady = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(prepReady).toBe(true);

    await wipeContainerLocalDisk();

    const srtPrepRes = await prepGET(
      new NextRequest(`http://localhost:3000/api/sources/${sourceId}/prepare?download=srt`, {
        headers,
      }),
      { params: Promise.resolve({ sourceId }) },
    );
    expect(srtPrepRes.status).toBe(200);
    expect(await srtPrepRes.text()).toContain("-->");

    // 3. Create Job using preparedSourceId -> WIPE LOCAL DISK -> Run Pipeline -> WIPE LOCAL DISK #3
    const createJobRes = await jobsPOST(
      new NextRequest("http://localhost:3000/api/jobs", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "AI",
          sourceKind: "VIDEO",
          lang: "my",
          preparedSourceId: sourceId,
        }),
      }),
    );
    expect(createJobRes.status).toBe(201);
    const { job } = (await createJobRes.json()) as { job: { id: string } };
    expect(mockR2.objects.has(`jobs/${job.id}/source.bin`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/audio.wav`)).toBe(true);

    await wipeContainerLocalDisk();

    const reviewPauseJob = await runJobPipeline(job.id, {
      deps: { db: prisma, aiMock: true },
    });
    expect(reviewPauseJob.status).toBe("AWAITING_REVIEW");

    await wipeContainerLocalDisk();

    const condenseRes = await condensePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/condense`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ targetDurationSec: 30 }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(condenseRes.status).toBe(200);

    const reviewRes = await reviewPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/review`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(reviewRes.status).toBe(200);

    await wipeContainerLocalDisk();

    const browserWaitJob = await runJobPipeline(job.id, {
      startStage: "tts",
      deps: { db: prisma, aiMock: true },
    });
    expect(browserWaitJob.status).toBe("AWAITING_BROWSER_RENDER");

    await wipeContainerLocalDisk();

    // Verify browser-first source-media endpoint can serve video/narration/captions from R2 after disk wipe
    const srcUrlPre = await sourceUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source-url`, { headers }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(srcUrlPre.status).toBe(200);

    const finalJob = await runJobPipeline(job.id, {
      startStage: "render",
      deps: { db: prisma, aiMock: true },
    });
    expect(finalJob.status).toBe("DONE");
    expect(mockR2.objects.has(`jobs/${job.id}/output.mp4`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/thumb.jpg`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/narration.wav`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/subtitles.srt`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/captions.ass`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/postkit.txt`)).toBe(true);
    await storage.writeFile(`jobs/${job.id}/script.txt`, "A test script artifact", { contentType: "text/plain; charset=utf-8" });

    // WIPE LOCAL DISK #3 — prove ALL playback, source-media, signed downloads & parts survive in R2!
    await wipeContainerLocalDisk();

    const srcUrlRes = await sourceUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/source-url`, { headers }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(srcUrlRes.status).toBe(200);
    const { videoUrl, audioUrl } = (await srcUrlRes.json()) as {
      videoUrl: string;
      audioUrl: string;
    };

    const sourceRangeHeaders = { Range: "bytes=0-31" };
    const srcMediaRange = /^https?:\/\//i.test(videoUrl)
      ? await fetch(videoUrl, { headers: sourceRangeHeaders })
      : await sourceMediaGET(
          new NextRequest(new URL(videoUrl, "http://localhost:3000"), {
            headers: { ...headers, ...sourceRangeHeaders },
          }),
          { params: Promise.resolve({ id: job.id }) },
        );
    expect(srcMediaRange.status).toBe(206);
    expect(Buffer.from(await srcMediaRange.arrayBuffer()).equals(mp4Bytes.subarray(0, 32))).toBe(
      true,
    );

    const narRes = /^https?:\/\//i.test(audioUrl)
      ? await fetch(audioUrl)
      : await sourceMediaGET(
          new NextRequest(new URL(audioUrl, "http://localhost:3000"), { headers }),
          { params: Promise.resolve({ id: job.id }) },
        );
    expect(narRes.status).toBe(200);
    expect((await narRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

    for (const kind of ["video", "srt", "thumb", "postkit", "script"] as const) {
      const urlRes = await downloadUrlGET(
        new NextRequest(`http://localhost:3000/api/jobs/${job.id}/download-url?kind=${kind}`, { headers }),
        { params: Promise.resolve({ id: job.id }) },
      );
      expect(urlRes.status).toBe(200);
      const { url, signedUrl, storageDriver } = (await urlRes.json()) as {
        url: string;
        signedUrl?: string;
        storageDriver: string;
      };
      expect(storageDriver).toBe("r2");
      expect(signedUrl).toContain("X-Amz-Signature=");

      // Verify both proxied download endpoint AND direct R2 presigned URL return matching payload
      const dlRes = await downloadGET(
        new NextRequest(`http://localhost:3000${url}`, { headers }),
        { params: Promise.resolve({ id: job.id }) },
      );
      expect(dlRes.status).toBe(200);
      if (kind === "script") {
        expect(dlRes.headers.get("content-type")).toContain("text/plain");
      }
      const proxiedBuf = Buffer.from(await dlRes.arrayBuffer());
      expect(proxiedBuf.byteLength).toBeGreaterThan(0);
      if (kind === "script") expect(proxiedBuf.toString("utf8")).toBe("A test script artifact");

      const directRes = await fetch(signedUrl!);
      expect(directRes.status).toBe(200);
      expect(Buffer.from(await directRes.arrayBuffer()).equals(proxiedBuf)).toBe(true);
    }

    // 4. Upload custom FB poster -> WIPE DISK -> Rerender Look -> WIPE DISK -> verify updated poster & output
    const fd = new FormData();
    fd.append("file", new File([new Uint8Array(buildValidJpeg())], "poster.jpg", { type: "image/jpeg" }));
    const posterUploadRes = await posterPOST(
      new NextRequest("http://localhost:3000/api/look/poster", {
        method: "POST",
        headers,
        body: fd,
      }),
    );
    expect(posterUploadRes.status).toBe(201);
    const { bgImagePath } = (await posterUploadRes.json()) as { bgImagePath: string };

    await wipeContainerLocalDisk();

    const posterGetRes = await posterGET(
      new NextRequest(`http://localhost:3000/api/look/poster?path=${encodeURIComponent(bgImagePath)}`, {
        headers,
      }),
    );
    expect(posterGetRes.status).toBe(200);

    const rerenderRes = await rerenderPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/rerender`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          look: {
            ...DEFAULT_LOOK,
            layout: "fb_poster_bg",
            fbPoster: {
              ...DEFAULT_LOOK.fbPoster,
              bgMode: "ai_cover",
              bgImagePath,
            },
          },
        }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(rerenderRes.status).toBe(200);
    await wipeContainerLocalDisk();
    expect(await storage.exists(`jobs/${job.id}/output.mp4`)).toBe(true);
  });

  it("persists ephemeral cookies, link downloads, browser-render complete, and retention cleanup on R2", async () => {
    const { user, headers } = await createAuthedUser("r2-ops@alice.local", 30);

    // 1. Ephemeral cookies survive container disk wipe
    const cookieRes = await cookiesPOST(
      new NextRequest("http://localhost:3000/api/sources/cookies", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: "tiktok",
          persist: false,
          cookieText: ".tiktok.com\tTRUE\t/\tTRUE\t2147483647\tsessionid\tabc123",
        }),
      }),
    );
    expect(cookieRes.status).toBe(200);
    await wipeContainerLocalDisk();
    const restoredCookie = await readUserSourceCookies(user.id, "https://www.tiktok.com/@test/video/123");
    expect(restoredCookie).toContain("sessionid");

    // 2. Step 1 Link source downloads to R2 and streams preview after disk wipe
    const linkRes = await linkCreatePOST(
      new NextRequest("http://localhost:3000/api/sources/link", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }),
      }),
    );
    expect(linkRes.status).toBe(202);
    const { source: linkSource } = (await linkRes.json()) as { source: { sourceId: string } };

    let linkReady = false;
    for (let i = 0; i < 40; i += 1) {
      const poll = await linkGET(
        new NextRequest(`http://localhost:3000/api/sources/link/${linkSource.sourceId}`, { headers }),
        { params: Promise.resolve({ sourceId: linkSource.sourceId }) },
      );
      const data = (await poll.json()) as { source: { status: string } };
      if (data.source.status === "READY") {
        linkReady = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(linkReady).toBe(true);
    await wipeContainerLocalDisk();

    const linkPreview = await linkGET(
      new NextRequest(`http://localhost:3000/api/sources/link/${linkSource.sourceId}?preview=1`, {
        headers: { ...headers, Range: "bytes=0-15" },
      }),
      { params: Promise.resolve({ sourceId: linkSource.sourceId }) },
    );
    expect(linkPreview.status).toBe(206);

    // 3. Browser render upload -> WIPE DISK -> browser-render/complete -> WIPE DISK -> verify R2 output
    const job = await mockPrisma.job.create({
      data: {
        id: "job_r2_browser_test",
        userId: user.id,
        mode: "SUBTITLE",
        status: "AWAITING_BROWSER_RENDER",
        stage: "render",
        progress: 77,
        sourceKind: "AUDIO",
        sourcePath: null,
        sourceSeconds: 18,
        lang: "my",
        look: { ...DEFAULT_LOOK, splitMode: "3min" } as object,
        srtPath: "jobs/job_r2_browser_test/subtitles.srt",
        postKitPath: "jobs/job_r2_browser_test/postkit.txt",
        creditsHeld: 1,
        creditsCharged: 0,
      },
    });
    const renderedMp4 = buildFakeMp4(64 * 1024, 99);
    const renderedSha = createHash("sha256").update(renderedMp4).digest("hex");

    const upRes = await browserUploadPOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/browser-render/upload`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "video/mp4" },
        body: new Uint8Array(renderedMp4),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(upRes.status).toBe(200);

    await wipeContainerLocalDisk();

    const compRes = await browserCompletePOST(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/browser-render/complete`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          bytes: renderedMp4.byteLength,
          sha256: renderedSha,
          engine: "browser-hw",
          durationSeconds: 225,
        }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(compRes.status).toBe(200);

    await wipeContainerLocalDisk();

    expect(mockR2.objects.has(`jobs/${job.id}/output.mp4`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/output.browser.mp4`)).toBe(false);
    expect(mockR2.objects.has(`jobs/${job.id}/thumb.jpg`)).toBe(true);
    expect(mockR2.objects.has(`jobs/${job.id}/parts/part_001.mp4`)).toBe(true);

    // Download split part 1 via both /download and direct R2 presigned URL after disk wipe
    const partUrlRes = await downloadUrlGET(
      new NextRequest(`http://localhost:3000/api/jobs/${job.id}/download-url?kind=part&part=1`, {
        headers,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(partUrlRes.status).toBe(200);
    const { url: partUrl, signedUrl: partSignedUrl } = (await partUrlRes.json()) as {
      url: string;
      signedUrl?: string;
    };
    const partDlRes = await downloadGET(
      new NextRequest(`http://localhost:3000${partUrl}`, { headers }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(partDlRes.status).toBe(200);
    const partDirectRes = await fetch(partSignedUrl!);
    expect(partDirectRes.status).toBe(200);
    expect(Buffer.from(await partDirectRes.arrayBuffer()).equals(Buffer.from(await partDlRes.arrayBuffer()))).toBe(true);

    // 4. Retention sweep removes expired job artifacts from R2
    await mockPrisma.job.update({
      where: { id: job.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const sweep = await runRetentionSweep({ db: prisma, dryRun: false });
    expect(sweep.expiredJobs).toBe(1);
    expect(mockR2.objects.has(`jobs/${job.id}/output.mp4`)).toBe(false);
    expect(mockR2.objects.has(`jobs/${job.id}/parts/part_001.mp4`)).toBe(false);
  });
});
