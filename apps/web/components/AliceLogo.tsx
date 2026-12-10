import React from "react";

interface AliceLogoProps {
  className?: string;
  size?: number;
  variant?: "nav" | "watermark";
  showWordmark?: boolean;
}

/** Theme-aware Cottage Window Cinema Frame mark and ALICE Recap wordmark. */
export function AliceLogo({
  className = "",
  size = 32,
  variant = "nav",
  showWordmark = true,
}: AliceLogoProps) {
  const isWatermark = variant === "watermark";
  const primary = isWatermark ? "#FFFFFF" : "var(--alice-primary, #E0A84B)";
  const accent = isWatermark ? "#FFFFFF" : "var(--alice-accent, #C93B4B)";
  const foreground = isWatermark ? "#FFFFFF" : "var(--alice-fg)";

  return (
    <span className={`inline-flex shrink-0 select-none items-center gap-2.5 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        focusable="false"
      >
        {/* Arched cottage-window frame and roof/sill */}
        <path
          d="M6.5 35V17a13.5 13.5 0 0 1 27 0v18"
          stroke={primary}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <path d="M5 35.5h30" stroke={primary} strokeWidth="2.6" strokeLinecap="round" />
        <path
          d="M10.5 17h19M15.25 10.6V17M20 6.2V17M24.75 10.6V17"
          stroke={primary}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeOpacity={isWatermark ? 0.9 : 0.75}
        />

        {/* Three stacked cinema panes; the center pane carries the play mark. */}
        <rect x="11" y="18.3" width="18" height="4.7" rx="1.25" fill={accent} fillOpacity={isWatermark ? 0.18 : 0.14} stroke={primary} strokeWidth="1.25" />
        <rect x="11" y="24.1" width="18" height="5.4" rx="1.35" fill={accent} fillOpacity={isWatermark ? 0.28 : 0.22} stroke={primary} strokeWidth="1.35" />
        <polygon points="18.1,25.15 18.1,28.45 22.2,26.8" fill={foreground} />
        <rect x="11" y="30.7" width="18" height="3.3" rx="1.1" fill={accent} fillOpacity={isWatermark ? 0.18 : 0.12} stroke={primary} strokeWidth="1.2" />
      </svg>
      {showWordmark ? (
        <span className="inline-flex items-baseline gap-1 tracking-tight leading-none">
          <span
            className="text-base font-extrabold tracking-wide"
            style={{ color: foreground }}
          >
            ALICE
          </span>{" "}
          <span
            className="text-xs font-semibold uppercase tracking-widest"
            style={{ color: isWatermark ? "rgba(255,255,255,0.82)" : "var(--alice-muted)" }}
          >
            Recap
          </span>
        </span>
      ) : null}
    </span>
  );
}
