/**
 * Create or promote an admin account (plan §17 T1.5).
 * Usage: SEED_ADMIN_EMAIL=me@example.com SEED_ADMIN_PASSWORD='…' pnpm seed:admin
 */
import { prisma } from "@alice/db";
import { hashPassword } from "@alice/core";

const email = process.env.SEED_ADMIN_EMAIL;
const password = process.env.SEED_ADMIN_PASSWORD;

if (!email || !password) {
  console.error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required");
  process.exit(1);
}

const existing = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

if (existing) {
  await prisma.user.update({
    where: { id: existing.id },
    data: { role: "ADMIN", passwordHash: await hashPassword(password) },
  });
  console.log(`promoted ${email} to ADMIN and reset the password`);
} else {
  await prisma.user.create({
    data: {
      email: email.toLowerCase(),
      name: "ALICE Admin",
      passwordHash: await hashPassword(password),
      role: "ADMIN",
      planId: "studio",
    },
  });
  console.log(`created ADMIN ${email}`);
}

await prisma.$disconnect();
