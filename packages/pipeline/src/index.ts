export * from "./r2-client";
export * from "./storage";
export * from "./media";
export * from "./render-server";
export * from "./runner";
export * from "./ops";
export * from "./telegram";
export * from "./chunk-planner";
export * from "./subtitle-split-fs";

export interface YtDlpProgressInfo {
  percent: number;
  percentLabel: string;
  size: string | null;
  speed: string | null;
  eta: string | null;
  formatted: string;
}

export function parseYtDlpProgressLine(line: string): YtDlpProgressInfo | null {
  const pctRaw = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/i)?.[1];
  if (!pctRaw) return null;
  const percent = Math.max(0, Math.min(100, Number.parseFloat(pctRaw)));
  const percentLabel = `${pctRaw}%`;
  const sizeRaw = line.match(/\bof\s+(~\s*[^\s]+|[^\s]+)/i)?.[1] ?? null;
  const size = sizeRaw ? sizeRaw.replace(/^~\s+/, "~") : null;
  const speed = line.match(/\bat\s+([^\s]+)/i)?.[1] ?? null;
  const etaRaw = line.match(/\bETA\s+(\d{1,2}:\d{2}(?::\d{2})?)/i)?.[1] ?? null;
  const eta = etaRaw ?? (percent >= 100 ? "00:00" : null);

  const parts = [percentLabel];
  if (size) parts.push(`of ${size}`);
  if (speed) parts.push(`at ${speed}`);
  if (eta) parts.push(`ETA ${eta}`);

  return {
    percent,
    percentLabel,
    size,
    speed,
    eta,
    formatted: parts.join(" "),
  };
}