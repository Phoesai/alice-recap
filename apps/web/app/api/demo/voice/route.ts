import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { createAiRegistry } from "@alice/ai";
import { ApiError } from "@alice/core/errors";
import { resolveVoiceConfig } from "@alice/core/render";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

const DEMO_SCRIPTS: Record<string, string> = {
  "my-nilar":
    "ညသန်းခေါင်ယံ မိုးသည်းထန်နေတဲ့ မြို့ဟောင်းထဲမှာ စုံထောက် ကိုဂျွန်ဟာ လျှို့ဝှက်တံခါးတစ်ချပ်ကို ရှာတွေ့ခဲ့ပါတယ်။ တံခါးနောက်ကွယ်က စာအုပ်ဟောင်းထဲမှာတော့ မြို့တစ်မြို့လုံးကို ပြောင်းလဲစေမယ့် လျှို့ဝှက်ချက် ရှိနေခဲ့တာပါ။",
  "my-thiha":
    "ညသန်းခေါင်ယံ မိုးသည်းထန်နေတဲ့ မြို့ဟောင်းထဲမှာ စုံထောက် ကိုဂျွန်ဟာ လျှို့ဝှက်တံခါးတစ်ချပ်ကို ရှာတွေ့ခဲ့ပါတယ်။ တံခါးနောက်ကွယ်က စာအုပ်ဟောင်းထဲမှာတော့ မြို့တစ်မြို့လုံးကို ပြောင်းလဲစေမယ့် လျှို့ဝှက်ချက် ရှိနေခဲ့တာပါ။",
  "th-premwadee":
    "กลางดึกท่ามกลางสายฝน นักสืบได้พบประตูลับที่ส่องแสงสีทองอยู่ท้ายตรอกเก่า และเบื้องหลังประตูนั้นคือสมุดบันทึกโบราณที่จะเปลี่ยนชะตากรรมของเมืองทั้งเมืองไปตลอดกาล",
  "en-jenny":
    "In a rain-soaked alley past midnight, a lone detective uncovers a glowing iron door. Behind it lies an ancient archive holding the one secret that could rewrite the city's fate.",
};

const memCache = new Map<string, { buf: Buffer; mime: string }>();

async function readFallbackAudio(): Promise<Buffer> {
  const candidates = [
    path.join(process.cwd(), "public/demo/bgm-preview.mp3"),
    path.join(process.cwd(), "apps/web/public/demo/bgm-preview.mp3"),
  ];
  for (const p of candidates) {
    try {
      return await fs.readFile(p);
    } catch {
      // try next candidate
    }
  }
  throw new ApiError("NOT_FOUND", "Demo audio asset is unavailable.");
}

export async function GET(request: NextRequest) {
  try {
    const requestedId = request.nextUrl.searchParams.get("voiceId")?.trim() || "my-nilar";
    const voiceId = requestedId in DEMO_SCRIPTS ? requestedId : "my-nilar";
    const text = DEMO_SCRIPTS[voiceId]!;
    const voice = resolveVoiceConfig(voiceId);

    const cached = memCache.get(voiceId);
    if (cached) {
      return new NextResponse(new Uint8Array(cached.buf), {
        status: 200,
        headers: {
          "Content-Type": cached.mime,
          "Cache-Control": "public, max-age=3600",
          "X-Demo-Source": "tts-cache",
        },
      });
    }

    if (!env().AI_MOCK) {
      try {
        const ai = createAiRegistry({ aiMock: false });
        const tts = await ai.synthesizeTts({
          text,
          voiceId: voice.id,
          rate: 1.0,
        });
        if (tts.audio && tts.audio.byteLength > 256) {
          const isWav = tts.audio.subarray(0, 4).toString("ascii") === "RIFF";
          const mime = isWav ? "audio/wav" : "audio/mpeg";
          memCache.set(voiceId, { buf: tts.audio, mime });
          return new NextResponse(new Uint8Array(tts.audio), {
            status: 200,
            headers: {
              "Content-Type": mime,
              "Cache-Control": "public, max-age=3600",
              "X-Demo-Source": "edge-tts",
            },
          });
        }
      } catch {
        // Fall through cleanly to bundled demo audio when edge-tts is unavailable
      }
    }

    const fallback = await readFallbackAudio();
    return new NextResponse(new Uint8Array(fallback), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "public, max-age=300",
        "X-Demo-Source": "fallback",
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
