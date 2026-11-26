import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { ApiError } from "@alice/core/errors";
import { BGM_PRESETS, normalizeBgmPreset } from "@alice/core/look";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

const VALID_PRESETS = new Set<string>(BGM_PRESETS);

async function findBgmFile(preset: string): Promise<{ absPath: string; contentType: string } | null> {
  const normalized = normalizeBgmPreset(preset as (typeof BGM_PRESETS)[number]);
  if (normalized === "none") return null;
  const candidateNames = normalized === preset ? [preset] : [normalized, preset];
  const dirs = [
    process.env.BGM_DIR?.trim(),
    path.resolve(process.cwd(), "packages/pipeline/assets/bgm"),
    path.resolve(process.cwd(), "../../packages/pipeline/assets/bgm"),
  ].filter((d): d is string => Boolean(d));

  for (const dir of dirs) {
    for (const name of candidateNames) {
      for (const [ext, mime] of [
        [".mp3", "audio/mpeg"],
        [".wav", "audio/wav"],
        [".m4a", "audio/mp4"],
        [".ogg", "audio/ogg"],
      ] as const) {
        const abs = path.resolve(dir, `${name}${ext}`);
        const st = await fs.stat(abs).catch(() => null);
        if (st?.isFile() && st.size > 0) {
          return { absPath: abs, contentType: mime };
        }
      }
    }
  }
  return null;
}

export async function GET(request: NextRequest) {
  try {
    const rawPreset = (request.nextUrl.searchParams.get("preset") ?? "mystery-pad").trim();
    if (!VALID_PRESETS.has(rawPreset) || rawPreset === "none") {
      throw new ApiError("VALIDATION_FAILED", "Invalid background music preset.");
    }

    const found = await findBgmFile(rawPreset);
    if (!found) {
      throw new ApiError("NOT_FOUND", "Background music preview file is unavailable.");
    }

    const data = await fs.readFile(found.absPath);
    return new NextResponse(new Uint8Array(data), {
      status: 200,
      headers: {
        "Content-Type": found.contentType,
        "Content-Length": String(data.byteLength),
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
