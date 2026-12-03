import type { NextRequest } from "next/server";
import { handleCreatorGenerate } from "@/lib/creator-generate";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return handleCreatorGenerate(request, "social");
}
