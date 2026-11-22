"use client";

import { useCallback, useEffect, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { IconSparkles, IconWallet } from "./Icons";

type LedgerRow = {
  id: string;
  type: string;
  amount: number;
  balanceAfter: number;
  note: string | null;
  createdAt: string;
};

type WalletData = {
  credits: number;
  planId: string;
  maxLenMin: number;
  unlimited?: boolean;
  ledger: LedgerRow[];
};

type OrderRow = {
  id: string;
  planId: string;
  method: string;
  currency: string;
  amountMinor: number;
  status: string;
  note: string | null;
  createdAt: string;
};

export function WalletPanel({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [wRes, oRes] = await Promise.all([
      apiFetch<WalletData>("/api/wallet"),
      apiFetch<{ items: OrderRow[] }>("/api/orders?limit=20"),
    ]);

    if (!wRes.ok) {
      const msg = translate(locale, `errors.${wRes.error.code}`);
      setErrorText(msg.startsWith("errors.") ? wRes.error.error : msg);
      return;
    }

    setWallet(wRes.data);
    if (oRes.ok) setOrders(oRes.data.items);
  }, [locale]);

  useEffect(() => {
    void load();
  }, [load]);

  if (errorText) {
    return (
      <div className="studio-card mx-auto max-w-md space-y-3 border-rose-500/40 p-6 text-sm text-rose-200">
        <p>{errorText}</p>
        <a href="/login" className="inline-block font-medium text-rose-300 underline">
          {t["auth.signin"]}
        </a>
      </div>
    );
  }

  if (!wallet) {
    return <p className="text-sm text-white/60">{t["common.loading"]}</p>;
  }

  return (
    <div className="space-y-8">
      <div className="studio-card relative overflow-hidden p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs uppercase tracking-wider text-white/55">
              <IconWallet className="h-4 w-4 text-rose-400" />
              <span>{t["credit.balance"]}</span>
            </div>
            <p className="text-4xl font-bold tracking-tight tabular-nums text-white">
              {wallet.unlimited ? (
                <span className="text-emerald-300">∞ {t["admin.adminUnlimitedBadge"]}</span>
              ) : (
                <>
                  {wallet.credits}{" "}
                  <span className="text-base font-medium text-white/55">{t["common.credits"]}</span>
                </>
              )}
            </p>
            <p className="text-xs text-white/55">
              {t["auth.planLabel"]}: <strong className="uppercase text-white">{wallet.planId}</strong>{" "}
              · {t["credit.neverExpire"]}
            </p>
          </div>

          <a href="/plans" className="studio-btn-primary">
            <IconSparkles className="h-4 w-4" />
            <span>{t["credit.topUp"]}</span>
          </a>
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-white/45">
          {t["pay.orders"]}
        </h2>
        {orders.length === 0 ? (
          <div className="studio-subcard p-5 text-sm text-white/50">{t["pay.noOrders"]}</div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {orders.map((o) => {
              const statusLabel = translate(locale, `pay.orderStatus.${o.status}`);
              const statusColor =
                o.status === "APPROVED"
                  ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                  : o.status === "REJECTED" || o.status === "EXPIRED"
                    ? "border-rose-500/35 bg-rose-500/15 text-rose-200"
                    : "border-amber-500/35 bg-amber-500/15 text-amber-200";
              return (
                <div
                  key={o.id}
                  className="studio-card flex flex-wrap items-center justify-between gap-3 p-4 text-sm"
                >
                  <div>
                    <p className="font-semibold text-white">
                      <span className="uppercase text-rose-300">{o.planId}</span> · {o.method}
                    </p>
                    <p className="mt-0.5 text-xs tabular-nums text-white/75">
                      {o.amountMinor.toLocaleString()} {o.currency}
                    </p>
                    {o.note ? <p className="mt-1 text-xs text-white/50">{o.note}</p> : null}
                  </div>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${statusColor}`}>
                    {statusLabel.startsWith("pay.orderStatus.") ? o.status : statusLabel}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-[0.2em] text-white/45">
          {t["credit.ledger"]}
        </h2>
        {wallet.ledger.length === 0 ? (
          <div className="studio-subcard p-5 text-sm text-white/50">{t["credit.noEntries"]}</div>
        ) : (
          <div className="studio-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 bg-white/[0.03] text-white/50">
                  <tr>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium">Amount</th>
                    <th className="px-4 py-3 font-medium">Balance</th>
                    <th className="px-4 py-3 font-medium">Note</th>
                    <th className="px-4 py-3 font-medium">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {wallet.ledger.map((row) => {
                    const typeLabel = translate(locale, `credit.type.${row.type}`);
                    return (
                      <tr key={row.id} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3 font-medium text-white">
                          {typeLabel.startsWith("credit.type.") ? row.type : typeLabel}
                        </td>
                        <td
                          className={`px-4 py-3 font-mono tabular-nums font-semibold ${
                            row.amount > 0
                              ? "text-emerald-300"
                              : row.amount < 0
                                ? "text-rose-300"
                                : "text-white/50"
                          }`}
                        >
                          {row.amount > 0 ? `+${row.amount}` : row.amount}
                        </td>
                        <td className="px-4 py-3 font-mono tabular-nums text-white/80">
                          {row.balanceAfter}
                        </td>
                        <td className="px-4 py-3 text-white/60">{row.note ?? "—"}</td>
                        <td className="px-4 py-3 text-white/40">
                          {new Date(row.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
