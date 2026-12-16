import type { PrismaClient } from "@prisma/client";
import { getSeedAdminBootstrapConfig, type SeedAdminBootstrapEnv } from "@alice/core/admin-bootstrap";
import { hashPassword } from "@alice/core/passwords";

type SeedUserClient = Pick<PrismaClient, "user">;

/** Create only the explicitly configured bootstrap admin; never infer defaults. */
export async function seedAdminAccount(
  client: SeedUserClient,
  rawEnv: SeedAdminBootstrapEnv = process.env,
  logger: Pick<Console, "log"> = console,
  options: { resetPassword?: boolean } = {},
): Promise<boolean> {
  const config = getSeedAdminBootstrapConfig(rawEnv);
  if (!config) {
    logger.log("admin bootstrap skipped: SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are not configured");
    return false;
  }

  const passwordHash = await hashPassword(config.password);
  const existing = await client.user.findUnique({ where: { email: config.email } });
  if (!existing) {
    await client.user.create({
      data: {
        email: config.email,
        name: "ALICE Admin",
        passwordHash,
        role: "ADMIN",
        licenseStatus: "ACTIVE",
        licensePlan: "LIFETIME",
        licenseExpiresAt: null,
        registeredDevices: [],
        planId: "studio",
        credits: 0,
      },
    });
    logger.log(`created configured bootstrap admin ${config.email}`);
    return true;
  }

  await client.user.update({
    where: { id: existing.id },
    data: {
      role: "ADMIN",
      licenseStatus: "ACTIVE",
      licensePlan: "LIFETIME",
      licenseExpiresAt: null,
      planId: "studio",
      ...((options.resetPassword || existing.role !== "ADMIN") ? { passwordHash } : {}),
    },
  });
  logger.log(`updated configured bootstrap admin ${config.email}`);
  return true;
}
