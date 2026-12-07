import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-[70vh] items-center justify-center px-4 py-12">
      <section className="studio-card w-full max-w-xl space-y-4 p-6 text-center">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[var(--alice-link)]">404 · Not found</p>
        <h1 className="text-2xl font-bold text-brand-foreground">This page isn’t here</h1>
        <p className="text-sm text-brand-muted">The link may be outdated, or the page may have moved.</p>
        <Link href="/" className="studio-btn-primary inline-flex">Back to Hub</Link>
      </section>
    </main>
  );
}
