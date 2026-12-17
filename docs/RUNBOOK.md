# ALICE Recap — Production Deploy & Incident Runbook (M7 §19)

## 1. Free-Cost Production Topology (Oracle Always Free ARM VM)

Single 4 OCPU / 24 GB RAM VM running `docker-compose.prod.yml`:

| Service | Role | Notes |
|---|---|---|
| `caddy` | TLS (`Let's Encrypt` via `$DOMAIN`) + gzip/zstd + reverse proxy | Ports `80` / `443`, `max_size 25MB` |
| `web` | Next.js 15 standalone server (`0.0.0.0:3000`) | Shares `storage_data` volume at `/data/storage` |
| `worker` | BullMQ job processor + 15m retention cron + 60m ledger audit cron | Runs built `apps/worker/dist/index.mjs`; shares `storage_data` volume |
| `postgres` | PostgreSQL 16 (metadata, users, jobs, ledger, orders) | Persisted on `pgdata` volume |
| `redis` | Redis 7 (`appendonly yes`) for BullMQ queues & caches | Persisted on `redisdata` volume |

### Initial Deploy

```bash
cp .env.example .env
# Edit .env: strong SESSION_SECRET, ENCRYPTION_KEY, DOMAIN=recap.example.com, AI_MOCK=false + keys,
# plus explicit SEED_ADMIN_EMAIL and a strong SEED_ADMIN_PASSWORD (12+ chars) for the initial admin.
# Note: docker-compose.prod.yml defaults container DATABASE_URL/REDIS_URL to internal postgres/redis
# services; use COMPOSE_DATABASE_URL / COMPOSE_REDIS_URL only if overriding with external managed services.
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml exec web pnpm db:push
docker compose -f docker-compose.prod.yml exec web pnpm db:seed
```

---

## 2. Database Backups & Restore

Run a nightly `pg_dump` via cron (`0 3 * * *`):

```bash
mkdir -p /var/backups/alice
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U alice -Fc alice > "/var/backups/alice/alice-$(date +%F).dump"
find /var/backups/alice -type f -mtime +14 -delete
```

Restore from dump:

```bash
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U alice -d alice --clean --if-exists < /var/backups/alice/alice-YYYY-MM-DD.dump
```

---

## 3. Incident Playbooks (§19.2)

### A. Jobs stuck in `QUEUED` or `RUNNING`
1. Open `/admin` → **System & Ops** (or `GET /api/admin/system`) and check `queue.running` / `queue.waiting` / `redis`.
2. Inspect worker logs: `docker compose -f docker-compose.prod.yml logs --tail=200 worker`.
3. Restart worker safely: `docker compose -f docker-compose.prod.yml restart worker`.
4. Open **Jobs** tab → filter `FAILED` / `CANCELLED` → click **Retry** (`POST /api/admin/jobs/{id}/retry`) or **Cancel**.

### B. AI provider down / `429` quota exhausted
1. Open `/admin` → **System & Ops** → inspect **Circuit Breakers** (`groq`, `assemblyai`, `gemini`, `edge`, `openrouter`).
2. Breakers open for 10 min after 5 failures in 5 min and automatically fall back (`groq → assemblyai`, `gemini → groq → openrouter`).
3. If all providers are unreachable, enable **Maintenance Mode** on `/admin` → **Overview** (returns `503 MAINTENANCE` on new jobs while running jobs finish safely).
4. Update provider keys/order in `.env` and restart `web` + `worker`.

### C. Disk full (> 80% alert)
1. `/admin` → **System & Ops** shows disk usage alert when volume usage ≥ 80%.
2. Click **Dry run disk sweep** (`POST /api/admin/system/disk-sweep` `{ dryRun: true }`) to preview reclaimable space.
3. Click **Run retention & disk sweep** (`dryRun: false`) to remove expired job outputs, > 24 h source files, and stale 48 h pending orders immediately.

### D. Legacy credit order or BYOK license activation
1. Credit-pack purchases and Stripe checkout are retired (`410 Gone`); legacy order records are read-only and pending orders cannot be approved or rejected.
2. For a license activation, verify the account and terms outside the retired credit-order flow, then use `/admin` → **Users** → **Licenses** to grant a **30-Day Pass** or **Lifetime** BYOK license (`2-Device Lock`, with admin device reset).

### E. Credit ledger mismatch (Invariant I1)
1. Run `pnpm ledger:audit` (or inspect **Ledger Audit (I1)** on `/admin` → **System & Ops**).
2. Inspect the affected user's history via **Users → Ledger** (`GET /api/admin/users/{id}/ledger`).
3. Issue a documented correction via **Users → Adjust credits** (never update `User.credits` outside a ledger transaction).
4. Re-verify: `pnpm ledger:audit` exits `0`.

---

## 4. Safe Rollback

```bash
# 1. Check out the previous release tag / image
git checkout <previous-tag>
# 2. Rebuild and restart web + worker (v1 never runs destructive down-migrations)
docker compose -f docker-compose.prod.yml up -d --build web worker
# 3. Verify health, headers, and ledger invariant
bash scripts/check-headers.sh https://$DOMAIN
docker compose -f docker-compose.prod.yml exec web pnpm ledger:audit
```

---

## 5. Pre-Launch / On-Call Checklist
- [ ] `NODE_ENV=production`, `LOCAL_SOLO_MODE` unset/false, `AI_MOCK=false`, strong 32+ char `SESSION_SECRET` & `ENCRYPTION_KEY`
- [ ] Explicit `SEED_ADMIN_EMAIL` + strong `SEED_ADMIN_PASSWORD` configured (never a default password)
- [ ] Durable R2 storage credentials configured (or explicit persistent volume mounted)
- [ ] `pnpm test:all` green + `pnpm ledger:audit` exits `0`
- [ ] `bash scripts/check-headers.sh https://$DOMAIN` passes CSP/HSTS/nosniff/health
- [ ] Nightly `pg_dump` backup tested with a restore drill
