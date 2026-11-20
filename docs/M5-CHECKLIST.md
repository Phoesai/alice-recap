# M5 — Credit Ledger, KPay / WavePay / Thai QR & Admin Approval · Completion Report

- **Milestone:** M5 (plan §7.3, §12, §13, §14.1, §15.3 #7 & §17 M5)
- **Status:** ✅ complete
- **Date:** 2026-11-16
- **Environment of record:** Node 20.20.2 · pnpm 12.21.0 · Next.js 15.5.29 · Prisma 6.19.3
- **Note:** Stripe checkout session creation and mock card checkout are strictly guarded by `STRIPE_SECRET_KEY` / `PAYMENTS_MOCK` (default `false`); Stripe webhook verification uses HMAC-SHA256 with replay protection tested in `tests/payments/orders.spec.ts`.

## Definition of Done (plan §17 M5)

| Requirement | Evidence | Result |
|---|---|---|
| Core payment helpers & slip validation | `packages/core/src/payments.ts` (`computeOrderAmount`, `detectProofFormat` JPG/PNG/PDF magic bytes `<= 5 MB`, `verifyStripeWebhookSignature`, `buildPaymentQrSvgDataUrl`, `canResolveOrderStatus`) + `packages/core/tests/payments.test.ts` (**4 tests**) | ✅ |
| Wallet, ledger & admin credit adjust (I1) | `GET /api/wallet`, `GET /api/ledger`, `POST /api/admin/users/[id]/credits`, `GET /api/admin/users/[id]/ledger`, `GET /api/admin/audit`, `adjustUserCreditsByAdmin()` (`ADMIN_ADJUST` tx + required note + non-negative guard) + `tests/ledger/ledger.spec.ts` (**1 suite**) | ✅ |
| Plans, pricing & payment config (live editable) | `GET /api/plans`, `GET /api/payment-config`, `GET|PUT /api/admin/plans`, `GET|PUT /api/admin/pricing`, `GET|PUT /api/admin/payment-config/[method]` | ✅ |
| Manual orders (KPay / WavePay / Thai QR) + slip upload + admin resolve | `GET|POST /api/orders`, `GET|POST /api/orders/[id]/proof`, `GET /api/admin/orders`, `POST /api/admin/orders/[id]/resolve` (`topup:<orderId>` idempotency, double-approve `409 ORDER_ALREADY_RESOLVED`, reject requires note & adds zero credits I4) | ✅ |
| Stripe checkout + idempotent webhook replay + mock guard | `POST /api/orders/[id]/stripe-session`, `POST /api/orders/[id]/card-mock`, `POST /api/webhooks/stripe` (`Stripe-Signature` HMAC + replay-safe `completeOrderIdempotent`) + `tests/payments/orders.spec.ts` (**3 tests**) | ✅ |
| Plans / Wallet / Admin UI in 3 languages (`my`/`en`/`th`) | `apps/web/app/{plans,wallet}/page.tsx`, `apps/web/components/{PlansCheckout,WalletPanel,AdminPanel,Navbar}.tsx`, `packages/core/i18n/{en,my,th}.json` | ✅ |
| Security & IDOR (§15.3 #3, #7) | `pnpm idor` (`tests/idor/admin.spec.ts` checks all `/api/admin/*` routes including orders/resolve/users/credits/plans/payment-config/audit → `403 FORBIDDEN`; `tests/idor/jobs.spec.ts` checks cross-user proof & mock-pay → `404 ORDER_NOT_FOUND`) | ✅ |
| Full test + typecheck + build + smoke | `pnpm test` (**18 files, 75 tests**), `pnpm idor` (**2 files, 2 tests**), `pnpm -r typecheck` (6 packages), `pnpm --filter @alice/web build` (55 routes, 0 warnings), live `/plans` & `/wallet` `200`, unauth `/api/{wallet,orders,admin/orders}` `401` | ✅ |

## Delivered files

- `packages/core/src/payments.ts`, `packages/core/tests/payments.test.ts`, updated `packages/core/{src/index.ts,package.json,i18n/{en,my,th}.json}`
- `apps/web/lib/{payments,env}.ts`, `apps/web/components/{PlansCheckout,WalletPanel,AdminPanel,Navbar}.tsx`, `apps/web/app/{plans,wallet}/page.tsx`
- `apps/web/app/api/{plans,payment-config,wallet,ledger,orders}/route.ts`, `apps/web/app/api/orders/[id]/{proof,stripe-session,card-mock}/route.ts`, `apps/web/app/api/webhooks/stripe/route.ts`
- `apps/web/app/api/admin/{dashboard,orders,orders/[id]/resolve,users,users/[id]/ledger,users/[id]/credits,plans,pricing,payment-config/[method],audit}/route.ts`
- `tests/helpers/mock-db.ts`, `tests/ledger/ledger.spec.ts`, `tests/payments/orders.spec.ts`, `tests/idor/{admin,jobs}.spec.ts`, `vitest.config.ts`

## Next (M6 — Studio 5-Step Wizard, Look Live Preview, Re-render & BYOK Manual Flow)

- 5-step Studio wizard, voice audition/TTS preview endpoint, Look re-render on cached assets (`RERENDER_UNAVAILABLE` guard), BYOK encrypted keys UI + Gemini copy-paste flow, Library/History/Usage + retention countdown (`Deletes in …`).
