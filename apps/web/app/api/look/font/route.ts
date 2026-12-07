import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { storage } from "@alice/pipeline";
import { requireAuth } from "@/lib/auth";
import { verifyCsrf } from "@/lib/csrf";
import { jsonError } from "@/lib/http";
import { randomToken } from "@/lib/session";

export const dynamic = "force-dynamic";
const MAX_FONT_BYTES = 8 * 1024 * 1024;

function fontExtension(bytes: Buffer, fileName: string): "ttf" | "otf" | null {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "ttf" && bytes.subarray(0, 4).equals(Buffer.from([0, 1, 0, 0]))) return "ttf";
  if (ext === "otf" && bytes.toString("ascii", 0, 4) === "OTTO") return "otf";
  return null;
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth(request);
    const rel = request.nextUrl.searchParams.get("path")?.trim() ?? "";
    const match = /^fonts\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+\.(?:ttf|otf))$/i.exec(rel);
    if (!match || (match[1] !== ctx.user.id && ctx.user.role !== "ADMIN")) {
      throw new ApiError("NOT_FOUND", "Font asset not found.");
    }
    const bytes = await storage.readFile(rel).catch(() => null);
    if (!bytes || bytes.length === 0 || bytes.length > MAX_FONT_BYTES) throw new ApiError("NOT_FOUND", "Font asset not found.");
    return new NextResponse(new Uint8Array(bytes), { status: 200, headers: { "Content-Type": "application/octet-stream", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyCsrf(request);
    const ctx = await requireAuth(request);
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) throw new ApiError("VALIDATION_FAILED", "Font file is required.");
    if (file.size <= 0 || file.size > MAX_FONT_BYTES) {
      throw new ApiError("UPLOAD_SIZE_EXCEEDED", "Font files must be 1 byte to 8 MB.");
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const ext = fontExtension(bytes, file.name);
    if (!ext) throw new ApiError("SOURCE_UNSUPPORTED", "Choose a valid TrueType (.ttf) or OpenType (.otf) font.");
    const fontAssetPath = `fonts/${ctx.user.id}/${randomToken(12)}.${ext}`;
    await storage.writeFile(fontAssetPath, bytes);
    return NextResponse.json({ fontAssetPath }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return jsonError(err);
  }
}
