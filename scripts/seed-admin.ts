/**
 * Create or promote an admin account (plan §17 T1.5).
 * Usage: SEED_ADMIN_EMAIL=me@example.com SEED_ADMIN_PASSWORD='…' pnpm seed:admin
 */
import { prisma } from "@alice/db";
import { getSeedAdminBootstrapConfig } from "@alice/core/admin-bootstrap";
import { seedAdminAccount } from "../packages/db/src/admin-bootstrap.js";

try {
  const config = getSeedAdminBootstrapConfig(process.env);
  if (!config) {
    throw new Error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required to run seed:admin.");
  }
  await seedAdminAccount(prisma, process.env, console, { resetPassword: true });
} finally {
  await prisma.$disconnect();
}
