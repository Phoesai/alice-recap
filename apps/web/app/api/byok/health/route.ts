import { fetchWithPublicDnsPinning } from "@alice/core/ai-gateway-server";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { jsonError, parseJson } from "@/lib/http";
export const dynamic = "force-dynamic";
const schema = z.object({ provider: z.enum(["gemini", "groq", "assemblyai", "openrouter"]), apiKey: z.string().trim().min(1).max(512) });
export async function POST(request: NextRequest) {
  try {
    await requireAuth(request);
    const { provider, apiKey } = await parseJson(request, schema);
    let response: Response;
    if (provider === "gemini") response = await fetchWithPublicDnsPinning(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`, { signal: AbortSignal.timeout(8000) });
    else if (provider === "groq") response = await fetchWithPublicDnsPinning("https://api.groq.com/openai/v1/models", { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(8000) });
    else if (provider === "assemblyai") response = await fetchWithPublicDnsPinning("https://api.assemblyai.com/v2/transcript?limit=1", { headers: { authorization: apiKey }, signal: AbortSignal.timeout(8000) });
    else response = await fetchWithPublicDnsPinning("https://openrouter.ai/api/v1/models", { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(8000) });
    if (response.ok) return NextResponse.json({ status: "Active (အသုံးပြုနိုင်သည်)" });
    if (response.status === 429) return NextResponse.json({ status: "Quota ကုန်နေသည် (429 Depleted)" }, { status: 429 });
    return NextResponse.json({ error: "Invalid Key", code: "BYOK_INVALID" }, { status: response.status === 401 || response.status === 403 ? 401 : 502 });
  } catch (error) { return jsonError(error); }
}
