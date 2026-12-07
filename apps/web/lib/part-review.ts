import { resolvePartSpeedBadge, type PartSpeedBadge } from "@alice/core/pipeline";

export type { PartSpeedBadge } from "@alice/core/pipeline";

export function formatPartTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const minutes = Math.floor(safe / 60);
  const wholeSeconds = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}.${tenths}`;
}

export function getPartSpeedBadge(clipDurationSec: number, audioDurationSec: number): PartSpeedBadge {
  return resolvePartSpeedBadge(clipDurationSec, audioDurationSec);
}
