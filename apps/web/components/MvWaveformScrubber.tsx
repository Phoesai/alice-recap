"use client";

import { useEffect, useRef } from "react";
import type { MvWaveformBucket } from "@/lib/mv-types";
import { IconPlay } from "./Icons";

export function formatMvTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function MvWaveformScrubber({
  peaks,
  durationSec,
  currentTimeSec,
  isPlaying,
  accentColor = "#f43f5e",
  onSeek,
  onTogglePlay,
  playLabel,
  pauseLabel,
}: {
  peaks: readonly MvWaveformBucket[];
  durationSec: number;
  currentTimeSec: number;
  isPlaying: boolean;
  accentColor?: string;
  onSeek: (timeSec: number) => void;
  onTogglePlay: () => void;
  playLabel: string;
  pauseLabel: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  const progress =
    durationSec > 0 ? Math.max(0, Math.min(1, currentTimeSec / durationSec)) : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    const midY = height / 2;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(7, 8, 12, 0.72)";
    ctx.fillRect(0, 0, width, height);

    // Center zero line
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.fillRect(0, midY - 0.5, width, 1);

    const count = peaks.length;
    if (count > 0) {
      const step = width / count;
      const barW = Math.max(1, step * 0.85);
      const playedX = progress * width;

      for (let i = 0; i < count; i++) {
        const bucket = peaks[i]!;
        const x = i * step;
        const topY = midY - Math.max(0.02, Math.abs(bucket.max)) * (midY * 0.88);
        const botY = midY + Math.max(0.02, Math.abs(bucket.min)) * (midY * 0.88);
        const h = Math.max(2, botY - topY);

        ctx.fillStyle = x <= playedX ? accentColor : "rgba(255, 255, 255, 0.24)";
        ctx.fillRect(x, topY, barW, h);
      }
    }

    // Playhead cursor
    const headX = Math.max(1, Math.min(width - 2, progress * width));
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(headX - 1, 0, 2, height);
  }, [peaks, progress, accentColor]);

  function scrubFromPointer(clientX: number, target: HTMLCanvasElement) {
    if (durationSec <= 0) return;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onSeek(ratio * durationSec);
  }

  return (
    <div
      data-testid="mv-waveform-scrubber"
      className="flex flex-col gap-2.5 rounded-xl border border-white/12 bg-black/35 p-3"
    >
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? pauseLabel : playLabel}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl bg-[var(--alice-primary)]/15 text-[var(--alice-link)] ring-1 ring-rose-400/45 transition hover:bg-[var(--alice-primary)]/15"
        >
          {isPlaying ? (
            <span className="flex items-center gap-1 text-xs font-bold">
              <span className="h-3.5 w-1 rounded-sm bg-current" />
              <span className="h-3.5 w-1 rounded-sm bg-current" />
            </span>
          ) : (
            <IconPlay className="h-4 w-4" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <canvas
            ref={canvasRef}
            width={1200}
            height={112}
            onPointerDown={(e) => {
              draggingRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              scrubFromPointer(e.clientX, e.currentTarget);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return;
              scrubFromPointer(e.clientX, e.currentTarget);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
            }}
            className="h-14 w-full cursor-pointer touch-none rounded-lg border border-white/10"
          />
        </div>
      </div>

      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-brand-muted">
        <span>{formatMvTime(currentTimeSec)}</span>
        <span>{formatMvTime(durationSec)}</span>
      </div>
    </div>
  );
}
