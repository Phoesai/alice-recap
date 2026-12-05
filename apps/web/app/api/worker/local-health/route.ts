import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import { NextResponse } from "next/server";

const execFileAsync = promisify(execFile);

export const dynamic = "force-dynamic";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-CSRF-Token",
} as const;

async function checkBinary(cmd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: 3_000 });
    return { ok: true, stdout: stdout ?? "" };
  } catch {
    return { ok: false, stdout: "" };
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

export async function GET() {
  const [ytDlpRes, ffmpegRes, encodersRes] = await Promise.all([
    checkBinary("yt-dlp", ["--version"]),
    checkBinary("ffmpeg", ["-version"]),
    checkBinary("ffmpeg", ["-hide_banner", "-encoders"]),
  ]);

  const hasYtDlp = ytDlpRes.ok;
  const hasFfmpeg = ffmpegRes.ok;
  const hasGpuNvenc = encodersRes.ok && encodersRes.stdout.includes("h264_nvenc");

  return NextResponse.json(
    {
      ok: true,
      mode: process.env.RENDER ? "cloud" : "local-pc",
      hostname: os.hostname(),
      hasYtDlp,
      hasFfmpeg,
      hasGpuNvenc,
    },
    {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Cache-Control": "no-store",
      },
    },
  );
}
