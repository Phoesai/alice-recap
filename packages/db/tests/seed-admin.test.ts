import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "@alice/core/passwords";
import { seedAdminAccount } from "../src/admin-bootstrap";

function makeClient(existing: Record<string, unknown> | null = null) {
  return {
    user: {
      findUnique: vi.fn(async () => existing),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
    },
  };
}

describe("safe seeded admin bootstrap", () => {
  let logger: Pick<Console, "log">;

  beforeEach(() => {
    logger = { log: vi.fn() };
  });

  it("skips admin creation in development when bootstrap credentials are missing", async () => {
    const client = makeClient();

    await expect(seedAdminAccount(client as never, { NODE_ENV: "development" }, logger)).resolves.toBe(false);
    expect(client.user.findUnique).not.toHaveBeenCalled();
    expect(client.user.create).not.toHaveBeenCalled();
    expect(client.user.update).not.toHaveBeenCalled();
  });

  it("requires bootstrap credentials for production seeds", async () => {
    const client = makeClient();

    await expect(seedAdminAccount(client as never, { NODE_ENV: "production" }, logger)).rejects.toThrow(
      /required in production/,
    );
    expect(client.user.findUnique).not.toHaveBeenCalled();
    expect(client.user.create).not.toHaveBeenCalled();
  });

  it("refuses the former ChangeMe123! placeholder without creating an admin", async () => {
    const client = makeClient();

    await expect(
      seedAdminAccount(
        client as never,
        { SEED_ADMIN_EMAIL: "owner@example.com", SEED_ADMIN_PASSWORD: "ChangeMe123!" },
        logger,
      ),
    ).rejects.toThrow(/placeholder/);
    expect(client.user.findUnique).not.toHaveBeenCalled();
    expect(client.user.create).not.toHaveBeenCalled();
  });

  it("refuses partial, short, and insufficiently complex bootstrap credentials", async () => {
    const client = makeClient();
    await expect(
      seedAdminAccount(client as never, { SEED_ADMIN_EMAIL: "owner@example.com" }, logger),
    ).rejects.toThrow(/configured together/);
    await expect(
      seedAdminAccount(
        client as never,
        { SEED_ADMIN_EMAIL: "owner@example.com", SEED_ADMIN_PASSWORD: "Short1!" },
        logger,
      ),
    ).rejects.toThrow(/at least 12 characters/);
    await expect(
      seedAdminAccount(
        client as never,
        { SEED_ADMIN_EMAIL: "owner@example.com", SEED_ADMIN_PASSWORD: "longpasswordonly" },
        logger,
      ),
    ).rejects.toThrow(/three character classes/);
    expect(client.user.create).not.toHaveBeenCalled();
  });

  it("does not reset an existing admin password on every seed, but promotes configured users with the bootstrap password", async () => {
    const password = "Cedar!River2026";
    const existingAdmin = makeClient({ id: "existing-admin", role: "ADMIN", passwordHash: "old-hash" });
    const env = { SEED_ADMIN_EMAIL: "owner@example.com", SEED_ADMIN_PASSWORD: password };

    await seedAdminAccount(existingAdmin as never, env, logger);
    expect(existingAdmin.user.update).toHaveBeenCalledTimes(1);
    expect(existingAdmin.user.update.mock.calls[0]?.[0].data.passwordHash).toBeUndefined();

    await seedAdminAccount(existingAdmin as never, env, logger, { resetPassword: true });
    expect(existingAdmin.user.update).toHaveBeenCalledTimes(2);
    expect(existingAdmin.user.update.mock.calls[1]?.[0].data.passwordHash).not.toBe("old-hash");

    const existingUser = makeClient({ id: "existing-user", role: "USER", passwordHash: "user-hash" });
    await seedAdminAccount(existingUser as never, env, logger);
    const promoted = existingUser.user.update.mock.calls[0]?.[0].data;
    expect(await verifyPassword(String(promoted?.passwordHash), password)).toBe(true);
  });

  it("creates only the explicitly configured admin with the supplied password hash", async () => {
    const client = makeClient();
    const password = "Cedar!River2026";

    await expect(
      seedAdminAccount(
        client as never,
        { SEED_ADMIN_EMAIL: "Owner@Example.com", SEED_ADMIN_PASSWORD: password },
        logger,
      ),
    ).resolves.toBe(true);

    expect(client.user.findUnique).toHaveBeenCalledWith({ where: { email: "owner@example.com" } });
    expect(client.user.create).toHaveBeenCalledTimes(1);
    const created = client.user.create.mock.calls[0]?.[0].data;
    expect(created?.email).toBe("owner@example.com");
    expect(created?.role).toBe("ADMIN");
    expect(await verifyPassword(String(created?.passwordHash), password)).toBe(true);
  });
});
