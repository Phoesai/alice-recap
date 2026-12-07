export function isFallbackAttribution(keySource?: string | null, provider?: string | null): boolean {
  const source = `${keySource ?? ""} ${provider ?? ""}`.toLowerCase();
  return ["mock", "procedural-fallback", "offline-dictionary", "cinematic-fallback", "offline"].some((marker) => source.includes(marker));
}

export function FallbackAttributionPill({
  keySource,
  provider,
  fallbackUsed = false,
}: {
  keySource?: string | null;
  provider?: string | null;
  fallbackUsed?: boolean;
}) {
  if (!fallbackUsed && !isFallbackAttribution(keySource, provider)) return null;
  const source = `${keySource ?? ""} ${provider ?? ""}`.toLowerCase();
  const label = source.includes("mock")
    ? "Mock Preview — Not Live AI"
    : source.includes("offline-dictionary") || source.includes("offline")
      ? "Offline Dictionary Output — Not Live AI"
      : source.includes("procedural")
        ? "Procedural Output — Not Live AI"
        : fallbackUsed
          ? "AI Provider Fallback Used"
          : "Fallback Output — Not Live AI";
  return (
    <span
      role="status"
      data-testid="provider-fallback-badge"
      title={`Result source: ${[keySource, provider].filter(Boolean).join(" / ")}`}
      className="inline-flex max-w-full items-center rounded-full border border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/15 px-2.5 py-1 text-[10px] font-medium leading-relaxed text-brand-foreground"
    >
      {label}
    </span>
  );
}
