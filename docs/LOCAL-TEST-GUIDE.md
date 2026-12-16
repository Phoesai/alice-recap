# ALICE Recap — ကိုယ်ပိုင်စက်တွင် M0 စမ်းသပ်ရန် လမ်းညွှန်

> ရည်ရွယ်ချက် — ဒီ repo ကို သင့်ကွန်ပျူတာထဲ ဒေါင်းလုပ်ပြီး **M0 အောင်မြင်ကြောင်း** ကိုယ်တိုင် စစ်ဆေးနိုင်ရန်။
> အချိန် — ပထမဆုံးအကြိမ် **၁၅–၃၀ မိနစ်** (ဒေါင်းလုပ်/install အပါ)
> စမပ်ပြီးရမည့် ရလဒ် — header ၅ ခု ✅ · `/api/health` → `ok:true` · test ၂၈ ခု pass · typecheck ၄ ခု pass

---

## အဆင့် ၀ — ဘာတွေ လိုအပ်လဲ

| လိုအပ်ချက် | ဗားရှင်း | ဘယ်လိုစစ်မလဲ |
|---|---|---|
| **Node.js** | 20 သို့ 22 (LTS) | `node -v` |
| **pnpm** | 9 သို့ 10+ | `pnpm -v` |
| **Docker Desktop** | မည်သည့်ဗားရှင်း (DB အတွက်) | `docker -v` |
| **Git** (မလိုအပ် — zip ဖြင့် ရနိုင်) | — | `git --version` |
| ကွန်နက်ရှင် | ပထမ install တွင် လို (နောက် offline ရ) | — |

> 💡 **Docker မရှိလျှင်လည်း ရသည်** — အဆင့် ၄ ရဲ့ **လမ်း (ခ) Cloud Postgres** ကို သုံးပါ။

---

## ⚠️ အဆင့် ၀.၅ — `not recognized` error တက်နေလျှင် (အဖြစ်အများဆုံး)

```
PS C:\WINDOWS\system32> node -v
node : The term 'node' is not recognized as the name of a cmdlet...
```

ဒီအမှားက **ကုဒ် မမှားပါ** — ကွန်ပျူတာတွင် **Node.js မတပ်ရသေးခြင်း** သာ ဖြစ်သည်။
`node` မရှိလျှင် `npm` မရှိ → `pnpm` လည်း မရနိုင် → `docker` လည်း မရှိသေး။

### လိုက်နာရမည့် အစီအစဉ် (အစဉ်လိုက် — ကျော်လို့ မရ)

**၁။ Node.js ကို အရင် တပ်ပါ** (အခြားအားလုံး ဒါပေါ် မှီသည်)
1. https://nodejs.org → **LTS** (v22) → `.msi` ဒေါင်းလုပ်
2. Double-click → Next → **"Add to PATH"** ကို ဖျက်မထားပါနှင့် → Install
3. ⚠️ **PowerShell အားလုံး ပိတ်ပြီး အသစ် ပြန်ဖွင့်ပါ** (PATH အသစ် ရဖို့)
4. စစ်:
```powershell
node -v
npm -v
```
မျှော်မှန်း → `v22.x.x` နှင့် `10.x.x`

> မရသေးလျှင် PowerShell ကို ပိတ်ပြီး ပြန်ဖွင့်၊ မရလျှင် ကွန်ပျူတာ restart

**၂။ `npm.ps1 cannot be loaded because running scripts is disabled` error ကို ဖြေရှင်းခြင်း**

Node တပ်ပြီး `node -v` အလုပ်လုပ်ပေမယ့် `npm -v` က ဒီ error ပြလျှင် — Windows ရဲ့ PowerShell
script policy က `.ps1` ဖိုင်များကို ပိတ်ထားခြင်း ဖြစ်သည် (ကုဒ်/Node ပြဿနာ မဟုတ်)။

**ဖြေရှင်းနည်း (က) — တစ်ကြောင်းတည်း (Administrator မလို)**
```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force
```
ပြီးလျှင် PowerShell ကို ပိတ်/ဖွင့်ပြီး ပြန်စစ်ပါ —
```powershell
npm -v
```

**ဖြေရှင်းနည်း (ခ) — policy မပြောင်းလိုလျှင် `.cmd` ကို တိုက်ရိုက် ခေါ်ပါ**
```powershell
npm.cmd -v
npm.cmd install -g pnpm
```
(`npm.cmd` သည် `.ps1` မဟုတ်သောကြောင့် policy မတားပါ)

**ဖြေရှင်းနည်း (ဂ) — Command Prompt (cmd) ကို သုံးပါ (အလွယ်ဆုံး)**
Start menu → `cmd` → ထို window ထဲတွင် `npm`, `pnpm` အားလုံး policy မပါဘဲ အလုပ်လုပ်သည်။

> Group Policy က ပိတ်ထားလျှင် (က) က `Access to the registry key ... is denied` ပြနိုင်သည် — ထိုအခါ (ခ) သို့ (ဂ) ကို သုံးပါ။

**၃။ pnpm တပ်**
```powershell
npm install -g pnpm
pnpm -v
```
မျှော်မှန်း → `10.x` / `12.x`
(pnpm မရသေးလျှင် `npm.cmd install -g pnpm` သုံး၊ ပြီးလျှင် `pnpm.cmd -v` ဖြင့် စစ်)

> ℹ️ **Node v26 ဖြင့်လည်း ရသည်** — repo ရဲ့ `engines` က `>=20` ဖြစ်သည်။ v22 LTS က ပိုတည်ငြိမ်သော်လည်း v26 ဖြင့် ဆက်လုပ်နိုင်သည်။

**၃.၅။ `npm warn install-scripts ... pnpm@x (preinstall / postinstall)` ဆိုလျှင်**

npm 11.20+ သည် install script များကို default ဖြင့် ပိတ်ထားသည်။ pnpm ရဲ့ binary ကို
ထို script က ဒေါင်းလုပ်သည် → warning ကို လျစ်လျူရှုလို့ **မရ**၊ `pnpm -v` က error တက်နိုင်သည်။

```powershell
# pnpm အလုပ်လုပ်မလုပ် အရင်စစ်
pnpm -v

# မရလျှင် — script ကို တစ်ကြိမ် ခွင့်ပြုပြီး ပြန်တပ်
npm install -g --allow-scripts=pnpm pnpm
pnpm -v

# (သို့) အမြဲ ခွင့်ပြုလိုလျှင်
npm config set allow-scripts=pnpm --location=user
npm install -g pnpm
pnpm -v
```
မျှော်မှန်း → `12.21.0` (သို့) အလားတူ ဗားရှင်း

> `npm notice New major version of npm available` ဆိုသည်ကို လျစ်လျူရှုနိုင်သည် — မလိုအပ်ပါ။


**၄။ Project folder သို့ ဝင်** (system32 ထဲမှာ မလုပ်ရ)
```powershell
mkdir C:\dev -Force
cd C:\dev
# zip ကို ဒီနေရာတွင် ဖြေ (alice-recap folder ဖြစ်လာမည်)
cd C:\dev\alice-recap
dir
```
မျှော်မှန်း → `package.json`, `docker-compose.yml`, `apps`, `packages` တွေ့ရမည်

**၅။ Docker** (မဖြစ်မနေ မဟုတ် — အောက်တွင် Tier 1 ကြည့်)

### PowerShell တွင် သတိထားရမည့် အချက် ၃ ချက်

| သတိထားရမည် | အကြောင်း |
|---|---|
| **`#` မှတ်ချက်များ paste မလုပ်ပါနှင့်** | လမ်းညွှန်ထဲက code block ကို တစ်ခါတည်း ကူးထည့်လျှင် မြန်မာမှတ်ချက်များ ကြောင့် `At line:3 char:1` error တက်သည်။ **command တစ်ကြောင်းချင်း** ရိုက်ပါ |
| **`>>` ပေါ်လာလျှင်** | `Ctrl + C` နှိပ်ပြီး prompt အသစ် ပြန်ယူပါ (ကွက်ကျန်နေသော quote ရှိနေသည်) |
| **Administrator ဖြင့် run ရန် မလိုပါ** | သာမန် PowerShell ဖွင့်ပါ။ Administrator ဖြစ်နေလျှင် folder ပိုင်ဆိုင်မှု ပြဿနာ တတ်နိုင်သည် |

---

## 🥇 Tier 1 — Docker မလိုဘဲ M0 စစ်ဆေးခြင်း (အလျင်မြန်ဆုံး)

M0 ရဲ့ အရေးကြီးဆုံး စစ်ဆေးချက် ၄ ခု (headers · health · test ၂၈ · typecheck) သည် **Database/Docker မလိုအပ်ပါ**။

```powershell
cd C:\dev\alice-recap
copy .env.example .env
pnpm install
pnpm dev:web
```
ပြီးလျှင် browser တွင် http://localhost:3000 ဖွင့်ပါ → **"ALICE Recap" + M0 ✅** တွေ့ရမည်။
`/api/health` တွင် `"db":"skipped"` ဖြစ်နေမည် — **ဒါက ပုံမှန်ပါ** (DB မချိတ်ရသေး)။

နောက် terminal တစ်ခုတွင်:
```powershell
cd C:\dev\alice-recap
pnpm test
pnpm -r typecheck
```

**Tier 2** — DB ပါ စမ်းလိုလျှင် → Docker (အဆင့် ၄ လမ်းက) သို့ Neon free (လမ်းခ) ကို သုံးပါ။


---

## အဆင့် ၁ — ကုဒ်ကို ရယူခြင်း

### လမ်း (က) — zip ဖိုင် (အလွယ်ဆုံး)
1. `alice-recap-m0.zip` ကို ဒေါင်းလုပ်ပါ
2. ဖြေပြီး နေရာတစ်ခု ရွေးပါ — ဥပမာ `C:\dev\alice-recap` (Windows) သို့ `~/dev/alice-recap` (macOS)
3. ⚠️ **folder အမည်တွင် ကွက်လပ်/မြန်မာစာ မပါစေနှင့်** (`C:\Users\Aung Myo\...` ကဲ့သို့ ကွက်လပ်ပါလျှင် ပြဿနာ တတ်သည်)

### လမ်း (ခ) — workspace မှ ကိုယ်တိုင်
1. `alice-recap/` folder ရှိ ဖိုင်အားလုံး ဒေါင်းလုပ်ပါ
2. `node_modules`, `.next`, `.env` မလိုပါ (အဆင့် ၅/၃ တွင် ပြန်ဖန်တီးမည်)

---

## အဆင့် ၂ — Node.js နှင့် pnpm တပ်ဆင်ခြင်း

### Windows
```powershell
# 1) Node.js — https://nodejs.org → LTS installer (.msi) ဒေါင်းလုပ် → Next → Install
# 2) စစ်ဆေး
node -v          # v20.x သို့ v22.x ဖြစ်ရမည်

# 3) pnpm
npm install -g pnpm
pnpm -v

# (မရလျှင်) corepack ဖြင့်
corepack enable
corepack prepare pnpm@latest --activate
```

> ⚠️ PowerShell တွင် `pnpm : cannot be loaded because running scripts is disabled` ဆိုလျှင် —
> ```powershell
> Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
> ```
> ပြီးလျှင် PowerShell ကို ပိတ်/ဖွင့်ပါ။

### macOS / Linux
```bash
# Node ရှိပြီးသားဖြစ်နိုင်၊ မရှိလျှင်:
brew install node            # macOS
# Linux: nvm ဖြင့် — curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash && nvm install 22

node -v
npm install -g pnpm
pnpm -v
```

---

## အဆင့် ၃ — `.env` ဖိုင် ဖန်တီးခြင်း

Project folder ထဲ ဝင်ပြီး —

```powershell
# Windows
cd C:\dev\alice-recap
copy .env.example .env
```

```bash
# macOS / Linux
cd ~/dev/alice-recap
cp .env.example .env
```

`AI_MOCK=true` ဖြစ်နေသည်ကို သေချာပါ — **API key တစ်ခုမှ မလိုပါ**။

---

## အဆင့် ၄ — Database ဖွင့်ခြင်း (လမ်း ၂ ခု)

### လမ်း (က) — Docker (အကြံပြု)

```bash
docker compose up -d
docker compose ps          # alice-postgres (healthy) နှင့် alice-redis (healthy) တွေ့ရမည်
```

> Docker Desktop ကို **အရင်ဖွင့်ထားရမည်** (Windows: Start menu → Docker Desktop → whale icon အစိမ်း ဖြစ်လာသည်အထိ စောင့်)

### လမ်း (ခ) — Cloud Postgres (Docker မရှိလျှင်)

1. https://neon.tech (သို့) https://supabase.com → free account
2. Project တစ်ခု ဖန်တီး → **Connection string** ကူးယူ
3. `.env` ထဲ ပြင်ပါ —
```
DATABASE_URL=postgresql://user:pass@ep-xxx.aws.neon.tech/neondb?sslmode=require
```
4. `docker compose up -d` ကို **မလုပ်ပါ**။ Redis မလိုအပ်သေးပါ (M0 တွင် worker မပါဘဲ run နိုင်)။

---

## အဆင့် ၅ — Dependency တပ်ဆင်ခြင်း

```bash
pnpm install
```

**မျှော်မှန်း** — ၁–၃ မိနစ်၊ အဆုံးတွင် `Done in …s using pnpm v…`

```bash
pnpm db:generate
```
**မျှော်မှန်း** — `✔ Generated Prisma Client (v6.x)`

---

## အဆင့် ၆ — Database တည်ဆောက်ခြင်း + seed

```bash
pnpm db:push          # ဇယားများ ဖန်တီး (migration history မလိုအပ်သော လျင်မြန်လမ်း)
pnpm db:seed          # plans ၄ ခု + settings; admin bootstrap သည် credentials သတ်မှတ်ထားမှသာ
```

**မျှော်မှန်း**
```
seeded 4 plans
seeded 6 settings
admin bootstrap skipped: SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are not configured
```

Login admin လိုအပ်ပါက `pnpm db:seed` မလုပ်မီ `.env` တွင် ကိုယ်ပိုင် `SEED_ADMIN_EMAIL` နှင့် အားကောင်းသော `SEED_ADMIN_PASSWORD` ကို သတ်မှတ်ပါ။ Production တွင် နှစ်ခုလုံး မဖြစ်မနေလိုအပ်သည်။

> သင်က migration history ကို တကယ်လိုချင်လျှင် —
> ```bash
> pnpm db:migrate:init    # packages/db/prisma/migrations/ ကို ဖန်တီးမည်
> ```

---

## အဆင့် ၇ — Run ခြင်း

### (က) web + worker နှစ်ခုလုံး
```bash
pnpm dev
```
Redis မရှိလျှင် worker က error ပြနိုင်သည် — အဆင့် ၄(ခ) ကို သုံးလျှင် ဒီလမ်းကို မသုံးပါနှင့်။

### (ခ) web သာ (အလွယ်ဆုံး · M0 စစ်ရန် လုံလောက်သည်)
```bash
pnpm dev:web
```

**မျှော်မှန်း**
```
▲ Next.js 15.x
- Local:    http://localhost:3000
✓ Ready in …ms
```

---

## အဆင့် ၈ — စစ်ဆေးခြင်း (DoD ၆ ချက်)

### ၈.၁ Browser
http://localhost:3000 ဖွင့်ပါ။ မြင်ရမည် —
- ခေါင်းစဉ် "ALICE Recap" + တန်းစီထားသော **M0 ✅ / M1–M7 —**
- ဘယ်ဘက် "locale: my"

### ၈.၂ Health endpoint
- Browser တွင် → http://localhost:3000/api/health
- သို့မဟုတ် terminal:
```bash
curl http://localhost:3000/api/health
```
**မျှော်မှန်း**
```json
{"ok":true,"service":"alice-web","version":"0.1.0","db":"up","aiMock":true,...}
```
> `db:"up"` ဖြစ်ရမည် (Docker/Cloud DB ရနေလျှင်)။ `"skipped"` ဖြစ်နေလျှင် `.env` ထဲ `DATABASE_URL` မရှိသေး။

### ၈.၃ Security headers (၅ ချက်)

**macOS / Linux / Git Bash**
```bash
bash scripts/check-headers.sh http://localhost:3000
```

**Windows PowerShell သာ (bash မရှိလျှင်)**
```powershell
$r = Invoke-WebRequest -Uri http://localhost:3000 -Method Head -UseBasicParsing
$r.Headers.Keys | Where-Object { $_ -match "Content-Security|Strict-Transport|X-Content-Type|Referrer|Cross-Origin" }
```
**မျှော်မှန်း** — header ၅ ခု ပေါ်ရမည်

### ၈.၄ Rate limit (၁၀ ခု ဖြတ် → ၁။ ခုမြောက် 429)

**macOS / Linux / Git Bash**
```bash
for i in $(seq 1 12); do curl -s -o /dev/null -w "%{http_code} " http://localhost:3000/api/auth/login; done; echo
```
**မျှော်မှန်း** — `404 ×10` ပြီး `429 429` (route မရှိသေး၍ 404၊ ကန့်သတ်ချက် ကာကွယ်မှုက 429)

**Windows PowerShell**
```powershell
1..12 | ForEach-Object { (Invoke-WebRequest -Uri http://localhost:3000/api/auth/login -SkipHttpErrorCheck).StatusCode }
```

### ၈.၅ Unit test ၂၈ ခု
```bash
pnpm test
```
**မျှော်မှန်း**
```
Test Files  4 passed (4)
     Tests  28 passed (28)
```

### ၈.၆ Typecheck + Ledger invariant
```bash
pnpm -r typecheck
pnpm ledger:audit
```
**မျှော်မှန်း**
```
core: Done · db: Done · web: Done · worker: Done
✅ ledger audit clean (1 users)
```

### ၈.၇ (နောက်ထပ်) Database ကို မျက်စိဖြင့် ကြည့်ခြင်း
```bash
pnpm db:studio     # http://localhost:5555 → Plan, User, Setting ဇယားများ
```

---

## ၉ — အောင်မြင်မှု စစ်ဆေးစာရင်း

| # | စစ်ဆေးချက် | မျှော်မှန်း | သင့်ရလဒ် |
|---|---|---|---|
| 1 | `node -v` | v20/v22 | ☐ |
| 2 | `pnpm install` | Done | ☐ |
| 3 | `pnpm db:push` | database in sync | ☐ |
| 4 | `pnpm db:seed` | plans 4 · settings 6 · admin | ☐ |
| 5 | `pnpm dev:web` | Ready on :3000 | ☐ |
| 6 | Browser | "ALICE Recap" + M0 ✅ | ☐ |
| 7 | `/api/health` | `"ok":true` | ☐ |
| 8 | headers | ၅ ခု ရှိ | ☐ |
| 9 | rate limit | `404×10 → 429` | ☐ |
| 10 | `pnpm test` | 28 passed | ☐ |
| 11 | `pnpm -r typecheck` | 4 Done | ☐ |
| 12 | `pnpm ledger:audit` | clean | ☐ |

**၁၂ ခုလုံး ✅ ဖြစ်လျှင် — M0 အောင်မြင်ပါပြီ။** M1 ကို စနိုင်သည်။

---

## ၁၀ — ပြဿနာ ဖြေရှင်းခြင်း

| ပြဿနာ | အကြောင်းရင်း | ဖြေရှင်းနည်း |
|---|---|---|
| `pnpm : command not found` | pnpm မတပ်ရသေး | `npm install -g pnpm` |
| `running scripts is disabled` / `npm.ps1 cannot be loaded` | PowerShell execution policy | `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force` → PowerShell ပိတ်/ဖွင့်** သို့မဟုတ် `npm.cmd -v` သို့မဟုတ် Command Prompt သုံး |
| `cannot connect to the Docker daemon` | Docker Desktop မဖွင့်ရသေး | Docker Desktop ဖွင့် → whale icon အစိမ်းအထိ စောင့် → ပြန် run |
| `Port 5432 is already in use` | စက်တွင် Postgres အခြားတစ်ခု run နေသည် | `docker-compose.yml` ထဲ `"5432:5432"` ကို `"5433:5432"` ပြောင်း + `.env` ထဲ port ကို 5433 ပြောင်း |
| `Port 3000 is already in use` | အခြား dev server | `pnpm --filter @alice/web dev -- -p 3001` |
| `Environment variable not found: DATABASE_URL` | `.env` မရှိ | အဆင့် ၃ ကို ပြန်လုပ် (`copy .env.example .env`) |
| `Can't reach database server at localhost:5432` | DB မဖွင့်ရသေး | `docker compose up -d` → `docker compose ps` တွင် healthy စစ် |
| `prisma: command not found` | install မပြီး | `pnpm install` ပြန် run |
| `npm warn install-scripts ... pnpm@x` ပြီး `pnpm` မရ | npm 11.20+ က install script ကို ပိတ်ထားသည် | `npm install -g --allow-scripts=pnpm pnpm` → `pnpm -v` |
| Test တွင် `Cannot find module '@alice/core/...'` | workspace link မရ | `pnpm install` ပြန် run (root တွင်) |
| Windows တွင် path ရှည်/ကွက်လပ်ကြောင့် error | folder နာမည် | `C:\dev\alice-recap` ကဲ့သို့ ရိုးရှင်းသော နေရာသို့ ရွှေ့ |
| `EACCES` (macOS/Linux) | global install ခွင့်မရ | `npm config set prefix ~/.local && npm i -g pnpm` |
| Worker က Redis error | Redis မဖွင့် | M0 တွင် `pnpm dev:web` သုံး (worker မလို) |

ဖြေရှင်းလို့ မရလျှင် — error စာသား အပြည့်အစုံကို ကူးပို့ပါ။

---

## ၁၁ — ပြီးရင် ဘာလုပ်မလဲ

| နောက်တစ်ဆင့် | အကြောင်း |
|---|---|
| **M1 — Auth** | register/login/logout, httpOnly cookie session, CSRF, Google OAuth, Redis rate limit |
| `docs/M0-CHECKLIST.md` | M0 တွင် ဘာပြီးပြီး/ဘာမပါသေးသည်ကို အပြည့်အစုံ |
| `docs/ALICE-RECAP-V1-PLAN-EN.md` §17 | M1 ရဲ့ Definition of Done + စမ်းသပ်ရန် command |
| `docs/ALICE-RECAP-V1-PLAN-EN.md` §24 | free tier ဖြင့် ဘယ်လိုဆက်သွားမလဲ |

---

## နောက်ဆက်တွဲ — နေ့စဉ်သုံး command များ

```bash
pnpm dev:web        # web သာ
pnpm dev            # web + worker
pnpm test           # ၂၈ test
pnpm -r typecheck
pnpm db:push        # schema → DB
pnpm db:seed        # plans/settings/admin
pnpm db:studio      # DB ကို browser ဖြင့် ကြည့်
pnpm ledger:audit   # credit စစ်ဆေးချက် (I1)
pnpm seed:admin     # SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… pnpm seed:admin
```

**ပိတ်ရန်** — terminal တွင် `Ctrl + C`၊ Docker ကို `docker compose down` (data ကို သိမ်းထားလိုလျှင်)၊ အားလုံး ဖျက်လိုလျှင် `docker compose down -v`
