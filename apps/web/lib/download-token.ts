import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

export type DownloadKind =
  | "srt"
  | "video"
  | "thumb"
  | "postkit"
  | "part"
  | "source"
  | "narration"
  | "script"
  | "ass";

export type DownloadTokenPayload = {
  jobId: string;
  userId: string;
  kind: DownloadKind;
  part?: number;
  exp: number; // unix seconds
};

function sign(encoded: string): string {
  return createHmac("sha256", env().SESSION_SECRET).update(encoded).digest("base64url");
}

export function createDownloadToken(params: {
  jobId: string;
  userId: string;
  kind: DownloadKind;
  part?: number;
  ttlSeconds?: number;
}): { token: string; expiresAt: Date } {
  const ttl = params.ttlSeconds ?? 30 * 60; // 30 min (plan §7.3)
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const payload: DownloadTokenPayload = {
    jobId: params.jobId,
    userId: params.userId,
    kind: params.kind,
    ...(typeof params.part === "number" ? { part: params.part } : {}),
    exp,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = sign(encoded);
  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(exp * 1000),
  };
}

export function verifyDownloadToken(token: string): DownloadTokenPayload | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!encoded || !sig) return null;

  const expected = sign(encoded);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as DownloadTokenPayload;
    if (
      !parsed ||
      typeof parsed.jobId !== "string" ||
      typeof parsed.userId !== "string" ||
      typeof parsed.kind !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    if (
      parsed.kind === "part" &&
      (!Number.isInteger(parsed.part) || (parsed.part ?? 0) < 1)
    ) {
      return null;
    }
    if (Date.now() / 1000 > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}
