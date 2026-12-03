import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/**
 * Enforces strict 4-color + Color Theory surface-to-text contrast:
 * - default: Elevated theme card (--alice-card + --alice-fg)
 * - primary: Cobalt Blue (#0248C1 -> #FBFCFC/#F8D613) | Terracotta (#EC6426 -> #FDE3CF)
 * - accent:  Electric Gold (#F8D613 -> #1A1A1A)        | Sunset Amber (#F8A91F -> #632713)
 * - inverted: Crisp White (#FBFCFC -> #1A1A1A/#0248C1) | Deep Espresso (#632713 -> #FDE3CF/#F8A91F)
 */
export const surfaceCardVariants = cva(
  "rounded-2xl border transition-all duration-150",
  {
    variants: {
      tone: {
        default: "studio-card",
        subtle: "studio-subcard",
        primary: "alice-surface-primary shadow-sm",
        accent: "alice-surface-accent shadow-sm",
        inverted: "alice-surface-light shadow-sm",
      },
      density: {
        compact: "p-3.5",
        normal: "p-4 sm:p-5",
      },
    },
    defaultVariants: {
      tone: "default",
      density: "compact",
    },
  },
);

export interface SurfaceCardProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof surfaceCardVariants> {}

export function SurfaceCard({
  className,
  tone,
  density,
  ...props
}: SurfaceCardProps) {
  return (
    <div
      className={cn(surfaceCardVariants({ tone, density }), className)}
      {...props}
    />
  );
}

export const surfaceBadgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold tracking-tight whitespace-nowrap",
  {
    variants: {
      tone: {
        primary: "alice-surface-primary",
        accent: "alice-accent-chip",
        inverted: "alice-surface-light",
        muted: "studio-subcard text-brand-muted",
      },
    },
    defaultVariants: {
      tone: "muted",
    },
  },
);

export interface SurfaceBadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof surfaceBadgeVariants> {}

export function SurfaceBadge({
  className,
  tone,
  ...props
}: SurfaceBadgeProps) {
  return (
    <span className={cn(surfaceBadgeVariants({ tone }), className)} {...props} />
  );
}