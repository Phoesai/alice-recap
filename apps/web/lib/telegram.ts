import crypto from "node:crypto";
import { prisma } from "@alice/db";
import {
  ADMIN_UNLIMITED_MAX_LEN_MIN,
  checkJobAdmission,
  creditsForJob,
  isUnlimitedAdmin,
} from "@alice/core/credit";
import { ApiError } from "@alice/core/errors";
import { DEFAULT_LOOK, lookSchema } from "@alice/core/look";
import { isAllowedSourceUrl } from "@alice/core/upload";
import { storage } from "@alice/pipeline";
import { env } from "@/lib/env";
import { ACTIVE_JOB_STATUSES, utcDayStart } from "@/lib/jobs";
import { enqueuePipelineStart } from "@/lib/queue";
import { randomToken } from "@/lib/session";

export type TelegramPrefs = {
  chatId: string;
  username?: string;
  firstName?: string;
  linkedAt: string;
  mode: "AI" | "PRO" | "SUBTITLE" | "MANUAL";
  lang: "my" | "th" | "en";
};

export type TelegramPairRecord = {
  userId: string;
  expiresAt: string;
};

export type TelegramChatRecord = {
  userId: string;
  chatId: string;
  username?: string;
  firstName?: string;
  linkedAt: string;
};

export const TELEGRAM_BOT_MAX_FILE_BYTES = 20 * 1024 * 1024; // Standard Telegram Bot API getFile limit

export function verifyTelegramSecretHeader(headerValue: string | null): boolean {
  const configured = env().TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!configured) {
    throw new ApiError("NOT_IMPLEMENTED", "Telegram webhook secret is not configured.");
  }
  if (!headerValue) return false;
  const a = Buffer.from(headerValue.trim(), "utf8");
  const b = Buffer.from(configured, "utf8");
  if (a.byteLength !== b.byteLength) return false;
  return crypto.timingSafeEqual(a, b);
}

export function readTelegramPrefs(rawPrefs: unknown): TelegramPrefs | null {
  if (!rawPrefs || typeof rawPrefs !== "object") return null;
  const tg = (rawPrefs as Record<string, unknown>).telegram;
  if (!tg || typeof tg !== "object") return null;
  const rec = tg as Record<string, unknown>;
  if (typeof rec.chatId !== "string" || !rec.chatId.trim()) return null;
  const mode =
    rec.mode === "AI" || rec.mode === "PRO" || rec.mode === "SUBTITLE" || rec.mode === "MANUAL"
      ? rec.mode
      : "PRO";
  const lang = rec.lang === "my" || rec.lang === "th" || rec.lang === "en" ? rec.lang : "my";
  return {
    chatId: rec.chatId.trim(),
    username: typeof rec.username === "string" ? rec.username : undefined,
    firstName: typeof rec.firstName === "string" ? rec.firstName : undefined,
    linkedAt: typeof rec.linkedAt === "string" ? rec.linkedAt : new Date().toISOString(),
    mode,
    lang,
  };
}

export async function createTelegramPairToken(userId: string): Promise<{
  token: string;
  command: string;
  deepLink: string | null;
  expiresAt: string;
}> {
  const token = `tg_${randomToken(12)}`;
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  await prisma.setting.upsert({
    where: { key: `telegram:pair:${token}` },
    create: { key: `telegram:pair:${token}`, value: { userId, expiresAt } satisfies TelegramPairRecord },
    update: { value: { userId, expiresAt } satisfies TelegramPairRecord },
  });

  const botUsername = env().TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "");
  return {
    token,
    command: `/start ${token}`,
    deepLink: botUsername ? `https://t.me/${botUsername}?start=${token}` : null,
    expiresAt,
  };
}

export async function completeTelegramPairing(params: {
  token: string;
  chatId: string;
  username?: string;
  firstName?: string;
}): Promise<{ ok: true; userId: string; mode: string; lang: string; credits: number } | { ok: false; reason: string }> {
  const pairKey = `telegram:pair:${params.token.trim()}`;
  const pairRow = await prisma.setting.findUnique({ where: { key: pairKey } });
  const record = pairRow?.value as TelegramPairRecord | undefined;

  if (!record?.userId || !record.expiresAt || new Date(record.expiresAt).getTime() < Date.now()) {
    return { ok: false, reason: "INVALID_OR_EXPIRED_TOKEN" };
  }

  // Consume single-use token
  await prisma.setting.deleteMany({ where: { key: pairKey } });

  const chatKey = `telegram:chat:${params.chatId}`;
  const prevChatRow = await prisma.setting.findUnique({ where: { key: chatKey } });
  const prevUserId = (prevChatRow?.value as TelegramChatRecord | undefined)?.userId;

  if (prevUserId && prevUserId !== record.userId) {
    const prevUser = await prisma.user.findUnique({ where: { id: prevUserId } });
    if (prevUser) {
      const p = { ...((prevUser.prefs as Record<string, unknown> | null) ?? {}) };
      delete p.telegram;
      await prisma.user.update({ where: { id: prevUserId }, data: { prefs: p as object } });
    }
  }

  const user = await prisma.user.findUnique({ where: { id: record.userId } });
  if (!user || user.banned) {
    return { ok: false, reason: "USER_UNAVAILABLE" };
  }

  const currentPrefs = (user.prefs as Record<string, unknown> | null) ?? {};
  const defaultMode = isUnlimitedAdmin(user) || user.planId !== "free" ? "PRO" : "MANUAL";
  const defaultLang = user.locale === "th" || user.locale === "en" ? user.locale : "my";
  const linkedAt = new Date().toISOString();

  const nextTg: TelegramPrefs = {
    chatId: params.chatId,
    ...(params.username ? { username: params.username } : {}),
    ...(params.firstName ? { firstName: params.firstName } : {}),
    linkedAt,
    mode: defaultMode,
    lang: defaultLang,
  };

  await prisma.user.update({
    where: { id: user.id },
    data: {
      prefs: {
        ...currentPrefs,
        telegram: nextTg,
      } as object,
    },
  });

  await prisma.setting.upsert({
    where: { key: chatKey },
    create: {
      key: chatKey,
      value: {
        userId: user.id,
        chatId: params.chatId,
        ...(params.username ? { username: params.username } : {}),
        ...(params.firstName ? { firstName: params.firstName } : {}),
        linkedAt,
      } satisfies TelegramChatRecord,
    },
    update: {
      value: {
        userId: user.id,
        chatId: params.chatId,
        ...(params.username ? { username: params.username } : {}),
        ...(params.firstName ? { firstName: params.firstName } : {}),
        linkedAt,
      } satisfies TelegramChatRecord,
    },
  });

  await prisma.funnelEvent
    .create({
      data: {
        userId: user.id,
        step: "auth:telegram_pair",
        meta: {
          email: user.email,
          method: "telegram",
          role: user.role,
          success: true,
          chatId: params.chatId,
          username: params.username ?? null,
        },
      },
    })
    .catch(() => {});

  return {
    ok: true,
    userId: user.id,
    mode: nextTg.mode,
    lang: nextTg.lang,
    credits: user.credits,
  };
}

export async function unlinkTelegramAccount(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return;

  const existing = readTelegramPrefs(user.prefs);
  if (existing?.chatId) {
    await prisma.setting.deleteMany({ where: { key: `telegram:chat:${existing.chatId}` } });
  }

  const nextPrefs = { ...((user.prefs as Record<string, unknown> | null) ?? {}) };
  delete nextPrefs.telegram;
  await prisma.user.update({
    where: { id: userId },
    data: { prefs: nextPrefs as object },
  });
}

export async function updateTelegramPreferences(
  userId: string,
  patch: { mode?: "AI" | "PRO" | "SUBTITLE" | "MANUAL"; lang?: "my" | "th" | "en" },
): Promise<TelegramPrefs | null> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return null;

  const currentPrefs = (user.prefs as Record<string, unknown> | null) ?? {};
  const existing = readTelegramPrefs(currentPrefs);
  if (!existing) return null;

  const next: TelegramPrefs = {
    ...existing,
    ...(patch.mode ? { mode: patch.mode } : {}),
    ...(patch.lang ? { lang: patch.lang } : {}),
  };

  await prisma.user.update({
    where: { id: userId },
    data: { prefs: { ...currentPrefs, telegram: next } as object },
  });
  return next;
}

export async function resolveUserByTelegramChat(chatId: string) {
  const row = await prisma.setting.findUnique({ where: { key: `telegram:chat:${chatId}` } });
  const rec = row?.value as TelegramChatRecord | undefined;
  if (!rec?.userId) return null;

  const user = await prisma.user.findUnique({ where: { id: rec.userId } });
  if (!user || user.banned) return null;

  const tgPrefs = readTelegramPrefs(user.prefs);
  if (!tgPrefs || tgPrefs.chatId !== String(chatId)) return null;

  return { user, tgPrefs };
}

export function extractAllowedVideoUrlFromText(text: string): string | null {
  const matches = text.match(/https?:\/\/[^\s<>()]+/gi) ?? [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[),.!?;:'"]+$/, "");
    if (isAllowedSourceUrl(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

export async function downloadTelegramFileBytes(opts: {
  fileId: string;
  botToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ bytes: Buffer; filePath: string }> {
  const token = opts.botToken?.trim() || env().TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new ApiError("NOT_IMPLEMENTED", "TELEGRAM_BOT_TOKEN is not configured.");
  }
  const fetcher = opts.fetchImpl ?? fetch;
  const metaRes = await fetcher(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(opts.fileId)}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  if (!metaRes.ok) {
    throw new ApiError("LINK_UNREACHABLE", `Telegram getFile failed (${metaRes.status}).`);
  }
  const meta = (await metaRes.json()) as {
    ok?: boolean;
    result?: { file_path?: string; file_size?: number };
    description?: string;
  };
  if (!meta.ok || !meta.result?.file_path) {
    throw new ApiError("LINK_UNREACHABLE", meta.description ?? "Telegram getFile returned no path.");
  }
  if (meta.result.file_size && meta.result.file_size > TELEGRAM_BOT_MAX_FILE_BYTES) {
    throw new ApiError(
      "UPLOAD_SIZE_EXCEEDED",
      "Telegram Bot API supports files up to 20 MB. Please upload larger videos on Web Studio.",
    );
  }

  const dlRes = await fetcher(
    `https://api.telegram.org/file/bot${token}/${meta.result.file_path}`,
    { signal: AbortSignal.timeout(60_000) },
  );
  if (!dlRes.ok) {
    throw new ApiError("LINK_UNREACHABLE", `Failed downloading Telegram file (${dlRes.status}).`);
  }
  const arr = await dlRes.arrayBuffer();
  const bytes = Buffer.from(arr);
  if (bytes.byteLength === 0) {
    throw new ApiError("UPLOAD_EMPTY_CHUNK", "Telegram file was empty.");
  }
  return { bytes, filePath: meta.result.file_path };
}

export async function createTelegramSyncedJob(opts: {
  userId: string;
  chatId: string;
  messageId?: number;
  sourceKind: "VIDEO" | "AUDIO" | "LINK";
  sourceName?: string;
  sourceUrl?: string;
  sourceSeconds?: number;
  fileBytes?: Buffer;
  mode?: "AI" | "PRO" | "SUBTITLE" | "MANUAL";
  lang?: "my" | "th" | "en";
}) {
  const cfg = env();
  const maint = await prisma.setting.findUnique({ where: { key: "maintenance" } });
  const maintVal = maint?.value as { on?: boolean; message?: string } | undefined;
  if (maintVal?.on) {
    throw new ApiError("MAINTENANCE", maintVal.message || "Maintenance in progress.");
  }

  if (opts.sourceKind === "LINK") {
    if (!opts.sourceUrl || !isAllowedSourceUrl(opts.sourceUrl)) {
      throw new ApiError("LINK_UNREACHABLE", "Unsupported or unreachable video URL.");
    }
  }

  const jobId = `job_${randomToken(12)}`;
  const sourcePath = opts.sourceKind === "LINK" ? null : `jobs/${jobId}/source.bin`;

  if (sourcePath && opts.fileBytes) {
    await storage.writeFile(sourcePath, opts.fileBytes);
  }

  try {
    const job = await prisma.$transaction(async (tx) => {
      const freshUser = await tx.user.findUnique({ where: { id: opts.userId } });
      if (!freshUser) throw new ApiError("AUTH_REQUIRED");
      if (freshUser.banned) throw new ApiError("ACCOUNT_BANNED");

      const adminUnlimited = isUnlimitedAdmin(freshUser);
      const plan = await tx.plan.findUnique({ where: { id: freshUser.planId } });
      const freeJobsPerDay = plan?.perDay ?? cfg.FREE_JOBS_PER_DAY;
      const maxLenMin = adminUnlimited
        ? Math.max(plan?.maxLenMin ?? 15, ADMIN_UNLIMITED_MAX_LEN_MIN)
        : (plan?.maxLenMin ?? cfg.MAX_VIDEO_MINUTES);

      if (opts.sourceSeconds && opts.sourceSeconds > maxLenMin * 60) {
        throw new ApiError("PLAN_LIMIT_VIDEO_LENGTH", `Video exceeds ${maxLenMin} min limit.`, {
          max: maxLenMin,
        });
      }

      const rawPrefs = (freshUser.prefs as Record<string, unknown> | null) ?? {};
      const tgPrefs = readTelegramPrefs(rawPrefs);
      const effectiveMode =
        opts.mode ?? tgPrefs?.mode ?? (adminUnlimited || freshUser.planId !== "free" ? "PRO" : "MANUAL");
      const effectiveLang =
        opts.lang ??
        tgPrefs?.lang ??
        (freshUser.locale === "th" || freshUser.locale === "en" ? freshUser.locale : "my");

      const lookParsed = lookSchema.safeParse(rawPrefs.look);
      const baseLook = lookParsed.success ? lookParsed.data : DEFAULT_LOOK;
      const voiceId = typeof rawPrefs.voice === "string" ? rawPrefs.voice : null;
      const fontId = typeof rawPrefs.font === "string" ? rawPrefs.font : baseLook.fontId;

      const todayStart = utcDayStart();
      const dailyJobsCount =
        freshUser.dailyJobsDate && freshUser.dailyJobsDate >= todayStart
          ? freshUser.dailyJobsCount
          : 0;

      const concurrentJobs = await tx.job.count({
        where: {
          userId: freshUser.id,
          status: { in: [...ACTIVE_JOB_STATUSES] },
        },
      });

      const cost =
        adminUnlimited || effectiveMode === "MANUAL"
          ? 0
          : creditsForJob(opts.sourceSeconds ?? 60, effectiveMode);

      const admission = checkJobAdmission({
        role: freshUser.role,
        credits: freshUser.credits,
        cost,
        planId: freshUser.planId,
        dailyJobsCount,
        freeJobsPerDay,
        concurrentJobs,
        maxConcurrentJobs: cfg.CONCURRENT_JOBS_PER_USER,
        mode: effectiveMode,
      });

      if (!admission.ok) {
        throw new ApiError(admission.code, undefined, admission.details);
      }

      if (cost > 0) {
        const debited = await tx.user.updateMany({
          where: { id: freshUser.id, credits: { gte: cost } },
          data: { credits: { decrement: cost } },
        });
        if (debited.count === 0) throw new ApiError("INSUFFICIENT_CREDITS");
      }

      await tx.user.update({
        where: { id: freshUser.id },
        data: {
          dailyJobsDate: new Date(),
          dailyJobsCount: dailyJobsCount + 1,
        },
      });

      const created = await tx.job.create({
        data: {
          id: jobId,
          userId: freshUser.id,
          mode: effectiveMode,
          status: "QUEUED",
          stage: "probe",
          progress: 0,
          sourceKind: opts.sourceKind,
          sourceName: opts.sourceName ?? (opts.sourceKind === "LINK" ? "Telegram Link" : "Telegram Video"),
          sourceSize: opts.fileBytes ? BigInt(opts.fileBytes.byteLength) : null,
          sourceReceived: opts.fileBytes ? BigInt(opts.fileBytes.byteLength) : BigInt(0),
          sourceSeconds: opts.sourceSeconds ?? null,
          sourcePath,
          sourceUrl: opts.sourceUrl ?? null,
          lang: effectiveLang,
          voiceId,
          fontId,
          look: baseLook as object,
          script: {
            telegram: {
              chatId: opts.chatId,
              ...(opts.messageId ? { messageId: opts.messageId } : {}),
              autoServerRender: true,
            },
          } as object,
          creditsHeld: cost,
          creditsCharged: 0,
        },
      });

      if (cost > 0) {
        await tx.ledgerEntry.create({
          data: {
            userId: freshUser.id,
            type: "HOLD",
            amount: -cost,
            balanceAfter: freshUser.credits - cost,
            jobId: created.id,
            idempotencyKey: `hold:${created.id}`,
            note: `Telegram ${effectiveMode} job hold (${cost} credits)`,
          },
        });
      }

      await tx.jobEvent.create({
        data: {
          jobId: created.id,
          stage: "upload",
          status: "QUEUED",
          level: "info",
          message: `Synced from Telegram (${opts.sourceKind})`,
        },
      });

      await tx.funnelEvent.create({
        data: {
          userId: freshUser.id,
          step: "job_created",
          meta: { jobId: created.id, mode: effectiveMode, channel: "telegram" },
        },
      });

      return created;
    });

    await enqueuePipelineStart(job.id, "probe");
    return job;
  } catch (err) {
    if (sourcePath) {
      await storage.removeJobDir(jobId).catch(() => {});
    }
    throw err;
  }
}
