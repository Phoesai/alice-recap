import { NextResponse } from "next/server";
import { ApiError } from "@alice/core/errors";
import { storage } from "@/lib/storage";

export async function streamStorageResponse(opts: {
  relPath: string;
  rangeHeader: string | null;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  extraHeaders?: Record<string, string>;
  notFoundMessage?: string;
  defaultOpenEndedRangeBytes?: number;
}): Promise<NextResponse> {
  const stat = await storage.stat(opts.relPath).catch(() => null);
  if (!stat) {
    throw new ApiError("NOT_FOUND", opts.notFoundMessage ?? "File not found.");
  }

  const total = stat.size;
  const cacheControl = opts.cacheControl ?? "private, no-store";

  if (opts.rangeHeader && /^bytes=\d+-\d*$/.test(opts.rangeHeader)) {
    if (total === 0) {
      return new NextResponse(null, {
        status: 416,
        headers: { "Content-Range": "bytes */0", "Cache-Control": cacheControl },
      });
    }
    const [startRaw, endRaw] = opts.rangeHeader.replace("bytes=", "").split("-");
    const start = Math.max(0, Number.parseInt(startRaw ?? "0", 10) || 0);
    if (start >= total) {
      return new NextResponse(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${total}`, "Cache-Control": cacheControl },
      });
    }
    const openEndedMax = opts.defaultOpenEndedRangeBytes
      ? start + opts.defaultOpenEndedRangeBytes - 1
      : total - 1;
    const requestedEnd = endRaw ? Number.parseInt(endRaw, 10) : Math.min(total - 1, openEndedMax);
    const end = Math.min(total - 1, Math.max(start, requestedEnd));
    const opened = await storage.openReadStream(opts.relPath, { start, end });
    const mime = opts.contentType ?? opened.contentType;

    return new NextResponse(opened.stream as ReadableStream, {
      status: 206,
      headers: {
        "Content-Type": mime,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(end - start + 1),
        "Cache-Control": cacheControl,
        ...(opts.contentDisposition ? { "Content-Disposition": opts.contentDisposition } : {}),
        ...(opts.extraHeaders ?? {}),
      },
    });
  }

  const opened = await storage.openReadStream(opts.relPath);
  const mime = opts.contentType ?? opened.contentType;

  return new NextResponse(opened.stream as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Accept-Ranges": "bytes",
      "Content-Length": String(total),
      "Cache-Control": cacheControl,
      ...(opts.contentDisposition ? { "Content-Disposition": opts.contentDisposition } : {}),
      ...(opts.extraHeaders ?? {}),
    },
  });
}
