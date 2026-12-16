export interface SeedAdminBootstrapConfig {
  email: string;
  password: string;
}

export interface SeedAdminBootstrapEnv {
  NODE_ENV?: string;
  SEED_ADMIN_EMAIL?: string;
  SEED_ADMIN_PASSWORD?: string;
}

const PLACEHOLDER_PASSWORDS = new Set([
  "changeme",
  "changeme123",
  "changeme1234",
  "changeit",
  "defaultpassword",
  "defaultpassword123",
  "examplepassword",
  "password123",
  "password1234",
  "password12345",
  "admin123456",
  "admin1234567",
  "testpassword123",
  "yourpassword",
  "yourpasswordhere",
  "replacewithpassword",
]);

function compactPassword(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isPlaceholderSeedAdminPassword(password: string): boolean {
  const compact = compactPassword(password);
  if (PLACEHOLDER_PASSWORDS.has(compact)) return true;
  return /^(?:change(?:me|it)?|default|placeholder|replace(?:me|this)?|yourpassword|password|admin|secret|example|sample|testpassword)\d{0,12}$/.test(
    compact,
  );
}

/**
 * Resolve the explicitly configured administrator bootstrap.
 * Non-production seeds may omit both values; production must provide both.
 * Partially configured or weak values are rejected rather than guessed.
 */
export function getSeedAdminBootstrapConfig(
  rawEnv: SeedAdminBootstrapEnv,
): SeedAdminBootstrapConfig | null {
  const email = rawEnv.SEED_ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  const password = rawEnv.SEED_ADMIN_PASSWORD ?? "";

  if (!email && !password) {
    if (rawEnv.NODE_ENV?.trim().toLowerCase() === "production") {
      throw new Error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required in production.");
    }
    return null;
  }
  if (!email || !password) {
    throw new Error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be configured together.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("SEED_ADMIN_EMAIL must be a valid email address.");
  }
  if (password.length < 12) {
    throw new Error("SEED_ADMIN_PASSWORD must be at least 12 characters.");
  }
  const characterClasses = [/[a-z]/.test(password), /[A-Z]/.test(password), /\d/.test(password), /[^A-Za-z0-9]/.test(password)];
  if (characterClasses.filter(Boolean).length < 3) {
    throw new Error("SEED_ADMIN_PASSWORD must use at least three character classes.");
  }
  if (isPlaceholderSeedAdminPassword(password)) {
    throw new Error("SEED_ADMIN_PASSWORD cannot use a placeholder value.");
  }

  return { email, password };
}
