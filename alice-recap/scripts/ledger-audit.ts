/**
 * Ledger invariant I1 (plan §6.1): User.credits must equal sum(LedgerEntry.amount).
 * Run hourly in production (`pnpm ledger:audit`), and after every payment test.
 * Exit code 1 on mismatch so cron/CI can alert.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const users = await prisma.user.findMany({ select: { id: true, email: true, credits: true } });

  const sums = await prisma.ledgerEntry.groupBy({
    by: ["userId"],
    _sum: { amount: true },
  });
  const sumByUser = new Map(sums.map((row) => [row.userId, row._sum.amount ?? 0]));

  const mismatches = users
    .map((user) => ({
      id: user.id,
      email: user.email,
      credits: user.credits,
      ledgerSum: sumByUser.get(user.id) ?? 0,
    }))
    .filter((row) => row.credits !== row.ledgerSum);

  if (mismatches.length === 0) {
    console.log(`✅ ledger audit clean (${users.length} users)`);
    return;
  }

  console.error(`❌ ledger mismatch on ${mismatches.length} user(s):`);
  for (const row of mismatches) {
    console.error(`   ${row.email} credits=${row.credits} ledger=${row.ledgerSum} delta=${row.credits - row.ledgerSum}`);
  }
  process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
