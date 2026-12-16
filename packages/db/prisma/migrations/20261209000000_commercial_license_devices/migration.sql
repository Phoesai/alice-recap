CREATE TYPE "LicenseStatus" AS ENUM ('PENDING', 'ACTIVE', 'EXPIRED', 'SUSPENDED');
CREATE TYPE "LicensePlan" AS ENUM ('NONE', 'PASS_30D', 'LIFETIME');
ALTER TABLE "User" ADD COLUMN "licenseStatus" "LicenseStatus" NOT NULL DEFAULT 'PENDING';
ALTER TABLE "User" ADD COLUMN "licensePlan" "LicensePlan" NOT NULL DEFAULT 'NONE';
ALTER TABLE "User" ADD COLUMN "licenseExpiresAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "registeredDevices" JSONB NOT NULL DEFAULT '[]';
-- Existing admins are trusted operators; configured admin email registration remains controlled by existing auth policy.
UPDATE "User" SET "licenseStatus" = 'ACTIVE', "licensePlan" = 'LIFETIME' WHERE "role" = 'ADMIN';
