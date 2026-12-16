"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { type Locale } from "@alice/core/i18n";
import { apiFetch } from "@/lib/client-api";
import { dictionary, translate } from "@/lib/i18n";
import { IconShield } from "./Icons";

type AdminTab =
  | "overview"
  | "logins"
  | "users"
  | "jobs"
  | "orders"
  | "plans"
  | "payments"
  | "system"
  | "funnel"
  | "audit";

type DashboardData = {
  kpis: {
    users: number;
    jobsToday: number;
    failed24h: number;
    pendingOrders: number;
    revenueMmk: number;
  };
  queue?: { running: number; waiting: number; workers: number };
};

type SystemData = {
  flags: { maintenance: boolean; banner: string };
  aiMock: boolean;
  appUrl?: string;
  googleConfigured: boolean;
  googleRedirectUri?: string;
  upstashConfigured: boolean;
  redisConfigured: boolean;
  services: { db: string; redis: string; aiMode: string };
  queue: { running: number; waiting: number; completed24h: number; failed24h: number };
  disk: {
    storageBytes: number;
    totalBytes: number;
    freeBytes: number;
    percentUsed: number;
    alertThresholdPct: number;
    alert: boolean;
  };
  failedByStep: Array<{ stage: string; errorCode: string; count: number }>;
  breakers: Array<{ provider: string; state: "closed" | "open" | "half-open"; source: string }>;
  ledgerAudit: {
    ok: boolean;
    checkedUsers: number;
    mismatchCount: number;
    mismatches: Array<{
      userId: string;
      email: string;
      credits: number;
      ledgerSum: number;
      delta: number;
    }>;
  };
};

type SweepResult = {
  dryRun: boolean;
  expiredJobs: number;
  purgedSources: number;
  expiredOrders: number;
  freedBytes: number;
};

type FunnelData = {
  days: number;
  totalEvents: number;
  steps: Array<{
    step: string;
    count: number;
    conversionFromPrevPct: number;
    conversionFromVisitPct: number;
  }>;
};

type AdminOrder = {
  id: string;
  planId: string;
  method: string;
  currency: string;
  amountMinor: number;
  status: string;
  reference: string | null;
  senderName: string | null;
  senderPhone: string | null;
  hasProof: boolean;
  note: string | null;
  createdAt: string;
  user?: { id: string; email: string; name: string | null };
};

type AdminUser = {
  id: string;
  email: string;
  name: string | null;
  role: "USER" | "ADMIN";
  planId: string;
  credits: number;
  licenseStatus?: "PENDING" | "ACTIVE" | "EXPIRED" | "SUSPENDED";
  licensePlan?: "NONE" | "PASS_30D" | "LIFETIME";
  licenseExpiresAt?: string | null;
  registeredDevices?: unknown;
  banned?: boolean;
  beta?: boolean;
  jobsCount?: number;
  lastLoginIp?: string | null;
  lastSeenAt?: string;
};

type LoginLogSummary = {
  activeSessions: number;
  logins24h: number;
  failed24h: number;
  uniqueUsers24h: number;
};

type ActiveSessionRow = {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  role: "USER" | "ADMIN";
  planId: string;
  banned: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
};

type LoginEventRow = {
  id: string;
  step: string;
  userId: string | null;
  email: string | null;
  name: string | null;
  role: "USER" | "ADMIN" | null;
  planId: string | null;
  banned: boolean;
  method: string;
  success: boolean;
  reason: string | null;
  ip: string | null;
  userAgent: string | null;
  deviceId: string | null;
  chatId: string | null;
  at: string;
};

type UserLedgerEntry = {
  id: string;
  type: string;
  amount: number;
  balanceAfter: number;
  note: string | null;
  createdAt: string;
};

type AdminJob = {
  id: string;
  userId: string;
  userEmail: string;
  mode: string;
  status: string;
  stage: string;
  progress: number;
  sourceName: string | null;
  creditsHeld: number;
  creditsCharged: number;
  errorCode: string | null;
  createdAt: string;
};

type AdminPlan = {
  id: string;
  credits: number;
  priceMmk: number;
  priceThb: number;
  priceUsd: number;
  maxLenMin: number;
  priority: boolean;
  popular: boolean;
  manualOnly: boolean;
  perDay: number | null;
  active: boolean;
  sort: number;
};

type PayAccountCfg = { enabled: boolean; accountName: string; phone: string; qrPath: string | null };

type PaymentConfigPayload = {
  kpay: PayAccountCfg;
  ayapay: PayAccountCfg;
  mmqr: PayAccountCfg;
  wavemoney: PayAccountCfg;
  stripe: { enabled: boolean };
  mock: boolean;
};

type AuditItem = {
  id: string;
  userId: string | null;
  step: string;
  meta: unknown;
  at: string;
};

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AdminPanel({ locale }: { locale: Locale }) {
  const router = useRouter();
  const t = dictionary(locale);
  const [tab, setTab] = useState<AdminTab>("overview");
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [systemData, setSystemData] = useState<SystemData | null>(null);
  const [sweepResult, setSweepResult] = useState<SweepResult | null>(null);
  const [maintenanceOn, setMaintenanceOn] = useState(false);
  const [banner, setBanner] = useState("");
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [notesByOrder, setNotesByOrder] = useState<Record<string, string>>({});
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [selectedUser, setSelectedUser] = useState<AdminUser | null>(null);
  const [ledgerUser, setLedgerUser] = useState<AdminUser | null>(null);
  const [ledgerItems, setLedgerItems] = useState<UserLedgerEntry[]>([]);
  const [creditDelta, setCreditDelta] = useState("10");
  const [creditNote, setCreditNote] = useState("");
  const [jobs, setJobs] = useState<AdminJob[]>([]);
  const [jobStatusFilter, setJobStatusFilter] = useState("");
  const [jobModeFilter, setJobModeFilter] = useState("");
  const [jobQuery, setJobQuery] = useState("");
  const [plans, setPlans] = useState<AdminPlan[]>([]);
  const [creditsPerMinute, setCreditsPerMinute] = useState(1);
  const [freeJobsPerDay, setFreeJobsPerDay] = useState(3);
  const [payCfg, setPayCfg] = useState<PaymentConfigPayload | null>(null);
  const [funnel, setFunnel] = useState<FunnelData | null>(null);
  const [auditItems, setAuditItems] = useState<AuditItem[]>([]);
  const [loginSummary, setLoginSummary] = useState<LoginLogSummary | null>(null);
  const [loginSessions, setLoginSessions] = useState<ActiveSessionRow[]>([]);
  const [loginEvents, setLoginEvents] = useState<LoginEventRow[]>([]);
  const [loginSearch, setLoginSearch] = useState("");
  const [loginTypeFilter, setLoginTypeFilter] = useState<"all" | "success" | "failed">("all");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [savedText, setSavedText] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadOverview = useCallback(async () => {
    const [dRes, sRes] = await Promise.all([
      apiFetch<DashboardData>("/api/admin/dashboard"),
      apiFetch<SystemData>("/api/admin/system"),
    ]);

    if (!dRes.ok) {
      const msg = translate(locale, `errors.${dRes.error.code}`);
      setErrorText(msg.startsWith("errors.") ? dRes.error.error : msg);
      setLoading(false);
      return;
    }

    setDashboard(dRes.data);
    if (sRes.ok) {
      setSystemData(sRes.data);
      setMaintenanceOn(sRes.data.flags.maintenance);
      setBanner(sRes.data.flags.banner);
    }
    setLoading(false);
  }, [locale]);

  const loadOrders = useCallback(async () => {
    const res = await apiFetch<{ items: AdminOrder[] }>("/api/admin/orders?limit=50");
    if (res.ok) setOrders(res.data.items);
  }, []);

  const loadUsers = useCallback(async (q = "") => {
    const res = await apiFetch<{ items: AdminUser[] }>(
      `/api/admin/users?q=${encodeURIComponent(q)}&limit=50`,
    );
    if (res.ok) setUsers(res.data.items);
  }, []);

  const loadJobs = useCallback(async () => {
    const params = new URLSearchParams({ limit: "100" });
    if (jobStatusFilter) params.set("status", jobStatusFilter);
    if (jobModeFilter) params.set("mode", jobModeFilter);
    if (jobQuery.trim()) params.set("q", jobQuery.trim());
    const res = await apiFetch<{ items: AdminJob[] }>(`/api/admin/jobs?${params.toString()}`);
    if (res.ok) setJobs(res.data.items);
  }, [jobStatusFilter, jobModeFilter, jobQuery]);

  const loadPlansAndPricing = useCallback(async () => {
    const [pRes, prRes] = await Promise.all([
      apiFetch<{ plans: AdminPlan[] }>("/api/admin/plans"),
      apiFetch<{ creditsPerMinute: number; freeJobsPerDay: number }>("/api/admin/pricing"),
    ]);
    if (pRes.ok) setPlans(pRes.data.plans);
    if (prRes.ok) {
      setCreditsPerMinute(prRes.data.creditsPerMinute);
      setFreeJobsPerDay(prRes.data.freeJobsPerDay);
    }
  }, []);

  const loadPayments = useCallback(async () => {
    const cfgRes = await apiFetch<PaymentConfigPayload>("/api/payment-config");
    if (cfgRes.ok) setPayCfg(cfgRes.data);
  }, []);

  const loadSystem = useCallback(async () => {
    const sRes = await apiFetch<SystemData>("/api/admin/system");
    if (sRes.ok) {
      setSystemData(sRes.data);
      setMaintenanceOn(sRes.data.flags.maintenance);
      setBanner(sRes.data.flags.banner);
    }
  }, []);

  const loadFunnel = useCallback(async () => {
    const fRes = await apiFetch<FunnelData>("/api/admin/funnel?days=7");
    if (fRes.ok) setFunnel(fRes.data);
  }, []);

  const loadAudit = useCallback(async () => {
    const res = await apiFetch<{ items: AuditItem[] }>("/api/admin/audit?limit=50");
    if (res.ok) setAuditItems(res.data.items);
  }, []);

  const loadLogins = useCallback(async () => {
    const params = new URLSearchParams({ type: loginTypeFilter, limit: "120" });
    if (loginSearch.trim()) params.set("q", loginSearch.trim());
    const res = await apiFetch<{
      summary: LoginLogSummary;
      sessions: ActiveSessionRow[];
      events: LoginEventRow[];
    }>(`/api/admin/logins?${params.toString()}`);
    if (res.ok) {
      setLoginSummary(res.data.summary);
      setLoginSessions(res.data.sessions);
      setLoginEvents(res.data.events);
    }
  }, [loginSearch, loginTypeFilter]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (tab === "logins") void loadLogins();
    if (tab === "orders") void loadOrders();
    if (tab === "users") void loadUsers(userSearch);
    if (tab === "jobs") void loadJobs();
    if (tab === "plans") void loadPlansAndPricing();
    if (tab === "payments") void loadPayments();
    if (tab === "system") void loadSystem();
    if (tab === "funnel") void loadFunnel();
    if (tab === "audit") void loadAudit();
  }, [
    tab,
    loadLogins,
    loadOrders,
    loadUsers,
    loadJobs,
    loadPlansAndPricing,
    loadPayments,
    loadSystem,
    loadFunnel,
    loadAudit,
    userSearch,
  ]);

  async function saveMaintenance(e: FormEvent) {
    e.preventDefault();
    setSavedText(null);
    setErrorText(null);
    const res = await apiFetch<{ maintenance: boolean; banner: string }>("/api/admin/maintenance", {
      method: "POST",
      body: JSON.stringify({ on: maintenanceOn, message: banner }),
    });
    if (!res.ok) {
      const msg = translate(locale, `errors.${res.error.code}`);
      setErrorText(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }
    setSavedText(res.data.maintenance ? t["admin.maintenanceOn"] : t["admin.maintenanceOff"]);
    window.dispatchEvent(new Event("alice-auth-change"));
  }

  async function handleResolveOrder(orderId: string, action: "approve" | "reject") {
    setErrorText(null);
    setSavedText(null);
    const note = notesByOrder[orderId] ?? "";
    const res = await apiFetch<{ creditsAdded: number }>(
      `/api/admin/orders/${encodeURIComponent(orderId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify({ action, note }),
      },
    );
    if (!res.ok) {
      const msg = translate(locale, `errors.${res.error.code}`);
      setErrorText(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }
    setSavedText(`${action.toUpperCase()} (${orderId})`);
    await Promise.all([loadOrders(), loadOverview()]);
  }

  async function handleAdjustCredits(e: FormEvent) {
    e.preventDefault();
    if (!selectedUser) return;
    setErrorText(null);
    setSavedText(null);
    const delta = Number.parseInt(creditDelta, 10);
    const res = await apiFetch<{ balanceAfter: number }>(
      `/api/admin/users/${encodeURIComponent(selectedUser.id)}/credits`,
      {
        method: "POST",
        body: JSON.stringify({ amount: delta, note: creditNote }),
      },
    );
    if (!res.ok) {
      const msg = translate(locale, `errors.${res.error.code}`);
      setErrorText(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }
    setSavedText(`${selectedUser.email} → ${res.data.balanceAfter} ${t["common.credits"]}`);
    setCreditNote("");
    setSelectedUser(null);
    await loadUsers(userSearch);
  }

  async function handlePatchUser(user: AdminUser, patch: Partial<Pick<AdminUser, "banned" | "beta" | "role">>) {
    setErrorText(null);
    setSavedText(null);
    const res = await apiFetch<{ user: AdminUser }>(
      `/api/admin/users/${encodeURIComponent(user.id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
    if (!res.ok) {
      const msg = translate(locale, `errors.${res.error.code}`);
      setErrorText(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }
    setSavedText(`Updated ${user.email}`);
    await loadUsers(userSearch);
  }

  async function handleOpenUserLedger(user: AdminUser) {
    setErrorText(null);
    const res = await apiFetch<{ items: UserLedgerEntry[] }>(
      `/api/admin/users/${encodeURIComponent(user.id)}/ledger`,
    );
    if (!res.ok) {
      setErrorText(res.error.error);
      return;
    }
    setLedgerUser(user);
    setLedgerItems(res.data.items);
  }

  async function handleAdminJobAction(jobId: string, action: "retry" | "cancel") {
    setErrorText(null);
    setSavedText(null);
    const res = await apiFetch(`/api/admin/jobs/${encodeURIComponent(jobId)}/${action}`, {
      method: "POST",
    });
    if (!res.ok) {
      const msg = translate(locale, `errors.${res.error.code}`);
      setErrorText(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }
    setSavedText(`${action.toUpperCase()} (${jobId})`);
    await loadJobs();
  }

  async function handleSavePlans() {
    setErrorText(null);
    setSavedText(null);
    const res = await apiFetch<{ plans: AdminPlan[] }>("/api/admin/plans", {
      method: "PUT",
      body: JSON.stringify({ plans }),
    });
    if (!res.ok) {
      setErrorText(res.error.error);
      return;
    }
    setPlans(res.data.plans);
    setSavedText(t["admin.savePlans"]);
  }

  async function handleSavePricing(e: FormEvent) {
    e.preventDefault();
    setErrorText(null);
    setSavedText(null);
    const res = await apiFetch("/api/admin/pricing", {
      method: "PUT",
      body: JSON.stringify({ creditsPerMinute, freeJobsPerDay }),
    });
    if (!res.ok) {
      setErrorText(res.error.error);
      return;
    }
    setSavedText(t["admin.savePricing"]);
  }

  async function handleSaveMethod(
    method: "kpay" | "ayapay" | "mmqr" | "wavemoney" | "stripe" | "mock",
  ) {
    if (!payCfg) return;
    setErrorText(null);
    setSavedText(null);
    const payload =
      method === "mock"
        ? { mock: payCfg.mock }
        : method === "stripe"
          ? { enabled: payCfg.stripe.enabled }
          : {
              enabled: payCfg[method].enabled,
              accountName: payCfg[method].accountName,
              phone: payCfg[method].phone,
              qrPath: payCfg[method].qrPath ?? null,
            };

    const res = await apiFetch(`/api/admin/payment-config/${method}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      setErrorText(res.error.error);
      return;
    }
    setSavedText(`${method.toUpperCase()} saved`);
  }

  function handleQrFilePick(
    method: "kpay" | "ayapay" | "mmqr" | "wavemoney",
    file: File | null,
  ) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 400;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        setPayCfg((prev) =>
          prev
            ? { ...prev, [method]: { ...prev[method], qrPath: dataUrl } }
            : null,
        );
      };
      if (typeof reader.result === "string") img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  async function handleDiskSweep(dryRun: boolean) {
    setErrorText(null);
    setSavedText(null);
    const res = await apiFetch<SweepResult>("/api/admin/system/disk-sweep", {
      method: "POST",
      body: JSON.stringify({ dryRun }),
    });
    if (!res.ok) {
      setErrorText(res.error.error);
      return;
    }
    setSweepResult(res.data);
    if (!dryRun) {
      setSavedText(`Freed ${formatMb(res.data.freedBytes)}`);
      await loadSystem();
    }
  }

  async function handleRevokeSession(sessionId: string) {
    setErrorText(null);
    setSavedText(null);
    const res = await apiFetch<{ ok: boolean; revoked: boolean }>("/api/admin/logins", {
      method: "DELETE",
      body: JSON.stringify({ sessionId }),
    });
    if (!res.ok) {
      const msg = translate(locale, `errors.${res.error.code}`);
      setErrorText(msg.startsWith("errors.") ? res.error.error : msg);
      return;
    }
    setSavedText(`Session revoked`);
    await loadLogins();
  }

  async function handleTestAsUser() {
    setErrorText(null);
    const res = await apiFetch<{ ok: boolean }>("/api/admin/system/test-as-user", {
      method: "POST",
    });
    if (!res.ok) {
      setErrorText(res.error.error);
      return;
    }
    window.dispatchEvent(new Event("alice-auth-change"));
    router.push("/studio");
    router.refresh();
  }

  if (loading) {
    return <p className="text-sm text-brand-muted">{t["common.loading"]}</p>;
  }

  if (errorText && !dashboard) {
    return (
      <div className="studio-card mx-auto max-w-md space-y-3 border-[var(--alice-primary)]/40 p-6 text-sm text-[var(--alice-link)]">
        <p>{errorText}</p>
        <a href="/login" className="inline-block underline">
          {t["auth.signin"]}
        </a>
      </div>
    );
  }

  const tabs = [
    { id: "overview", key: "admin.overviewTab" },
    { id: "logins", key: "admin.loginsTab" },
    { id: "users", key: "admin.usersTab" },
    { id: "jobs", key: "admin.jobsTab" },
    { id: "orders", key: "admin.orders" },
    { id: "plans", key: "admin.plansTab" },
    { id: "payments", key: "admin.paymentsTab" },
    { id: "system", key: "admin.systemTab" },
    { id: "funnel", key: "admin.funnelTab" },
    { id: "audit", key: "admin.auditTab" },
  ] as const;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)]">
            <IconShield className="h-5 w-5" />
          </span>
          <h1 className="text-2xl font-bold tracking-tight">{t["admin.title"]}</h1>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-2xl border border-white/10 bg-black/40 p-1.5 text-xs">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`rounded-xl px-3 py-1.5 font-medium transition ${
                tab === item.id
                  ? "bg-[var(--alice-primary)]/15 text-brand-foreground shadow-sm shadow-rose-500/20"
                  : "text-brand-muted hover:bg-white/[0.06] hover:text-brand-foreground"
              }`}
            >
              {t[item.key]}
            </button>
          ))}
        </div>
      </div>

      {errorText ? (
        <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          {errorText}
        </div>
      ) : null}
      {savedText ? (
        <div className="rounded-xl border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-4 py-2.5 text-sm text-[var(--alice-link)]">
          {savedText}
        </div>
      ) : null}

      {tab === "overview" ? (
        <>
          {dashboard ? (
            <section className="grid grid-cols-2 gap-4 sm:grid-cols-5">
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.users"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums">{dashboard.kpis.users}</p>
              </div>
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.jobsToday"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums">{dashboard.kpis.jobsToday}</p>
              </div>
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.failed24h"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                  {dashboard.kpis.failed24h}
                </p>
              </div>
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.pendingOrders"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                  {dashboard.kpis.pendingOrders}
                </p>
              </div>
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.revenueMmk"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                  {dashboard.kpis.revenueMmk.toLocaleString()}
                </p>
              </div>
            </section>
          ) : null}

          <section className="grid gap-5 md:grid-cols-2">
            <div className="studio-card space-y-4 p-6">
              <h2 className="text-base font-semibold">{t["admin.maintenance"]}</h2>
              <form onSubmit={saveMaintenance} className="space-y-4">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={maintenanceOn}
                    onChange={(e) => setMaintenanceOn(e.target.checked)}
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span>{maintenanceOn ? t["admin.maintenanceOn"] : t["admin.maintenanceOff"]}</span>
                </label>
                <label className="block space-y-1.5 text-xs">
                  <span className="text-brand-muted">{t["admin.maintenanceMessage"]}</span>
                  <input
                    type="text"
                    value={banner}
                    onChange={(e) => setBanner(e.target.value)}
                    className="studio-input"
                  />
                </label>
                <button type="submit" className="studio-btn-primary">
                  {t["admin.toggleMaintenance"]}
                </button>
              </form>
            </div>

            {systemData ? (
              <div className="studio-card space-y-3 p-6 text-xs">
                <h2 className="text-base font-semibold">{t["admin.services"]}</h2>
                <div className="grid grid-cols-2 gap-3 text-brand-muted">
                  <div className="studio-subcard p-3">
                    DB: <strong className="text-[var(--alice-link)]">{systemData.services.db}</strong>
                  </div>
                  <div className="studio-subcard p-3">
                    Redis: <strong>{systemData.services.redis}</strong>
                  </div>
                  <div className="studio-subcard p-3">
                    AI mode: <strong>{systemData.services.aiMode}</strong>
                  </div>
                  <div className="studio-subcard p-3">
                    Disk:{" "}
                    <strong className={systemData.disk.alert ? "text-[var(--alice-link)]" : "text-brand-foreground"}>
                      {systemData.disk.percentUsed}%
                    </strong>
                  </div>
                  <div className="studio-subcard p-3">
                    Ledger (I1):{" "}
                    <strong className={systemData.ledgerAudit.ok ? "text-[var(--alice-link)]" : "text-[var(--alice-link)]"}>
                      {systemData.ledgerAudit.ok ? "OK" : `${systemData.ledgerAudit.mismatchCount} mismatch`}
                    </strong>
                  </div>
                  <div className="studio-subcard p-3">
                    Queue:{" "}
                    <strong className="tabular-nums">
                      {systemData.queue.running} / {systemData.queue.waiting}
                    </strong>
                  </div>
                </div>
              </div>
            ) : null}
          </section>
        </>
      ) : null}

      {tab === "logins" ? (
        <section className="space-y-6">
          {loginSummary ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.activeSessions"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                  {loginSummary.activeSessions}
                </p>
              </div>
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.logins24h"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-brand-foreground">
                  {loginSummary.logins24h}
                </p>
              </div>
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.uniqueUsers24h"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                  {loginSummary.uniqueUsers24h}
                </p>
              </div>
              <div className="studio-card p-4">
                <p className="text-xs text-brand-muted">{t["admin.failedLogins24h"]}</p>
                <p className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--alice-link)]">
                  {loginSummary.failed24h}
                </p>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="search"
              value={loginSearch}
              onChange={(e) => setLoginSearch(e.target.value)}
              placeholder={t["admin.searchLogins"]}
              className="studio-input !w-full !max-w-sm !py-1.5 !text-xs"
            />
            {(
              [
                { id: "all", label: t["admin.filterAll"] },
                { id: "success", label: t["admin.filterSuccess"] },
                { id: "failed", label: t["admin.filterFailed"] },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setLoginTypeFilter(f.id)}
                className={`rounded-xl border px-3 py-1.5 font-medium transition ${
                  loginTypeFilter === f.id
                    ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                    : "border-white/10 bg-black/40 text-brand-muted hover:text-white"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-brand-foreground">{t["admin.activeSessions"]}</h2>
            <div className="studio-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 bg-white/[0.03] text-brand-muted">
                    <tr>
                      <th className="px-4 py-3">Account</th>
                      <th className="px-4 py-3">Role / Plan</th>
                      <th className="px-4 py-3">IP</th>
                      <th className="px-4 py-3">Device / Browser</th>
                      <th className="px-4 py-3">Signed In</th>
                      <th className="px-4 py-3">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {loginSessions.map((s) => (
                      <tr key={s.id} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3 text-brand-foreground">
                          <div className="font-medium">{s.email}</div>
                          {s.name ? <div className="text-[11px] text-brand-muted">{s.name}</div> : null}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                              s.role === "ADMIN"
                                ? "bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                                : "bg-white/10 text-brand-muted"
                            }`}
                          >
                            {s.role}
                          </span>{" "}
                          <span className="uppercase text-brand-muted">{s.planId}</span>
                        </td>
                        <td className="px-4 py-3 font-mono text-brand-muted">{s.ip ?? "—"}</td>
                        <td className="max-w-xs truncate px-4 py-3 text-brand-muted" title={s.userAgent ?? ""}>
                          {s.userAgent ?? "—"}
                        </td>
                        <td className="px-4 py-3 text-brand-muted">
                          {new Date(s.createdAt).toLocaleString()}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => void handleRevokeSession(s.id)}
                            className="rounded-lg border border-[var(--alice-primary)]/40 px-2.5 py-1 text-[11px] text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                          >
                            {t["admin.revokeSession"]}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-brand-foreground">{t["admin.loginHistory"]}</h2>
            <div className="studio-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 bg-white/[0.03] text-brand-muted">
                    <tr>
                      <th className="px-4 py-3">Time</th>
                      <th className="px-4 py-3">Account</th>
                      <th className="px-4 py-3">Event</th>
                      <th className="px-4 py-3">Method</th>
                      <th className="px-4 py-3">IP</th>
                      <th className="px-4 py-3">Browser / Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {loginEvents.map((ev) => (
                      <tr key={ev.id} className="hover:bg-white/[0.02]">
                        <td className="whitespace-nowrap px-4 py-2.5 text-brand-muted">
                          {new Date(ev.at).toLocaleString()}
                        </td>
                        <td className="px-4 py-2.5 text-brand-foreground">
                          <span>{ev.email ?? ev.userId ?? "—"}</span>
                          {ev.role === "ADMIN" ? (
                            <span className="ml-2 rounded bg-[var(--alice-primary)]/15 px-1.5 py-0.5 text-[10px] text-[var(--alice-link)]">
                              ADMIN
                            </span>
                          ) : null}
                          {ev.banned ? (
                            <span className="ml-2 rounded bg-[var(--alice-primary)]/15 px-1.5 py-0.5 text-[10px] text-[var(--alice-link)]">
                              {t["admin.bannedBadge"]}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-[10px] font-medium ${
                              !ev.success || ev.step === "auth:login_failed"
                                ? "bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                                : ev.step === "auth:logout"
                                  ? "bg-white/10 text-brand-muted"
                                  : "bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                            }`}
                          >
                            {ev.step.replace(/^auth:/, "").toUpperCase()}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 uppercase text-brand-muted">{ev.method}</td>
                        <td className="px-4 py-2.5 font-mono text-brand-muted">{ev.ip ?? "—"}</td>
                        <td className="max-w-xs truncate px-4 py-2.5 text-brand-muted" title={ev.userAgent ?? ""}>
                          {ev.reason ? (
                            <span className="mr-2 font-mono text-[var(--alice-link)]">{ev.reason}</span>
                          ) : null}
                          {ev.userAgent ?? (ev.chatId ? `tg:${ev.chatId}` : "—")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {tab === "users" ? (
        <section className="space-y-4">
          <input
            type="search"
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder={t["admin.searchUsers"]}
            className="studio-input max-w-md"
          />

          {selectedUser ? (
            <form
              onSubmit={handleAdjustCredits}
              className="studio-card max-w-md space-y-3 p-5 text-xs"
            >
              <p className="text-sm font-semibold">
                {t["admin.adjustCredits"]}: {selectedUser.email} ({selectedUser.credits})
              </p>
              <input
                type="number"
                required
                value={creditDelta}
                onChange={(e) => setCreditDelta(e.target.value)}
                placeholder={t["admin.creditDelta"]}
                className="studio-input"
              />
              <input
                type="text"
                required
                value={creditNote}
                onChange={(e) => setCreditNote(e.target.value)}
                placeholder={t["admin.adjustNote"]}
                className="studio-input"
              />
              <div className="flex gap-2">
                <button type="submit" className="studio-btn-primary !px-3 !py-1.5 !text-xs">
                  {t["common.save"]}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedUser(null)}
                  className="studio-btn-secondary !px-3 !py-1.5 !text-xs"
                >
                  {t["common.cancel"]}
                </button>
              </div>
            </form>
          ) : null}

          {ledgerUser ? (
            <div className="studio-card space-y-2 p-5 text-xs">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold">
                  {t["admin.viewLedger"]}: {ledgerUser.email} ({ledgerUser.credits})
                </p>
                <button
                  type="button"
                  onClick={() => setLedgerUser(null)}
                  className="studio-btn-secondary !px-2.5 !py-1 !text-xs"
                >
                  {t["common.cancel"]}
                </button>
              </div>
              <div className="max-h-56 space-y-1 overflow-y-auto">
                {ledgerItems.map((l) => (
                  <div key={l.id} className="flex items-center justify-between border-b border-white/5 py-1.5">
                    <span className="font-mono text-brand-muted">{l.type}</span>
                    <span className={l.amount >= 0 ? "text-[var(--alice-link)]" : "text-[var(--alice-link)]"}>
                      {l.amount >= 0 ? `+${l.amount}` : l.amount} (bal {l.balanceAfter})
                    </span>
                    <span className="text-brand-muted">{l.note ?? ""}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="studio-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 bg-white/[0.03] text-brand-muted">
                  <tr>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Plan</th>
                    <th className="px-4 py-3">Jobs</th>
                    <th className="px-4 py-3">Credits</th>
                    <th className="px-4 py-3">License / Devices</th>
                    <th className="px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {users.map((u) => (
                    <tr key={u.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 text-brand-foreground">
                        <span>{u.email}</span>
                        {u.banned ? (
                          <span className="ml-2 rounded bg-[var(--alice-primary)]/15 px-1.5 py-0.5 text-[10px] text-[var(--alice-link)]">
                            {t["admin.bannedBadge"]}
                          </span>
                        ) : null}
                        {u.beta ? (
                          <span className="ml-2 rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
                            {t["admin.betaBadge"]}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-brand-muted">
                        {u.role}
                        {u.lastLoginIp ? (
                          <span className="ml-1.5 font-mono text-[10px] text-brand-muted">
                            ({u.lastLoginIp})
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 uppercase text-brand-muted">{u.planId}</td>
                      <td className="px-4 py-3 tabular-nums text-brand-muted">{u.jobsCount ?? 0}</td>
                      <td className="px-4 py-3 font-mono tabular-nums text-brand-foreground">
                        {u.role === "ADMIN" ? (
                          <span className="text-[var(--alice-link)]">∞ {t["common.unlimited"]}</span>
                        ) : (
                          u.credits
                        )}
                      </td>
                      <td className="px-4 py-3 text-brand-muted">
                        <div>{u.licenseStatus ?? "PENDING"} · {u.licensePlan ?? "NONE"}</div>
                        <div className="mt-1 text-[10px]">Devices: {Array.isArray(u.registeredDevices) ? u.registeredDevices.length : 0}/2</div>
                        <div className="mt-2 flex flex-wrap gap-1">
                          <button type="button" onClick={async () => { await apiFetch("/api/admin/licenses", { method: "POST", body: JSON.stringify({ userId: u.id, action: "approve", plan: "PASS_30D" }) }); await loadUsers(userSearch); }} className="rounded border border-white/15 px-2 py-1 text-[10px]">Approve 30 ရက်</button>
                          <button type="button" onClick={async () => { await apiFetch("/api/admin/licenses", { method: "POST", body: JSON.stringify({ userId: u.id, action: "approve", plan: "LIFETIME" }) }); await loadUsers(userSearch); }} className="rounded border border-white/15 px-2 py-1 text-[10px]">Lifetime</button>
                          <button type="button" onClick={async () => { await apiFetch("/api/admin/licenses", { method: "POST", body: JSON.stringify({ userId: u.id, action: "suspend" }) }); await loadUsers(userSearch); }} className="rounded border border-rose-400/30 px-2 py-1 text-[10px]">Suspend</button>
                          <button type="button" onClick={async () => { await apiFetch("/api/admin/licenses", { method: "POST", body: JSON.stringify({ userId: u.id, action: "reset-devices" }) }); await loadUsers(userSearch); }} className="rounded border border-white/15 px-2 py-1 text-[10px]">Reset Devices</button>
                        </div>
                      </td>
                      <td className="flex flex-wrap gap-1.5 px-4 py-3">
                        <button
                          type="button"
                          onClick={() => setSelectedUser(u)}
                          className="studio-btn-secondary !px-2 !py-1 !text-[11px]"
                        >
                          {t["admin.adjustCredits"]}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleOpenUserLedger(u)}
                          className="studio-btn-secondary !px-2 !py-1 !text-[11px]"
                        >
                          {t["admin.viewLedger"]}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePatchUser(u, { banned: !u.banned })}
                          className="rounded-lg border border-[var(--alice-primary)]/40 px-2 py-1 text-[11px] text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                        >
                          {u.banned ? t["admin.unban"] : t["admin.ban"]}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePatchUser(u, { beta: !u.beta })}
                          className="studio-btn-secondary !px-2 !py-1 !text-[11px]"
                        >
                          {t["admin.toggleBeta"]}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handlePatchUser(u, { role: u.role === "ADMIN" ? "USER" : "ADMIN" })
                          }
                          className="studio-btn-secondary !px-2 !py-1 !text-[11px]"
                        >
                          {t["admin.toggleRole"]}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {tab === "jobs" ? (
        <section className="space-y-4">
          <div className="flex flex-wrap gap-2 text-xs">
            <input
              type="search"
              value={jobQuery}
              onChange={(e) => setJobQuery(e.target.value)}
              placeholder={t["admin.searchUsers"]}
              className="studio-input !w-auto !min-w-[220px] !py-1.5 !text-xs"
            />
            <select
              value={jobStatusFilter}
              onChange={(e) => setJobStatusFilter(e.target.value)}
              className="studio-input !w-auto !py-1.5 !text-xs"
            >
              <option value="">{t["admin.jobFilterStatus"]}</option>
              {["UPLOADING", "QUEUED", "RUNNING", "AWAITING_TRANSLATION", "AWAITING_RENDER", "DONE", "FAILED", "CANCELLED"].map(
                (st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ),
              )}
            </select>
            <select
              value={jobModeFilter}
              onChange={(e) => setJobModeFilter(e.target.value)}
              className="studio-input !w-auto !py-1.5 !text-xs"
            >
              <option value="">{t["admin.jobFilterMode"]}</option>
              {["MANUAL", "SUBTITLE", "AI", "PRO", "DUBBING"].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <div className="studio-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-white/10 bg-white/[0.03] text-brand-muted">
                  <tr>
                    <th className="px-4 py-3">Job</th>
                    <th className="px-4 py-3">User</th>
                    <th className="px-4 py-3">Mode</th>
                    <th className="px-4 py-3">Status / Stage</th>
                    <th className="px-4 py-3">Error</th>
                    <th className="px-4 py-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {jobs.map((j) => {
                    const canRetry = j.status === "FAILED" || j.status === "CANCELLED";
                    const canCancel = !["DONE", "FAILED", "CANCELLED", "EXPIRED"].includes(j.status);
                    return (
                      <tr key={j.id} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3 font-mono text-brand-muted">{j.id.slice(0, 12)}</td>
                        <td className="px-4 py-3 text-brand-muted">{j.userEmail}</td>
                        <td className="px-4 py-3 text-brand-muted">{j.mode}</td>
                        <td className="px-4 py-3">
                          <span className="rounded border border-white/15 px-2 py-0.5 text-[11px]">
                            {j.status}
                          </span>{" "}
                          <span className="text-brand-muted">({j.stage} · {j.progress}%)</span>
                        </td>
                        <td className="px-4 py-3 text-[var(--alice-link)]">{j.errorCode ?? "—"}</td>
                        <td className="flex gap-1.5 px-4 py-3">
                          {canRetry ? (
                            <button
                              type="button"
                              onClick={() => void handleAdminJobAction(j.id, "retry")}
                              className="rounded-lg bg-[var(--alice-primary)]/15 px-2.5 py-1 text-[11px] text-brand-foreground"
                            >
                              {t["admin.retryJob"]}
                            </button>
                          ) : null}
                          {canCancel ? (
                            <button
                              type="button"
                              onClick={() => void handleAdminJobAction(j.id, "cancel")}
                              className="rounded-lg bg-[var(--alice-primary)]/15 px-2.5 py-1 text-[11px] text-brand-foreground"
                            >
                              {t["admin.cancelJob"]}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {tab === "orders" ? (
        <section className="space-y-3">
          {orders.length === 0 ? (
            <div className="studio-subcard p-6 text-center text-sm text-brand-muted">
              {t["pay.noOrders"]}
            </div>
          ) : (
            <ul className="space-y-3">
              {orders.map((o) => {
                const pending = o.status === "PENDING" || o.status === "PROOF_UPLOADED";
                return (
                  <li key={o.id} className="studio-card space-y-2 p-4 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold">{o.user?.email ?? o.id}</span> ·{" "}
                        <span className="uppercase text-[var(--alice-link)]">{o.planId}</span> ·{" "}
                        <span className="tabular-nums">
                          {o.method} ({o.amountMinor.toLocaleString()} {o.currency})
                        </span>
                      </div>
                      <span className="rounded-full border border-white/15 px-2.5 py-0.5 text-xs">
                        {translate(locale, `pay.orderStatus.${o.status}`)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-brand-muted">
                      {o.senderName ? <span>Sender: {o.senderName}</span> : null}
                      {o.reference ? <span>Ref: {o.reference}</span> : null}
                      {o.senderPhone ? <span>Phone: {o.senderPhone}</span> : null}
                      {o.hasProof ? (
                        <a
                          href={`/api/orders/${encodeURIComponent(o.id)}/proof`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[var(--alice-link)] underline"
                        >
                          {t["admin.viewSlip"]}
                        </a>
                      ) : null}
                    </div>

                    {pending ? (
                      <div className="flex flex-wrap items-center gap-2 pt-2">
                        <input
                          type="text"
                          value={notesByOrder[o.id] ?? ""}
                          onChange={(e) =>
                            setNotesByOrder((prev) => ({ ...prev, [o.id]: e.target.value }))
                          }
                          placeholder={t["admin.notePlaceholder"]}
                          className="studio-input !min-w-[220px] !flex-1 !py-1.5 !text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => void handleResolveOrder(o.id, "approve")}
                          className="rounded-lg bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-[var(--alice-primary)]/15"
                        >
                          {t["admin.approve"]}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleResolveOrder(o.id, "reject")}
                          className="rounded-lg bg-[var(--alice-primary)]/15 px-3 py-1.5 text-xs font-medium text-brand-foreground hover:bg-[var(--alice-primary)]/15"
                        >
                          {t["admin.reject"]}
                        </button>
                      </div>
                    ) : o.note ? (
                      <p className="text-xs text-brand-muted">Note: {o.note}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {tab === "plans" ? (
        <section className="space-y-6">
          <form
            onSubmit={handleSavePricing}
            className="studio-card flex flex-wrap items-end gap-4 p-5 text-xs"
          >
            <label className="space-y-1">
              <span className="block text-brand-muted">{t["admin.creditsPerMinute"]}</span>
              <input
                type="number"
                min={1}
                max={20}
                value={creditsPerMinute}
                onChange={(e) => setCreditsPerMinute(Number(e.target.value) || 1)}
                className="studio-input !w-28 !py-1.5"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-brand-muted">{t["admin.freeJobsPerDay"]}</span>
              <input
                type="number"
                min={1}
                max={100}
                value={freeJobsPerDay}
                onChange={(e) => setFreeJobsPerDay(Number(e.target.value) || 3)}
                className="studio-input !w-28 !py-1.5"
              />
            </label>
            <button type="submit" className="studio-btn-primary !py-2 !text-xs">
              {t["admin.savePricing"]}
            </button>
          </form>

          <div className="space-y-3">
            <div className="studio-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 bg-white/[0.03] text-brand-muted">
                    <tr>
                      <th className="px-4 py-3">Plan</th>
                      <th className="px-4 py-3">Credits</th>
                      <th className="px-4 py-3">MMK</th>
                      <th className="px-4 py-3">USD</th>
                      <th className="px-4 py-3">Max Min</th>
                      <th className="px-4 py-3">Active</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {plans.map((p, idx) => (
                      <tr key={p.id}>
                        <td className="px-4 py-2.5 font-semibold uppercase">{p.id}</td>
                        <td className="px-4 py-2.5">
                          <input
                            type="number"
                            value={p.credits}
                            onChange={(e) =>
                              setPlans((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, credits: Number(e.target.value) || 0 } : row,
                                ),
                              )
                            }
                            className="studio-input !w-20 !py-1"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <input
                            type="number"
                            value={p.priceMmk}
                            onChange={(e) =>
                              setPlans((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, priceMmk: Number(e.target.value) || 0 } : row,
                                ),
                              )
                            }
                            className="studio-input !w-24 !py-1"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <input
                            type="number"
                            value={p.priceUsd}
                            onChange={(e) =>
                              setPlans((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, priceUsd: Number(e.target.value) || 0 } : row,
                                ),
                              )
                            }
                            className="studio-input !w-16 !py-1"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <input
                            type="number"
                            value={p.maxLenMin}
                            onChange={(e) =>
                              setPlans((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? { ...row, maxLenMin: Math.max(1, Number(e.target.value) || 1) }
                                    : row,
                                ),
                              )
                            }
                            className="studio-input !w-16 !py-1"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <input
                            type="checkbox"
                            checked={p.active}
                            onChange={(e) =>
                              setPlans((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, active: e.target.checked } : row,
                                ),
                              )
                            }
                            className="h-4 w-4 accent-rose-500"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleSavePlans()}
              className="studio-btn-primary !text-xs"
            >
              {t["admin.savePlans"]}
            </button>
          </div>
        </section>
      ) : null}

      {tab === "payments" ? (
        <section className="space-y-4">
          {payCfg ? (
            <>
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                {(
                  [
                    { key: "kpay", label: "KBZPay" },
                    { key: "ayapay", label: "AYA Pay" },
                    { key: "mmqr", label: "MMQR" },
                    { key: "wavemoney", label: "Wave Money" },
                  ] as const
                ).map(({ key: m, label }) => (
                  <div key={m} className="studio-card space-y-3 p-5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold">{label}</span>
                      <input
                        type="checkbox"
                        checked={payCfg[m].enabled}
                        onChange={(e) =>
                          setPayCfg((prev) =>
                            prev
                              ? { ...prev, [m]: { ...prev[m], enabled: e.target.checked } }
                              : null,
                          )
                        }
                        className="h-4 w-4 accent-rose-500"
                      />
                    </div>
                    <input
                      type="text"
                      value={payCfg[m].accountName}
                      onChange={(e) =>
                        setPayCfg((prev) =>
                          prev
                            ? { ...prev, [m]: { ...prev[m], accountName: e.target.value } }
                            : null,
                        )
                      }
                      placeholder={t["pay.accountName"]}
                      className="studio-input !py-1.5"
                    />
                    <input
                      type="text"
                      value={payCfg[m].phone}
                      onChange={(e) =>
                        setPayCfg((prev) =>
                          prev ? { ...prev, [m]: { ...prev[m], phone: e.target.value } } : null,
                        )
                      }
                      placeholder={t["pay.accountPhone"]}
                      className="studio-input !py-1.5"
                    />

                    <div className="space-y-1.5 rounded-xl border border-white/10 bg-black/30 p-2.5">
                      <span className="block text-[11px] text-brand-muted">QR Code Image (optional)</span>
                      {payCfg[m].qrPath && payCfg[m].qrPath.startsWith("data:") ? (
                        <div className="flex items-center gap-2">
                          <img
                            src={payCfg[m].qrPath}
                            alt={`${label} QR`}
                            className="h-14 w-14 rounded-lg border border-white/15 bg-white object-contain p-0.5"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setPayCfg((prev) =>
                                prev ? { ...prev, [m]: { ...prev[m], qrPath: null } } : null,
                              )
                            }
                            className="rounded-md border border-[var(--alice-primary)]/40 px-2 py-1 text-[11px] text-[var(--alice-link)] hover:bg-[var(--alice-primary)]/15"
                          >
                            Clear QR
                          </button>
                        </div>
                      ) : null}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,.jpg,.jpeg,.png"
                        onChange={(e) => handleQrFilePick(m, e.target.files?.[0] ?? null)}
                        className="w-full text-[11px] text-brand-muted file:mr-2 file:rounded-md file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-[11px] file:text-brand-foreground hover:file:bg-white/20"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleSaveMethod(m)}
                      className="studio-btn-primary !w-full !py-1.5 !text-xs"
                    >
                      {t["admin.savePayments"]}
                    </button>
                  </div>
                ))}
              </div>

              <div className="studio-card flex flex-wrap items-center justify-between gap-4 p-4 text-xs">
                <label className="flex items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={payCfg.mock}
                    onChange={(e) =>
                      setPayCfg((prev) => (prev ? { ...prev, mock: e.target.checked } : null))
                    }
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span className="font-semibold">DEV MOCK (Instant test approval)</span>
                </label>
                <button
                  type="button"
                  onClick={() => void handleSaveMethod("mock")}
                  className="studio-btn-secondary !py-1.5 !text-xs"
                >
                  Save Mock
                </button>
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      {tab === "system" && systemData ? (
        <section className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-2xl text-xs text-brand-muted">
              {locale === "my"
                ? "စနစ်နှင့် feature audit အစီရင်ခံစာကို Markdown ဖိုင်အဖြစ် ဒေါင်းလုဒ်လုပ်ပါ။"
                : "Download the full critical system and feature audit as a Markdown file."}
            </p>
            <a
              href="/api/admin/audit-report"
              download="ALICE_Recap_Critical_Audit_Report.md"
              className="studio-btn-secondary inline-flex min-h-10 items-center justify-center text-xs"
            >
              Download Critical Audit Report (.md)
            </a>
          </div>

          <div className="studio-card space-y-3 border-[var(--alice-primary)]/40 p-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{t["auth.googleSetupTitle"]}</h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  systemData.googleConfigured
                    ? "border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    : "border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                }`}
              >
                {systemData.googleConfigured ? "Configured ✓" : "Needs Render Env Vars"}
              </span>
            </div>
            <p className="text-brand-muted">
              {locale === "my"
                ? "Google Cloud Console (APIs & Services → Credentials → OAuth 2.0 Client IDs) ထဲတွင် အောက်ပါ URL များကို ထည့်ပြီး Render Environment Variables ထဲ GOOGLE_CLIENT_ID နှင့် GOOGLE_CLIENT_SECRET သတ်မှတ်ပါ။"
                : "Add the Origin & Redirect URI below to Google Cloud Console (OAuth 2.0 Web Client), then set GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET in Render Environment Variables."}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="studio-subcard space-y-1 p-3">
                <span className="text-[11px] text-brand-muted">Authorized JavaScript Origin</span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate font-mono text-[11px] text-[var(--alice-link)]">
                    {systemData.appUrl || "https://alice-recap.onrender.com"}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(systemData.appUrl || "");
                      setSavedText(t["common.copied"]);
                    }}
                    className="studio-btn-secondary !px-2 !py-1 !text-[10px]"
                  >
                    {t["common.copy"]}
                  </button>
                </div>
              </div>
              <div className="studio-subcard space-y-1 p-3">
                <span className="text-[11px] text-brand-muted">Authorized Redirect URI</span>
                <div className="flex items-center gap-2">
                  <code className="flex-1 truncate font-mono text-[11px] text-[var(--alice-link)]">
                    {systemData.googleRedirectUri || "https://alice-recap.onrender.com/api/auth/google/callback"}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(systemData.googleRedirectUri || "");
                      setSavedText(t["common.copied"]);
                    }}
                    className="studio-btn-secondary !px-2 !py-1 !text-[10px]"
                  >
                    {t["common.copy"]}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="studio-card space-y-2 p-5 text-xs">
              <h2 className="text-sm font-semibold">{t["admin.services"]}</h2>
              <p>DB: <strong className="text-[var(--alice-link)]">{systemData.services.db}</strong></p>
              <p>Redis: <strong>{systemData.services.redis}</strong></p>
              <p>AI Mode: <strong>{systemData.services.aiMode}</strong></p>
              <p>Google OAuth: <strong>{systemData.googleConfigured ? "configured" : "off"}</strong></p>
              <p>Upstash: <strong>{systemData.upstashConfigured ? "configured" : "memory"}</strong></p>
            </div>

            <div className="studio-card space-y-2 p-5 text-xs">
              <h2 className="text-sm font-semibold">{t["admin.queueStats"]}</h2>
              <p>Running: <strong className="tabular-nums">{systemData.queue.running}</strong></p>
              <p>Waiting: <strong className="tabular-nums">{systemData.queue.waiting}</strong></p>
              <p>Done (24h): <strong className="tabular-nums text-[var(--alice-link)]">{systemData.queue.completed24h}</strong></p>
              <p>Failed (24h): <strong className="tabular-nums text-[var(--alice-link)]">{systemData.queue.failed24h}</strong></p>
            </div>

            <div className="studio-card space-y-2 p-5 text-xs">
              <h2 className="text-sm font-semibold">{t["admin.diskUsage"]}</h2>
              <p>
                Storage: <strong>{formatMb(systemData.disk.storageBytes)}</strong> · Free:{" "}
                <strong>{formatMb(systemData.disk.freeBytes)}</strong> ({systemData.disk.percentUsed}%)
              </p>
              <p>Total volume: {formatMb(systemData.disk.totalBytes)}</p>
              {systemData.disk.alert ? (
                <p className="rounded bg-[var(--alice-primary)]/15 px-2 py-1 text-[var(--alice-link)]">{t["admin.diskAlert"]}</p>
              ) : null}
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="studio-card space-y-2 p-5 text-xs">
              <h2 className="text-sm font-semibold">{t["admin.breakers"]}</h2>
              <div className="flex flex-wrap gap-2">
                {systemData.breakers.map((b) => (
                  <span
                    key={b.provider}
                    className={`rounded-lg border px-2.5 py-1 font-mono ${
                      b.state === "open"
                        ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                        : b.state === "half-open"
                          ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                          : "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-[var(--alice-link)]"
                    }`}
                  >
                    {b.provider}: {b.state}
                  </span>
                ))}
              </div>
            </div>

            <div className="studio-card space-y-2 p-5 text-xs">
              <h2 className="text-sm font-semibold">{t["admin.ledgerHealth"]}</h2>
              <p>
                Checked users: <strong>{systemData.ledgerAudit.checkedUsers}</strong> · Mismatches:{" "}
                <strong className={systemData.ledgerAudit.ok ? "text-[var(--alice-link)]" : "text-[var(--alice-link)]"}>
                  {systemData.ledgerAudit.mismatchCount}
                </strong>
              </p>
              {systemData.ledgerAudit.mismatches.map((m) => (
                <p key={m.userId} className="text-[var(--alice-link)]">
                  {m.email}: credits={m.credits}, ledger={m.ledgerSum} (Δ {m.delta})
                </p>
              ))}
            </div>
          </div>

          {systemData.failedByStep.length > 0 ? (
            <div className="studio-card space-y-2 p-5 text-xs">
              <h2 className="text-sm font-semibold">{t["admin.failedByStep"]}</h2>
              <div className="space-y-1">
                {systemData.failedByStep.map((row) => (
                  <div
                    key={`${row.stage}:${row.errorCode}`}
                    className="flex items-center justify-between border-b border-white/5 py-1.5"
                  >
                    <span className="font-mono text-brand-foreground">{row.stage}</span>
                    <span className="text-[var(--alice-link)]">
                      {row.count}× ({row.errorCode})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleDiskSweep(true)}
              className="studio-btn-secondary !text-xs"
            >
              {t["admin.diskSweepDryRun"]}
            </button>
            <button
              type="button"
              onClick={() => void handleDiskSweep(false)}
              className="studio-btn-primary !text-xs"
            >
              {t["admin.diskSweepExecute"]}
            </button>
            <button
              type="button"
              onClick={() => void handleTestAsUser()}
              className="rounded-xl border border-indigo-400/40 bg-indigo-500/15 px-3.5 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25"
            >
              {t["admin.testAsUser"]}
            </button>
          </div>

          {sweepResult ? (
            <div className="studio-subcard p-3.5 text-xs text-brand-muted">
              {sweepResult.dryRun ? "DRY RUN" : "EXECUTED"} · expired jobs: {sweepResult.expiredJobs} ·
              purged sources: {sweepResult.purgedSources} · expired orders: {sweepResult.expiredOrders} ·
              freed: {formatMb(sweepResult.freedBytes)}
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === "funnel" ? (
        <section className="studio-card space-y-4 p-6">
          <div>
            <h2 className="text-base font-semibold">{t["admin.funnelTitle"]}</h2>
            <p className="text-xs text-brand-muted">{t["admin.funnel7d"]}</p>
          </div>
          {funnel ? (
            <div className="space-y-3 text-xs">
              {funnel.steps.map((s) => (
                <div key={s.step} className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-brand-foreground">{s.step}</span>
                    <span className="tabular-nums text-brand-muted">
                      {s.count} ({s.conversionFromVisitPct}% total · {s.conversionFromPrevPct}% step)
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full bg-gradient-to-r from-rose-500 to-fuchsia-500"
                      style={{
                        width: `${Math.min(100, Math.max(s.count > 0 ? 4 : 0, s.conversionFromVisitPct))}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === "audit" ? (
        <section className="space-y-2">
          {auditItems.map((a) => (
            <div
              key={a.id}
              className="studio-card flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
            >
              <span className="font-mono text-[var(--alice-link)]">{a.step}</span>
              <span className="text-brand-muted">{JSON.stringify(a.meta)}</span>
              <span className="text-brand-muted">{new Date(a.at).toLocaleString()}</span>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}
