"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { type Locale } from "@alice/core/i18n";
import { apiFetch, ensureCsrfToken } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { CSRF_HEADER } from "@/lib/session";
import { IconCheck, IconSparkles } from "./Icons";

type PlanItem = {
  id: string;
  name: string;
  description: string;
  features: string[];
  credits: number;
  price: { MMK: number; USD: number };
  maxLenMin: number;
  priority: boolean;
  popular: boolean;
  manualOnly: boolean;
  perDay: number | null;
};

type PlansResponse = {
  locale: Locale;
  creditsPerMinute: number;
  plans: PlanItem[];
  user: { tier: string; credits: number; role: string; unlimited: boolean; localSolo: boolean } | null;
  payments: {
    kpay: boolean;
    ayapay: boolean;
    mmqr: boolean;
    wavemoney: boolean;
    stripe: boolean;
    mock: boolean;
  };
  maintenance: boolean;
};

type PayMethodKey = "KPAY" | "AYAPAY" | "MMQR" | "WAVEPAY" | "STRIPE";

type ActiveOrder = {
  id: string;
  planId: string;
  method: PayMethodKey;
  currency: string;
  amountMinor: number;
  status: string;
  instructions: string;
  qrDataUrl: string | null;
  accountName: string;
  phone: string;
};

export function PlansCheckout({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [data, setData] = useState<PlansResponse | null>(null);
  const [currency, setCurrency] = useState<"MMK" | "USD">("MMK");
  const [method, setMethod] = useState<PayMethodKey>("KPAY");
  const [activeOrder, setActiveOrder] = useState<ActiveOrder | null>(null);
  const [reference, setReference] = useState("");
  const [senderName, setSenderName] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [slipFile, setSlipFile] = useState<File | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [infoText, setInfoText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<PlansResponse>(`/api/plans?locale=${locale}`);
    if (res.ok) {
      setData(res.data);
      const pm = res.data.payments;
      const firstEnabled: PayMethodKey = pm.kpay
        ? "KPAY"
        : pm.ayapay
          ? "AYAPAY"
          : pm.mmqr
            ? "MMQR"
            : pm.wavemoney
              ? "WAVEPAY"
              : pm.stripe
                ? "STRIPE"
                : "KPAY";
      setMethod(firstEnabled);
    }
  }, [locale]);

  useEffect(() => {
    void load();
    void fetch("/api/funnel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step: "plan_view", path: "/plans" }),
    }).catch(() => {});
  }, [load]);

  function errMsg(code: string, fallback: string) {
    const translated = translate(locale, `errors.${code}`);
    return translated.startsWith("errors.") ? fallback : translated;
  }

  async function handleCreateOrder(planId: string) {
    setErrorText(null);
    setInfoText(null);
    setBusy(true);
    const res = await apiFetch<{ order: ActiveOrder }>("/api/orders", {
      method: "POST",
      body: JSON.stringify({ planId, method, currency }),
    });
    setBusy(false);

    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }

    const order = res.data.order;
    setActiveOrder(order);

    if (order.method === "STRIPE") {
      const sRes = await apiFetch<{ url: string }>(
        `/api/orders/${encodeURIComponent(order.id)}/stripe-session`,
        { method: "POST" },
      );
      if (sRes.ok && sRes.data.url) {
        window.location.assign(sRes.data.url);
      } else if (!sRes.ok) {
        setErrorText(errMsg(sRes.error.code, sRes.error.error));
      }
    }
  }

  async function handleSubmitProof(e: FormEvent) {
    e.preventDefault();
    if (!activeOrder || !slipFile) return;
    setErrorText(null);
    setInfoText(null);
    setBusy(true);

    const csrf = await ensureCsrfToken();
    const form = new FormData();
    form.append("file", slipFile);
    form.append("reference", reference);
    form.append("senderName", senderName);
    form.append("senderPhone", senderPhone);

    const res = await fetch(`/api/orders/${encodeURIComponent(activeOrder.id)}/proof`, {
      method: "POST",
      headers: csrf ? { [CSRF_HEADER]: csrf } : {},
      body: form,
    });
    const json = (await res.json().catch(() => ({}))) as {
      order?: ActiveOrder;
      code?: string;
      error?: string;
    };
    setBusy(false);

    if (!res.ok || !json.order) {
      setErrorText(errMsg(json.code ?? "INTERNAL", json.error ?? "Upload failed"));
      return;
    }

    setActiveOrder((prev) => (prev ? { ...prev, status: json.order!.status } : null));
    setInfoText(t["pay.pending"]);
    setSlipFile(null);
    setReference("");
  }

  async function handleMockPay() {
    if (!activeOrder) return;
    setErrorText(null);
    setBusy(true);
    const res = await apiFetch<{ ok: boolean; creditsAdded: number }>(
      `/api/orders/${encodeURIComponent(activeOrder.id)}/card-mock`,
      { method: "POST" },
    );
    setBusy(false);
    if (!res.ok) {
      setErrorText(errMsg(res.error.code, res.error.error));
      return;
    }
    setActiveOrder((prev) => (prev ? { ...prev, status: "APPROVED" } : null));
    setInfoText(`${t["pay.orderStatus.APPROVED"]} (+${res.data.creditsAdded} ${t["common.credits"]})`);
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  if (!data) {
    return <p className="text-sm text-[var(--alice-muted)]">{t["common.loading"]}</p>;
  }

  const paymentOptions: Array<{
    key: PayMethodKey;
    label: string;
    badge: string;
    enabled: boolean;
    accent: string;
  }> = [
    { key: "KPAY", label: "KBZPay", badge: "KP", enabled: data.payments.kpay, accent: "border-blue-500/50 bg-blue-500/15 text-blue-200" },
    { key: "AYAPAY", label: "AYA Pay", badge: "AYA", enabled: data.payments.ayapay, accent: "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]" },
    { key: "MMQR", label: "MMQR", badge: "QR", enabled: data.payments.mmqr, accent: "border-teal-500/50 bg-teal-500/15 text-teal-200" },
    { key: "WAVEPAY", label: "Wave Money", badge: "WV", enabled: data.payments.wavemoney, accent: "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]" },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight">{t["plans.title"]}</h1>
          <p className="text-sm text-brand-muted">{t["plans.subtitle"]}</p>
        </div>

        <div className="flex items-center gap-1 rounded-xl border border-white/12 bg-black/40 p-1 text-xs">
          {(["MMK", "USD"] as const).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCurrency(c)}
              className={`rounded-lg px-3.5 py-1.5 font-medium whitespace-nowrap leading-relaxed transition ${
                currency === c ? "bg-[var(--alice-primary)]/15 text-brand-foreground" : "text-brand-muted hover:text-brand-foreground"
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {data.user ? (
        <section className="studio-subcard flex flex-wrap items-center justify-between gap-3 p-3.5 text-sm">
          <div className="min-w-0">
            <p className="text-xs text-[var(--alice-muted)]">{t["plans.current"]}</p>
            <p className="font-semibold text-[var(--alice-fg)]">{data.user.localSolo ? t["plans.localSolo"] : (data.plans.find((plan) => plan.id === data.user?.tier)?.name ?? data.user.tier)}</p>
          </div>
          <p className="text-xs text-[var(--alice-muted)]">
            {data.user.unlimited ? t["common.unlimited"] : `${data.user.credits.toLocaleString()} ${t["common.credits"]}`}
          </p>
          {data.user.localSolo ? <p className="w-full text-xs leading-relaxed text-[var(--alice-muted)]">{t["plans.localSoloNotice"]}</p> : null}
        </section>
      ) : null}

      {/* Myanmar Payment Method Selector: KBZPay / AYA Pay / MMQR / Wave Money */}
      <div className="studio-card space-y-2.5 p-4">
        <p className="text-xs font-medium text-brand-muted">
          {locale === "my"
            ? "ငွေပေးချေမှု နည်းလမ်း ရွေးချယ်ပါ (KBZPay · AYA Pay · MMQR · Wave Money)"
            : "Select Payment Method (KBZPay · AYA Pay · MMQR · Wave Money)"}
        </p>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {paymentOptions
            .filter((o) => o.enabled)
            .map((opt) => {
              const selected = method === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setMethod(opt.key)}
                  className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                    selected
                      ? `${opt.accent} ring-1 ring-white/25`
                      : "border-white/10 bg-black/30 text-brand-muted hover:border-white/25"
                  }`}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-[11px] font-bold">
                    {opt.badge}
                  </span>
                  <span className="text-sm font-semibold">{opt.label}</span>
                </button>
              );
            })}
        </div>
      </div>

      {errorText ? (
        <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-3 text-sm text-[var(--alice-link)]">
          {errorText}
        </div>
      ) : null}
      {infoText ? (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-3 text-sm text-[var(--alice-link)]">
          <IconCheck className="h-4 w-4 text-[var(--alice-link)]" />
          <span>{infoText}</span>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {data.plans.filter((plan) => !plan.manualOnly).map((p) => {
          const priceText = currency === "MMK" ? `${p.price.MMK.toLocaleString()} Ks` : `$${p.price.USD}`;
          const isCurrent = data.user?.tier === p.id;
          return (
            <article key={p.id} className={`studio-card alice-card-hover flex min-w-0 flex-col gap-3 p-4 ${p.popular ? "ring-1 ring-[var(--alice-primary)]" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--alice-muted)]">{p.name}</p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--alice-muted)]">{p.description}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {p.popular ? <span className="alice-accent-chip rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap leading-relaxed">{t["plans.popular"]}</span> : null}
                  {isCurrent ? <span className="studio-subcard rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap leading-relaxed">{t["plans.current"]}</span> : null}
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-b border-[var(--alice-border)] pb-3">
                <p className="text-2xl font-bold tabular-nums text-[var(--alice-fg)]">{priceText}</p>
                <p className="text-xs font-semibold text-[var(--alice-primary)]">{p.credits.toLocaleString()} {t["common.credits"]}</p>
              </div>
              <details className="group">
                <summary className="studio-btn-secondary inline-flex w-full cursor-pointer justify-center !py-2 text-xs whitespace-nowrap leading-relaxed">{t["plans.features"]}</summary>
                <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[var(--alice-muted)]">
                  {p.features.map((feature) => <li key={feature} className="flex gap-2"><IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--alice-primary)]" /><span>{feature}</span></li>)}
                </ul>
              </details>
              <button
                type="button"
                disabled={busy || Boolean(data.user?.localSolo)}
                onClick={() => void handleCreateOrder(p.id)}
                className={`mt-auto ${p.popular ? "studio-btn-primary" : "studio-btn-secondary"} w-full whitespace-nowrap leading-relaxed`}
              >
                {data.user?.localSolo ? t["plans.localSolo"] : t["plans.buy"]}
              </button>
            </article>
          );
        })}
      </div>

      {activeOrder ? (
        <section className="studio-card grid gap-6 border-[var(--alice-primary)]/40 p-6 md:grid-cols-2">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-lg font-semibold tabular-nums text-brand-foreground">
                {activeOrder.method} · {activeOrder.amountMinor.toLocaleString()}{" "}
                {activeOrder.currency}
              </h2>
              <span className="rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-xs">
                {translate(locale, `pay.orderStatus.${activeOrder.status}`)}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-brand-muted">{activeOrder.instructions}</p>

            {activeOrder.qrDataUrl ? (
              <img
                src={activeOrder.qrDataUrl}
                alt={activeOrder.method}
                className="h-52 w-52 rounded-2xl border border-white/15 bg-white p-2 shadow-xl"
              />
            ) : null}

            <div className="studio-subcard space-y-1.5 p-3.5 text-xs text-brand-muted">
              <p>
                {t["pay.accountName"]}: <strong className="text-brand-foreground">{activeOrder.accountName || "—"}</strong>
              </p>
              {activeOrder.phone ? (
                <p>
                  {t["pay.accountPhone"]}: <strong className="text-brand-foreground">{activeOrder.phone}</strong>
                </p>
              ) : null}
            </div>

            {data.payments.mock && activeOrder.status === "PENDING" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleMockPay()}
                className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2 text-xs font-medium text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
              >
                {t["pay.cardMock"]}
              </button>
            ) : null}
          </div>

          {activeOrder.status === "PENDING" || activeOrder.status === "PROOF_UPLOADED" ? (
            <form onSubmit={handleSubmitProof} className="space-y-3.5">
              <h3 className="text-sm font-semibold">{t["pay.uploadSlip"]}</h3>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["pay.reference"]}</span>
                <input
                  type="text"
                  required
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  className="studio-input"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["pay.senderName"]}</span>
                <input
                  type="text"
                  required
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  className="studio-input"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["pay.senderPhone"]}</span>
                <input
                  type="text"
                  value={senderPhone}
                  onChange={(e) => setSenderPhone(e.target.value)}
                  className="studio-input"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="text-brand-muted">{t["pay.slipFile"]}</span>
                <input
                  type="file"
                  required
                  accept="image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf"
                  onChange={(e) => setSlipFile(e.target.files?.[0] ?? null)}
                  className="w-full rounded-xl border border-dashed border-white/20 bg-black/40 p-3 text-xs text-brand-muted"
                />
              </label>

              <button
                type="submit"
                disabled={busy || !slipFile}
                className="studio-btn-primary w-full"
              >
                {busy ? t["common.loading"] : t["pay.submitProof"]}
              </button>
            </form>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
