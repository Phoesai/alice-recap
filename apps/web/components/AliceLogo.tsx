import React from "react";

interface AliceLogoProps {
  className?: string;
  size?: number;
  variant?: "nav" | "watermark";
  showWordmark?: boolean;
}

export function AliceLogo({
  className = "",
  size = 32,
  variant = "nav",
  showWordmark = true,
}: AliceLogoProps) {
  const isWatermark = variant === "watermark";
  const primaryFill = isWatermark ? "#FFFFFF" : "var(--alice-primary, #E0A84B)";
  const accentFill = isWatermark ? "#FFFFFF" : "var(--alice-accent, #C93B4B)";
  const frameStroke = isWatermark ? "#FFFFFF" : "var(--alice-primary, #E0A84B)";

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          d="M20 1.8L20.9 3.6L22.7 4.5L20.9 5.4L20 7.2L19.1 5.4L17.3 4.5L19.1 3.6L20 1.8Z"
          fill={primaryFill}
        />
        <path
          d="M8.5 34.5V18C8.5 11.65 13.65 6.5 20 6.5C26.35 6.5 31.5 11.65 31.5 18V34.5"
          stroke={frameStroke}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <rect x="5.5" y="34" width="29" height="2.8" rx="1.4" fill={primaryFill} />
        <path
          d="M12.5 16.5H27.5M16.5 10.5V16.5M20 9.5V16.5M23.5 10.5V16.5"
          stroke={frameStroke}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeOpacity={isWatermark ? 0.85 : 0.75}
        />
        <rect
          x="11.5"
          y="18.8"
          width="17"
          height="7.4"
          rx="1.6"
          fill={accentFill}
          fillOpacity={isWatermark ? 0.25 : 0.22}
          stroke={frameStroke}
          strokeWidth="1.6"
        />
        <polygon points="18.3,20.5 18.3,24.5 22.6,22.5" fill={primaryFill} />
        <rect
          x="11.5"
          y="28"
          width="17"
          height="4.4"
          rx="1.3"
          stroke={frameStroke}
          strokeWidth="1.5"
          strokeOpacity={isWatermark ? 0.85 : 0.8}
        />
      </svg>
      {showWordmark && (
        <span className="inline-flex items-baseline gap-1 tracking-tight leading-none">
          <span
            className="text-base font-extrabold tracking-wide"
            style={{ color: isWatermark ? "#FFFFFF" : "var(--alice-fg)" }}
          >
            ALICE
          </span>
          <span
            className="text-xs font-semibold uppercase tracking-widest"
            style={{
              color: isWatermark ? "rgba(255,255,255,0.82)" : "var(--alice-muted)",
            }}
          >
            Recap
          </span>
        </span>
      )}
    </span>
  );
}
