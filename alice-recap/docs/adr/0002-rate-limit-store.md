# ADR 0002 — Rate limit storage: in-process for M0, Redis from M1

- **Status:** accepted (M0)
- **Date:** 2026-11-16

## Context
Plan §15.4 requires a Redis sliding-window limiter. M0 must run with only
`docker compose up -d` and no application-level Redis dependency inside Next
middleware (edge runtime, no long-lived connections).

## Decision
`apps/web/lib/rate-limit.ts` exposes `rateLimit(ruleId, identity)` behind a tiny
interface backed by an in-process `Map` for M0. Rules (auth 10/min,
job_create 6/min, upload_chunk 60/min, default 120/min) already match plan §7.1.

## Consequences
- Per-instance limits only — acceptable while there is a single web instance.
- M1 replaces the `buckets` Map with Redis (`INCR` + `EXPIRE` or a sorted-set
  sliding window) behind the same function signature; no call sites change.
- Tests must call `__resetRateLimits()` between cases.
