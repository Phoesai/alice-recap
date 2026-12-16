/**
 * ALICE Recap — seed data (M0/T0.3).
 * Idempotent: safe to run repeatedly (`pnpm db:seed` and Render startup).
 *
 * Plans & payment credentials are admin-editable at runtime — restarts preserve
 * admin edits while safely upgrading payment method keys (KBZPay, AYA Pay, MMQR, Wave Money).
 */
import { prisma } from "./client.js";
import { getAdminEmailList, hashPassword } from "@alice/core";

const PLANS = [
  { id: "free", credits: 0, priceMmk: 0, priceThb: 0, priceUsd: 0, maxLenMin: 10, manualOnly: true, perDay: 3, popular: false, priority: false, sort: 0 },
  { id: "starter", credits: 30, priceMmk: 5000, priceThb: 0, priceUsd: 2, maxLenMin: 15, manualOnly: false, perDay: null, popular: false, priority: false, sort: 1 },
  { id: "standard", credits: 90, priceMmk: 12000, priceThb: 0, priceUsd: 5, maxLenMin: 15, manualOnly: false, perDay: null, popular: true, priority: false, sort: 2 },
  { id: "studio", credits: 240, priceMmk: 28000, priceThb: 0, priceUsd: 11, maxLenMin: 15, manualOnly: false, perDay: null, popular: false, priority: true, sort: 3 },
] as const;

const DEFAULT_PAYMENTS = {
  kpay: { enabled: true, qrPath: null, accountName: "", phone: "" },
  ayapay: { enabled: true, qrPath: null, accountName: "", phone: "" },
  mmqr: { enabled: true, qrPath: null, accountName: "", phone: "" },
  wavemoney: { enabled: true, qrPath: null, accountName: "", phone: "" },
  stripe: { enabled: false },
  mock: false,
};

const SETTINGS: Array<{ key: string; value: unknown }> = [
  { key: "pricing", value: { creditsPerMinute: 1, freeJobsPerDay: 3 } },
  { key: "limits", value: { maxUploadMb: 1024, maxVideoMinutes: 15, freeMaxVideoMinutes: 10, concurrentJobsPerUser: 2 } },
  { key: "retention", value: { freeHours: 12, paidHours: 168 } },
  { key: "maintenance", value: { on: false, message: "" } },
  { key: "breaker", value: { groq: "closed", assemblyai: "closed", gemini: "closed" } },
];

async function ensurePayMethodEnum() {
  for (const val of ["AYAPAY", "MMQR"]) {
    try {
      await prisma.$executeRawUnsafe(
        `ALTER TYPE "PayMethod" ADD VALUE IF NOT EXISTS '${val}'`,
      );
    } catch {
      // ignore if enum already exists or provider doesn't support ALTER TYPE
    }
  }
}

async function main() {
  await ensurePayMethodEnum();

  for (const plan of PLANS) {
    await prisma.plan.upsert({
      where: { id: plan.id },
      create: { ...plan },
      update: {},
    });
  }
  console.log(`seeded ${PLANS.length} plans`);

  for (const setting of SETTINGS) {
    await prisma.setting.upsert({
      where: { key: setting.key },
      create: { key: setting.key, value: setting.value as object },
      update: {},
    });
  }

  const existingPay = await prisma.setting.findUnique({ where: { key: "payments" } });
  if (!existingPay) {
    await prisma.setting.create({
      data: { key: "payments", value: DEFAULT_PAYMENTS as object },
    });
  } else {
    const raw = (existingPay.value ?? {}) as Record<string, unknown>;
    const legacyWave = raw.wavemoney ?? raw.wavepay;
    const migratedPayments = {
      kpay: raw.kpay ?? DEFAULT_PAYMENTS.kpay,
      ayapay: raw.ayapay ?? DEFAULT_PAYMENTS.ayapay,
      mmqr: raw.mmqr ?? DEFAULT_PAYMENTS.mmqr,
      wavemoney: legacyWave ?? DEFAULT_PAYMENTS.wavemoney,
      stripe: raw.stripe ?? DEFAULT_PAYMENTS.stripe,
      mock: Boolean(raw.mock),
    };
    await prisma.setting.update({
      where: { key: "payments" },
      data: { value: migratedPayments as object },
    });
  }
  console.log(`seeded ${SETTINGS.length + 1} settings`);

  const primarySeed = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const adminEmails = new Set<string>([
    ...getAdminEmailList(process.env.ADMIN_EMAILS),
    ...(primarySeed ? [primarySeed] : []),
  ]);
  const password = process.env.SEED_ADMIN_PASSWORD ?? "ChangeMe123!";
  const hashedDefaultPassword = await hashPassword(password);

  for (const email of adminEmails) {
    const existing = await prisma.user.findUnique({ where: { email } });
    const displayName =
      email === "starex9848@gmail.com"
        ? "ALICE Primary Admin"
        : email === "phoesai999@gmail.com"
          ? "ALICE Backup Admin"
          : "ALICE Admin";

    if (!existing) {
      await prisma.user.create({
        data: {
          email,
          name: displayName,
          passwordHash: hashedDefaultPassword,
          role: "ADMIN",
          licenseStatus: "ACTIVE",
          licensePlan: "LIFETIME",
          licenseExpiresAt: null,
          registeredDevices: [],
          planId: "studio",
          credits: 0,
        },
      });
      console.log(`created admin ${email}`);
    } else if (existing.role !== "ADMIN" || existing.planId !== "studio" || existing.licenseStatus !== "ACTIVE" || existing.licensePlan !== "LIFETIME" || process.env.SEED_ADMIN_PASSWORD) {
      await prisma.user.update({
        where: { id: existing.id },
        data: {
          role: "ADMIN",
          licenseStatus: "ACTIVE",
          licensePlan: "LIFETIME",
          licenseExpiresAt: null,
          planId: "studio",
          ...(process.env.SEED_ADMIN_PASSWORD ? { passwordHash: hashedDefaultPassword } : {}),
        },
      });
      console.log(`promoted admin ${email}`);
    } else {
      console.log(`admin ${email} already exists (skipped)`);
    }
  }

  if (!process.env.SEED_ADMIN_PASSWORD) {
    console.warn("⚠️  default admin password used for newly created admins — change it before any public deployment");
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
