import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@alice/db";
import { ApiError } from "@alice/core/errors";
import { assertValidTransition } from "@alice/core/pipeline";
import {
  abortRunningJob,
  answerTelegramCallbackQuery,
  sendTelegramMessage,
} from "@alice/pipeline";
import { storage } from "@/lib/storage";
import { env } from "@/lib/env";
import { jsonError } from "@/lib/http";
import { enqueuePipelineStart } from "@/lib/queue";
import {
  TELEGRAM_BOT_MAX_FILE_BYTES,
  completeTelegramPairing,
  createTelegramSyncedJob,
  downloadTelegramFileBytes,
  extractAllowedVideoUrlFromText,
  resolveUserByTelegramChat,
  updateTelegramPreferences,
  verifyTelegramSecretHeader,
} from "@/lib/telegram";

export const dynamic = "force-dynamic";

type TelegramUpdate = {
  update_id?: number;
  message?: {
    message_id?: number;
    text?: string;
    caption?: string;
    chat?: { id?: number; type?: string; username?: string; first_name?: string };
    from?: { id?: number; username?: string; first_name?: string };
    video?: {
      file_id?: string;
      file_name?: string;
      file_size?: number;
      duration?: number;
      mime_type?: string;
    };
    document?: {
      file_id?: string;
      file_name?: string;
      file_size?: number;
      mime_type?: string;
    };
    audio?: {
      file_id?: string;
      file_name?: string;
      file_size?: number;
      duration?: number;
      mime_type?: string;
    };
    voice?: {
      file_id?: string;
      file_size?: number;
      duration?: number;
      mime_type?: string;
    };
  };
  callback_query?: {
    id?: string;
    data?: string;
    from?: { id?: number; username?: string; first_name?: string };
    message?: {
      message_id?: number;
      chat?: { id?: number };
    };
  };
};

function helpText(appUrl: string): string {
  return [
    `🎬 <b>ALICE Recap Bot</b>`,
    ``,
    `1) Web မှာ <b>Settings → Telegram Bot Sync</b> ထဲက Token ယူပြီး <code>/start tg_...</code> ပို့ကာ အကောင့်ချိတ်ပါ (${appUrl}/settings)`,
    `2) ချိတ်ပြီးရင် ဗီဒီယိုဖိုင် (≤ 20 MB), Audio, သို့မဟုတ် YouTube / TikTok / Facebook Link ကို ဒီ Chat ဆီ ပို့/Forward လုပ်လိုက်ပါ။`,
    ``,
    `<b>Commands:</b>`,
    `• /status — Credit လက်ကျန်နှင့် နောက်ဆုံးအလုပ်များ`,
    `• /mode PRO | AI | DUBBING | SUBTITLE — Default mode ပြောင်းရန်`,
    `• /lang my | en — ထွက်မည့် ဘာသာ ပြောင်းရန်`,
  ].join("\n");
}

function isMediaDocument(doc?: { mime_type?: string; file_name?: string }): "VIDEO" | "AUDIO" | null {
  if (!doc) return null;
  const mime = (doc.mime_type ?? "").toLowerCase();
  const name = (doc.file_name ?? "").toLowerCase();
  if (mime.startsWith("video/") || /\.(mp4|mov|mkv|webm)$/i.test(name)) return "VIDEO";
  if (mime.startsWith("audio/") || /\.(mp3|m4a|wav|ogg|aac)$/i.test(name)) return "AUDIO";
  return null;
}

export async function POST(request: NextRequest) {
  try {
    const valid = verifyTelegramSecretHeader(request.headers.get("x-telegram-bot-api-secret-token"));
    if (!valid) {
      throw new ApiError("AUTH_INVALID", "Invalid Telegram webhook secret.");
    }

    const update = (await request.json()) as TelegramUpdate;
    const appUrl = env().APP_URL.replace(/\/$/, "");

    // ── 1. Handle Inline Keyboard Callbacks (Approve / Cancel) ───────────
    if (update.callback_query?.id) {
      const cb = update.callback_query;
      const cbId = cb.id!;
      const chatId = cb.message?.chat?.id ? String(cb.message.chat.id) : cb.from?.id ? String(cb.from.id) : null;
      const data = cb.data ?? "";
      const [action, jobId] = data.split(":");

      if (!chatId || !jobId || (action !== "approve" && action !== "cancel")) {
        await answerTelegramCallbackQuery({ callbackQueryId: cbId, text: "Invalid action." });
        return NextResponse.json({ ok: true }, { status: 200 });
      }

      const linked = await resolveUserByTelegramChat(chatId);
      if (!linked) {
        await answerTelegramCallbackQuery({
          callbackQueryId: cbId,
          text: "Account not linked. Connect in Web Settings first.",
          showAlert: true,
        });
        return NextResponse.json({ ok: true }, { status: 200 });
      }

      const job = await prisma.job.findUnique({ where: { id: jobId } });
      if (!job || job.userId !== linked.user.id) {
        await answerTelegramCallbackQuery({
          callbackQueryId: cbId,
          text: "Job not found.",
          showAlert: true,
        });
        return NextResponse.json({ ok: true }, { status: 200 });
      }

      if (action === "approve") {
        if (job.status !== "AWAITING_REVIEW") {
          await answerTelegramCallbackQuery({
            callbackQueryId: cbId,
            text: `Job is already ${job.status}.`,
          });
          return NextResponse.json({ ok: true }, { status: 200 });
        }

        assertValidTransition("AWAITING_REVIEW", "RUNNING");
        const curScript = (job.script as Record<string, unknown> | null) ?? {};
        await prisma.job.update({
          where: { id: job.id },
          data: {
            status: "RUNNING",
            stage: "tts",
            script: { ...curScript, reviewed: true } as object,
          },
        });
        await prisma.jobEvent.create({
          data: {
            jobId: job.id,
            stage: "recap-script",
            status: "RUNNING",
            level: "info",
            message: "Script approved from Telegram — starting voiceover & render",
          },
        });
        await enqueuePipelineStart(job.id, "tts");
        await answerTelegramCallbackQuery({
          callbackQueryId: cbId,
          text: "Voiceover & Render started!",
        });
        await sendTelegramMessage({
          chatId,
          text: `🎙️ <b>Render စတင်နေပါပြီ!</b> (<code>${job.id}</code>)\nပြီးတာနဲ့ အကြောင်းကြားပေးပါမယ်။`,
        });
        return NextResponse.json({ ok: true, action: "approved", jobId: job.id }, { status: 200 });
      }

      // action === "cancel"
      let cancelledNow = false;
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.job.updateMany({
          where: {
            id: job.id,
            status: { notIn: ["DONE", "FAILED", "CANCELLED", "EXPIRED"] },
          },
          data: {
            status: "CANCELLED",
            errorCode: "JOB_CANCELLED",
            errorMessage: "Cancelled via Telegram",
            creditsHeld: 0,
            finishedAt: new Date(),
          },
        });
        if (claimed.count === 0) return;
        cancelledNow = true;

        if (job.creditsHeld > 0) {
          const updatedUser = await tx.user.update({
            where: { id: job.userId },
            data: { credits: { increment: job.creditsHeld } },
          });
          await tx.ledgerEntry.create({
            data: {
              userId: job.userId,
              type: "REFUND",
              amount: job.creditsHeld,
              balanceAfter: updatedUser.credits,
              jobId: job.id,
              idempotencyKey: `refund:${job.id}`,
              note: "Cancelled via Telegram bot",
            },
          });
        }
        await tx.jobEvent.create({
          data: {
            jobId: job.id,
            stage: job.stage ?? "upload",
            status: "CANCELLED",
            level: "warn",
            message: "Cancelled via Telegram — held credits refunded",
          },
        });
      });

      if (cancelledNow) {
        abortRunningJob(job.id);
        await storage.removeJobDir(job.id);
      }
      await answerTelegramCallbackQuery({
        callbackQueryId: cbId,
        text: cancelledNow ? "Cancelled & credits refunded." : "Job already finished.",
      });
      return NextResponse.json({ ok: true, action: "cancelled", jobId: job.id }, { status: 200 });
    }

    // ── 2. Handle Messages (Commands, Links, Forwarded/Uploaded Media) ───
    const msg = update.message;
    if (!msg?.chat?.id) {
      return NextResponse.json({ ok: true, ignored: true }, { status: 200 });
    }

    const chatId = String(msg.chat.id);
    const text = (msg.text ?? msg.caption ?? "").trim();
    const username = msg.chat.username ?? msg.from?.username;
    const firstName = msg.chat.first_name ?? msg.from?.first_name;

    // /start <pairToken>
    if (text.startsWith("/start")) {
      const parts = text.split(/\s+/);
      const token = parts[1]?.trim();
      if (!token) {
        await sendTelegramMessage({ chatId, text: helpText(appUrl) });
        return NextResponse.json({ ok: true, command: "start" }, { status: 200 });
      }

      const paired = await completeTelegramPairing({ token, chatId, username, firstName });
      if (!paired.ok) {
        await sendTelegramMessage({
          chatId,
          text: `⚠️ Token မမှန်ပါ သို့မဟုတ် သက်တမ်းကုန်သွားပါပြီ။ Web Settings (${appUrl}/settings) မှာ Token အသစ်ထုတ်ပြီး ပြန်စမ်းပါ။`,
        });
        return NextResponse.json({ ok: true, paired: false }, { status: 200 });
      }

      await sendTelegramMessage({
        chatId,
        text: [
          `✅ <b>Telegram အကောင့် ချိတ်ဆက်ပြီးပါပြီ!</b>`,
          `• Mode: <b>${paired.mode}</b> | Lang: <b>${paired.lang.toUpperCase()}</b>`,
          `• လက်ကျန် Credit: <b>${paired.credits}</b>`,
          ``,
          `အခုပဲ ဗီဒီယိုဖိုင် (≤ 20 MB) သို့မဟုတ် YouTube/TikTok/FB Link ပို့ပြီး Recap စတင်နိုင်ပါပြီ။`,
        ].join("\n"),
      });
      return NextResponse.json({ ok: true, paired: true, userId: paired.userId }, { status: 200 });
    }

    if (text === "/help") {
      await sendTelegramMessage({ chatId, text: helpText(appUrl) });
      return NextResponse.json({ ok: true, command: "help" }, { status: 200 });
    }

    const linked = await resolveUserByTelegramChat(chatId);
    if (!linked) {
      await sendTelegramMessage({
        chatId,
        text: [
          `🔒 သင့် Telegram ကို ALICE အကောင့်နှင့် မချိတ်ဆက်ရသေးပါ။`,
          `Web ရှိ <b>Settings → Telegram Bot Sync</b> (${appUrl}/settings) မှာ ချိတ်ဆက်ရန် Token ယူပြီး ပို့ပေးပါ။`,
        ].join("\n"),
      });
      return NextResponse.json({ ok: true, linked: false }, { status: 200 });
    }

    if (text.startsWith("/status") || text.startsWith("/balance")) {
      const recent = await prisma.job.findMany({
        where: { userId: linked.user.id },
        orderBy: { createdAt: "desc" },
        take: 3,
      });
      const listLines =
        recent.length === 0
          ? ["(အလုပ် မရှိသေးပါ)"]
          : recent.map((j) => `• <code>${j.id}</code> — ${j.mode} · <b>${j.status}</b>`);

      const creditDisplay =
        linked.user.role === "ADMIN"
          ? "∞ Unlimited (Admin)"
          : `${linked.user.credits} (${linked.user.planId})`;

      await sendTelegramMessage({
        chatId,
        text: [
          `💳 လက်ကျန် Credit: <b>${creditDisplay}</b>`,
          `⚙️ Bot Default: <b>${linked.tgPrefs.mode}</b> / <b>${linked.tgPrefs.lang.toUpperCase()}</b>`,
          ``,
          `<b>နောက်ဆုံးအလုပ်များ:</b>`,
          ...listLines,
        ].join("\n"),
      });
      return NextResponse.json({ ok: true, command: "status" }, { status: 200 });
    }

    if (text.startsWith("/mode ")) {
      const modeArg = text.slice(6).trim().toUpperCase();
      if (
        modeArg === "AI" ||
        modeArg === "PRO" ||
        modeArg === "DUBBING" ||
        modeArg === "SUBTITLE" ||
        modeArg === "MANUAL"
      ) {
        await updateTelegramPreferences(linked.user.id, { mode: modeArg });
        await sendTelegramMessage({
          chatId,
          text: `✅ Bot default mode ကို <b>${modeArg}</b> သို့ ပြောင်းလဲပြီးပါပြီ။`,
        });
        return NextResponse.json({ ok: true, command: "mode", mode: modeArg }, { status: 200 });
      }
      await sendTelegramMessage({
        chatId,
        text: "Usage: <code>/mode PRO</code> (AI | PRO | DUBBING | SUBTITLE | MANUAL)",
      });
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    if (text.startsWith("/lang ")) {
      const langArg = text.slice(6).trim().toLowerCase();
      if (langArg === "my" || langArg === "en") {
        await updateTelegramPreferences(linked.user.id, { lang: langArg });
        await sendTelegramMessage({
          chatId,
          text: `✅ Bot output language ကို <b>${langArg.toUpperCase()}</b> သို့ ပြောင်းလဲပြီးပါပြီ။`,
        });
        return NextResponse.json({ ok: true, command: "lang", lang: langArg }, { status: 200 });
      }
      await sendTelegramMessage({ chatId, text: "Usage: <code>/lang my</code> (my | en)" });
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    // ── 3. Media Upload / Forwarded Video / Video Link -> Create Job ─────
    const videoMedia = msg.video;
    const docMediaKind = isMediaDocument(msg.document);
    const audioMedia = msg.audio ?? msg.voice;
    const linkUrl = !videoMedia && !docMediaKind && !audioMedia ? extractAllowedVideoUrlFromText(text) : null;

    if (!videoMedia && !docMediaKind && !audioMedia && !linkUrl) {
      await sendTelegramMessage({ chatId, text: helpText(appUrl) });
      return NextResponse.json({ ok: true, ignored: true }, { status: 200 });
    }

    try {
      let job;
      if (linkUrl) {
        job = await createTelegramSyncedJob({
          userId: linked.user.id,
          chatId,
          messageId: msg.message_id,
          sourceKind: "LINK",
          sourceUrl: linkUrl,
          sourceName: linkUrl.slice(0, 120),
        });
      } else {
        const mediaObj = videoMedia ?? (docMediaKind ? msg.document : audioMedia);
        const fileId = mediaObj?.file_id;
        if (!fileId) {
          throw new ApiError("SOURCE_UNSUPPORTED", "Missing Telegram file_id.");
        }
        const fileSize = mediaObj?.file_size ?? 0;
        if (fileSize > TELEGRAM_BOT_MAX_FILE_BYTES) {
          throw new ApiError(
            "UPLOAD_SIZE_EXCEEDED",
            `ဖိုင်အရွယ်အစား 20 MB ထက် ကြီးနေပါတယ် (Telegram Bot limit)။ Web Studio (${appUrl}/studio) မှတစ်ဆင့် 1 GB အထိ တင်နိုင်ပါတယ်။`,
          );
        }

        const { bytes, filePath } = await downloadTelegramFileBytes({ fileId });
        const sourceKind =
          videoMedia || docMediaKind === "VIDEO" ? "VIDEO" : "AUDIO";
        const sourceName =
          ("file_name" in (mediaObj ?? {}) && (mediaObj as { file_name?: string }).file_name) ||
          filePath.split("/").pop() ||
          `telegram_${sourceKind.toLowerCase()}.mp4`;
        const durationSec =
          "duration" in (mediaObj ?? {}) && typeof (mediaObj as { duration?: number }).duration === "number"
            ? (mediaObj as { duration: number }).duration
            : undefined;

        job = await createTelegramSyncedJob({
          userId: linked.user.id,
          chatId,
          messageId: msg.message_id,
          sourceKind,
          sourceName,
          sourceSeconds: durationSec,
          fileBytes: bytes,
        });
      }

      await sendTelegramMessage({
        chatId,
        replyToMessageId: msg.message_id,
        text: [
          `🚀 <b>ALICE Pipeline စတင်နေပါပြီ!</b>`,
          `• Job: <code>${job.id}</code>`,
          `• Mode: <b>${job.mode}</b> | Lang: <b>${job.lang.toUpperCase()}</b>`,
          job.creditsHeld > 0 ? `• Credit ထိန်းသိမ်းထား: <b>${job.creditsHeld}</b>` : null,
          ``,
          `Web Studio မှာလည်း တစ်ပြိုင်နက်တည်း ကြည့်ရှုနိုင်ပါတယ် (${appUrl}/studio)`,
        ]
          .filter((x): x is string => x !== null)
          .join("\n"),
      });

      return NextResponse.json({ ok: true, jobId: job.id }, { status: 200 });
    } catch (err) {
      const msgText = err instanceof Error ? err.message : "Unable to start job from Telegram.";
      await sendTelegramMessage({
        chatId,
        replyToMessageId: msg.message_id,
        text: `⚠️ ${msgText}`,
      });
      return NextResponse.json({ ok: true, handledError: true }, { status: 200 });
    }
  } catch (err) {
    return jsonError(err);
  }
}
