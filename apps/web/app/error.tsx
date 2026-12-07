"use client";

import Link from "next/link";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-[70vh] items-center justify-center px-4 py-12">
      <section className="studio-card w-full max-w-xl space-y-4 p-6 text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--alice-link)]">Something went wrong</p>
        <h1 className="text-2xl font-bold text-brand-foreground">We couldn’t load this page</h1>
        <p className="text-sm text-brand-muted">Error details are hidden to protect private information. Please try again or return to the Hub.</p>
        <div className="flex flex-wrap justify-center gap-3">
          <button type="button" onClick={reset} className="studio-btn-primary">Try Again</button>
          <Link href="/" className="studio-btn-secondary">Back to Hub</Link>
        </div>
      </section>
    </main>
  );
}
