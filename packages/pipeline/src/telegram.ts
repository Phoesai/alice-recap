import type { RecapSplitPart } from "@alice/core/pipeline";
import { getRuntimeEnvValue } from "@alice/db";

export type TelegramJobRef = {
  chatId: string;
  messageId?: number;
  autoServerRender?: boolean;
};

export type TelegramInlineButton =
  | { text: string; callback_data: string }
  | { text: string; url: string };

export type TelegramReplyMarkup = {
  inline_keyboard: TelegramInlineButton[][];
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export async function sendTelegramMessage(opts: {
  botToken?: string;
  chatId: string | number;
  text: string;
  replyToMessageId?: number;
  replyMarkup?: TelegramReplyMarkup;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; skipped?: boolean; error?: string }> {
  const token = opts.botToken?.trim() || process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return { ok: false, skipped: true };

  const fetcher = opts.fetchImpl ?? fetch;
  try {
    const res = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: String(opts.chatId),
        text: opts.text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(opts.replyToMessageId ? { reply_to_message_id: opts.replyToMessageId } : {}),
        ...(opts.replyMarkup ? { reply_markup: opts.replyMarkup } : {}),
      }),
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      return { ok: false, error: `HTTP_${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "NETWORK_ERROR" };
  }
}

export async function answerTelegramCallbackQuery(opts: {
  botToken?: string;
  callbackQueryId: string;
  text?: string;
  showAlert?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const token = opts.botToken?.trim() || process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return;

  const fetcher = opts.fetchImpl ?? fetch;
  try {
    await fetcher(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callback_query_id: opts.callbackQueryId,
        ...(opts.text ? { text: opts.text.slice(0, 180) } : {}),
        ...(opts.showAlert ? { show_alert: true } : {}),
      }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Non-fatal
  }
}

export async function notifyTelegramJobStage(opts: {
  jobId: string;
  mode: string;
  sourceName: string | null;
  creditsHeld: number;
  status: "AWAITING_REVIEW" | "AWAITING_TRANSLATION" | "DONE" | "FAILED" | "CANCELLED";
  telegram?: TelegramJobRef;
  title?: string;
  sceneCount?: number;
  outputSeconds?: number | null;
  splitParts?: RecapSplitPart[];
  errorMessage?: string;
  appUrl?: string;
  botToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  if (!opts.telegram?.chatId) return;
  const appUrl = (opts.appUrl ?? (await getRuntimeEnvValue("APP_URL")) ?? "http://localhost:3000").replace(/\/+$/, "");
  const label = escapeHtml(opts.title || opts.sourceName || opts.jobId);

  if (opts.status === "AWAITING_REVIEW") {
    const lines = [
      `✏️ <b>Script စစ်ဆေးရန် အသင့်ဖြစ်ပါပြီ</b>`,
      `🎬 ${label} (${escapeHtml(opts.mode)})`,
      opts.sceneCount ? `🎞 အခန်း ${opts.sceneCount} ခု` : null,
      opts.creditsHeld > 0 ? `💳 ကျသင့်မည့် Credit: <b>${opts.creditsHeld}</b>` : null,
      ``,
      `Web မှာ ဇာတ်ကောင်နာမည်/စာသား ပြင်နိုင်သလို အောက်ကခလုတ်နှိပ်ပြီး တစ်ခါတည်း Render ခိုင်းနိုင်ပါတယ်။`,
    ].filter((x): x is string => x !== null);

    await sendTelegramMessage({
      botToken: opts.botToken,
      chatId: opts.telegram.chatId,
      replyToMessageId: opts.telegram.messageId,
      text: lines.join("\n"),
      replyMarkup: {
        inline_keyboard: [
          [{ text: "🎙️ အသံသွင်း Render လုပ်မယ်", callback_data: `approve:${opts.jobId}` }],
          [
            { text: "👀 Web မှာ Script ပြင်မယ်", url: `${appUrl}/studio` },
            { text: "❌ Cancel & Refund", callback_data: `cancel:${opts.jobId}` },
          ],
        ],
      },
      fetchImpl: opts.fetchImpl,
    });
    return;
  }

  if (opts.status === "AWAITING_TRANSLATION") {
    await sendTelegramMessage({
      botToken: opts.botToken,
      chatId: opts.telegram.chatId,
      replyToMessageId: opts.telegram.messageId,
      text: [
        `📝 <b>Manual Mode — ဘာသာပြန် စောင့်နေပါသည်</b>`,
        `🎬 ${label}`,
        `Web Manual Workspace မှာ Gemini prompt ကူးပြီး SRT ထုတ်နိုင်ပါပြီ။`,
      ].join("\n"),
      replyMarkup: {
        inline_keyboard: [[{ text: "Open Manual Workspace", url: `${appUrl}/manual?job=${encodeURIComponent(opts.jobId)}` }]],
      },
      fetchImpl: opts.fetchImpl,
    });
    return;
  }

  if (opts.status === "DONE") {
    const durStr = opts.outputSeconds ? `${Math.round(opts.outputSeconds)}s` : "Ready";
    const partsLine =
      opts.splitParts && opts.splitParts.length > 0
        ? `✂️ Split Video Parts: <b>${opts.splitParts.length} ခု</b>`
        : null;

    const lines = [
      `✅ <b>ALICE Recap Render ပြီးပါပြီ!</b>`,
      `🎬 ${label} (${escapeHtml(opts.mode)} · ${durStr})`,
      partsLine,
      ``,
      `Web Library ထဲမှာ MP4, Split Video Parts, SRT နှင့် PostKit တွေ ဒေါင်းယူနိုင်ပါပြီ။`,
    ].filter((x): x is string => x !== null);

    await sendTelegramMessage({
      botToken: opts.botToken,
      chatId: opts.telegram.chatId,
      replyToMessageId: opts.telegram.messageId,
      text: lines.join("\n"),
      replyMarkup: {
        inline_keyboard: [[{ text: "📥 Library မှာ ဒေါင်းယူမယ်", url: `${appUrl}/library` }]],
      },
      fetchImpl: opts.fetchImpl,
    });
    return;
  }

  if (opts.status === "FAILED" || opts.status === "CANCELLED") {
    const title =
      opts.status === "CANCELLED"
        ? `🚫 <b>အလုပ် ပယ်ဖျက်ပြီး Credit ပြန်အမ်းပြီးပါပြီ</b>`
        : `⚠️ <b>Render မအောင်မြင်ပါ — Credit ပြန်အမ်းပြီးပါပြီ</b>`;

    await sendTelegramMessage({
      botToken: opts.botToken,
      chatId: opts.telegram.chatId,
      replyToMessageId: opts.telegram.messageId,
      text: [
        title,
        `🎬 ${label}`,
        opts.errorMessage ? `အကြောင်းအရင်း: ${escapeHtml(opts.errorMessage)}` : null,
      ]
        .filter((x): x is string => x !== null)
        .join("\n"),
      fetchImpl: opts.fetchImpl,
    });
  }
}
