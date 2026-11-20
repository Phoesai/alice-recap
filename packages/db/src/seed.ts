/**
 * ALICE Recap — seed data (M0/T0.3).
 * Idempotent: safe to run repeatedly (`pnpm db:seed`).
 *
 * Plans are admin-editable at runtime (§13.3) — these rows are just the defaults.
 * 1 credit = 1 minute of video. Prices are in the smallest display unit of each
 * currency (Ks / THB / USD dollars).
 */
import { prisma } from "./client.js";
import { hashPassword } from "@alice/core";

const PLANS = [
  { id: "free", credits: 0, priceMmk: 0, priceThb: 0, priceUsd: 0, maxLenMin: 10, manualOnly: true, perDay: 3, popular: false, priority: false, sort: 0 },
  { id: "starter", credits: 30, priceMmk: 5000, priceThb: 70, priceUsd: 2, maxLenMin: 15, manualOnly: false, perDay: null, popular: false, priority: false, sort: 1 },
  { id: "standard", credits: 90, priceMmk: 12000, priceThb: 170, priceUsd: 5, maxLenMin: 15, manualOnly: false, perDay: null, popular: true, priority: false, sort: 2 },
  { id: "studio", credits: 240, priceMmk: 28000, priceThb: 390, priceUsd: 11, maxLenMin: 15, manualOnly: false, perDay: null, popular: false, priority: true, sort: 3 },
] as const;

const SETTINGS: Array<{ key: string; value: unknown }> = [
  { key: "pricing", value: { creditsPerMinute: 1, freeJobsPerDay: 3 } },
  {
    key: "payments",
    value: {
      kpay: { enabled: true, qrPath: null, accountName: "", phone: "" },
      wavepay: { enabled: true, qrPath: null, accountName: "", phone: "" },
      thaiqr: { enabled: true, qrPath: null, accountName: "", phone: "" },
      stripe: { enabled: false },
      mock: false,
    },
  },
  { key: "limits", value: { maxUploadMb: 1024, maxVideoMinutes: 15, freeMaxVideoMinutes: 10, concurrentJobsPerUser: 2 } },
  { key: "retention", value: { freeHours: 12, paidHours: 168 } },
  { key: "maintenance", value: { on: false, message: "" } },
  { key: "breaker", value: { groq: "closed", assemblyai: "closed", gemini: "closed" } },
];

async function main() {
  for (const plan of PLANS) {
    await prisma.plan.upsert({
      where: { id: plan.id },
      create: { ...plan },
      update: { ...plan },
    });
  }
  console.log(`seeded ${PLANS.length} plans`);

  for (const setting of SETTINGS) {
    await prisma.setting.upsert({
      where: { key: setting.key },
      create: { key: setting.key, value: setting.value as object },
      update: { value: setting.value as object },
    });
  }
  console.log(`seeded ${SETTINGS.length} settings`);

  const email = (process.env.SEED_ADMIN_EMAIL ?? "admin@alice.local").toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? "ChangeMe123!";
  const existing = await prisma.user.findUnique({ where: { email } });

  if (!existing) {
    await prisma.user.create({
      data: {
        email,
        name: "ALICE Admin",
        passwordHash: await hashPassword(password),
        role: "ADMIN",
        planId: "studio",
        credits: 0,
      },
    });
    console.log(`created admin ${email}`);
    if (!process.env.SEED_ADMIN_PASSWORD) {
      console.warn("⚠️  default admin password used — change it before any public deployment");
    }
  } else {
    console.log(`admin ${email} already exists (skipped)`);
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
