"use client";

import { useEffect, useRef, useState } from "react";
import { BRAND_THEMES, BRAND_THEME_META, type BrandTheme } from "@alice/core/theme";
import { Check, ChevronDown, Moon, Palette, Sun } from "lucide-react";
import { useThemePreferences } from "./ThemeProvider";

export function ThemeQuickControls({ className = "" }: { className?: string }) {
  const { preferences, updatePreferences } = useThemePreferences();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeId = preferences.brandTheme;
  const activeMeta = BRAND_THEME_META[activeId];
  const isMy = preferences.language === "my";

  function handleSelect(nextTheme: BrandTheme) {
    setOpen(false);
    void updatePreferences({ brandTheme: nextTheme });
  }

  return (
    <div ref={containerRef} className={`relative inline-block ${className}`}>
      <button
        type="button"
        data-testid="theme-quick-controls"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={isMy ? "Color Theme ရွေးချယ်ရန်" : "Choose color theme"}
        onClick={() => setOpen((prev) => !prev)}
        className="alice-theme-control inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold"
      >
        <span className="flex items-center -space-x-1" aria-hidden="true">
          {activeMeta.swatches.map((hex, i) => (
            <span
              key={`${activeId}-dot-${i}`}
              className="h-2.5 w-2.5 rounded-full border border-black/30"
              style={{ backgroundColor: hex }}
            />
          ))}
        </span>
        <span className="hidden whitespace-nowrap sm:inline">{activeMeta.name}</span>
        <span className="whitespace-nowrap sm:hidden">{activeMeta.shortName}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 opacity-75 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>

      <div
        role="listbox"
        data-testid="theme-popover-menu"
        data-open={open}
        aria-hidden={!open}
        inert={!open}
        aria-label={isMy ? "Color Sets (၄ မျိုး)" : "Color Themes"}
        className="alice-menu-surface alice-popover-panel absolute right-0 z-50 mt-2 w-72 origin-top-right rounded-2xl border p-2.5 shadow-2xl"
      >
          <div className="mb-2 flex items-center justify-between px-1.5 pt-0.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--alice-muted)]">
              <Palette className="h-3.5 w-3.5" />
              {isMy ? "Color Sets (၄ မျိုး)" : "Color Themes (4 Sets)"}
            </span>
            <span className="text-[10px] font-semibold text-[var(--alice-muted)]">
              {activeMeta.mode === "dark" ? "Dark" : "Light"}
            </span>
          </div>

          <div className="space-y-1.5">
            {BRAND_THEMES.map((id) => {
              const meta = BRAND_THEME_META[id];
              const selected = id === activeId;
              return (
                <button
                  key={id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid={`theme-option-${id}`}
                  onClick={() => handleSelect(id)}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-xl border px-2.5 py-2 text-left transition ${
                    selected
                      ? "alice-surface-primary font-bold"
                      : "border-transparent hover:border-[var(--alice-border)] hover:bg-[var(--alice-surface-raised)]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {meta.mode === "dark" ? (
                        <Moon className="h-3 w-3 shrink-0 opacity-80" />
                      ) : (
                        <Sun className="h-3 w-3 shrink-0 opacity-80" />
                      )}
                      <span className="truncate text-xs font-bold">{meta.name}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[10px] opacity-80">
                      {isMy ? meta.vibeMy : meta.vibeEn}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <div className="flex overflow-hidden rounded-md border border-black/25">
                      {meta.swatches.map((hex, idx) => (
                        <span
                          key={`${id}-swatch-${idx}`}
                          className="h-4 w-3"
                          style={{ backgroundColor: hex }}
                          title={hex}
                        />
                      ))}
                    </div>
                    <span className="inline-flex h-4 w-4 items-center justify-center">
                      {selected ? <Check className="h-3.5 w-3.5" /> : null}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
      </div>
    </div>
  );
}