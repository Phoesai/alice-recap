# ADR 0001 — Password hashing: Argon2id with a scrypt fallback

- **Status:** accepted (M0)
- **Date:** 2026-11-16

## Context
Plan §3.1 requires Argon2id. Argon2id needs a native module (`@node-rs/argon2`),
which can fail to install on a restricted machine or a fresh CI runner. The repo
must be runnable on day one with `pnpm install && pnpm dev`.

## Decision
`packages/core/src/passwords.ts` tries to load `@node-rs/argon2` at runtime.
If present → Argon2id (m=19456, t=2, p=1, 32-byte output).
If absent → scrypt (64-byte key) with the self-describing prefix
`scrypt$1$<salt>$<hash>`.

Both formats are self-describing, and `needsRehash()` reports when a stored hash
should be upgraded on the next successful login.

## Consequences
- The project always runs; production should install `@node-rs/argon2` so the
  scrypt path is never exercised for new accounts.
- M1 login must call `needsRehash()` and transparently re-hash after a valid
  password check.
- Verification is constant-time in both paths.
