import { type Locale } from "@alice/core/i18n";

const ADMIN_EMAIL = "admin@alice-recap.com";

export function PlansCheckout({ locale }: { locale: Locale }) {
  const burmese = locale === "my";
  const subject = encodeURIComponent("ALICE Recap Studio license activation");
  const body = encodeURIComponent("Hello Admin,\n\nI would like to activate a license.\nPlan: 30-Day Pass or Lifetime License\nAccount email: \nPayment method: KBZPay / WavePay / AYA Pay\n\nI have attached my payment proof.");
  const adminMail = `mailto:${ADMIN_EMAIL}?subject=${subject}&body=${body}`;
  const plans = [
    {
      name: "30-Day Pass",
      myanmar: "၁ လစာ",
      description: "Full Studio + Quick Editor + Free Creator Post Kit using your own API keys.",
      detail: "Up to 2 devices · automatically expires after 30 days",
      accent: "border-[var(--alice-primary)]/45",
    },
    {
      name: "Lifetime License",
      myanmar: "တစ်သက်စာ",
      description: "One-time activation for unlimited BYOK runs across Full Studio, Quick Editor, and the Free Creator Post Kit.",
      detail: "Up to 2 devices · no recurring license renewal",
      accent: "border-emerald-400/35",
    },
  ];
  return (
    <main className="mx-auto max-w-5xl space-y-7">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--alice-link)]">ALICE Recap Studio</p>
        <h1 className="text-3xl font-bold tracking-tight text-brand-foreground">{burmese ? "BYOK လိုင်စင်အစီအစဉ်များ" : "Commercial BYOK License Plans"}</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-brand-muted">{burmese ? "ကိုယ်ပိုင် AI API key များကို အသုံးပြုပါ။ Studio နှင့် Editor အသုံးပြုခွင့်အတွက် License တစ်ခုကို ရွေးချယ်ပါ။" : "Bring your own AI API keys. Choose an account license for Studio and Editor access; your provider usage is billed directly by your API provider."}</p>
      </header>
      <section className="grid gap-4 md:grid-cols-2" aria-label="Commercial license plans">
        {plans.map((plan) => (
          <article key={plan.name} className={`studio-card flex min-w-0 flex-col gap-4 border p-5 sm:p-6 ${plan.accent}`}>
            <div>
              <h2 className="text-2xl font-bold text-brand-foreground">{plan.name} ({plan.myanmar})</h2>
            </div>
            <p className="text-sm leading-relaxed text-brand-muted">{plan.description}</p>
            <p className="mt-auto rounded-xl border border-white/10 bg-black/20 px-3.5 py-3 text-xs font-medium text-brand-foreground">{plan.detail}</p>
          </article>
        ))}
      </section>
      <section className="studio-subcard space-y-4 p-5 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold text-brand-foreground">{burmese ? "ငွေပေးချေမှုနှင့် လိုင်စင်ဖွင့်ခြင်း" : "Payment & account activation"}</h2>
          <p className="mt-1 text-sm leading-relaxed text-brand-muted">{burmese ? "KBZPay၊ WavePay သို့မဟုတ် AYA Pay ဖြင့် Admin ထံမှ ငွေပေးချေမှုအသေးစိတ်ကို တောင်းခံပါ။ ငွေလွှဲပြီးပါက Screenshot သို့မဟုတ် ပြေစာကို သင့်အကောင့်အီးမေးလ်နှင့် ရွေးထားသော Plan တို့နှင့်အတူ Admin ထံပို့ပါ။" : "Ask Admin for the current payment details for KBZPay, WavePay, or AYA Pay. After payment, email the payment screenshot or receipt to Admin with your ALICE account email and selected plan for instant account activation."}</p>
        </div>
        <ol className="grid gap-2 text-xs leading-relaxed text-brand-muted sm:grid-cols-3">
          <li className="rounded-lg border border-white/10 p-3"><strong className="block text-brand-foreground">1. Choose a plan</strong>30-Day Pass or Lifetime License.</li>
          <li className="rounded-lg border border-white/10 p-3"><strong className="block text-brand-foreground">2. Pay Admin</strong>Use KBZPay, WavePay, or AYA Pay with the payment details provided by Admin.</li>
          <li className="rounded-lg border border-white/10 p-3"><strong className="block text-brand-foreground">3. Send proof</strong>Include your receipt, account email, and plan to request activation.</li>
        </ol>
        <a href={adminMail} className="studio-btn-primary inline-flex min-h-11 items-center justify-center px-4 text-sm">{burmese ? "ငွေပေးချေမှုအထောက်အထားကို Admin ထံပို့ရန်" : "Email payment proof to Admin"}</a>
        <p className="text-[11px] text-brand-muted">{ADMIN_EMAIL} · Your BYOK API keys remain stored locally in your browser.</p>
      </section>
    </main>
  );
}
