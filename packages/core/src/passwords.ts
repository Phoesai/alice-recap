/**
 * ALICE Recap — password hashing.
 * Target algorithm is Argon2id (plan §3.1). `@node-rs/argon2` is used when it is
 * installed; otherwise we fall back to scrypt so the repo runs with zero native
 * build requirements during M0. Both produce self-describing strings, so a
 * migration can re-hash on next login. See docs/adr/0001-password-hashing.md.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
) => Promise<Buffer>;

const SCRYPT_PREFIX = "scrypt$1";
const KEYLEN = 64;

type Argon2Module = {
  hash(password: string, options?: Record<string, unknown>): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
};

let argon2: Argon2Module | null | undefined;

async function loadArgon2(): Promise<Argon2Module | null> {
  if (argon2 !== undefined) return argon2;
  try {
    // Optional dependency: resolved at runtime only. Keeping it dynamic means the
    // repo installs and typechecks without the native module (see ADR 0001).
    const specifier = "@node-rs/argon2";
    const mod = (await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier)) as unknown as Argon2Module;
    argon2 = mod;
  } catch {
    argon2 = null;
  }
  return argon2;
}

export async function hashPassword(password: string): Promise<string> {
  const a = await loadArgon2();
  if (a) {
    return a.hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1, outputLen: 32, algorithm: 2 });
  }
  const salt = randomBytes(16);
  const derived = await scrypt(password.normalize("NFKC"), salt, KEYLEN);
  return `${SCRYPT_PREFIX}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  if (hash.startsWith(`${SCRYPT_PREFIX}$`)) {
    const [alg, ver, saltB64, keyB64] = hash.split("$");
    if (alg !== "scrypt" || ver !== "1" || !saltB64 || !keyB64) return false;
    const derived = await scrypt(password.normalize("NFKC"), Buffer.from(saltB64, "base64url"), KEYLEN);
    const expected = Buffer.from(keyB64, "base64url");
    if (expected.length !== derived.length) return false;
    return timingSafeEqual(derived, expected);
  }
  const a = await loadArgon2();
  if (!a) return false;
  try {
    return await a.verify(hash, password);
  } catch {
    return false;
  }
}

/** True when a stored hash should be upgraded on next successful login. */
export function needsRehash(hash: string): boolean {
  return hash.startsWith(`${SCRYPT_PREFIX}$`);
}
